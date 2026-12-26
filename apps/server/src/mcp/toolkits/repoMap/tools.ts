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

const RepoMapSubgraphInput = Schema.Struct({
  workspaceRoot: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Repo root path. Omit for calling thread workspace.",
    }),
  ),
  symbol: Schema.optional(TrimmedNonEmptyString.annotate({ description: "Target symbol name." })),
  filePath: Schema.optional(TrimmedNonEmptyString.annotate({ description: "Relative file path." })),
  depth: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 4 }))),
  maxNodes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))),
});

const RepoMapSubgraphResult = Schema.Struct({
  workspaceRoot: Schema.String,
  nodes: Schema.Array(
    Schema.Struct({
      filePath: Schema.String,
      language: Schema.String,
      distance: Schema.Int,
      symbols: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          kind: Schema.String,
          exported: Schema.Boolean,
          line: Schema.Int,
          signature: Schema.String,
        }),
      ),
    }),
  ),
  edges: Schema.Array(
    Schema.Struct({
      fromPath: Schema.String,
      fromSymbol: Schema.String,
      toPath: Schema.String,
      toSymbol: Schema.String,
      edgeKind: Schema.String,
    }),
  ),
  truncated: Schema.Boolean,
});

const RepoMapImpactRadiusInput = Schema.Struct({
  workspaceRoot: Schema.optional(
    TrimmedNonEmptyString.annotate({
      description: "Repo root path. Omit for calling thread workspace.",
    }),
  ),
  changedFiles: Schema.Array(TrimmedNonEmptyString).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(200),
  ),
  changedSymbols: Schema.optional(
    Schema.Array(TrimmedNonEmptyString).check(Schema.isMaxLength(100)),
  ),
  maxDepth: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 6 }))),
  maxFiles: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});

const RepoMapImpactRadiusResult = Schema.Struct({
  workspaceRoot: Schema.String,
  seedFiles: Schema.Array(Schema.String),
  affectedFiles: Schema.Array(
    Schema.Struct({
      filePath: Schema.String,
      distance: Schema.Int,
      edgeKinds: Schema.Array(Schema.String),
      matchedSymbols: Schema.Array(Schema.String),
      via: Schema.String,
    }),
  ),
  suggestedTestFiles: Schema.Array(
    Schema.Struct({
      filePath: Schema.String,
      reason: Schema.String,
      distance: Schema.Int,
    }),
  ),
  totalAffected: Schema.Int,
  truncated: Schema.Boolean,
});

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

const RepoMapSubgraphTool = Tool.make("repo_map_subgraph", {
  description: "Query symbol and import/call subgraph.",
  parameters: RepoMapSubgraphInput,
  success: RepoMapSubgraphResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Repo symbol subgraph")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const RepoMapImpactRadiusTool = Tool.make("repo_map_impact_radius", {
  description: "Reverse-dependency impact radius and suggested tests.",
  parameters: RepoMapImpactRadiusInput,
  success: RepoMapImpactRadiusResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Repo impact radius")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const RepoMapToolkit = Toolkit.make(
  RepoMapTool,
  RepoMapSubgraphTool,
  RepoMapImpactRadiusTool,
);
