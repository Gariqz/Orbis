import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { m as resolveMessage } from "~/i18n/messages";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";

import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { CheckIcon, ChevronDownIcon } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import type { MessageResolver } from "../../i18n/messages";
import {
  deriveAvailableInstanceId,
  deriveInstanceId,
} from "@t3tools/client-runtime/provider-instance-ids";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ProviderClientDefinition } from "@t3tools/provider-core/client";
import {
  type AcpRegistrySearchAgent,
  AuthProvidersManageScope,
  AuthSettingsWriteScope,
  ProviderInstanceId,
  ProviderDriverKind,
  WS_METHODS,
  type EnvironmentId,
  type ProviderInstanceConfig,
  type ProviderInstanceEnvironmentVariable,
  isManagedDriverAllowed,
} from "@t3tools/contracts";
import { recommendLocalCodingModels } from "@t3tools/shared/localAiAdvisor";

import { connectionAtomRuntime } from "../../connection/runtime";
import {
  useEnvironmentSettings,
  usePersistEnvironmentProviderInstanceMutation,
} from "../../hooks/useSettings";

import { cn } from "../../lib/utils";
import { normalizeProviderAccentColor } from "../../providerInstances";
import { managedInstanceLocks, useManagedPolicy } from "../../state/managedPolicy";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ChatGptConnectionButton } from "./ChatGptConnectionButton";
import { Dialog } from "../ui/dialog";
import { Badge } from "../ui/badge";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { RadioGroup } from "../ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { providerClients } from "./providerDriverMeta";
import { ProviderAccentColorPicker } from "./ProviderAccentColorPicker";
import { SettingsGroup } from "./SettingsGroup";
import { SettingsRow } from "./settingsLayout";
import { ProviderSettingsForm, deriveProviderSettingsFields } from "./ProviderSettingsForm";
import { WizardPanel, WizardPopup, WizardHeader, WizardFooter } from "../ui/wizard";
import {
  ADD_PROVIDER_WIZARD_STEPS,
  ACP_REGISTRY_WIZARD_STEPS,
  LOCAL_ACP_WIZARD_STEPS,
  resolveAcpRegistryWizardNavigation,
  resolveWizardNavigation,
  updateProviderIdentityDraft,
  type ProviderIdentityDraft,
  type WizardNavigation,
} from "./AddProviderInstanceDialog.logic";
import { AddProviderInstanceWizardSteps } from "./AddProviderInstanceWizardSteps";
import { AcpRegistrySearchStep, useAcpRegistrySearch } from "./AcpRegistrySearchStep";
import { ProviderWizardAuthenticationStep } from "./ProviderWizardAuthenticationStep";
import { resolveOfficialAcpRegistryIconUrl } from "./AcpRegistryIcon";
import { AddManagedCodexAccountDialog } from "./CodexSetupSection";
import { MultipleAccountsNote } from "./MultipleAccountsNote";
import { ProviderEnvironmentSection } from "./ProviderInstanceCard";
import { useSecretSources } from "./SecretSourceInput";

const INSTANCE_ID_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;
const DEFAULT_DRIVER_KIND = ProviderDriverKind.make("codex");
const ACP_REGISTRY_DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const DEFAULT_DRIVER_OPTION = providerClients.definitions[0]!;
const DRIVER_OPTIONS = providerClients.definitions.filter(
  (option) => option.driverKind !== ACP_REGISTRY_DRIVER_KIND,
);
const FEATURED_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured !== false);
const MORE_DRIVER_OPTIONS = DRIVER_OPTIONS.filter((option) => option.featured === false);
const EMPTY_CONFIG_DRAFT: Record<string, unknown> = {};
const OLLAMA_DRIVER_KIND = ProviderDriverKind.make("ollama");
const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";
const OLLAMA_PROBE_TIMEOUT_MS = 2_000;

const ollamaHardwareProfileCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:ollama:hardware-profile",
  tag: WS_METHODS.ollamaHardwareProfile,
  concurrency: {
    mode: "singleFlight",
    key: ({ environmentId }) => environmentId,
  },
});

const ollamaPullModelCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:ollama:pull-model",
  tag: WS_METHODS.ollamaPullModel,
});

function normalizeOllamaBaseUrl(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim() || DEFAULT_OLLAMA_BASE_URL;
  return trimmed.replace(/\/+$/, "").replace(/\/v1$/i, "");
}

async function fetchOllamaModels(
  baseUrl: string,
  apiKey: string,
): Promise<{ readonly ok: boolean; readonly models: ReadonlyArray<string> }> {
  const normalized = normalizeOllamaBaseUrl(baseUrl);
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), OLLAMA_PROBE_TIMEOUT_MS);
  try {
    const trimmedKey = apiKey.trim();
    const response = await fetch(`${normalized}/api/tags`, {
      method: "GET",
      ...(trimmedKey.length > 0 ? { headers: { Authorization: `Bearer ${trimmedKey}` } } : {}),
      signal: controller.signal,
    });
    if (!response.ok) {
      return { ok: false, models: [] };
    }
    const payload = (await response.json()) as {
      readonly models?: ReadonlyArray<{ readonly name?: unknown; readonly model?: unknown }>;
    };
    const models = Array.isArray(payload?.models)
      ? payload.models
          .map((entry) => {
            const raw = typeof entry?.name === "string" ? entry.name : entry?.model;
            return typeof raw === "string" ? raw.trim() : "";
          })
          .filter((name) => name.length > 0)
      : [];
    return { ok: true, models };
  } catch {
    return { ok: false, models: [] };
  } finally {
    window.clearTimeout(timer);
  }
}
function validateInstanceId(
  id: string,
  existing: ReadonlySet<string>,
  resolve: MessageResolver,
): string | null {
  if (id.length === 0) return resolve(msg("Instance ID is required."));
  if (id.length > 64) return resolve(msg("Instance ID must be 64 characters or fewer."));
  if (!INSTANCE_ID_PATTERN.test(id)) {
    return resolve(
      msg("Instance ID must start with a letter and use only letters, digits, '-', or '_'."),
    );
  }
  if (existing.has(id)) return resolve(msg`An instance named '${{ id }}' already exists.`);
  return null;
}

