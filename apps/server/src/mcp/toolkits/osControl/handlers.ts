import {
  INCOGNITO_BROWSER_PROFILE_ID,
  OrchestratorMcpFailure,
  type OsControlActionResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as OsControlService from "../../../osControl/OsControlService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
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
      if (input.action === "browse_web") {
        const check = yield* osControl.checkAndAuditBrowseWeb({
          url: input.url ?? "",
          visible: input.visible,
          ...(context.thread?.threadId !== undefined ? { threadId: context.thread.threadId } : {}),
          isRemote: context.client !== undefined,
          source: "mcp",
        });
        if (!check.ok) {
          return check;
        }
        if (context.thread === undefined) {
          return {
            ...check,
            ok: false,
            outcome: "failed",
            message: "Browse web requires an active thread context.",
          } satisfies OsControlActionResult;
        }
        const brokerOpt = yield* Effect.serviceOption(
          PreviewAutomationBroker.PreviewAutomationBroker,
        );
        if (Option.isNone(brokerOpt)) {
          return {
            ...check,
            ok: false,
            outcome: "failed",
            message: "Server browser is unavailable.",
          } satisfies OsControlActionResult;
        }
        const scope: McpInvocationContext.McpThreadInvocationScope = {
          ...context,
          thread: context.thread,
        };
        const invokeResult = yield* Effect.result(
          brokerOpt.value.invoke({
            scope,
            operation: "open",
            input: {
              url: input.url,
              profileId: INCOGNITO_BROWSER_PROFILE_ID,
              open: input.visible === true,
              show: input.visible === true,
              reuseExistingTab: true,
            },
          }),
        );
        if (invokeResult._tag === "Failure") {
          return {
            ...check,
            ok: false,
            outcome: "failed",
            message:
              invokeResult.failure instanceof Error
                ? invokeResult.failure.message
                : "Failed to open URL in server browser.",
          } satisfies OsControlActionResult;
        }
        return {
          ...check,
          data: {
            tab: invokeResult.success,
            incognito: true,
            visible: input.visible === true,
          },
        } satisfies OsControlActionResult;
      }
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
