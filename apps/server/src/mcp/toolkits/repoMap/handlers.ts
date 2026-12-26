import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as RepoMapService from "../../../workspace/RepoMapService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { RepoMapToolkit } from "./tools.ts";

const resolveCallingWorkspaceRoot = Effect.fn("RepoMapToolkit.resolveCallingWorkspaceRoot")(
  function* (toolName: string) {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const threadScope = yield* McpInvocationContext.requireThreadScope(scope, toolName);
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const shell = yield* threads
      .getThreadShell(threadScope.thread.threadId)
      .pipe(Effect.mapError(unavailable));
    if (shell === null || shell.deletedAt !== null) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: "The calling thread was not found.",
      });
    }
    if (shell.worktreePath !== null) {
      return shell.worktreePath;
    }
    const projects = yield* ProjectService.ProjectService;
    const project = yield* projects.getById(shell.projectId).pipe(Effect.mapError(unavailable));
    if (Option.isNone(project)) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The project was not found.",
      });
    }
    return project.value.workspaceRoot;
  },
);

const resolveWorkspaceRoot = Effect.fn("RepoMapToolkit.resolveWorkspaceRoot")(function* (
  toolName: string,
  workspaceRoot: string | undefined,
) {
  return workspaceRoot !== undefined ? workspaceRoot : yield* resolveCallingWorkspaceRoot(toolName);
});

const mapWorkspaceError = Effect.mapError(
  (error: RepoMapService.RepoMapWorkspaceError) =>
    new OrchestratorMcpFailure({
      code: "invalid_request",
      message: error.message,
    }),
);

const handleRepoMap = Effect.fn("RepoMapToolkit.t3_repo_map")(function* (input: {
  readonly workspaceRoot?: string | undefined;
  readonly maxChars?: number | undefined;
}) {
  const workspaceRoot = yield* resolveWorkspaceRoot("t3_repo_map", input.workspaceRoot);
  const repoMap = yield* RepoMapService.RepoMapService;
  const result = yield* repoMap
    .getRepoMap({
      workspaceRoot,
      ...(input.maxChars !== undefined ? { maxChars: input.maxChars } : {}),
    })
    .pipe(mapWorkspaceError);
  return {
    workspaceRoot: result.workspaceRoot,
    map: result.map,
    fileCount: result.fileCount,
    truncated: result.truncated,
  };
});

const handleSubgraph = Effect.fn("RepoMapToolkit.repo_map_subgraph")(function* (input: {
  readonly workspaceRoot?: string | undefined;
  readonly symbol?: string | undefined;
  readonly filePath?: string | undefined;
  readonly depth?: number | undefined;
  readonly maxNodes?: number | undefined;
}) {
  const workspaceRoot = yield* resolveWorkspaceRoot("repo_map_subgraph", input.workspaceRoot);
  const repoMap = yield* RepoMapService.RepoMapService;
  return yield* repoMap
    .querySubgraph({
      workspaceRoot,
      ...(input.symbol !== undefined ? { symbol: input.symbol } : {}),
      ...(input.filePath !== undefined ? { filePath: input.filePath } : {}),
      ...(input.depth !== undefined ? { depth: input.depth } : {}),
      ...(input.maxNodes !== undefined ? { maxNodes: input.maxNodes } : {}),
    })
    .pipe(mapWorkspaceError);
});

const handleImpactRadius = Effect.fn("RepoMapToolkit.repo_map_impact_radius")(function* (input: {
  readonly workspaceRoot?: string | undefined;
  readonly changedFiles: ReadonlyArray<string>;
  readonly changedSymbols?: ReadonlyArray<string> | undefined;
  readonly maxDepth?: number | undefined;
  readonly maxFiles?: number | undefined;
}) {
  const workspaceRoot = yield* resolveWorkspaceRoot("repo_map_impact_radius", input.workspaceRoot);
  const repoMap = yield* RepoMapService.RepoMapService;
  return yield* repoMap
    .computeImpactRadius({
      workspaceRoot,
      changedFiles: input.changedFiles,
      ...(input.changedSymbols !== undefined ? { changedSymbols: input.changedSymbols } : {}),
      ...(input.maxDepth !== undefined ? { maxDepth: input.maxDepth } : {}),
      ...(input.maxFiles !== undefined ? { maxFiles: input.maxFiles } : {}),
    })
    .pipe(mapWorkspaceError);
});

const handlers = {
  t3_repo_map: McpToolAccess.reads(handleRepoMap),
  repo_map_subgraph: McpToolAccess.reads(handleSubgraph),
  repo_map_impact_radius: McpToolAccess.reads(handleImpactRadius),
} satisfies McpToolAccess.Handlers<typeof RepoMapToolkit.tools>;

export const layer = McpToolAccess.toLayer(RepoMapToolkit, handlers);
