import {
  AgentRoleConfigs,
  ApprovalGatewayConfig,
  CostBudgetConfig,
  MAX_AGENT_ROLES,
  MAX_PROJECT_MEMORY_INSTRUCTION_FILES,
  MAX_VERIFICATION_GATE_COMMANDS,
  MessagingGatewaysConfig,
  PlanBuildModelPairConfig,
  ProjectMemorySelfImproveMode,
  TrimmedNonEmptyString,
  TrimmedString,
  VerificationGatesConfig,
  type AgentRoleConfig,
  type ServerSettings,
  type ServerSettingsPatch,
  type VerificationGateCommand,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { normalizeAgentRoleId } from "./agentRoles.ts";

export const ORBIS_HARNESS_PACK_VERSION = 1 as const;

const MAX_HARNESS_PACK_NAME_LENGTH = 120;
const MAX_HARNESS_PACK_DESCRIPTION_LENGTH = 500;
const MAX_HARNESS_PACK_TIMESTAMP_LENGTH = 64;
const MAX_HARNESS_PACK_INSTRUCTION_FILE_LENGTH = 260;
const MAX_HARNESS_PACK_JSON_BYTES = 512_000;

export const HarnessPackProjectMemoryOptions = Schema.Struct({
  selfImproveMode: Schema.optional(ProjectMemorySelfImproveMode),
  autoRetrieveContext: Schema.optional(Schema.Boolean),
  maxRetrievedChars: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 500, maximum: 8000 })),
  ),
  minTurnsBeforeConsolidate: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 })),
  ),
  redactSecrets: Schema.optional(Schema.Boolean),
});
export type HarnessPackProjectMemoryOptions = typeof HarnessPackProjectMemoryOptions.Type;

export const HarnessPack = Schema.Struct({
  version: Schema.Literal(ORBIS_HARNESS_PACK_VERSION),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_HARNESS_PACK_NAME_LENGTH)),
  description: TrimmedString.check(Schema.isMaxLength(MAX_HARNESS_PACK_DESCRIPTION_LENGTH)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  exportedAt: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_HARNESS_PACK_TIMESTAMP_LENGTH)),
  agentRoles: AgentRoleConfigs,
  verificationGates: VerificationGatesConfig,
  planBuildModelPair: PlanBuildModelPairConfig,
  projectMemoryInstructionFiles: Schema.Array(
    TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_HARNESS_PACK_INSTRUCTION_FILE_LENGTH)),
  ).check(Schema.isMaxLength(MAX_PROJECT_MEMORY_INSTRUCTION_FILES)),
  projectMemoryOptions: Schema.optional(HarnessPackProjectMemoryOptions),
  costBudget: Schema.optional(CostBudgetConfig),
  approvalGateway: Schema.optional(ApprovalGatewayConfig),
  messagingGateways: Schema.optional(MessagingGatewaysConfig),
});
export type HarnessPack = typeof HarnessPack.Type;

export type HarnessPackSettingsSlice = Pick<
  ServerSettings,
  "agentRoles" | "verificationGates" | "planBuildModelPair" | "projectMemory"
> & {
  readonly costBudget?: CostBudgetConfig | undefined;
  readonly approvalGateway?: ApprovalGatewayConfig | undefined;
  readonly messagingGateways?: MessagingGatewaysConfig | undefined;
};

const decodeHarnessPackJson = Schema.decodeUnknownExit(Schema.fromJsonString(HarnessPack));

function cloneModelSelection(
  selection: PlanBuildModelPairConfig["planModel"],
): PlanBuildModelPairConfig["planModel"] {
  if (selection === null) return null;
  return {
    instanceId: selection.instanceId,
    model: selection.model,
    ...(selection.options !== undefined ? { options: { ...selection.options } } : {}),
  };
}

function cloneAgentRole(role: AgentRoleConfig): AgentRoleConfig {
  return {
    id: role.id,
    name: role.name,
    description: role.description,
    modelSelection: cloneModelSelection(role.modelSelection),
    interactionMode: role.interactionMode,
    isolation: role.isolation,
    instructions: role.instructions,
    color: role.color,
    enabled: role.enabled,
  };
}