function ProviderOptionGrid({
  options,
  value,
  disabled,
  onValueChange,
  ...labelProps
}: {
  readonly options: ReadonlyArray<ProviderClientDefinition>;
  readonly value: ProviderDriverKind;
  readonly disabled: boolean;
  readonly onValueChange: (value: string) => void;
  readonly "aria-label"?: string;
  readonly "aria-labelledby"?: string;
}) {
  return (
    <RadioGroup
      {...labelProps}
      disabled={disabled}
      value={value}
      onValueChange={onValueChange}
      className="grid grid-cols-1 sm:grid-cols-2"
    >
      {options.map((option) => (
        <RadioPrimitive.Root
          key={option.driverKind}
          value={option.driverKind}
          className="relative flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-3 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
        >
          <ProviderInstanceIcon
            driverKind={option.driverKind}
            displayName={option.label}
            iconClassName="size-4"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {option.label}
          </span>
          <RadioPrimitive.Indicator
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
            aria-hidden
          >
            <CheckIcon className="size-3.5 shrink-0" />
          </RadioPrimitive.Indicator>
          {option.badgeLabel ? (
            <Badge variant="warning" size="sm">
              {option.badgeLabel}
            </Badge>
          ) : null}
        </RadioPrimitive.Root>
      ))}
    </RadioGroup>
  );
}

interface AddProviderInstanceDialogProps {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated?: (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => void;
  /** Opens with "Show more" expanded, so the ACP Registry search is in view. */
  readonly showMoreProviders?: boolean;
}

export function AddProviderInstanceDialog({
  open,
  environmentId,
  environmentLabel,
  onOpenChange,
  onCreated,
  showMoreProviders: initialShowMoreProviders = false,
}: AddProviderInstanceDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const secretSources = useSecretSources(environmentId);
  const persistProviderInstance = usePersistEnvironmentProviderInstanceMutation(environmentId);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const canReadHardwareProfile = useAtomValue(
    ollamaHardwareProfileCommand.permissionAtom(environmentId),
  );
  const canPullOllamaModel = useAtomValue(ollamaPullModelCommand.permissionAtom(environmentId));
  const fetchHardwareProfile = useAtomCommand(ollamaHardwareProfileCommand, {
    reportFailure: false,
  });
  const pullOllamaModel = useAtomCommand(ollamaPullModelCommand, {
    reportFailure: false,
  });

  const [wizardStep, setWizardStep] = useState(0);
  const [addingChatGptAccount, setAddingChatGptAccount] = useState(false);
  // Drivers the administrator's policy leaves out are not offered at all.
  const managedPolicy = useManagedPolicy(environmentId);
  const featuredDriverOptions = FEATURED_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const moreDriverOptions = MORE_DRIVER_OPTIONS.filter((option) =>
    isManagedDriverAllowed(managedPolicy, option.driverKind),
  );
  const acpRegistryAllowed = isManagedDriverAllowed(managedPolicy, ACP_REGISTRY_DRIVER_KIND);
  const [driver, setDriver] = useState<ProviderDriverKind>(
    () =>
      (featuredDriverOptions[0] ?? moreDriverOptions[0])?.driverKind ??
      (acpRegistryAllowed ? ACP_REGISTRY_DRIVER_KIND : DEFAULT_DRIVER_KIND),
  );
  const [identityByDriver, setIdentityByDriver] = useState<Record<string, ProviderIdentityDraft>>(
    {},
  );
  const [selectedAcp, setSelectedAcp] = useState<AcpRegistrySearchAgent | null>(null);
  const [localEnvironment, setLocalEnvironment] = useState<
    ReadonlyArray<ProviderInstanceEnvironmentVariable>
  >([]);
  const [isManualAcpConfiguration, setIsManualAcpConfiguration] = useState(false);
  const [showMoreProviders, setShowMoreProviders] = useState(initialShowMoreProviders);
  const [configByDriver, setConfigByDriver] = useState<Record<string, Record<string, unknown>>>({});
  const [hasAttemptedSubmit, setHasAttemptedSubmit] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isSavingOllama, setIsSavingOllama] = useState(false);
  const [ollamaExpanded, setOllamaExpanded] = useState(false);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(DEFAULT_OLLAMA_BASE_URL);
  const [ollamaApiKey, setOllamaApiKey] = useState("");
  const [ollamaDefaultModel, setOllamaDefaultModel] = useState("");
  const [ollamaDetectedModels, setOllamaDetectedModels] = useState<ReadonlyArray<string>>([]);
  const [ollamaProbeStatus, setOllamaProbeStatus] = useState<
    "idle" | "checking" | "detected" | "offline"
  >("idle");
  const [hardwareProfile, setHardwareProfile] = useState<{
    readonly totalRamGiB: number;
  } | null>(null);
  const [ollamaPullState, setOllamaPullState] = useState<
    | { readonly status: "idle" }
    | { readonly status: "pulling"; readonly modelTag: string }
    | { readonly status: "success"; readonly modelTag: string }
    | { readonly status: "error"; readonly modelTag: string; readonly message: string }
  >({ status: "idle" });
  const [createdInstanceId, setCreatedInstanceId] = useState<ProviderInstanceId | null>(null);

