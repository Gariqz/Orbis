import {
  MemoryProposalKind,
  MemoryRetrieveInput,
  MemoryRetrieveResult,
  MemoryScope,
  MemoryServiceError,
  OrchestratorMcpFailure,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as SelfImprovingMemoryService from "../../../workspace/SelfImprovingMemoryService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  SelfImprovingMemoryService.SelfImprovingMemoryService,
];

const MemoryToolFailure = Schema.Union([MemoryServiceError, OrchestratorMcpFailure]);

export const MemorySearchInput = Schema.Struct({
  query: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(500)),
  projectName: Schema.optional(Schema.String),
  maxChars: MemoryRetrieveInput.fields.maxChars,
});
export type MemorySearchInput = typeof MemorySearchInput.Type;

export const MemorySaveInput = Schema.Struct({
  kind: MemoryProposalKind,
  title: TrimmedNonEmptyString,
  content: TrimmedNonEmptyString,
  projectName: Schema.optional(Schema.String),
  scope: Schema.optional(MemoryScope),
  supersedesId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type MemorySaveInput = typeof MemorySaveInput.Type;

export const MemorySaveResult = Schema.Struct({
  ok: Schema.Boolean,
  queued: Schema.Boolean,
  targetFile: Schema.String,
  id: Schema.String,
});
export type MemorySaveResult = typeof MemorySaveResult.Type;

const MemorySearchTool = Tool.make("t3_memory_search", {
  description: "Search Obsidian memory notes.",
  parameters: MemorySearchInput,
  success: MemoryRetrieveResult,
  failure: MemoryToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Search memory")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MemorySaveTool = Tool.make("t3_memory_save", {
  description: "Save or queue a memory note or skill.",
  parameters: MemorySaveInput,
  success: MemorySaveResult,
  failure: MemoryToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Save memory")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const MemoryToolkit = Toolkit.make(MemorySearchTool, MemorySaveTool);