function cloneVerificationGate(gate: VerificationGateCommand): VerificationGateCommand {
  return {
    id: gate.id,
    label: gate.label,
    command: gate.command,
    enabled: gate.enabled,
    ...(gate.kind !== undefined ? { kind: gate.kind } : {}),
    ...(gate.expectedStatus !== undefined ? { expectedStatus: gate.expectedStatus } : {}),
    ...(gate.forbidText !== undefined ? { forbidText: gate.forbidText } : {}),
    ...(gate.baselinePath !== undefined ? { baselinePath: gate.baselinePath } : {}),
    ...(gate.maxDiffPercent !== undefined ? { maxDiffPercent: gate.maxDiffPercent } : {}),
    ...(gate.updateBaseline !== undefined ? { updateBaseline: gate.updateBaseline } : {}),
    ...(gate.captureUrl !== undefined ? { captureUrl: gate.captureUrl } : {}),
    ...(gate.viewportWidth !== undefined ? { viewportWidth: gate.viewportWidth } : {}),
    ...(gate.viewportHeight !== undefined ? { viewportHeight: gate.viewportHeight } : {}),
  };
}

function cloneCostBudget(config: CostBudgetConfig): CostBudgetConfig {
  return {
    enabled: config.enabled,
    monthlySoftLimitUsd: config.monthlySoftLimitUsd,
    monthlyHardLimitUsd: config.monthlyHardLimitUsd,
    warningThresholdPercent: config.warningThresholdPercent,
    enforceHardLimit: config.enforceHardLimit,
  };
}

function cloneApprovalGatewayForExport(config: ApprovalGatewayConfig): ApprovalGatewayConfig {
  return {
    enabled: config.enabled,
    webhookUrl: "",
    webhookFormat: config.webhookFormat,
    minRiskLevel: config.minRiskLevel,
    requireConfirmForHighRisk: config.requireConfirmForHighRisk,
  };
}

function extractProjectMemoryOptionsForExport(
  projectMemory: ServerSettings["projectMemory"],
): HarnessPackProjectMemoryOptions | undefined {
  const options: {
    selfImproveMode?: HarnessPackProjectMemoryOptions["selfImproveMode"];
    autoRetrieveContext?: boolean;
    maxRetrievedChars?: number;
    minTurnsBeforeConsolidate?: number;
    redactSecrets?: boolean;
  } = {};
  if (projectMemory.selfImproveMode !== undefined) {
    options.selfImproveMode = projectMemory.selfImproveMode;
  }
  if (projectMemory.autoRetrieveContext !== undefined) {
    options.autoRetrieveContext = projectMemory.autoRetrieveContext;
  }
  if (projectMemory.maxRetrievedChars !== undefined) {
    options.maxRetrievedChars = projectMemory.maxRetrievedChars;
  }
  if (projectMemory.minTurnsBeforeConsolidate !== undefined) {
    options.minTurnsBeforeConsolidate = projectMemory.minTurnsBeforeConsolidate;
  }
  if (projectMemory.redactSecrets !== undefined) {
    options.redactSecrets = projectMemory.redactSecrets;
  }
  return Object.keys(options).length > 0 ? options : undefined;
}

function cloneMessagingGatewaysForExport(config: MessagingGatewaysConfig): MessagingGatewaysConfig {
  // Never export bot/app tokens, local project IDs, or personal allowlist identifiers.
  return {
    enabled: config.enabled,
    defaultProjectId: null,
    requireApprovalForRemoteTools: config.requireApprovalForRemoteTools,
    telegram: {
      enabled: config.telegram.enabled,
      botToken: "",
      allowedChatIds: [],
    },
    discord: {
      enabled: config.discord.enabled,
      botToken: "",
      allowedChannelIds: [],
      allowedUserIds: [],
    },
    slack: {
      enabled: config.slack.enabled,
      botToken: "",
      appToken: "",
      allowedChannelIds: [],
      allowedUserIds: [],
    },
    whatsapp: {
      enabled: config.whatsapp.enabled,
      selfChatOnly: config.whatsapp.selfChatOnly,
      allowedPhoneNumbers: [],
    },
  };
}