  const ollamaAllowed = isManagedDriverAllowed(managedPolicy, OLLAMA_DRIVER_KIND);
  const isOllamaConfigured = Object.values(settings.providerInstances ?? {}).some(
    (entry) => entry.driver === OLLAMA_DRIVER_KIND && entry.enabled !== false,
  );
  const loadHardwareProfile = useEffectEvent(async (targetEnvId: EnvironmentId) => {
    const result = await fetchHardwareProfile({ environmentId: targetEnvId, input: {} });
    return result._tag === "Success" ? { totalRamGiB: result.value.totalRamGiB } : null;
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- queries host RAM profile when the dialog opens on a connected environment to recommend an Ollama model
  useEffect(() => {
    if (!open || !ollamaAllowed || !canReadHardwareProfile) return;
    let cancelled = false;
    void loadHardwareProfile(environmentId).then((profile) => {
      if (!cancelled && profile !== null) {
        setHardwareProfile(profile);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [open, ollamaAllowed, canReadHardwareProfile, environmentId]);

  const ollamaRecommendations =
    hardwareProfile !== null ? recommendLocalCodingModels(hardwareProfile.totalRamGiB) : [];
  const recommendedOllamaModel =
    ollamaRecommendations.find((item) => item.recommended) ?? ollamaRecommendations[0] ?? null;
  const roundedRamGiB = hardwareProfile !== null ? Math.round(hardwareProfile.totalRamGiB) : null;
  const isRecommendedModelDetected =
    recommendedOllamaModel !== null &&
    ollamaProbeStatus === "detected" &&
    ollamaDetectedModels.includes(recommendedOllamaModel.modelTag);

  // Reserve Codex/Claude default ids because they run before configuration; other unconfigured slots are
  // available.
  const existingIds = new Set([
    "codex",
    "claudeAgent",
    ...Object.keys(settings.providerInstances ?? {}),
  ]);

  const driverOption = providerClients.get(driver) ?? DEFAULT_DRIVER_OPTION;
  const isAcpRegistry = driver === ACP_REGISTRY_DRIVER_KIND;
  const showRegistrySearch =
    !createdInstanceId &&
    !addingChatGptAccount &&
    wizardStep === 0 &&
    !(isAcpRegistry && isManualAcpConfiguration);
  // Searches while Show more is closed, so the fold opens on results.
  const registry = useAcpRegistrySearch(environmentId, showRegistrySearch);
  const isPreparingRegistryAgent = registry.preparingId !== null;
  const defaultIdentity: ProviderIdentityDraft = {
    label: driverOption.label,
    accentColor: "",
    instanceIdOverride: null,
  };
  const { label, accentColor, instanceIdOverride } = identityByDriver[driver] ?? defaultIdentity;
  const instanceId =
    instanceIdOverride ??
    deriveAvailableInstanceId(
      (candidateLabel) => {
        const fallback = isAcpRegistry ? `${driver}_custom` : driver;
        if (candidateLabel === driverOption.label) return fallback;
        return deriveInstanceId(driver, candidateLabel) || fallback;
      },
      label,
      existingIds,
    );
  const driverSettingsFields = deriveProviderSettingsFields(driverOption, undefined, m);
  const instanceIdError = validateInstanceId(instanceId, existingIds, m);
  const showInstanceIdError = hasAttemptedSubmit && instanceIdError !== null;
  const identityStep = 1;
  const previewLabel = label.trim() || gt`${{ provider: driverOption.label }} Workspace`;

  const configDraft = configByDriver[driver] ?? EMPTY_CONFIG_DRAFT;
  const isLocalAcp = isAcpRegistry && isManualAcpConfiguration && configDraft.source === "local";
  const localCommandPath =
    typeof configDraft.commandPath === "string" ? configDraft.commandPath.trim() : "";
  const manualAgentId = typeof configDraft.agentId === "string" ? configDraft.agentId.trim() : "";
  const acpSelectionError = isLocalAcp
    ? localCommandPath.length > 0
      ? null
      : gt`Executable is required.`
    : selectedAcp !== null || (isManualAcpConfiguration && manualAgentId.length > 0)
      ? null
      : gt`Select an ACP or configure one manually.`;
  const wizardStepSummaries = isAcpRegistry
    ? ([
        isLocalAcp ? gt`Local ACP command` : (selectedAcp?.name ?? (manualAgentId || null)),
        previewLabel,
        null,
      ] as const)
    : ([driverOption.label, previewLabel, null] as const);
  const setConfigDraft = (config: Record<string, unknown> | undefined) => {
    setConfigByDriver((existing) => {
      const next = { ...existing };
      if (config === undefined || Object.keys(config).length === 0) {
        delete next[driver];
      } else {
        next[driver] = config;
      }
      return next;
    });
  };
  const selectDriver = (value: string) => {
    setDriver(ProviderDriverKind.make(value));
    setIsManualAcpConfiguration(false);
    setHasAttemptedSubmit(false);
  };
  const setIdentityDraft = (update: Partial<ProviderIdentityDraft>) => {
    setIdentityByDriver((existing) => ({
      ...existing,
      [driver]: { ...(existing[driver] ?? defaultIdentity), ...update },
    }));
  };

  const applyWizardNavigation = (navigation: WizardNavigation) => {
    if (isSaving || isPreparingRegistryAgent || createdInstanceId) return;
    if (navigation.kind === "blocked") {
      setHasAttemptedSubmit(true);
    }
    if (isAcpRegistry && !isLocalAcp && navigation.kind === "navigate" && navigation.step === 2) {
      void handleSave();
      return;
    }
    setWizardStep(navigation.step);
  };

  const navigateToStep = (requestedStep: number) => {
    applyWizardNavigation(
      isAcpRegistry
        ? isLocalAcp
          ? resolveWizardNavigation(wizardStep, requestedStep, LOCAL_ACP_WIZARD_STEPS.length, {
              instanceIdError,
              prerequisite: { step: 0, error: acpSelectionError },
            })
          : resolveAcpRegistryWizardNavigation(wizardStep, requestedStep, {
              instanceIdError,
              selectionError: acpSelectionError,
            })
        : resolveWizardNavigation(wizardStep, requestedStep, ADD_PROVIDER_WIZARD_STEPS.length, {
            instanceIdError,
          }),
    );
  };

  const handleAcpPrepared = (agent: AcpRegistrySearchAgent) => {
    setDriver(ACP_REGISTRY_DRIVER_KIND);
    const nextLabel = agent.name;
    const registryIconUrl = resolveOfficialAcpRegistryIconUrl(agent.icon);
    const nextInstanceId = deriveAvailableInstanceId(
      (candidateLabel) => deriveInstanceId(ACP_REGISTRY_DRIVER_KIND, candidateLabel),
      nextLabel,
      existingIds,
    );
    setSelectedAcp(agent);
    setIsManualAcpConfiguration(false);
    setIdentityByDriver((existing) =>
      updateProviderIdentityDraft(existing, ACP_REGISTRY_DRIVER_KIND, {
        label: nextLabel,
        instanceIdOverride: nextInstanceId,
      }),
    );
    setConfigByDriver((existing) => ({
      ...existing,
      [ACP_REGISTRY_DRIVER_KIND]: {
        agentId: agent.id,
        distribution: "auto",
        ...(registryIconUrl ? { registryIconUrl } : {}),
      },
    }));
    setHasAttemptedSubmit(false);
    setWizardStep(1);
  };

  const handleManualAcpConfiguration = () => {
    setDriver(ACP_REGISTRY_DRIVER_KIND);
    setSelectedAcp(null);
    setIsManualAcpConfiguration(true);
    setConfigByDriver((existing) => {
      const next = { ...existing };
      delete next[ACP_REGISTRY_DRIVER_KIND];
      return next;
    });
    setIdentityByDriver((existing) =>
      updateProviderIdentityDraft(existing, ACP_REGISTRY_DRIVER_KIND, {
        label: "",
        instanceIdOverride: null,
      }),
    );
    setHasAttemptedSubmit(false);
  };

  const handleLocalAcpConfiguration = () => {
    setDriver(ACP_REGISTRY_DRIVER_KIND);
    setSelectedAcp(null);
    setIsManualAcpConfiguration(true);
    setConfigByDriver((existing) => ({
      ...existing,
      [ACP_REGISTRY_DRIVER_KIND]: { source: "local", commandArgs: [] },
    }));
    setIdentityByDriver((existing) =>
      updateProviderIdentityDraft(existing, ACP_REGISTRY_DRIVER_KIND, {
        label: gt`Local ACP`,
        instanceIdOverride: null,
      }),
    );
    setLocalEnvironment([]);
    setHasAttemptedSubmit(false);
  };

  // A policy that owns this driver's launch settings also rules out ChatGPT's own runtime.
  const driverLocks = managedInstanceLocks(managedPolicy, driver, m);

  const refreshDetectedOllamaModels = async (preferredModel?: string) => {
    setOllamaProbeStatus("checking");
    const result = await fetchOllamaModels(ollamaBaseUrl, ollamaApiKey);
    if (!result.ok) {
      setOllamaProbeStatus("offline");
      setOllamaDetectedModels([]);
      setOllamaExpanded(true);
      return;
    }
    setOllamaProbeStatus("detected");
    setOllamaDetectedModels(result.models);
    if (preferredModel && result.models.includes(preferredModel)) {
      setOllamaDefaultModel(preferredModel);
    } else if (ollamaDefaultModel.trim().length === 0 && result.models.length > 0) {
      setOllamaDefaultModel(result.models[0]!);
    }
    setOllamaExpanded(true);
  };

  const handleDetectOllama = async () => {
    if (ollamaProbeStatus === "checking" || isSavingOllama) return;
    await refreshDetectedOllamaModels();
  };

  const handlePullRecommendedOllamaModel = async () => {
    if (
      !recommendedOllamaModel ||
      ollamaPullState.status === "pulling" ||
      isSaving ||
      isSavingOllama ||
      !readEnvironmentScope(environmentId, AuthSettingsWriteScope)
    ) {
      return;
    }
    const modelTag = recommendedOllamaModel.modelTag;
    const normalizedBaseUrl = normalizeOllamaBaseUrl(ollamaBaseUrl);
    setOllamaPullState({ status: "pulling", modelTag });
    const result = await pullOllamaModel({
      environmentId,
      input: {
        baseUrl: normalizedBaseUrl,
        model: modelTag,
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return;
      const cause = squashAtomCommandFailure(result);
      setOllamaPullState({
        status: "error",
        modelTag,
        message:
          cause instanceof Error
            ? (thrownErrorMessage(cause, resolveMessage) ?? cause.message)
            : gt`Could not pull model.`,
      });
      return;
    }
    if (!result.value.ok) {
      setOllamaPullState({
        status: "error",
        modelTag,
        message: result.value.error?.trim() || result.value.status || gt`Could not pull model.`,
      });
      return;
    }
    setOllamaPullState({ status: "success", modelTag });
    await refreshDetectedOllamaModels(modelTag);
  };

  const handleAddOllamaInstance = async () => {
    if (
      !readEnvironmentScope(environmentId, AuthProvidersManageScope) ||
      !ollamaAllowed ||
      isSaving ||
      isSavingOllama ||
      isPreparingRegistryAgent
    ) {
      return;
    }

    setIsSavingOllama(true);
    const normalizedBaseUrl = normalizeOllamaBaseUrl(ollamaBaseUrl);
    let chosenModel = ollamaDefaultModel.trim();
    if (ollamaProbeStatus === "idle" && chosenModel.length === 0) {
      const probe = await fetchOllamaModels(normalizedBaseUrl, ollamaApiKey);
      if (probe.ok) {
        setOllamaProbeStatus("detected");
        setOllamaDetectedModels(probe.models);
        if (probe.models.length > 0) {
          chosenModel = probe.models[0]!;
          setOllamaDefaultModel(chosenModel);
        }
      } else {
        setOllamaProbeStatus("offline");
      }
    }

    const ollamaInstanceId = ProviderInstanceId.make(
      deriveAvailableInstanceId(
        (candidateLabel) => {
          if (candidateLabel === "Ollama (Local)") return OLLAMA_DRIVER_KIND;
          return deriveInstanceId(OLLAMA_DRIVER_KIND, candidateLabel) || OLLAMA_DRIVER_KIND;
        },
        gt`Ollama (Local)`,
        existingIds,
      ),
    );
    const trimmedApiKey = ollamaApiKey.trim();
    const ollamaConfig: {
      readonly baseUrl: string;
      readonly apiKey?: string;
      readonly defaultModel?: string;
    } = {
      baseUrl: normalizedBaseUrl,
      ...(trimmedApiKey.length > 0 ? { apiKey: trimmedApiKey } : {}),
      ...(chosenModel.length > 0 ? { defaultModel: chosenModel } : {}),
    };
    const nextInstance: ProviderInstanceConfig = {
      driver: OLLAMA_DRIVER_KIND,
      enabled: true,
      displayName: gt`Ollama (Local)`,
      config: ollamaConfig,
    };

    const result = await persistProviderInstance({
      operation: "create",
      instanceId: ollamaInstanceId,
      instance: nextInstance,
    });
    setIsSavingOllama(false);

    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not add Ollama provider`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt`The settings update failed.`,
      });
      return;
    }

    onCreated?.(ollamaInstanceId, OLLAMA_DRIVER_KIND);
    toastManager.add({
      type: "success",
      title: gt`Ollama added`,
      description: chosenModel
        ? gt`Connected Ollama (${{ model: chosenModel }}) at ${{ url: normalizedBaseUrl }}.`
        : gt`Connected Ollama (Local) at ${{ url: normalizedBaseUrl }}.`,
    });
    onOpenChange(false);
  };

  const handleSave = async () => {
    if (!readEnvironmentScope(environmentId, AuthProvidersManageScope)) return;
    if (isSaving || createdInstanceId) return;
    setHasAttemptedSubmit(true);
    if (instanceIdError !== null || (isAcpRegistry && acpSelectionError !== null)) return;

    const config =
      driver === "codex"
        ? { ...configByDriver[driver], setupMode: "existing" }
        : (configByDriver[driver] ?? {});
    const hasConfig = Object.keys(config).length > 0;
    const normalizedAccentColor = normalizeProviderAccentColor(accentColor);

    const nextInstance: ProviderInstanceConfig = {
      driver,
      enabled: true,
      ...(label.trim().length > 0 ? { displayName: label.trim() } : {}),
      ...(normalizedAccentColor ? { accentColor: normalizedAccentColor } : {}),
      ...(hasConfig ? { config } : {}),
      ...(isLocalAcp && localEnvironment.length > 0 ? { environment: localEnvironment } : {}),
    };
    const brandedId = ProviderInstanceId.make(instanceId);
    setIsSaving(true);
    const result = await persistProviderInstance({
      operation: "create",
      instanceId: brandedId,
      instance: nextInstance,
    });
    if (result._tag === "Failure") {
      const error = squashAtomCommandFailure(result);
      setIsSaving(false);
      toastManager.add({
        type: "error",
        title: gt`Could not add provider instance`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, resolveMessage) ?? error.message)
            : gt`The settings update failed.`,
      });
      return;
    }
    onCreated?.(brandedId, driver);
    if (isAcpRegistry && !isLocalAcp) {
      setCreatedInstanceId(brandedId);
      setIsSaving(false);
      setWizardStep(2);
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`Provider instance added`,
      description: gt`${{ provider: driverOption.label }} instance '${{ instanceId }}' was added.`,
    });
    onOpenChange(false);
  };
  const handleIdentityKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.defaultPrevented || e.key !== "Enter" || e.repeat || e.nativeEvent.isComposing) return;
    if (e.keyCode === 229 || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    e.preventDefault();
    if (isAcpRegistry) void handleSave();
    else navigateToStep(wizardStep + 1);
  };

  if (addingChatGptAccount) {
    return (
      <AddManagedCodexAccountDialog
        environmentId={environmentId}
        onClose={() => onOpenChange(false)}
        onAccountCreated={(instanceId) => onCreated?.(instanceId, ProviderDriverKind.make("codex"))}
      />
    );
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <WizardPopup size="wide">
        <WizardHeader
          title={gt`Add provider`}
          description={
            <T>
              Add an account or configure a provider on <Var>{environmentLabel}</Var>.
            </T>
          }
        >
          {isAcpRegistry ? (
            <AddProviderInstanceWizardSteps
              currentStep={wizardStep}
              summaries={wizardStepSummaries}
              instanceIdError={instanceIdError}
              steps={isLocalAcp ? LOCAL_ACP_WIZARD_STEPS : ACP_REGISTRY_WIZARD_STEPS}
              disabled={isSaving || isPreparingRegistryAgent || createdInstanceId !== null}
              identityStep={1}
              prerequisite={{ step: 0, error: acpSelectionError }}
              onNavigation={applyWizardNavigation}
            />
          ) : (
            <AddProviderInstanceWizardSteps
              currentStep={wizardStep}
              summaries={wizardStepSummaries}
              instanceIdError={instanceIdError}
              disabled={isSaving || isPreparingRegistryAgent}
              onNavigation={applyWizardNavigation}
            />
          )}
        </WizardHeader>

        {createdInstanceId ? (
          <ProviderWizardAuthenticationStep
            environmentId={environmentId}
            environmentLabel={environmentLabel}
            instanceId={createdInstanceId}
            onFinish={() => onOpenChange(false)}
          />
        ) : (
          <>
            <WizardPanel className={cn(isAcpRegistry && wizardStep === identityStep && "min-h-72")}>
              <div className={cn("grid gap-2", wizardStep !== 0 && "hidden")}>
                <div id="add-instance-driver-label" className="text-sm font-medium text-foreground">
                  {gt({ context: "wizard step" })`Provider`}
                </div>
                <ProviderOptionGrid
                  options={featuredDriverOptions}
                  value={driver}
                  disabled={isPreparingRegistryAgent}
                  onValueChange={selectDriver}
                  aria-labelledby="add-instance-driver-label"
                />
                <MultipleAccountsNote environmentId={environmentId} driver={driver} />
                {ollamaAllowed ? (
                  <div className="mt-2 rounded-lg border border-border/70 bg-card/50 px-3 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-3">
                        <ProviderInstanceIcon
                          driverKind={OLLAMA_DRIVER_KIND}
                          displayName="Ollama"
                          badgeContent="none"
                          iconClassName="size-4"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-medium text-foreground">
                              <T>Ollama (Local, Free)</T>
                            </span>
                            {isOllamaConfigured ? (
                              <Badge variant="success" size="sm">
                                <CheckIcon aria-hidden />
                                <T>Configured</T>
                              </Badge>
                            ) : (
                              <Badge variant="secondary" size="sm">
                                <T>No API key</T>
                              </Badge>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-2xs text-muted-foreground">
                            {normalizeOllamaBaseUrl(ollamaBaseUrl)}
                            {ollamaDefaultModel.trim().length > 0
                              ? ` · ${ollamaDefaultModel.trim()}`
                              : ""}
                          </p>
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={
                            isSaving ||
                            isSavingOllama ||
                            isPreparingRegistryAgent ||
                            ollamaProbeStatus === "checking"
                          }
                          onClick={() => void handleDetectOllama()}
                        >
                          {ollamaProbeStatus === "checking" ? (
                            <T>Detecting…</T>
                          ) : (
                            <T>Detect models</T>
                          )}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setOllamaExpanded((openState) => !openState)}
                        >
                          {ollamaExpanded ? <T>Hide</T> : <T>Configure</T>}
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="outline"
                          disabled={
                            isSaving ||
                            isSavingOllama ||
                            isPreparingRegistryAgent ||
                            !canManageProviders
                          }
                          onClick={() => void handleAddOllamaInstance()}
                        >
                          {isSavingOllama ? (
                            <T>Adding…</T>
                          ) : isOllamaConfigured ? (
                            <T>Add another</T>
                          ) : (
                            <T>Connect Ollama</T>
                          )}
                        </Button>
                      </div>
                    </div>

                    {recommendedOllamaModel && roundedRamGiB !== null ? (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" size="sm" title={recommendedOllamaModel.reason}>
                          {gt`${{ ram: roundedRamGiB }} GiB RAM · Recommended: ${{ model: recommendedOllamaModel.modelTag }} (${{ size: recommendedOllamaModel.approxSizeLabel }})`}
                        </Badge>
                        {isRecommendedModelDetected ? (
                          <span className="text-2xs font-medium text-success-foreground">
                            <T>Installed</T>
                          </span>
                        ) : (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={
                              isSaving ||
                              isSavingOllama ||
                              isPreparingRegistryAgent ||
                              ollamaPullState.status === "pulling" ||
                              !canPullOllamaModel
                            }
                            onClick={() => void handlePullRecommendedOllamaModel()}
                          >
                            {ollamaPullState.status === "pulling" ? <T>Pulling…</T> : <T>Pull</T>}
                          </Button>
                        )}
                      </div>
                    ) : null}

                    {ollamaPullState.status === "success" ? (
                      <p className="mt-1.5 text-2xs text-success-foreground">
                        <T>
                          Pulled{" "}
                          <code className="font-mono">
                            <Var>{ollamaPullState.modelTag}</Var>
                          </code>{" "}
                          and refreshed models.
                        </T>
                      </p>
                    ) : ollamaPullState.status === "error" ? (
                      <p className="mt-1.5 text-2xs text-destructive">
                        <T>
                          Pull failed for{" "}
                          <code className="font-mono">
                            <Var>{ollamaPullState.modelTag}</Var>
                          </code>
                          : <Var>{ollamaPullState.message}</Var>
                        </T>
                      </p>
                    ) : null}

                    {ollamaExpanded ? (
                      <div className="mt-3 space-y-2.5 border-t border-border/60 pt-3">
                        {ollamaProbeStatus === "detected" ? (
                          <p className="text-xs text-muted-foreground">
                            {ollamaDetectedModels.length > 0 ? (
                              <T>
                                Detected <Var>{ollamaDetectedModels.length}</Var> local model(s) at{" "}
                                <code className="font-mono">
                                  <Var>{normalizeOllamaBaseUrl(ollamaBaseUrl)}</Var>
                                </code>
                                .
                              </T>
                            ) : (
                              <T>
                                Ollama is running, but no models are pulled yet. Run{" "}
                                <code className="font-mono">ollama pull</code> or enter a model name
                                below.
                              </T>
                            )}
                          </p>
                        ) : ollamaProbeStatus === "offline" ? (
                          <p className="text-xs text-muted-foreground">
                            <T>
                              Ollama not reachable at{" "}
                              <code className="font-mono">
                                <Var>{normalizeOllamaBaseUrl(ollamaBaseUrl)}</Var>
                              </code>
                              . Start <code className="font-mono">ollama serve</code> or connect
                              anyway.
                            </T>
                          </p>
                        ) : null}

                        <div className="grid gap-2.5 sm:grid-cols-2">
                          <div className="space-y-1">
                            <Label htmlFor="add-ollama-base-url">
                              <T>Base URL</T>
                            </Label>
                            <Input
                              id="add-ollama-base-url"
                              size="sm"
                              value={ollamaBaseUrl}
                              placeholder={DEFAULT_OLLAMA_BASE_URL}
                              autoCapitalize="none"
                              spellCheck={false}
                              onChange={(event) => {
                                setOllamaBaseUrl(event.target.value);
                                setOllamaProbeStatus("idle");
                              }}
                            />
                          </div>

                          <div className="space-y-1">
                            <Label htmlFor="add-ollama-default-model">
                              <T>Default model</T>
                            </Label>
                            {ollamaDetectedModels.length > 0 ? (
                              <Select
                                value={ollamaDefaultModel}
                                onValueChange={(value) => {
                                  if (value) setOllamaDefaultModel(value);
                                }}
                              >
                                <SelectTrigger
                                  id="add-ollama-default-model"
                                  size="sm"
                                  aria-label={gt`Default Ollama model`}
                                >
                                  <SelectValue placeholder={gt`Select a model`}>
                                    {ollamaDefaultModel || gt`Select a model`}
                                  </SelectValue>
                                </SelectTrigger>
                                <SelectPopup>
                                  {ollamaDetectedModels.map((modelName) => (
                                    <SelectItem key={modelName} value={modelName}>
                                      {modelName}
                                    </SelectItem>
                                  ))}
                                </SelectPopup>
                              </Select>
                            ) : (
                              <Input
                                id="add-ollama-default-model"
                                size="sm"
                                value={ollamaDefaultModel}
                                placeholder={gt`e.g. qwen2.5-coder`}
                                autoCapitalize="none"
                                spellCheck={false}
                                onChange={(event) => setOllamaDefaultModel(event.target.value)}
                              />
                            )}
                          </div>
                        </div>

                        <div className="space-y-1">
                          <Label htmlFor="add-ollama-api-key">
                            <T>API key (optional)</T>
                          </Label>
                          <Input
                            id="add-ollama-api-key"
                            type="password"
                            size="sm"
                            value={ollamaApiKey}
                            placeholder={gt`Optional bearer token for remote Ollama`}
                            autoComplete="off"
                            spellCheck={false}
                            onChange={(event) => setOllamaApiKey(event.target.value)}
                          />
                        </div>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {wizardStep === 0 && (moreDriverOptions.length > 0 || acpRegistryAllowed) ? (
                <Collapsible open={showMoreProviders} onOpenChange={setShowMoreProviders}>
                  <div className="flex pt-2">
                    <CollapsibleTrigger render={<Button variant="ghost-muted" size="xs" />}>
                      {showMoreProviders ? gt`Show less` : gt`Show more`}
                      <ChevronDownIcon
                        aria-hidden
                        className={cn("transition-transform", showMoreProviders && "rotate-180")}
                      />
                    </CollapsibleTrigger>
                  </div>
                  {/* WizardPanel already animates its height, so the fold opens without its own. */}
                  <CollapsiblePanel animate={false}>
                    <div className="space-y-4 pt-4">
                      <ProviderOptionGrid
                        options={moreDriverOptions}
                        value={driver}
                        disabled={isPreparingRegistryAgent}
                        onValueChange={selectDriver}
                        aria-label={gt`More providers`}
                      />
                      {!acpRegistryAllowed ? null : (
                        <div className="flex items-center gap-3 text-xs text-muted-foreground">
                          <div aria-hidden className="flex-1 border-t border-border/70" />
                          <span>
                            <T>Or choose from ACP Registry</T>
                          </span>
                          <div aria-hidden className="flex-1 border-t border-border/70" />
                        </div>
                      )}
                      {!acpRegistryAllowed ? null : isAcpRegistry && isManualAcpConfiguration ? (
                        <div className="grid gap-4">
                          <div className="flex items-start justify-between gap-3">
                            <div>
                              <h3 className="text-sm font-medium text-foreground">
                                {isLocalAcp ? gt`Local ACP command` : gt`Enter manually`}
                              </h3>
                              <p className="mt-0.5 text-xs text-muted-foreground">
                                {isLocalAcp
                                  ? gt`Run an installed ACP executable on ${{ environment: environmentLabel }}.`
                                  : gt`Enter an official registry ID and any local executable or auth override.`}
                              </p>
                            </div>
                            <Button
                              onClick={() => {
                                setIsManualAcpConfiguration(false);
                                setHasAttemptedSubmit(false);
                              }}
                              size="xs"
                              variant="ghost"
                            >
                              <T>Search registry</T>
                            </Button>
                          </div>
                          <SettingsGroup variant="plain">
                            <ProviderSettingsForm
                              definition={driverOption}
                              value={configDraft}
                              idPrefix="add-provider-acpRegistry-manual"
                              variant="settings"
                              onChange={setConfigDraft}
                              environmentId={environmentId}
                            />
                            {isLocalAcp ? (
                              <ProviderEnvironmentSection
                                environment={localEnvironment}
                                onChange={setLocalEnvironment}
                                secretSources={secretSources}
                                environmentId={environmentId}
                              />
                            ) : null}
                          </SettingsGroup>
                          {isAcpRegistry && hasAttemptedSubmit && acpSelectionError ? (
                            <p className="text-2xs text-destructive">{acpSelectionError}</p>
                          ) : null}
                        </div>
                      ) : (
                        <>
                          <AcpRegistrySearchStep
                            environmentId={environmentId}
                            registry={registry}
                            providerInstances={settings.providerInstances}
                            onPrepared={handleAcpPrepared}
                            onManualConfiguration={handleManualAcpConfiguration}
                            onLocalConfiguration={handleLocalAcpConfiguration}
                          />
                          {isAcpRegistry && hasAttemptedSubmit && acpSelectionError ? (
                            <p className="mt-2 text-2xs text-destructive">{acpSelectionError}</p>
                          ) : null}
                        </>
                      )}
                    </div>
                  </CollapsiblePanel>
                </Collapsible>
              ) : null}

              {isAcpRegistry && wizardStep === 1 && selectedAcp ? (
                <div className="mb-4 flex items-start justify-between gap-3 border-b border-border/70 pb-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-foreground">
                      {selectedAcp.name}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      v{selectedAcp.version} · {selectedAcp.distribution}
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-2 text-2xs">
                    {selectedAcp.website ? (
                      <a
                        aria-label={gt`Open documentation for ${{ name: selectedAcp.name }} (${{ id: selectedAcp.id }})`}
                        className="text-muted-foreground hover:text-foreground"
                        href={selectedAcp.website}
                        rel="noreferrer"
                        target="_blank"
                      >
                        <T>Docs</T>
                      </a>
                    ) : null}
                    {selectedAcp.repository ? (
                      <a
                        aria-label={gt`Open source for ${{ name: selectedAcp.name }} (${{ id: selectedAcp.id }})`}
                        className="text-muted-foreground hover:text-foreground"
                        href={selectedAcp.repository}
                        rel="noreferrer"
                        target="_blank"
                      >
                        {gt({ context: "link to source code" })`Source`}
                      </a>
                    ) : null}
                  </div>
                </div>
              ) : null}

              <SettingsGroup
                variant="plain"
                className={cn(wizardStep !== identityStep && "hidden")}
              >
                <SettingsRow
                  title={
                    <label htmlFor="add-provider-label">
                      {gt({ context: "noun, display name" })`Label`}
                    </label>
                  }
                  description={
                    <span id="add-provider-label-description">
                      <T>Shown in the provider list.</T>
                    </span>
                  }
                  control={
                    <Input
                      id="add-provider-label"
                      aria-describedby="add-provider-label-description"
                      size="sm"
                      className="w-full @min-[32rem]/settings-row:w-56"
                      placeholder={gt`e.g. Work`}
                      value={label}
                      onChange={(event) => setIdentityDraft({ label: event.target.value })}
                      onKeyDown={handleIdentityKeyDown}
                    />
                  }
                />
                <SettingsRow
                  title={
                    <label htmlFor="add-provider-instance-id">
                      <T>Instance ID</T>
                    </label>
                  }
                  description={
                    <span id="add-provider-instance-id-description">
                      <T>Letters, digits, '-', or '_'.</T>
                    </span>
                  }
                  status={
                    showInstanceIdError ? (
                      <span
                        id="add-provider-instance-id-error"
                        role="alert"
                        className="text-destructive"
                      >
                        {instanceIdError}
                      </span>
                    ) : undefined
                  }
                  control={
                    <Input
                      id="add-provider-instance-id"
                      aria-describedby={
                        showInstanceIdError
                          ? "add-provider-instance-id-description add-provider-instance-id-error"
                          : "add-provider-instance-id-description"
                      }
                      size="sm"
                      className="w-full @min-[32rem]/settings-row:w-56"
                      placeholder={`${driver}_work`}
                      value={instanceId}
                      onChange={(event) => {
                        setIdentityDraft({ instanceIdOverride: event.target.value });
                      }}
                      onKeyDown={handleIdentityKeyDown}
                      aria-invalid={showInstanceIdError}
                    />
                  }
                />
                <SettingsRow
                  title={gt`Accent color`}
                  description={gt`Optional marker shown in the picker.`}
                  control={
                    <ProviderAccentColorPicker
                      displayName={label || driverOption.label}
                      value={accentColor || undefined}
                      onCommit={(value) => setIdentityDraft({ accentColor: value })}
                      layout="inline"
                    />
                  }
                />
              </SettingsGroup>

              {!isAcpRegistry && driverSettingsFields.length > 0 ? (
                <SettingsGroup variant="plain" className={cn(wizardStep !== 2 && "hidden")}>
                  <ProviderSettingsForm
                    definition={driverOption}
                    value={configDraft}
                    idPrefix={`add-provider-${driver}`}
                    variant="settings"
                    onChange={setConfigDraft}
                    managed={
                      driverLocks && { keys: driverLocks.configKeys, reason: driverLocks.reason }
                    }
                    environmentId={environmentId}
                  />
                </SettingsGroup>
              ) : !isAcpRegistry && wizardStep === 2 ? (
                <div className="grid gap-2">
                  <p className="text-sm text-muted-foreground">
                    <T>This driver has no required configuration. You can add the instance now.</T>
                  </p>
                </div>
              ) : null}
            </WizardPanel>

            <WizardFooter>
              <Button
                variant={wizardStep === 0 ? "ghost-muted" : "outline"}
                size="sm"
                disabled={isSaving || isPreparingRegistryAgent}
                onClick={() => {
                  if (wizardStep === 0) {
                    onOpenChange(false);
                    return;
                  }
                  setWizardStep((step) => Math.max(0, step - 1));
                }}
              >
                {wizardStep === 0 ? gt`Cancel` : gt`Back`}
              </Button>
              {wizardStep === 0 && driver === "codex" ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => navigateToStep(1)}>
                    <T>Configure manually</T>
                  </Button>
                  {driverLocks?.configKeys.has("setupMode") ? null : (
                    <ChatGptConnectionButton
                      size="sm"
                      onClick={() => setAddingChatGptAccount(true)}
                    />
                  )}
                </>
              ) : wizardStep < (isAcpRegistry ? 1 : 2) ? (
                <Button
                  size="sm"
                  disabled={isPreparingRegistryAgent}
                  onClick={() => navigateToStep(wizardStep + 1)}
                >
                  <T>Next</T>
                </Button>
              ) : (
                <Button
                  size="sm"
                  disabled={isSaving || !canManageProviders}
                  onClick={() => void handleSave()}
                >
                  {isSaving
                    ? gt`Adding...`
                    : isAcpRegistry && !isLocalAcp
                      ? gt`Continue to sign-in`
                      : gt`Add instance`}
                </Button>
              )}
            </WizardFooter>
          </>
        )}
      </WizardPopup>
    </Dialog>
  );
}
