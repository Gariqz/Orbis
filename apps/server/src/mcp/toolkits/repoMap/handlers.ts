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
  function* () {
    const scope = yield* McpInvocationContext.McpInvocationContext;
    const threadScope = yield* McpInvocationContext.requireThreadScope(scope, "t3_repo_map");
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

const handlers = {
  t3_repo_map: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const workspaceRoot =
        input.workspaceRoot !== undefined
          ? input.workspaceRoot
          : yield* resolveCallingWorkspaceRoot();
      const repoMap = yield* RepoMapService.RepoMapService;
      const result = yield* repoMap
        .getRepoMap({
          workspaceRoot,
          ...(input.maxChars !== undefined ? { maxChars: input.maxChars } : {}),
        })
        .pipe(
          Effect.catchTags({
            RepoMapWorkspaceError: (error) =>
              Effect.fail(
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: error.message,
                }),
              ),
          }),
        );
      return {
        workspaceRoot: result.workspaceRoot,
        map: result.map,
        fileCount: result.fileCount,
        truncated: result.truncated,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof RepoMapToolkit.tools>;

export const layer = McpToolAccess.toLayer(RepoMapToolkit, handlers);