function cloneVerificationGates(config: VerificationGatesConfig): VerificationGatesConfig {
  return {
    enabled: config.enabled,
    autoRunAfterBuild: config.autoRunAfterBuild,
    maxAutoFixRetries: config.maxAutoFixRetries,
    commands: config.commands.slice(0, MAX_VERIFICATION_GATE_COMMANDS).map(cloneVerificationGate),
  };
}

function clonePlanBuildModelPair(config: PlanBuildModelPairConfig): PlanBuildModelPairConfig {
  return {
    enabled: config.enabled,
    planModel: cloneModelSelection(config.planModel),
    buildModel: cloneModelSelection(config.buildModel),
  };
}

function normalizeInstructionFiles(files: ReadonlyArray<string>): string[] {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of files) {
    const trimmed = raw.trim().slice(0, MAX_HARNESS_PACK_INSTRUCTION_FILE_LENGTH);
    if (trimmed.length === 0) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    normalized.push(trimmed);
    if (normalized.length >= MAX_PROJECT_MEMORY_INSTRUCTION_FILES) break;
  }
  return normalized;
}

function normalizeRoleKey(id: string): string {
  return normalizeAgentRoleId(id) || id.trim().toLowerCase();
}

function normalizeGateId(id: string): string {
  return id.trim().toLowerCase();
}

function normalizeGateCommand(command: string): string {
  return command.trim().replace(/\s+/g, " ").toLowerCase();
}

export function exportHarnessPack(input: {
  readonly name: string;
  readonly description?: string;
  readonly settings: HarnessPackSettingsSlice;
  readonly nowIso?: string;
}): HarnessPack {
  const cleanName =
    input.name.trim().slice(0, MAX_HARNESS_PACK_NAME_LENGTH) || "Orbis Harness Pack";
  const cleanDescription = (input.description ?? "")
    .trim()
    .slice(0, MAX_HARNESS_PACK_DESCRIPTION_LENGTH);
  const exportedAt = (input.nowIso ?? DateTime.formatIso(DateTime.nowUnsafe()))
    .trim()
    .slice(0, MAX_HARNESS_PACK_TIMESTAMP_LENGTH);

  const projectMemoryOptions = extractProjectMemoryOptionsForExport(input.settings.projectMemory);

  // Only instructionFiles and non-secret self-improving flags are exported from projectMemory; local vault paths stay on the host.
  return {
    version: ORBIS_HARNESS_PACK_VERSION,
    name: cleanName,
    description: cleanDescription,
    exportedAt: exportedAt.length > 0 ? exportedAt : DateTime.formatIso(DateTime.nowUnsafe()),
    agentRoles: input.settings.agentRoles.slice(0, MAX_AGENT_ROLES).map(cloneAgentRole),
    verificationGates: cloneVerificationGates(input.settings.verificationGates),
    planBuildModelPair: clonePlanBuildModelPair(input.settings.planBuildModelPair),
    projectMemoryInstructionFiles: normalizeInstructionFiles(
      input.settings.projectMemory.instructionFiles,
    ),
    ...(projectMemoryOptions !== undefined ? { projectMemoryOptions } : {}),
    ...(input.settings.costBudget !== undefined
      ? { costBudget: cloneCostBudget(input.settings.costBudget) }
      : {}),
    ...(input.settings.approvalGateway !== undefined
      ? { approvalGateway: cloneApprovalGatewayForExport(input.settings.approvalGateway) }
      : {}),
    ...(input.settings.messagingGateways !== undefined
      ? { messagingGateways: cloneMessagingGatewaysForExport(input.settings.messagingGateways) }
      : {}),
  };
}

