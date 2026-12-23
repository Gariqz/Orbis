import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as LifeCaptureService from "../../../life/LifeCaptureService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { LifeToolkit } from "./tools.ts";

const handlers = {
  t3_life_capture: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot capture life entries.",
        });
      }
      const life = yield* LifeCaptureService.LifeCaptureService;
      return yield* life.capture({
        ...input,
        source: input.source ?? "mcp",
      });
    }),
  ),
  t3_life_recap: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot read life recaps.",
        });
      }
      const life = yield* LifeCaptureService.LifeCaptureService;
      return yield* life.recap(input);
    }),
  ),
  t3_life_undo: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot undo life captures.",
        });
      }
      const life = yield* LifeCaptureService.LifeCaptureService;
      return yield* life.undo(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof LifeToolkit.tools>;

export const layer = McpToolAccess.toLayer(LifeToolkit, handlers);
