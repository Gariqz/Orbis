import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import * as PeerFileService from "../../../peer/PeerFileService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { FilesToolkit } from "./tools.ts";

const handlers = {
  t3_file_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot list workspace files.",
        });
      }
      const peerFiles = yield* PeerFileService.PeerFileService;
      return yield* peerFiles.list(input);
    }),
  ),
  t3_file_search: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot search workspace files.",
        });
      }
      const peerFiles = yield* PeerFileService.PeerFileService;
      return yield* peerFiles.search(input);
    }),
  ),
  t3_file_read: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (!context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot read workspace files.",
        });
      }
      const peerFiles = yield* PeerFileService.PeerFileService;
      return yield* peerFiles.read(input);
    }),
  ),
  t3_file_transfer: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "Credential cannot transfer workspace files.",
        });
      }
      const peerFiles = yield* PeerFileService.PeerFileService;
      return yield* peerFiles.transfer(input);
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof FilesToolkit.tools>;

export const layer = McpToolAccess.toLayer(FilesToolkit, handlers);
