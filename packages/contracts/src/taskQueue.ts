import * as Schema from "effect/Schema";

import { ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { AutomationDeliveryConfig } from "./scheduledTask.ts";

export const TaskQueueStatus = Schema.Literals([
  "queued",
  "running",
  "verifying",
  "completed",
  "failed",
  "blocked",
  "cancelled",
]);
export type TaskQueueStatus = typeof TaskQueueStatus.Type;

export const TaskQueueItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
  priority: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 })),
  status: TaskQueueStatus,
  dependsOn: Schema.Array(TrimmedNonEmptyString),
  useWorktree: Schema.Boolean,
  verificationRequired: Schema.Boolean,
  threadId: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  delivery: Schema.optional(AutomationDeliveryConfig),
  hookChainDepth: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type TaskQueueItem = typeof TaskQueueItem.Type;

export const EventHookKind = Schema.Literals([
  "pr.ci_failed",
  "pr.review_requested",
  "pr.merged",
  "issue.assigned",
  "run.settled",
  "verification.exhausted",
  "automation.run_settled",
]);
export type EventHookKind = typeof EventHookKind.Type;

export const EventHookConfig = Schema.Struct({
  id: TrimmedNonEmptyString,
  projectId: ProjectId,
  kind: EventHookKind,
  enabled: Schema.Boolean,
  promptTemplate: TrimmedNonEmptyString,
  useWorktree: Schema.Boolean,
  delivery: Schema.optional(AutomationDeliveryConfig),
  hookChainDepth: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
  createdAt: Schema.String,
  updatedAt: Schema.String,
});
export type EventHookConfig = typeof EventHookConfig.Type;

export class TaskBacklogError extends Schema.TaggedError<TaskBacklogError>()("TaskBacklogError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const TaskBacklogListInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  status: Schema.optional(TaskQueueStatus),
});
export type TaskBacklogListInput = typeof TaskBacklogListInput.Type;

export const TaskBacklogListResult = Schema.Struct({
  items: Schema.Array(TaskQueueItem),
});
export type TaskBacklogListResult = typeof TaskBacklogListResult.Type;

export const TaskBacklogEnqueueInput = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  prompt: TrimmedNonEmptyString,
  priority: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 100 }))),
  dependsOn: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
  useWorktree: Schema.optional(Schema.Boolean),
  verificationRequired: Schema.optional(Schema.Boolean),
  delivery: Schema.optional(AutomationDeliveryConfig),
  hookChainDepth: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))),
});
export type TaskBacklogEnqueueInput = typeof TaskBacklogEnqueueInput.Type;

export const TaskBacklogCancelInput = Schema.Struct({
  id: TrimmedNonEmptyString,
});
export type TaskBacklogCancelInput = typeof TaskBacklogCancelInput.Type;

export const TaskBacklogCancelResult = Schema.Struct({
  cancelled: Schema.Boolean,
  item: Schema.NullOr(TaskQueueItem),
});
export type TaskBacklogCancelResult = typeof TaskBacklogCancelResult.Type;

export const EventHooksListInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
});
export type EventHooksListInput = typeof EventHooksListInput.Type;

export const EventHooksListResult = Schema.Struct({
  hooks: Schema.Array(EventHookConfig),
});
export type EventHooksListResult = typeof EventHooksListResult.Type;

export const EventHookUpsertInput = Schema.Struct({
  id: Schema.optional(TrimmedNonEmptyString),
  projectId: ProjectId,
  kind: EventHookKind,
  enabled: Schema.Boolean,
  promptTemplate: TrimmedNonEmptyString,
  useWorktree: Schema.optional(Schema.Boolean),
  delivery: Schema.optional(AutomationDeliveryConfig),
});
export type EventHookUpsertInput = typeof EventHookUpsertInput.Type;

export const EventHookDeleteInput = Schema.Struct({
  id: TrimmedNonEmptyString,
});
export type EventHookDeleteInput = typeof EventHookDeleteInput.Type;

export const EventHookDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type EventHookDeleteResult = typeof EventHookDeleteResult.Type;
