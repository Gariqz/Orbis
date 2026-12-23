import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const OsControlActionKind = Schema.Literals([
  "get_frontmost_app",
  "list_windows",
  "inspect_ui_tree",
  "capture_screenshot",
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
export type OsControlActionKind = typeof OsControlActionKind.Type;

export const OsControlRiskTier = Schema.Literals(["read", "focus_open", "mutate"]);
export type OsControlRiskTier = typeof OsControlRiskTier.Type;

export const OsControlDecision = Schema.Literals(["allow", "ask", "deny"]);
export type OsControlDecision = typeof OsControlDecision.Type;

export const OsControlPermissionPane = Schema.Literals([
  "accessibility",
  "screen-recording",
  "microphone",
  "speech-recognition",
  "automation",
]);
export type OsControlPermissionPane = typeof OsControlPermissionPane.Type;

export const OsControlActionOutcome = Schema.Literals([
  "executed",
  "needs_approval",
  "denied",
  "aborted",
  "failed",
]);
export type OsControlActionOutcome = typeof OsControlActionOutcome.Type;

export const OsControlActionRequest = Schema.Struct({
  action: OsControlActionKind,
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
  isRemote: Schema.optional(Schema.Boolean),
  visible: Schema.optional(Schema.Boolean),
  confirmPowerAction: Schema.optional(Schema.Boolean),
  delaySeconds: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 60 }))),
  threadId: Schema.optional(Schema.String),
  runId: Schema.optional(Schema.String),
  source: Schema.optional(Schema.String),
});
export type OsControlActionRequest = typeof OsControlActionRequest.Type;

export const OsControlActionResult = Schema.Struct({
  ok: Schema.Boolean,
  outcome: OsControlActionOutcome,
  riskTier: OsControlRiskTier,
  decision: OsControlDecision,
  reason: Schema.String,
  data: Schema.optional(Schema.Unknown),
  message: Schema.optional(Schema.String),
  stepIndex: Schema.optional(Schema.Int),
});
export type OsControlActionResult = typeof OsControlActionResult.Type;

export const OsControlInspectResult = Schema.Struct({
  action: OsControlActionKind,
  frontmostApp: Schema.optional(Schema.Unknown),
  windows: Schema.optional(Schema.Array(Schema.Unknown)),
  uiTree: Schema.optional(Schema.Unknown),
  screenshotBase64: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  hasSecureField: Schema.Boolean,
});
export type OsControlInspectResult = typeof OsControlInspectResult.Type;

export const OsControlAuditEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: Schema.NullOr(Schema.String),
  runId: Schema.NullOr(Schema.String),
  stepIndex: NonNegativeInt,
  action: OsControlActionKind,
  riskTier: OsControlRiskTier,
  decision: OsControlDecision,
  targetSummary: Schema.String,
  outcome: OsControlActionOutcome,
  errorMessage: Schema.NullOr(Schema.String),
  source: Schema.String,
  createdAt: Schema.String,
});
export type OsControlAuditEntry = typeof OsControlAuditEntry.Type;

export class OsControlError extends Schema.TaggedError<OsControlError>()("OsControlError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
