import { OrchestratorMcpFailure, OsControlActionResult, OsControlError } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as OsControlService from "../../../osControl/OsControlService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext.McpInvocationContext, OsControlService.OsControlService];

const OsControlToolFailure = Schema.Union([OsControlError, OrchestratorMcpFailure]);

const OsInspectAction = Schema.Literals([
  "get_frontmost_app",
  "list_windows",
  "inspect_ui_tree",
  "capture_screenshot",
]);

const OsActAction = Schema.Literals([
  "open_app",
  "close_app",
  "open_url",
  "browse_web",
  "focus_window",
  "scroll",
  "click",
  "type_text",
  "press_key",
  "run_shortcut",
  "lock_screen",
  "sleep_device",
  "shutdown_device",
  "restart_device",
]);

const OsInspectInput = Schema.Struct({
  action: OsInspectAction,
  appName: Schema.optional(Schema.String),
});

const OsActInput = Schema.Struct({
  action: OsActAction,
  appName: Schema.optional(Schema.String),
  windowTitle: Schema.optional(Schema.String),
  url: Schema.optional(Schema.String),
  text: Schema.optional(Schema.String),
  key: Schema.optional(Schema.String),
  modifiers: Schema.optional(Schema.Array(Schema.String)),
  x: Schema.optional(Schema.Number),
  y: Schema.optional(Schema.Number),
  deltaY: Schema.optional(Schema.Number),
  shortcutName: Schema.optional(Schema.String),
  isSecureField: Schema.optional(Schema.Boolean),
  visible: Schema.optional(Schema.Boolean),
  confirmPowerAction: Schema.optional(Schema.Boolean),
  delaySeconds: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 60 }))),
});

const OsAbortInput = Schema.Struct({
  reason: Schema.optional(Schema.String),
});

const OsAbortResult = Schema.Struct({
  aborted: Schema.Boolean,
  message: Schema.String,
});

const OsInspectTool = Tool.make("t3_os_inspect", {
  description: "Inspect frontmost app, windows, UI tree, or screenshot.",
  parameters: OsInspectInput,
  success: OsControlActionResult,
  failure: OsControlToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Inspect OS")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OsActTool = Tool.make("t3_os_act", {
  description: "Run OS GUI, app, incognito browse, or power action.",
  parameters: OsActInput,
  success: OsControlActionResult,
  failure: OsControlToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "OS action")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OsAbortTool = Tool.make("t3_os_abort", {
  description: "Emergency kill-switch stopping OS actions immediately.",
  parameters: OsAbortInput,
  success: OsAbortResult,
  failure: OsControlToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Abort OS control")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, true)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OsControlToolkit = Toolkit.make(OsInspectTool, OsActTool, OsAbortTool);
