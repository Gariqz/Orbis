import {
  defaultInstanceIdForDriver,
  PROVIDER_DISPLAY_NAMES,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import type { QuotaFailoverConfig } from "@t3tools/contracts/settings";

import { resolveSelectableModel } from "./model.ts";

export interface QuotaFallbackCandidate {
  readonly instanceId: ProviderInstanceId;
  readonly model: string;
  readonly providerLabel: string;
  readonly driverKind: ProviderDriverKind;
}

export type ContextBudgetTone = "normal" | "warning" | "critical";

export interface ContextBudgetMeterState {
  readonly usedTokens: number;
  readonly maxTokens: number;
  readonly percentUsed: number;
  readonly tone: ContextBudgetTone;
}

function humanizeSlug(slug: string): string {
  return slug
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (char) => char.toUpperCase());
}

function resolveProviderLabel(
  provider: Pick<ServerProvider, "instanceId" | "driver" | "displayName">,
): string {
  const trimmedDisplayName = provider.displayName?.trim();
  const kindLabel = PROVIDER_DISPLAY_NAMES[provider.driver] ?? humanizeSlug(provider.driver);
  if (trimmedDisplayName && trimmedDisplayName !== kindLabel) {
    return trimmedDisplayName;
  }
  if (provider.instanceId !== defaultInstanceIdForDriver(provider.driver)) {
    const humanized = humanizeSlug(provider.instanceId);
    if (humanized.length > 0) {
      return humanized;
    }
  }
  return trimmedDisplayName || kindLabel;
}

function isProviderReadyForModel(provider: ServerProvider, modelSlug: string): boolean {
  if (!provider.enabled || provider.availability === "unavailable") {
    return false;
  }
  if (provider.status === "disabled" || provider.status === "error") {
    return false;
  }

  const matchedModel = provider.models.find((candidate) => candidate.slug === modelSlug);
  if (!matchedModel) {
    return false;
  }

  if (matchedModel.subProvider !== undefined && provider.subProviders !== undefined) {
    const subProvider = provider.subProviders.find(
      (candidate) => candidate.name === matchedModel.subProvider,
    );
    if (subProvider?.unavailableReason !== undefined) {
      return false;
    }
  }

  if (provider.status === "warning") {
    if (provider.subProviders !== undefined) {
      return matchedModel.subProvider !== undefined;
    }
    return (
      provider.modelsRetained === true ||
      (provider.installed && provider.auth.status === "authenticated")
    );
  }

  return provider.installed;
}

export function resolveNextQuotaFallback(input: {
  readonly currentInstanceId: ProviderInstanceId | null;
  readonly currentModel: string | null;
  readonly config: QuotaFailoverConfig;
  readonly providers: ReadonlyArray<ServerProvider>;
}): QuotaFallbackCandidate | null {
  if (!input.config.enabled) {
    return null;
  }

  for (const entry of input.config.chain) {
    if (!entry.enabled) {
      continue;
    }

    const provider = input.providers.find((candidate) => candidate.instanceId === entry.instanceId);
    if (!provider || !provider.enabled) {
      continue;
    }

    const resolvedModel = resolveSelectableModel(provider.driver, entry.model, provider.models);
    if (resolvedModel === null || !isProviderReadyForModel(provider, resolvedModel)) {
      continue;
    }

    const currentResolvedModel =
      input.currentInstanceId === entry.instanceId && input.currentModel !== null
        ? resolveSelectableModel(provider.driver, input.currentModel, provider.models)
        : null;
    const isSameSelection =
      input.currentInstanceId === entry.instanceId &&
      input.currentModel !== null &&
      (input.currentModel.trim() === entry.model.trim() ||
        (currentResolvedModel !== null && currentResolvedModel === resolvedModel));
    if (isSameSelection) {
      continue;
    }

    return {
      instanceId: provider.instanceId,
      model: resolvedModel,
      providerLabel: resolveProviderLabel(provider),
      driverKind: provider.driver,
    };
  }

  return null;
}

export function formatContextBudgetSummary(input: {
  readonly usedTokens: number | null;
  readonly maxTokens: number | null;
}): ContextBudgetMeterState | null {
  const { usedTokens, maxTokens } = input;
  if (
    usedTokens === null ||
    maxTokens === null ||
    !Number.isFinite(usedTokens) ||
    !Number.isFinite(maxTokens) ||
    usedTokens < 0 ||
    maxTokens <= 0
  ) {
    return null;
  }

  const clampedPercent = Math.min(100, Math.max(0, (usedTokens / maxTokens) * 100));
  const percentUsed = Math.round(clampedPercent);
  const tone: ContextBudgetTone =
    percentUsed >= 90 ? "critical" : percentUsed >= 75 ? "warning" : "normal";

  return {
    usedTokens,
    maxTokens,
    percentUsed,
    tone,
  };
}
