import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ModelSelection, ProviderInstanceId } from "@t3tools/contracts";
import {
  DEFAULT_QUOTA_FAILOVER,
  MAX_QUOTA_FAILOVER_CHAIN,
  type QuotaFailoverConfig,
  type QuotaFailoverEntry,
} from "@t3tools/contracts/settings";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { T, useGT, Var } from "gt-react";
import { ArrowDownIcon, ArrowUpIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import { providerInstanceEntriesFor, type ProviderInstanceEntry } from "../../providerInstances";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "../chat/ProviderModelPicker";
import { getTriggerDisplayModelName } from "../chat/providerIconUtils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

function resolveEntryDisplay(
  entry: QuotaFailoverEntry,
  entries: ReadonlyArray<ProviderInstanceEntry>,
): {
  readonly providerEntry: ProviderInstanceEntry | undefined;
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly available: boolean;
} {
  const providerEntry = entries.find((candidate) => candidate.instanceId === entry.instanceId);
  const catalogModel = providerEntry?.models.find((candidate) => candidate.slug === entry.model);
  const modelLabel = catalogModel
    ? getTriggerDisplayModelName(catalogModel, providerEntry?.driverKind)
    : entry.model;
  const available = Boolean(
    providerEntry &&
    providerEntry.enabled &&
    providerEntry.isAvailable &&
    providerEntry.status !== "error" &&
    providerEntry.status !== "disabled" &&
    catalogModel,
  );
  return {
    providerEntry,
    providerLabel: providerEntry?.displayName ?? entry.instanceId,
    modelLabel,
    available,
  };
}

function defaultDraftSelection(
  entries: ReadonlyArray<ProviderInstanceEntry>,
  chain: ReadonlyArray<QuotaFailoverEntry>,
): ModelSelection | null {
  for (const entry of entries) {
    if (!entry.enabled || entry.models.length === 0) continue;
    for (const model of entry.models) {
      const alreadyInChain = chain.some(
        (item) => item.instanceId === entry.instanceId && item.model === model.slug,
      );
      if (!alreadyInChain) {
        return createModelSelection(entry.instanceId, model.slug);
      }
    }
  }
  const firstEntry = entries.find((entry) => entry.enabled && entry.models.length > 0);
  const firstModel = firstEntry?.models.find((model) => model.isDefault) ?? firstEntry?.models[0];
  return firstEntry && firstModel
    ? createModelSelection(firstEntry.instanceId, firstModel.slug)
    : null;
}

export function QuotaFailoverSettings({
  environmentId: propEnvironmentId,
}: {
  readonly environmentId?: EnvironmentId | null;
} = {}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const environmentId = propEnvironmentId ?? primaryEnvironmentId;

  if (environmentId === null) {
    return (
      <SettingsSection id="quota-failover" title={gt`Quota auto-failover`}>
        <SettingsRow
          title={gt`No environment connected`}
          description={gt`Connect an environment to configure quota auto-failover.`}
        />
      </SettingsSection>
    );
  }

  return <EnvironmentQuotaFailoverSettings environmentId={environmentId} />;
}

function EnvironmentQuotaFailoverSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(environmentId));
  const entries = providerInstanceEntriesFor(providers, settings, null);
  const config: QuotaFailoverConfig = settings.quotaFailover ?? DEFAULT_QUOTA_FAILOVER;

  const [pickedSelection, setPickedSelection] = useState<ModelSelection | null>(null);
  const draftSelection = pickedSelection ?? defaultDraftSelection(entries, config.chain);

  const modelOptions = getCustomModelOptionsByInstance(
    settings,
    providers,
    draftSelection?.instanceId,
    draftSelection?.model,
  );

  const updateConfig = (patch: Partial<QuotaFailoverConfig>) => {
    updateSettings({
      quotaFailover: {
        ...config,
        ...patch,
      },
    });
  };

  const isDuplicateDraft =
    draftSelection !== null &&
    config.chain.some(
      (item) =>
        item.instanceId === draftSelection.instanceId && item.model === draftSelection.model,
    );
  const atChainLimit = config.chain.length >= MAX_QUOTA_FAILOVER_CHAIN;

  const handleAddEntry = () => {
    if (draftSelection === null || isDuplicateDraft || atChainLimit) {
      return;
    }
    const nextEntry: QuotaFailoverEntry = {
      instanceId: draftSelection.instanceId,
      model: draftSelection.model,
      enabled: true,
    };
    const nextChain = [...config.chain, nextEntry];
    updateConfig({ chain: nextChain });
    setPickedSelection(defaultDraftSelection(entries, nextChain));
  };

  const handleMoveEntry = (index: number, delta: -1 | 1) => {
    const targetIndex = index + delta;
    if (targetIndex < 0 || targetIndex >= config.chain.length) {
      return;
    }
    const nextChain = [...config.chain];
    const current = nextChain[index];
    const target = nextChain[targetIndex];
    if (!current || !target) return;
    nextChain[index] = target;
    nextChain[targetIndex] = current;
    updateConfig({ chain: nextChain });
  };

  const handleToggleEntry = (index: number, enabled: boolean) => {
    updateConfig({
      chain: config.chain.map((item, itemIndex) =>
        itemIndex === index ? { ...item, enabled } : item,
      ),
    });
  };

  const handleRemoveEntry = (index: number) => {
    updateConfig({
      chain: config.chain.filter((_, itemIndex) => itemIndex !== index),
    });
  };

  return (
    <SettingsSection id="quota-failover" title={gt`Quota auto-failover`}>
      <SettingsRow
        serverScoped
        settingKeys={["quotaFailover"]}
        title={gt`Enable quota auto-failover`}
        description={gt`Automatically fall back to the next ready provider and model when a run hits a quota or usage limit.`}
        control={
          <Switch
            checked={config.enabled}
            onCheckedChange={(enabled) => updateConfig({ enabled: Boolean(enabled) })}
            aria-label={gt`Enable quota auto-failover`}
          />
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["quotaFailover"]}
        title={gt`Auto-resume on failover`}
        description={gt`Continue the interrupted turn immediately after switching to a fallback model.`}
        control={
          <Switch
            checked={config.autoResumeOnFailover}
            disabled={!config.enabled}
            onCheckedChange={(autoResumeOnFailover) =>
              updateConfig({ autoResumeOnFailover: Boolean(autoResumeOnFailover) })
            }
            aria-label={gt`Auto-resume on failover`}
          />
        }
      />

      <SettingsRow
        serverScoped
        settingKeys={["quotaFailover"]}
        title={gt`Fallback chain`}
        description={gt`Tried in order from top to bottom. Entries matching the active model or an unavailable provider are skipped.`}
        control={
          <span className="text-xs text-muted-foreground tabular-nums">
            <Var>{config.chain.length}</Var> / <Var>{MAX_QUOTA_FAILOVER_CHAIN}</Var>
          </span>
        }
      >
        <div className="mt-3 space-y-2 pb-3">
          {config.chain.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border/70 bg-muted/20 px-3 py-2.5 text-xs text-muted-foreground">
              <T>No fallback models configured yet. Add a model below to build your chain.</T>
            </div>
          ) : (
            <ol className="divide-y divide-border/50 overflow-hidden rounded-lg border border-border/70 bg-background/40">
              {config.chain.map((entry, index) => {
                const display = resolveEntryDisplay(entry, entries);
                const key = `${entry.instanceId}:${entry.model}:${index}`;
                return (
                  <li
                    key={key}
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-2 px-3 py-2",
                      !entry.enabled && "opacity-65",
                    )}
                  >
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      <span className="w-4 shrink-0 text-xs font-medium text-muted-foreground tabular-nums">
                        {index + 1}.
                      </span>
                      {display.providerEntry ? (
                        <ProviderInstanceIcon
                          driverKind={display.providerEntry.driverKind}
                          displayName={display.providerEntry.displayName}
                          accentColor={display.providerEntry.accentColor}
                          acpRegistryAgentId={display.providerEntry.acpRegistryAgentId}
                          acpRegistryIconUrl={display.providerEntry.acpRegistryIconUrl}
                          showBadge={false}
                          size="compact"
                        />
                      ) : null}
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-medium text-foreground">
                            {display.modelLabel}
                          </span>
                          {!display.available ? (
                            <Badge variant="warning" size="sm">
                              <T>Unavailable</T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          {display.providerLabel}
                        </p>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        disabled={index === 0}
                        onClick={() => handleMoveEntry(index, -1)}
                        aria-label={gt`Move ${{ model: display.modelLabel }} up`}
                      >
                        <ArrowUpIcon />
                      </Button>
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-muted"
                        disabled={index === config.chain.length - 1}
                        onClick={() => handleMoveEntry(index, 1)}
                        aria-label={gt`Move ${{ model: display.modelLabel }} down`}
                      >
                        <ArrowDownIcon />
                      </Button>
                      <Switch
                        size="sm"
                        checked={entry.enabled}
                        onCheckedChange={(enabled) => handleToggleEntry(index, Boolean(enabled))}
                        aria-label={gt`Enable fallback ${{ model: display.modelLabel }}`}
                      />
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="ghost-destructive"
                        onClick={() => handleRemoveEntry(index)}
                        aria-label={gt`Remove fallback ${{ model: display.modelLabel }}`}
                      >
                        <Trash2Icon />
                      </Button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}

          {draftSelection !== null ? (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <ProviderModelPicker
                  environmentId={environmentId}
                  activeInstanceId={draftSelection.instanceId}
                  model={draftSelection.model}
                  lockedProvider={null}
                  instanceEntries={entries}
                  modelOptionsByInstance={modelOptions}
                  onInstanceModelChange={(instanceId: ProviderInstanceId, model: string) =>
                    setPickedSelection(pickModelSelection(draftSelection, instanceId, model))
                  }
                />
                {isDuplicateDraft ? (
                  <span className="text-xs text-muted-foreground">
                    <T>Already in fallback chain</T>
                  </span>
                ) : null}
              </div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={isDuplicateDraft || atChainLimit}
                onClick={handleAddEntry}
              >
                <PlusIcon aria-hidden />
                <T>Add fallback</T>
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">
              <T>No provider models are available on this environment yet.</T>
            </p>
          )}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