export function parseHarnessPackJson(
  rawJson: string,
):
  | { readonly ok: true; readonly pack: HarnessPack }
  | { readonly ok: false; readonly error: string } {
  const trimmed = rawJson.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Harness pack JSON is empty." };
  }
  if (trimmed.length > MAX_HARNESS_PACK_JSON_BYTES) {
    return { ok: false, error: "Harness pack JSON exceeds the maximum allowed size." };
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(trimmed);
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Invalid JSON syntax.";
    return { ok: false, error: `Invalid JSON: ${detail}` };
  }

  if (
    typeof parsedRaw === "object" &&
    parsedRaw !== null &&
    !Array.isArray(parsedRaw) &&
    "version" in parsedRaw &&
    parsedRaw.version !== ORBIS_HARNESS_PACK_VERSION
  ) {
    return {
      ok: false,
      error: `Unsupported harness pack version (expected ${ORBIS_HARNESS_PACK_VERSION}).`,
    };
  }

  const decoded = decodeHarnessPackJson(trimmed);
  if (Exit.isSuccess(decoded)) {
    const pack: HarnessPack = {
      ...decoded.value,
      ...(decoded.value.approvalGateway !== undefined
        ? { approvalGateway: cloneApprovalGatewayForExport(decoded.value.approvalGateway) }
        : {}),
      ...(decoded.value.messagingGateways !== undefined
        ? { messagingGateways: cloneMessagingGatewaysForExport(decoded.value.messagingGateways) }
        : {}),
    };
    return { ok: true, pack };
  }

  const failure = Cause.squash(decoded.cause);
  if (Schema.isSchemaError(failure)) {
    const summary = failure.message.replace(/\s*\n\s*/g, " ").slice(0, 240);
    return { ok: false, error: `Invalid harness pack: ${summary}` };
  }
  return { ok: false, error: "Invalid harness pack format." };
}

function mergeAgentRoles(
  current: ReadonlyArray<AgentRoleConfig>,
  incoming: ReadonlyArray<AgentRoleConfig>,
): ReadonlyArray<AgentRoleConfig> {
  const merged = current.slice(0, MAX_AGENT_ROLES).map(cloneAgentRole);
  const seenIds = new Set(merged.map((role) => normalizeRoleKey(role.id)));

  for (const role of incoming) {
    if (merged.length >= MAX_AGENT_ROLES) break;
    const key = normalizeRoleKey(role.id);
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    merged.push(cloneAgentRole(role));
  }
  return merged;
}

function mergeVerificationGates(
  current: VerificationGatesConfig,
  incoming: VerificationGatesConfig,
): VerificationGatesConfig {
  const mergedCommands = current.commands
    .slice(0, MAX_VERIFICATION_GATE_COMMANDS)
    .map(cloneVerificationGate);
  const seenIds = new Set(mergedCommands.map((gate) => normalizeGateId(gate.id)));
  const seenCommands = new Set(mergedCommands.map((gate) => normalizeGateCommand(gate.command)));

  for (const gate of incoming.commands) {
    if (mergedCommands.length >= MAX_VERIFICATION_GATE_COMMANDS) break;
    const gateId = normalizeGateId(gate.id);
    const gateCommand = normalizeGateCommand(gate.command);
    if (seenIds.has(gateId) || seenCommands.has(gateCommand)) continue;
    seenIds.add(gateId);
    seenCommands.add(gateCommand);
    mergedCommands.push(cloneVerificationGate(gate));
  }

  return {
    enabled: current.enabled || incoming.enabled,
    autoRunAfterBuild: current.autoRunAfterBuild || incoming.autoRunAfterBuild,
    maxAutoFixRetries: current.enabled ? current.maxAutoFixRetries : incoming.maxAutoFixRetries,
    commands: mergedCommands,
  };
}

function mergePlanBuildModelPair(
  current: PlanBuildModelPairConfig,
  incoming: PlanBuildModelPairConfig,
): PlanBuildModelPairConfig {
  if (incoming.enabled) {
    return {
      enabled: true,
      planModel: cloneModelSelection(incoming.planModel ?? current.planModel),
      buildModel: cloneModelSelection(incoming.buildModel ?? current.buildModel),
    };
  }
  if (!current.enabled) {
    return {
      enabled: false,
      planModel: cloneModelSelection(incoming.planModel ?? current.planModel),
      buildModel: cloneModelSelection(incoming.buildModel ?? current.buildModel),
    };
  }
  return clonePlanBuildModelPair(current);
}

