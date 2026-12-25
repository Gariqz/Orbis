import {
  AgentRoleConfigs,
  ApprovalGatewayConfig,
  AutomationPowerPolicy,
  AutomationPreCheckConfig,
  CostBudgetConfig,
  DEFAULT_AGENT_ROLES,
  DEFAULT_WHATSAPP_AUTO_REPLY,
  EventHookKind,
  MAX_AGENT_ROLES,
  MAX_PROJECT_MEMORY_INSTRUCTION_FILES,
  MAX_VERIFICATION_GATE_COMMANDS,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  MessagingGatewaysConfig,
  PlanBuildModelPairConfig,
  ProjectMemorySelfImproveMode,
  ScheduledTaskCronSchedule,
  ScheduledTaskDigestSchedule,
  ScheduledTaskUrlWatchSchedule,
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
import { isBlockedPrivateOrMetadataUrl } from "./autonomyPolicy.ts";
import { redactMemorySecrets } from "./selfImprovingMemory.ts";

export const ORBIS_HARNESS_PACK_VERSION = 1 as const;

const MAX_HARNESS_PACK_NAME_LENGTH = 120;
const MAX_HARNESS_PACK_DESCRIPTION_LENGTH = 500;
const MAX_HARNESS_PACK_TIMESTAMP_LENGTH = 64;
const MAX_HARNESS_PACK_INSTRUCTION_FILE_LENGTH = 260;
const MAX_HARNESS_PACK_JSON_BYTES = 512_000;
const MAX_AUTOMATION_RECIPE_ID_LENGTH = 120;
const MAX_AUTOMATION_RECIPE_PROMPT_LENGTH = 16_000;
const MAX_HARNESS_PACK_AUTOMATION_RECIPES = 32;

export const AutomationRecipeCategory = Schema.Literals([
  "digest",
  "ci",
  "backlog",
  "security",
  "memory",
  "monitor",
]);
export type AutomationRecipeCategory = typeof AutomationRecipeCategory.Type;

export const AutomationRecipeKind = Schema.Literals(["scheduled_task", "event_hook"]);
export type AutomationRecipeKind = typeof AutomationRecipeKind.Type;

const AutomationRecipeTimeOfDay = TrimmedNonEmptyString.check(
  Schema.isPattern(/^([01]?\d|2[0-3]):([0-5]\d)$/),
);

export const AutomationRecipeIntervalSchedule = Schema.Struct({
  type: Schema.Literal("interval"),
  everyMs: Schema.Int.check(Schema.isGreaterThanOrEqualTo(MIN_SCHEDULED_TASK_INTERVAL_MS)),
});
export type AutomationRecipeIntervalSchedule = typeof AutomationRecipeIntervalSchedule.Type;

export const AutomationRecipeFixedTimeSchedule = Schema.Struct({
  type: Schema.Literal("fixed_time"),
  timeOfDay: AutomationRecipeTimeOfDay,
  weekdays: Schema.optional(
    Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))),
  ),
  timeZone: Schema.optional(TrimmedNonEmptyString),
});
export type AutomationRecipeFixedTimeSchedule = typeof AutomationRecipeFixedTimeSchedule.Type;

export const AutomationRecipeSchedule = Schema.Union([
  AutomationRecipeIntervalSchedule,
  AutomationRecipeFixedTimeSchedule,
  ScheduledTaskCronSchedule,
  ScheduledTaskUrlWatchSchedule,
  ScheduledTaskDigestSchedule,
]);
export type AutomationRecipeSchedule = typeof AutomationRecipeSchedule.Type;

export const AutomationRecipeDeliveryTargetKind = Schema.Literals([
  "in_app",
  "channel",
  "approval_gateway",
  "obsidian_daily_log",
]);
export type AutomationRecipeDeliveryTargetKind = typeof AutomationRecipeDeliveryTargetKind.Type;

