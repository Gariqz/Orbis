import {
  LifeCaptureAddInput,
  LifeCaptureAddResult,
  LifeCaptureError,
  LifeCaptureRecapInput,
  LifeCaptureRecapResult,
  LifeCaptureUndoInput,
  LifeCaptureUndoResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as LifeCaptureService from "../../../life/LifeCaptureService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [
  McpInvocationContext.McpInvocationContext,
  LifeCaptureService.LifeCaptureService,
];

const LifeToolFailure = Schema.Union([LifeCaptureError, OrchestratorMcpFailure]);

const LifeCaptureTool = Tool.make("t3_life_capture", {
  description: "Capture personal expense/income/schedule/job/idea/journal to SQLite + Obsidian.",
  parameters: LifeCaptureAddInput,
  success: LifeCaptureAddResult,
  failure: LifeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Capture life note")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const LifeRecapTool = Tool.make("t3_life_recap", {
  description: "Exact SQL financial/schedule/project recap.",
  parameters: LifeCaptureRecapInput,
  success: LifeCaptureRecapResult,
  failure: LifeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Life recap")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const LifeUndoTool = Tool.make("t3_life_undo", {
  description: "Undo a capture by id or latest.",
  parameters: LifeCaptureUndoInput,
  success: LifeCaptureUndoResult,
  failure: LifeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Undo life capture")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const LifeToolkit = Toolkit.make(LifeCaptureTool, LifeRecapTool, LifeUndoTool);