function mergeCostBudget(
  current: CostBudgetConfig | undefined,
  incoming: CostBudgetConfig,
): CostBudgetConfig {
  if (current === undefined) {
    return cloneCostBudget(incoming);
  }
  if (incoming.enabled) {
    return {
      enabled: true,
      monthlySoftLimitUsd: incoming.monthlySoftLimitUsd ?? current.monthlySoftLimitUsd,
      monthlyHardLimitUsd: incoming.monthlyHardLimitUsd ?? current.monthlyHardLimitUsd,
      warningThresholdPercent: incoming.warningThresholdPercent,
      enforceHardLimit: incoming.enforceHardLimit || current.enforceHardLimit,
    };
  }
  if (!current.enabled) {
    return {
      enabled: false,
      monthlySoftLimitUsd: incoming.monthlySoftLimitUsd ?? current.monthlySoftLimitUsd,
      monthlyHardLimitUsd: incoming.monthlyHardLimitUsd ?? current.monthlyHardLimitUsd,
      warningThresholdPercent: incoming.warningThresholdPercent,
      enforceHardLimit: incoming.enforceHardLimit,
    };
  }
  return cloneCostBudget(current);
}

function mergeApprovalGateway(
  current: ApprovalGatewayConfig | undefined,
  incoming: ApprovalGatewayConfig,
): ApprovalGatewayConfig {
  if (current === undefined) {
    return cloneApprovalGatewayForExport(incoming);
  }
  if (incoming.enabled || !current.enabled) {
    return {
      enabled: incoming.enabled,
      webhookUrl: current.webhookUrl,
      webhookFormat: incoming.webhookFormat,
      minRiskLevel: incoming.minRiskLevel,
      requireConfirmForHighRisk: incoming.requireConfirmForHighRisk,
    };
  }
  return {
    enabled: current.enabled,
    webhookUrl: current.webhookUrl,
    webhookFormat: current.webhookFormat,
    minRiskLevel: current.minRiskLevel,
    requireConfirmForHighRisk: current.requireConfirmForHighRisk,
  };
}

function replaceApprovalGatewayPreservingWebhook(
  current: ApprovalGatewayConfig | undefined,
  incoming: ApprovalGatewayConfig,
): ApprovalGatewayConfig {
  return {
    enabled: incoming.enabled,
    webhookUrl: current?.webhookUrl ?? "",
    webhookFormat: incoming.webhookFormat,
    minRiskLevel: incoming.minRiskLevel,
    requireConfirmForHighRisk: incoming.requireConfirmForHighRisk,
  };
}

function mergeMessagingGatewaysPreservingSecrets(
  current: MessagingGatewaysConfig | undefined,
  incoming: MessagingGatewaysConfig,
  mode: "merge" | "replace",
): MessagingGatewaysConfig {
  if (current === undefined) {
    return cloneMessagingGatewaysForExport(incoming);
  }
  const adopt = mode === "replace" || !current.enabled;
  return {
    enabled: mode === "replace" ? incoming.enabled : current.enabled || incoming.enabled,
    defaultProjectId: current.defaultProjectId,
    requireApprovalForRemoteTools: adopt
      ? incoming.requireApprovalForRemoteTools
      : current.requireApprovalForRemoteTools,
    telegram: {
      enabled: adopt
        ? incoming.telegram.enabled
        : current.telegram.enabled || incoming.telegram.enabled,
      botToken: current.telegram.botToken,
      allowedChatIds: [...current.telegram.allowedChatIds],
    },
    discord: {
      enabled: adopt
        ? incoming.discord.enabled
        : current.discord.enabled || incoming.discord.enabled,
      botToken: current.discord.botToken,
      allowedChannelIds: [...current.discord.allowedChannelIds],
      allowedUserIds: [...current.discord.allowedUserIds],
    },
    slack: {
      enabled: adopt ? incoming.slack.enabled : current.slack.enabled || incoming.slack.enabled,
      botToken: current.slack.botToken,
      appToken: current.slack.appToken,
      allowedChannelIds: [...current.slack.allowedChannelIds],
      allowedUserIds: [...current.slack.allowedUserIds],
    },
    whatsapp: {
      enabled: adopt
        ? incoming.whatsapp.enabled
        : current.whatsapp.enabled || incoming.whatsapp.enabled,
      selfChatOnly: adopt ? incoming.whatsapp.selfChatOnly : current.whatsapp.selfChatOnly,
      allowedPhoneNumbers: [...current.whatsapp.allowedPhoneNumbers],
    },
  };
}

