import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as OsControlService from "../../../osControl/OsControlService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { OsControlToolkit } from "./tools.ts";

const handlers = {
  t3_os_inspect: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot inspect OS state.",
        });
      }
      const osControl = yield* OsControlService.OsControlService;
      return yield* osControl.execute({
        action: input.action,
        ...(input.appName !== undefined ? { appName: input.appName } : {}),
        ...(context.thread?.threadId !== undefined ? { threadId: context.thread.threadId } : {}),
        isRemote: context.client !== undefined,
        source: "mcp",
      });
    }),
  ),
  t3_os_act: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot run OS actions.",
        });
      }
      const osControl = yield* OsControlService.OsControlService;
      return yield* osControl.execute({
        ...input,
        ...(context.thread?.threadId !== undefined ? { threadId: context.thread.threadId } : {}),
        isRemote: context.client !== undefined,
        source: "mcp",
      });
    }),
  ),
  t3_os_abort: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot abort OS control.",
        });
      }
      const osControl = yield* OsControlService.OsControlService;
      const res = yield* osControl.abortAll();
      const suffix = input.reason?.trim() ? ` (${input.reason.trim()})` : "";
      return {
        aborted: res.aborted,
        message: `OS control aborted immediately.${suffix}`,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof OsControlToolkit.tools>;

export const layer = McpToolAccess.toLayer(OsControlToolkit, handlers);
