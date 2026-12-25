import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const AutomationFlowMessagingChannel = Schema.Literals([
  "whatsapp",
  "telegram",
  "discord",
  "slack",
]);
export type AutomationFlowMessagingChannel = typeof AutomationFlowMessagingChannel.Type;

export const AutomationFlowMessagingTriggerChannel = Schema.Literals([
  "whatsapp",
  "telegram",
  "discord",
  "slack",
  "any",
]);
export type AutomationFlowMessagingTriggerChannel =
  typeof AutomationFlowMessagingTriggerChannel.Type;

export const AutomationFlowGitEventKind = Schema.Literals([
  "pr_opened",
  "pr_failed",
  "pr_merged",
  "issue_assigned",
]);
export type AutomationFlowGitEventKind = typeof AutomationFlowGitEventKind.Type;

export const AutomationFlowScheduleTrigger = Schema.Struct({
  kind: Schema.Literal("schedule"),
  cronExpression: TrimmedNonEmptyString,
  timeZone: Schema.optional(Schema.String),
});
export type AutomationFlowScheduleTrigger = typeof AutomationFlowScheduleTrigger.Type;

export const AutomationFlowWebhookTrigger = Schema.Struct({
  kind: Schema.Literal("webhook"),
  hookId: TrimmedNonEmptyString,
  secretToken: Schema.optional(Schema.String),
  pathFilter: Schema.optional(Schema.String),
});
export type AutomationFlowWebhookTrigger = typeof AutomationFlowWebhookTrigger.Type;

export const AutomationFlowMessagingTrigger = Schema.Struct({
  kind: Schema.Literal("messaging"),
  channel: AutomationFlowMessagingTriggerChannel,
  keywordContains: Schema.optional(Schema.String),
  senderMatch: Schema.optional(Schema.String),
});
export type AutomationFlowMessagingTrigger = typeof AutomationFlowMessagingTrigger.Type;

export const AutomationFlowFolderWatchTrigger = Schema.Struct({
  kind: Schema.Literal("folder_watch"),
  folderPath: TrimmedNonEmptyString,
  fileExtensions: Schema.optional(Schema.Array(Schema.String)),
  debounceMs: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 300_000 }))),
});
export type AutomationFlowFolderWatchTrigger = typeof AutomationFlowFolderWatchTrigger.Type;

export const AutomationFlowCalendarPreMeetingTrigger = Schema.Struct({
  kind: Schema.Literal("calendar_pre_meeting"),
  minutesBefore: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 180 })),
  titleContains: Schema.optional(Schema.String),
});
export type AutomationFlowCalendarPreMeetingTrigger =
  typeof AutomationFlowCalendarPreMeetingTrigger.Type;

export const AutomationFlowGitEventTrigger = Schema.Struct({
  kind: Schema.Literal("git_event"),
  eventKind: AutomationFlowGitEventKind,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
});
export type AutomationFlowGitEventTrigger = typeof AutomationFlowGitEventTrigger.Type;

export const AutomationFlowTrigger = Schema.Union([
  AutomationFlowScheduleTrigger,
  AutomationFlowWebhookTrigger,
  AutomationFlowMessagingTrigger,
  AutomationFlowFolderWatchTrigger,
  AutomationFlowCalendarPreMeetingTrigger,
  AutomationFlowGitEventTrigger,
]);
export type AutomationFlowTrigger = typeof AutomationFlowTrigger.Type;
export type AutomationFlowTriggerKind = AutomationFlowTrigger["kind"];

export const AutomationFlowConditionOperator = Schema.Literals([
  "contains",
  "not_contains",
  "equals",
  "regex",
  "gt",
  "lt",
  "exists",
]);
export type AutomationFlowConditionOperator = typeof AutomationFlowConditionOperator.Type;

export const AutomationFlowConditionStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("condition"),
  field: Schema.String,
  operator: AutomationFlowConditionOperator,
  value: Schema.String,
});
export type AutomationFlowConditionStep = typeof AutomationFlowConditionStep.Type;

export const AutomationFlowAiAgentStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("ai_agent"),
  promptTemplate: Schema.String,
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  model: Schema.optional(Schema.String),
  useObsidianMemory: Schema.optional(Schema.Boolean),
});
export type AutomationFlowAiAgentStep = typeof AutomationFlowAiAgentStep.Type;

export const AutomationFlowSendMessageStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("send_message"),
  channel: AutomationFlowMessagingChannel,
  target: Schema.String,
  messageTemplate: Schema.String,
});
export type AutomationFlowSendMessageStep = typeof AutomationFlowSendMessageStep.Type;

export const AutomationFlowObsidianNoteMode = Schema.Literals(["append", "create", "search"]);
export type AutomationFlowObsidianNoteMode = typeof AutomationFlowObsidianNoteMode.Type;

export const AutomationFlowObsidianNoteStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("obsidian_note"),
  mode: AutomationFlowObsidianNoteMode,
  notePath: Schema.String,
  contentTemplate: Schema.String,
});
export type AutomationFlowObsidianNoteStep = typeof AutomationFlowObsidianNoteStep.Type;

export const AutomationFlowHttpMethod = Schema.Literals(["GET", "POST", "PUT", "PATCH", "DELETE"]);
export type AutomationFlowHttpMethod = typeof AutomationFlowHttpMethod.Type;

export const AutomationFlowHttpRequestStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("http_request"),
  method: AutomationFlowHttpMethod,
  urlTemplate: Schema.String,
  headers: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  bodyTemplate: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 120_000 })),
  ),
  allowLocalhost: Schema.optional(Schema.Boolean),
});
export type AutomationFlowHttpRequestStep = typeof AutomationFlowHttpRequestStep.Type;

export const AutomationFlowShellCmdStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("shell_cmd"),
  commandTemplate: Schema.String,
  cwd: Schema.optional(Schema.String),
  timeoutMs: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 600_000 })),
  ),
  requireApproval: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type AutomationFlowShellCmdStep = typeof AutomationFlowShellCmdStep.Type;

export const AutomationFlowBrowserAction = Schema.Literals([
  "extract_text",
  "screenshot",
  "check_selector",
]);
export type AutomationFlowBrowserAction = typeof AutomationFlowBrowserAction.Type;

export const AutomationFlowBrowserTaskStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("browser_task"),
  urlTemplate: Schema.String,
  action: AutomationFlowBrowserAction,
  selector: Schema.optional(Schema.String),
});
export type AutomationFlowBrowserTaskStep = typeof AutomationFlowBrowserTaskStep.Type;

export const AutomationFlowApprovalGateStep = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: Schema.optional(Schema.String),
  kind: Schema.Literal("approval_gate"),
  promptTemplate: Schema.String,
  timeoutMinutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 })),
  notifyChannel: Schema.optional(Schema.NullOr(AutomationFlowMessagingChannel)),
});
export type AutomationFlowApprovalGateStep = typeof AutomationFlowApprovalGateStep.Type;

export const AutomationFlowStep = Schema.Union([
  AutomationFlowConditionStep,
  AutomationFlowAiAgentStep,
  AutomationFlowSendMessageStep,
  AutomationFlowObsidianNoteStep,
  AutomationFlowHttpRequestStep,
  AutomationFlowShellCmdStep,
  AutomationFlowBrowserTaskStep,
  AutomationFlowApprovalGateStep,
]);
export type AutomationFlowStep = typeof AutomationFlowStep.Type;

export const AutomationFlowStepKind = Schema.Literals([
  "condition",
  "ai_agent",
  "send_message",
  "obsidian_note",
  "http_request",
  "shell_cmd",
  "browser_task",
  "approval_gate",
]);
export type AutomationFlowStepKind = typeof AutomationFlowStepKind.Type;

export const AutomationFlowStatus = Schema.Literals([
  "ok",
  "error",
  "stopped",
  "waiting_approval",
  "running",
  "dry_run",
]);
export type AutomationFlowStatus = typeof AutomationFlowStatus.Type;

export const AutomationFlowStepRunStatus = Schema.Literals([
  "ok",
  "error",
  "skipped",
  "waiting_approval",
  "running",
  "dry_run",
]);
export type AutomationFlowStepRunStatus = typeof AutomationFlowStepRunStatus.Type;

export const AutomationFlow = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  description: Schema.String,
  enabled: Schema.Boolean,
  trigger: AutomationFlowTrigger,
  steps: Schema.Array(AutomationFlowStep),
  createdAt: Schema.String,
  updatedAt: Schema.String,
  lastRunAt: Schema.NullOr(Schema.String),
  lastStatus: Schema.NullOr(AutomationFlowStatus),
});
export type AutomationFlow = typeof AutomationFlow.Type;

export const AutomationFlowDraft = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: Schema.String,
  trigger: AutomationFlowTrigger,
  steps: Schema.Array(AutomationFlowStep),
});
export type AutomationFlowDraft = typeof AutomationFlowDraft.Type;

