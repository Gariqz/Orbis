import { OrchestratorMcpFailure, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepoMapService from "../../../workspace/RepoMapService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  RepoMapService.RepoMapService,
  ThreadManagementService.ThreadManagementService,
  ProjectService.ProjectService,
];

const RepoMapToolInput = Schema.Struct({
  workspaceRoot: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Repo root path. Omit for calling thread workspace.",
    }),
  ),
  maxChars: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 6_000 }))),
});
export type RepoMapToolInput = typeof RepoMapToolInput.Type;

const RepoMapToolResult = Schema.Struct({
  workspaceRoot: Schema.String,
  map: Schema.String,
  fileCount: Schema.Int,
  truncated: Schema.Boolean,
});
export type RepoMapToolResult = typeof RepoMapToolResult.Type;

const RepoMapTool = Tool.make("t3_repo_map", {
  description: "Compact repo symbol map.",
  parameters: RepoMapToolInput,
  success: RepoMapToolResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Repo symbol map")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const RepoMapToolkit = Toolkit.make(RepoMapTool);
