import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as SelfImprovingMemoryService from "../../../workspace/SelfImprovingMemoryService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { MemoryToolkit } from "./tools.ts";

const handlers = {
  t3_memory_search: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot search memory.",
        });
      }
      const memory = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
      return yield* memory.retrieveContext({
        projectName: input.projectName ?? "",
        query: input.query,
        ...(input.maxChars !== undefined ? { maxChars: input.maxChars } : {}),
      });
    }),
  ),
  t3_memory_save: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot save memory.",
        });
      }
      const memory = yield* SelfImprovingMemoryService.SelfImprovingMemoryService;
      return yield* memory.saveMemory(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MemoryToolkit.tools>;

export const layer = McpToolAccess.toLayer(MemoryToolkit, handlers);