export const AutomationRecipeDeliveryPolicy = Schema.Struct({
  targetKinds: Schema.Array(AutomationRecipeDeliveryTargetKind),
  format: Schema.optional(Schema.Literals(["concise", "full"])),
  notifyOnlyOnAction: Schema.optional(Schema.Boolean),
  suppressIfUnchanged: Schema.optional(Schema.Boolean),
});
export type AutomationRecipeDeliveryPolicy = typeof AutomationRecipeDeliveryPolicy.Type;

export const AutomationRecipe = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_AUTOMATION_RECIPE_ID_LENGTH)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(MAX_HARNESS_PACK_NAME_LENGTH)),
  description: TrimmedString.check(Schema.isMaxLength(MAX_HARNESS_PACK_DESCRIPTION_LENGTH)),
  category: AutomationRecipeCategory,
  kind: AutomationRecipeKind,
  schedule: Schema.optional(AutomationRecipeSchedule),
  eventHookKind: Schema.optional(EventHookKind),
  promptTemplate: TrimmedNonEmptyString.check(
    Schema.isMaxLength(MAX_AUTOMATION_RECIPE_PROMPT_LENGTH),
  ),
  allProjects: Schema.optional(Schema.Boolean),
  useWorktree: Schema.optional(Schema.Boolean),
  verificationRequired: Schema.optional(Schema.Boolean),
  powerPolicy: Schema.optional(AutomationPowerPolicy),
  preCheck: Schema.optional(AutomationPreCheckConfig),
  deliveryPolicy: Schema.optional(AutomationRecipeDeliveryPolicy),
});
export type AutomationRecipe = typeof AutomationRecipe.Type;