export const AutomationFlowRun = Schema.Struct({
  id: TrimmedNonEmptyString,
  flowId: TrimmedNonEmptyString,
  status: AutomationFlowStatus,
  dryRun: Schema.Boolean,
  triggerPayloadJson: Schema.String,
  errorMessage: Schema.NullOr(Schema.String),
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
export type AutomationFlowRun = typeof AutomationFlowRun.Type;

export const AutomationFlowStepRun = Schema.Struct({
  id: TrimmedNonEmptyString,
  runId: TrimmedNonEmptyString,
  stepId: TrimmedNonEmptyString,
  stepKind: AutomationFlowStepKind,
  status: AutomationFlowStepRunStatus,
  inputJson: Schema.String,
  outputText: Schema.String,
  durationMs: NonNegativeInt,
  startedAt: Schema.String,
  finishedAt: Schema.NullOr(Schema.String),
});
export type AutomationFlowStepRun = typeof AutomationFlowStepRun.Type;

export class AutomationFlowError extends Schema.TaggedError<AutomationFlowError>()(
  "AutomationFlowError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const AutomationFlowsListInput = Schema.Struct({});
export type AutomationFlowsListInput = typeof AutomationFlowsListInput.Type;

export const AutomationFlowsListResult = Schema.Struct({
  flows: Schema.Array(AutomationFlow),
});
export type AutomationFlowsListResult = typeof AutomationFlowsListResult.Type;

export const AutomationFlowsUpsertInput = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  name: TrimmedNonEmptyString,
  description: Schema.String,
  enabled: Schema.optional(Schema.Boolean),
  trigger: AutomationFlowTrigger,
  steps: Schema.Array(AutomationFlowStep),
});
export type AutomationFlowsUpsertInput = typeof AutomationFlowsUpsertInput.Type;

export const AutomationFlowsUpsertResult = Schema.Struct({
  flow: AutomationFlow,
});
export type AutomationFlowsUpsertResult = typeof AutomationFlowsUpsertResult.Type;

export const AutomationFlowsDeleteInput = Schema.Struct({
  id: TrimmedNonEmptyString,
});
export type AutomationFlowsDeleteInput = typeof AutomationFlowsDeleteInput.Type;

export const AutomationFlowsDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type AutomationFlowsDeleteResult = typeof AutomationFlowsDeleteResult.Type;

export const AutomationFlowsSetEnabledInput = Schema.Struct({
  id: TrimmedNonEmptyString,
  enabled: Schema.Boolean,
});
export type AutomationFlowsSetEnabledInput = typeof AutomationFlowsSetEnabledInput.Type;

export const AutomationFlowsSetEnabledResult = Schema.Struct({
  flow: AutomationFlow,
});
export type AutomationFlowsSetEnabledResult = typeof AutomationFlowsSetEnabledResult.Type;

export const AutomationFlowsRunNowInput = Schema.Struct({
  flowId: TrimmedNonEmptyString,
  dryRun: Schema.optional(Schema.Boolean),
  mockTriggerPayload: Schema.optional(Schema.Record(Schema.String, Schema.Unknown)),
});
export type AutomationFlowsRunNowInput = typeof AutomationFlowsRunNowInput.Type;

export const AutomationFlowsRunNowResult = Schema.Struct({
  run: AutomationFlowRun,
  stepRuns: Schema.Array(AutomationFlowStepRun),
});
export type AutomationFlowsRunNowResult = typeof AutomationFlowsRunNowResult.Type;

export const AutomationFlowsGenerateFromPromptInput = Schema.Struct({
  prompt: TrimmedNonEmptyString,
});
export type AutomationFlowsGenerateFromPromptInput =
  typeof AutomationFlowsGenerateFromPromptInput.Type;

export const AutomationFlowsGenerateFromPromptResult = Schema.Struct({
  draft: AutomationFlowDraft,
  usedFallback: Schema.Boolean,
});
export type AutomationFlowsGenerateFromPromptResult =
  typeof AutomationFlowsGenerateFromPromptResult.Type;

export const AutomationFlowsRunsListInput = Schema.Struct({
  flowId: Schema.optional(Schema.String),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type AutomationFlowsRunsListInput = typeof AutomationFlowsRunsListInput.Type;

export const AutomationFlowsRunsListResult = Schema.Struct({
  runs: Schema.Array(AutomationFlowRun),
  stepRunsByRunId: Schema.Record(Schema.String, Schema.Array(AutomationFlowStepRun)),
});
export type AutomationFlowsRunsListResult = typeof AutomationFlowsRunsListResult.Type;

export const AutomationFlowsApproveStepInput = Schema.Struct({
  runId: TrimmedNonEmptyString,
  stepId: TrimmedNonEmptyString,
  approved: Schema.Boolean,
  note: Schema.optional(Schema.String),
});
export type AutomationFlowsApproveStepInput = typeof AutomationFlowsApproveStepInput.Type;

export const AutomationFlowsApproveStepResult = Schema.Struct({
  run: AutomationFlowRun,
  resumed: Schema.Boolean,
});
export type AutomationFlowsApproveStepResult = typeof AutomationFlowsApproveStepResult.Type;
