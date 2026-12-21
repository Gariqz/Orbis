import {
  AutomationDeliveryConfig,
  EventHookConfig,
  EventHookKind,
  OrchestratorMcpFailure,
  ProjectId,
  TaskBacklogCancelInput,
  TaskBacklogCancelResult,
  TaskBacklogEnqueueInput,
  TaskBacklogError,
  TaskBacklogListInput,
  TaskBacklogListResult,
  TaskQueueItem,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as TaskBacklogService from "../../../scheduledTasks/TaskBacklogService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  TaskBacklogService.TaskBacklogService,
  ThreadManagementService.ThreadManagementService,
];

const BacklogToolFailure = Schema.Union([TaskBacklogError, OrchestratorMcpFailure]);

const BacklogEnqueueTool = Tool.make("t3_backlog_enqueue", {
  description: "Queue a backlog task.",
  parameters: TaskBacklogEnqueueInput,
  success: TaskQueueItem,
  failure: BacklogToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Enqueue backlog task")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BacklogListTool = Tool.make("t3_backlog_list", {
  description: "List backlog tasks.",
  parameters: TaskBacklogListInput,
  success: TaskBacklogListResult,
  failure: BacklogToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List backlog tasks")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const BacklogCancelTool = Tool.make("t3_backlog_cancel", {
  description: "Cancel a queued task.",
  parameters: TaskBacklogCancelInput,
  success: TaskBacklogCancelResult,
  failure: BacklogToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Cancel backlog task")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const EventHookManageInput = Schema.Struct({
  action: Schema.Literals(["list", "upsert", "delete"]),
  id: Schema.optional(TrimmedNonEmptyString),
  projectId: Schema.optional(ProjectId),
  kind: Schema.optional(EventHookKind),
  enabled: Schema.optional(Schema.Boolean),
  promptTemplate: Schema.optional(TrimmedNonEmptyString),
  useWorktree: Schema.optional(Schema.Boolean),
  delivery: Schema.optional(AutomationDeliveryConfig),
});

const EventHookManageResult = Schema.Struct({
  hooks: Schema.optional(Schema.Array(EventHookConfig)),
  hook: Schema.optional(EventHookConfig),
  deleted: Schema.optional(Schema.Boolean),
});

const EventHookManageTool = Tool.make("t3_event_hook_manage", {
  description: "Manage project event hooks.",
  parameters: EventHookManageInput,
  success: EventHookManageResult,
  failure: BacklogToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Manage event hooks")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const BacklogToolkit = Toolkit.make(
  BacklogEnqueueTool,
  BacklogListTool,
  BacklogCancelTool,
  EventHookManageTool,
);