export const BUILTIN_AUTOMATION_RECIPES: ReadonlyArray<AutomationRecipe> = [
  {
    id: "morning-brief-digest",
    name: "Morning Brief & PR Digest → WA/TG",
    description:
      "Daily 08:00 cross-project digest of open PRs, blocked tasks, and overnight automation activity.",
    category: "digest",
    kind: "scheduled_task",
    schedule: { type: "digest", expression: "0 8 * * *", includeProjects: "all" },
    promptTemplate:
      "Summarize open pull requests, CI statuses, failed or pending automation runs, and priority backlog items across all active projects. Keep the digest concise and actionable.",
    allProjects: true,
    deliveryPolicy: {
      targetKinds: ["channel"],
      format: "concise",
      notifyOnlyOnAction: true,
      suppressIfUnchanged: true,
    },
  },
  {
    id: "ci-failure-autofixer",
    name: "CI Failure Auto-Fixer",
    description:
      "Inspects failed PR checks in an isolated worktree, fixes root causes, and verifies gates before reporting.",
    category: "ci",
    kind: "event_hook",
    eventHookKind: "pr.ci_failed",
    promptTemplate:
      "Inspect the failing CI check logs for the pull request, reproduce the failure locally, apply a minimal root-cause fix in the worktree, and verify all checks pass.",
    useWorktree: true,
    verificationRequired: true,
    deliveryPolicy: {
      targetKinds: ["channel"],
      format: "concise",
      notifyOnlyOnAction: true,
    },
  },
  {
    id: "overnight-backlog-shipper",
    name: "Overnight Backlog Shipper",
    description:
      "Weeknight 23:00 worker that picks up queued backlog items in isolated worktrees and verifies changes.",
    category: "backlog",
    kind: "scheduled_task",
    schedule: { type: "cron", expression: "0 23 * * 1-5" },
    promptTemplate:
      "Pick up the highest-priority ready items from the project backlog, implement each cleanly in an isolated worktree, run verification gates, and summarize shipped or blocked work.",
    useWorktree: true,
    verificationRequired: true,
    powerPolicy: "pause_on_low_battery",
    deliveryPolicy: {
      targetKinds: ["channel", "obsidian_daily_log"],
      format: "concise",
    },
  },
  {
    id: "weekly-security-audit",
    name: "Weekly Security & Dependency Audit",
    description:
      "Sunday 20:00 security and dependency audit running in an isolated worktree, notifying only on findings.",
    category: "security",
    kind: "scheduled_task",
    schedule: { type: "cron", expression: "0 20 * * 0" },
    promptTemplate:
      "Audit project dependencies and recent changes for security vulnerabilities, exposed secrets, or permission regressions. Propose or verify patches in a worktree and report only actionable findings.",
    useWorktree: true,
    powerPolicy: "pause_on_low_battery",
    deliveryPolicy: {
      targetKinds: ["channel"],
      format: "concise",
      notifyOnlyOnAction: true,
      suppressIfUnchanged: true,
    },
  },
  {
    id: "obsidian-weekly-synthesis",
    name: "Obsidian Weekly Memory Synthesis",
    description:
      "Sunday 20:00 synthesis consolidating decisions, pitfalls, and milestones across all projects into Obsidian.",
    category: "memory",
    kind: "scheduled_task",
    schedule: { type: "cron", expression: "0 20 * * 0" },
    promptTemplate:
      "Review the past week's sessions, architectural decisions, and resolved pitfalls across all projects, then synthesize a structured weekly summary for Obsidian.",
    allProjects: true,
    deliveryPolicy: {
      targetKinds: ["obsidian_daily_log"],
      format: "full",
    },
  },
  {
    id: "api-health-watch",
    name: "Website / API Health Watch",
    description:
      "Polls a health endpoint every 15 minutes and alerts on your channel only when status changes.",
    category: "monitor",
    kind: "scheduled_task",
    schedule: {
      type: "url_watch",
      url: "https://example.com/health",
      everyMs: 900_000,
      alertOnStatusChange: true,
    },
    promptTemplate:
      "Check the watched endpoint response, diagnose any unexpected HTTP status or latency regression, and summarize impact and recommended next steps.",
    deliveryPolicy: {
      targetKinds: ["channel"],
      format: "concise",
      notifyOnlyOnAction: true,
      suppressIfUnchanged: true,
    },
  },
];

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
  automationRecipes: Schema.optional(
    Schema.Array(AutomationRecipe).check(Schema.isMaxLength(MAX_HARNESS_PACK_AUTOMATION_RECIPES)),
  ),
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
  // Never export bot/app tokens, image API keys/account IDs/endpoints, local project IDs, allowlists, or per-chat bindings.
  return {
    enabled: config.enabled,
    defaultProjectId: null,
    requireApprovalForRemoteTools: config.requireApprovalForRemoteTools,
    streamingProgress: config.streamingProgress,
    progressMode: config.progressMode,
    voiceReplyMode: config.voiceReplyMode,
    voiceTranscriptionMode: config.voiceTranscriptionMode,
    tts: {
      engine: config.tts.engine,
      language: config.tts.language,
      voiceId: config.tts.voiceId,
    },
    imageGeneration: {
      provider: config.imageGeneration.provider,
      cloudflareAccountId: "",
      cloudflareApiToken: "",
      geminiApiKey: "",
      openaiApiKey: "",
      allowKeylessPollinations: config.imageGeneration.allowKeylessPollinations,
      localEndpointOrBin: "",
    },
    channelBindings: [],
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
      autoReply: DEFAULT_WHATSAPP_AUTO_REPLY,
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

const VALID_RECIPE_DELIVERY_TARGET_KINDS = new Set<AutomationRecipeDeliveryTargetKind>([
  "in_app",
  "channel",
  "approval_gateway",
  "obsidian_daily_log",
]);

function sanitizeRecipeText(value: string): string {
  return redactMemorySecrets(value)
    .replace(
      /(\b[A-Za-z0-9_]*(?:Secret|Token|Password|ApiKey|Webhook)\s*[:=]\s*)(?:"[^"\n]*"|'[^'\n]*'|[^\s'"&\n]+)/gi,
      "$1[REDACTED]",
    )
    .replace(/(?<![A-Za-z0-9_])\+[1-9]\d{6,14}(?![A-Za-z0-9_])/g, "[REDACTED]");
}

function sanitizeUrlWatchUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    return sanitizeRecipeText(parsed.toString());
  } catch {
    return (
      sanitizeRecipeText(
        trimmed.replace(/[?#].*$/, "").replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/i, "$1"),
      ).trim() || "https://example.com/health"
    );
  }
}

function sanitizeRecipeScheduleForExport(
  schedule: AutomationRecipeSchedule,
): AutomationRecipeSchedule | undefined {
  switch (schedule.type) {
    case "interval":
      return { type: "interval", everyMs: schedule.everyMs };
    case "fixed_time":
      return {
        type: "fixed_time",
        timeOfDay: schedule.timeOfDay,
        ...(schedule.weekdays !== undefined ? { weekdays: [...schedule.weekdays] } : {}),
        ...(schedule.timeZone !== undefined ? { timeZone: schedule.timeZone.trim() } : {}),
      };
    case "cron":
      return {
        type: "cron",
        expression: schedule.expression.trim(),
        ...(schedule.timeZone !== undefined ? { timeZone: schedule.timeZone.trim() } : {}),
      };
    case "url_watch":
      return {
        type: "url_watch",
        url: sanitizeUrlWatchUrl(schedule.url),
        everyMs: schedule.everyMs,
        ...(schedule.extractPath !== undefined
          ? { extractPath: sanitizeRecipeText(schedule.extractPath).trim() }
          : {}),
        ...(schedule.extractRegex !== undefined
          ? { extractRegex: sanitizeRecipeText(schedule.extractRegex).trim() }
          : {}),
        ...(schedule.alertOnStatusChange !== undefined
          ? { alertOnStatusChange: schedule.alertOnStatusChange }
          : {}),
      };
    case "digest":
      return {
        type: "digest",
        ...(schedule.expression !== undefined ? { expression: schedule.expression.trim() } : {}),
        ...(schedule.timeOfDay !== undefined ? { timeOfDay: schedule.timeOfDay } : {}),
        ...(schedule.weekdays !== undefined ? { weekdays: [...schedule.weekdays] } : {}),
        ...(schedule.timeZone !== undefined ? { timeZone: schedule.timeZone.trim() } : {}),
        ...(schedule.includeProjects !== undefined
          ? { includeProjects: schedule.includeProjects }
          : {}),
      };
    default:
      return undefined;
  }
}

function sanitizeRecipePreCheckForExport(
  preCheck: AutomationPreCheckConfig,
): AutomationPreCheckConfig {
  return {
    kind: preCheck.kind,
    ...(preCheck.command !== undefined
      ? { command: sanitizeRecipeText(preCheck.command).trim() }
      : {}),
    ...(preCheck.timeoutMs !== undefined ? { timeoutMs: preCheck.timeoutMs } : {}),
  };
}

function sanitizeRecipeDeliveryPolicyForExport(
  policy: AutomationRecipeDeliveryPolicy,
): AutomationRecipeDeliveryPolicy {
  const seen = new Set<AutomationRecipeDeliveryTargetKind>();
  const targetKinds: AutomationRecipeDeliveryTargetKind[] = [];
  for (const kind of policy.targetKinds) {
    if (VALID_RECIPE_DELIVERY_TARGET_KINDS.has(kind) && !seen.has(kind)) {
      seen.add(kind);
      targetKinds.push(kind);
    }
  }
  return {
    targetKinds,
    ...(policy.format !== undefined ? { format: policy.format } : {}),
    ...(policy.notifyOnlyOnAction !== undefined
      ? { notifyOnlyOnAction: policy.notifyOnlyOnAction }
      : {}),
    ...(policy.suppressIfUnchanged !== undefined
      ? { suppressIfUnchanged: policy.suppressIfUnchanged }
      : {}),
  };
}

/** Strips URL credentials/queries, secrets, phone numbers, and host-local IDs from an automation recipe. */
export function sanitizeAutomationRecipeForExport(recipe: AutomationRecipe): AutomationRecipe {
  const sanitizedSchedule =
    recipe.schedule !== undefined ? sanitizeRecipeScheduleForExport(recipe.schedule) : undefined;
  return {
    id: sanitizeRecipeText(recipe.id).trim().slice(0, MAX_AUTOMATION_RECIPE_ID_LENGTH) || "recipe",
    name:
      sanitizeRecipeText(recipe.name).trim().slice(0, MAX_HARNESS_PACK_NAME_LENGTH) ||
      "Automation Recipe",
    description: sanitizeRecipeText(recipe.description)
      .trim()
      .slice(0, MAX_HARNESS_PACK_DESCRIPTION_LENGTH),
    category: recipe.category,
    kind: recipe.kind,
    ...(sanitizedSchedule !== undefined ? { schedule: sanitizedSchedule } : {}),
    ...(recipe.eventHookKind !== undefined ? { eventHookKind: recipe.eventHookKind } : {}),
    promptTemplate: sanitizeRecipeText(recipe.promptTemplate)
      .trim()
      .slice(0, MAX_AUTOMATION_RECIPE_PROMPT_LENGTH),
    ...(recipe.allProjects !== undefined ? { allProjects: recipe.allProjects } : {}),
    ...(recipe.useWorktree !== undefined ? { useWorktree: recipe.useWorktree } : {}),
    ...(recipe.verificationRequired !== undefined
      ? { verificationRequired: recipe.verificationRequired }
      : {}),
    ...(recipe.powerPolicy !== undefined ? { powerPolicy: recipe.powerPolicy } : {}),
    ...(recipe.preCheck !== undefined
      ? { preCheck: sanitizeRecipePreCheckForExport(recipe.preCheck) }
      : {}),
    ...(recipe.deliveryPolicy !== undefined
      ? { deliveryPolicy: sanitizeRecipeDeliveryPolicyForExport(recipe.deliveryPolicy) }
      : {}),
  };
}

export function exportHarnessPack(input: {
  readonly name: string;
  readonly description?: string;
  readonly settings: HarnessPackSettingsSlice;
  readonly automationRecipes?: ReadonlyArray<AutomationRecipe>;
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
    ...(input.automationRecipes !== undefined
      ? {
          automationRecipes: input.automationRecipes
            .slice(0, MAX_HARNESS_PACK_AUTOMATION_RECIPES)
            .map(sanitizeAutomationRecipeForExport),
        }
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
      ...(decoded.value.automationRecipes !== undefined
        ? {
            automationRecipes: decoded.value.automationRecipes.map(
              sanitizeAutomationRecipeForExport,
            ),
          }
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
    streamingProgress: adopt ? incoming.streamingProgress : current.streamingProgress,
    progressMode: adopt ? incoming.progressMode : current.progressMode,
    voiceReplyMode: adopt ? incoming.voiceReplyMode : current.voiceReplyMode,
    voiceTranscriptionMode: adopt
      ? incoming.voiceTranscriptionMode
      : current.voiceTranscriptionMode,
    tts: adopt
      ? {
          engine: incoming.tts.engine,
          language: incoming.tts.language,
          voiceId: incoming.tts.voiceId,
        }
      : {
          engine: current.tts.engine,
          language: current.tts.language,
          voiceId: current.tts.voiceId,
        },
    imageGeneration: {
      provider: adopt ? incoming.imageGeneration.provider : current.imageGeneration.provider,
      cloudflareAccountId: current.imageGeneration.cloudflareAccountId,
      cloudflareApiToken: current.imageGeneration.cloudflareApiToken,
      geminiApiKey: current.imageGeneration.geminiApiKey,
      openaiApiKey: current.imageGeneration.openaiApiKey,
      allowKeylessPollinations: adopt
        ? incoming.imageGeneration.allowKeylessPollinations
        : current.imageGeneration.allowKeylessPollinations,
      localEndpointOrBin: current.imageGeneration.localEndpointOrBin,
    },
    channelBindings: current.channelBindings.map((binding) => ({ ...binding })),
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
      autoReply: current.whatsapp.autoReply,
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

/** Validates remote HTTPS harness pack URLs against embedded credentials and private/loopback/metadata SSRF targets. */
export function validateRemoteHarnessPackUrl(
  rawUrl: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return { ok: false, error: "Enter an HTTPS URL to import a harness pack." };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, error: "Enter a valid HTTPS URL." };
  }

  if (parsed.protocol !== "https:") {
    return { ok: false, error: "Only HTTPS URLs are allowed for remote harness packs." };
  }

  if (parsed.username !== "" || parsed.password !== "" || /^https:\/\/[^/?#]*@/i.test(trimmed)) {
    return { ok: false, error: "Remote harness pack URLs must not include embedded credentials." };
  }

  if (isBlockedPrivateOrMetadataUrl(parsed.toString(), false)) {
    return { ok: false, error: "Private, loopback, and cloud metadata URLs are blocked." };
  }

  return { ok: true, url: parsed.toString() };
}

function selectStarterRoles(roleIds: ReadonlyArray<string>): ReadonlyArray<AgentRoleConfig> {
  const wanted = new Set(roleIds);
  return DEFAULT_AGENT_ROLES.filter((role) => wanted.has(role.id)).map(cloneAgentRole);
}

function selectStarterRecipes(recipeIds: ReadonlyArray<string>): ReadonlyArray<AutomationRecipe> {
  const wanted = new Set(recipeIds);
  return BUILTIN_AUTOMATION_RECIPES.filter((recipe) => wanted.has(recipe.id));
}

const STARTER_PACK_EXPORTED_AT = "2026-12-01T00:00:00.000Z";

export const BUILTIN_STARTER_PACKS: ReadonlyArray<HarnessPack> = [
  exportHarnessPack({
    name: "Solo Fast",
    description:
      "Fast solo coding setup with coder, debugger, and reviewer roles, lightweight typecheck/test gates, and no spend cap.",
    nowIso: STARTER_PACK_EXPORTED_AT,
    settings: {
      agentRoles: selectStarterRoles(["coder", "debugger", "reviewer"]),
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: false,
        maxAutoFixRetries: 2,
        commands: [
          { id: "typecheck", label: "Typecheck", command: "npm run typecheck", enabled: true },
          { id: "test", label: "Test", command: "npm test", enabled: true },
        ],
      },
      planBuildModelPair: { enabled: false, planModel: null, buildModel: null },
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "",
        instructionFiles: ["AGENTS.md", "CLAUDE.md"],
        selfImproveMode: "off",
        autoRetrieveContext: true,
        maxRetrievedChars: 2400,
        redactSecrets: true,
      },
      costBudget: {
        enabled: false,
        monthlySoftLimitUsd: null,
        monthlyHardLimitUsd: null,
        warningThresholdPercent: 80,
        enforceHardLimit: false,
      },
      approvalGateway: {
        enabled: false,
        webhookUrl: "",
        webhookFormat: "generic-json",
        minRiskLevel: "high",
        requireConfirmForHighRisk: true,
      },
    },
  }),
  exportHarnessPack({
    name: "Fullstack Verified",
    description:
      "Auto-verify after builds across typecheck, lint, test, and build gates with budget alerts and high-risk confirmations.",
    nowIso: STARTER_PACK_EXPORTED_AT,
    automationRecipes: selectStarterRecipes(["api-health-watch"]),
    settings: {
      agentRoles: selectStarterRoles([
        "architect",
        "coder",
        "debugger",
        "ui-ux",
        "reviewer",
        "tester",
      ]),
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: true,
        maxAutoFixRetries: 2,
        commands: [
          { id: "typecheck", label: "Typecheck", command: "npm run typecheck", enabled: true },
          { id: "lint", label: "Lint", command: "npm run lint", enabled: true },
          { id: "test", label: "Test", command: "npm test", enabled: true },
          { id: "build", label: "Build", command: "npm run build", enabled: true },
        ],
      },
      planBuildModelPair: { enabled: false, planModel: null, buildModel: null },
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "",
        instructionFiles: ["AGENTS.md", "CLAUDE.md", "DESIGN.md"],
        selfImproveMode: "review-queue",
        autoRetrieveContext: true,
        maxRetrievedChars: 3200,
        minTurnsBeforeConsolidate: 2,
        redactSecrets: true,
      },
      costBudget: {
        enabled: true,
        monthlySoftLimitUsd: 50,
        monthlyHardLimitUsd: 100,
        warningThresholdPercent: 80,
        enforceHardLimit: false,
      },
      approvalGateway: {
        enabled: true,
        webhookUrl: "",
        webhookFormat: "generic-json",
        minRiskLevel: "high",
        requireConfirmForHighRisk: true,
      },
    },
  }),
  exportHarnessPack({
    name: "PR & CI Autopilot",
    description:
      "Automated morning PR digests, CI failure auto-fixer, and weekly security audits with enforced spend limits.",
    nowIso: STARTER_PACK_EXPORTED_AT,
    automationRecipes: selectStarterRecipes([
      "morning-brief-digest",
      "ci-failure-autofixer",
      "weekly-security-audit",
    ]),
    settings: {
      agentRoles: selectStarterRoles([
        "architect",
        "coder",
        "debugger",
        "security",
        "reviewer",
        "tester",
      ]),
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: true,
        maxAutoFixRetries: 3,
        commands: [
          { id: "typecheck", label: "Typecheck", command: "npm run typecheck", enabled: true },
          { id: "lint", label: "Lint", command: "npm run lint", enabled: true },
          { id: "test", label: "Test", command: "npm test", enabled: true },
          { id: "build", label: "Build", command: "npm run build", enabled: true },
        ],
      },
      planBuildModelPair: { enabled: false, planModel: null, buildModel: null },
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "",
        instructionFiles: ["AGENTS.md", "CLAUDE.md", "CONTRIBUTING.md"],
        selfImproveMode: "review-queue",
        autoRetrieveContext: true,
        maxRetrievedChars: 3600,
        minTurnsBeforeConsolidate: 2,
        redactSecrets: true,
      },
      costBudget: {
        enabled: true,
        monthlySoftLimitUsd: 40,
        monthlyHardLimitUsd: 80,
        warningThresholdPercent: 80,
        enforceHardLimit: true,
      },
      approvalGateway: {
        enabled: true,
        webhookUrl: "",
        webhookFormat: "generic-json",
        minRiskLevel: "medium",
        requireConfirmForHighRisk: true,
      },
    },
  }),
  exportHarnessPack({
    name: "Obsidian Researcher",
    description:
      "Research-first roles, secret-redacted project memory retrieval, and weekly Obsidian knowledge synthesis.",
    nowIso: STARTER_PACK_EXPORTED_AT,
    automationRecipes: selectStarterRecipes(["obsidian-weekly-synthesis"]),
    settings: {
      agentRoles: selectStarterRoles(["architect", "researcher", "reviewer", "docs-writer"]),
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: false,
        maxAutoFixRetries: 1,
        commands: [
          { id: "typecheck", label: "Typecheck", command: "npm run typecheck", enabled: true },
        ],
      },
      planBuildModelPair: { enabled: false, planModel: null, buildModel: null },
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "",
        instructionFiles: ["AGENTS.md", "CLAUDE.md", "README.md"],
        selfImproveMode: "auto-apply",
        autoRetrieveContext: true,
        maxRetrievedChars: 4800,
        minTurnsBeforeConsolidate: 2,
        redactSecrets: true,
      },
      costBudget: {
        enabled: true,
        monthlySoftLimitUsd: 25,
        monthlyHardLimitUsd: 60,
        warningThresholdPercent: 80,
        enforceHardLimit: false,
      },
      approvalGateway: {
        enabled: false,
        webhookUrl: "",
        webhookFormat: "generic-json",
        minRiskLevel: "high",
        requireConfirmForHighRisk: true,
      },
    },
  }),
];