function resolveProjectMemoryWithOptions(input: {
  readonly current: ServerSettings["projectMemory"];
  readonly instructionFiles: ReadonlyArray<string>;
  readonly options: HarnessPackProjectMemoryOptions | undefined;
}): ServerSettings["projectMemory"] {
  const { current, instructionFiles, options } = input;
  const base: ServerSettings["projectMemory"] = {
    enabled: current.enabled,
    autoInjectOnNewThread: current.autoInjectOnNewThread,
    obsidianVaultPath: current.obsidianVaultPath,
    instructionFiles: [...instructionFiles],
  };
  const nextSelfImproveMode = options?.selfImproveMode ?? current.selfImproveMode;
  const nextAutoRetrieve = options?.autoRetrieveContext ?? current.autoRetrieveContext;
  const nextMaxChars = options?.maxRetrievedChars ?? current.maxRetrievedChars;
  const nextMinTurns = options?.minTurnsBeforeConsolidate ?? current.minTurnsBeforeConsolidate;
  const nextRedactSecrets = options?.redactSecrets ?? current.redactSecrets;
  return {
    ...base,
    ...(nextSelfImproveMode !== undefined ? { selfImproveMode: nextSelfImproveMode } : {}),
    ...(nextAutoRetrieve !== undefined ? { autoRetrieveContext: nextAutoRetrieve } : {}),
    ...(nextMaxChars !== undefined ? { maxRetrievedChars: nextMaxChars } : {}),
    ...(nextMinTurns !== undefined ? { minTurnsBeforeConsolidate: nextMinTurns } : {}),
    ...(nextRedactSecrets !== undefined ? { redactSecrets: nextRedactSecrets } : {}),
  };
}

export function mergeHarnessPackIntoSettings(input: {
  readonly currentSettings: HarnessPackSettingsSlice;
  readonly pack: HarnessPack;
  readonly mode: "merge" | "replace";
}): ServerSettingsPatch {
  const { currentSettings, pack, mode } = input;

  if (mode === "replace") {
    return {
      agentRoles: pack.agentRoles.slice(0, MAX_AGENT_ROLES).map(cloneAgentRole),
      verificationGates: cloneVerificationGates(pack.verificationGates),
      planBuildModelPair: clonePlanBuildModelPair(pack.planBuildModelPair),
      projectMemory: resolveProjectMemoryWithOptions({
        current: currentSettings.projectMemory,
        instructionFiles: normalizeInstructionFiles(pack.projectMemoryInstructionFiles),
        options: pack.projectMemoryOptions,
      }),
      ...(pack.costBudget !== undefined ? { costBudget: cloneCostBudget(pack.costBudget) } : {}),
      ...(pack.approvalGateway !== undefined
        ? {
            approvalGateway: replaceApprovalGatewayPreservingWebhook(
              currentSettings.approvalGateway,
              pack.approvalGateway,
            ),
          }
        : {}),
      ...(pack.messagingGateways !== undefined
        ? {
            messagingGateways: mergeMessagingGatewaysPreservingSecrets(
              currentSettings.messagingGateways,
              pack.messagingGateways,
              "replace",
            ),
          }
        : {}),
    };
  }

  return {
    agentRoles: mergeAgentRoles(currentSettings.agentRoles, pack.agentRoles),
    verificationGates: mergeVerificationGates(
      currentSettings.verificationGates,
      pack.verificationGates,
    ),
    planBuildModelPair: mergePlanBuildModelPair(
      currentSettings.planBuildModelPair,
      pack.planBuildModelPair,
    ),
    projectMemory: resolveProjectMemoryWithOptions({
      current: currentSettings.projectMemory,
      instructionFiles: normalizeInstructionFiles([
        ...currentSettings.projectMemory.instructionFiles,
        ...pack.projectMemoryInstructionFiles,
      ]),
      options: pack.projectMemoryOptions,
    }),
    ...(pack.costBudget !== undefined
      ? { costBudget: mergeCostBudget(currentSettings.costBudget, pack.costBudget) }
      : {}),
    ...(pack.approvalGateway !== undefined
      ? {
          approvalGateway: mergeApprovalGateway(
            currentSettings.approvalGateway,
            pack.approvalGateway,
          ),
        }
      : {}),
    ...(pack.messagingGateways !== undefined
      ? {
          messagingGateways: mergeMessagingGatewaysPreservingSecrets(
            currentSettings.messagingGateways,
            pack.messagingGateways,
            "merge",
          ),
        }
      : {}),
  };
}
