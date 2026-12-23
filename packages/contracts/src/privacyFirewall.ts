import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const PrivacyZone = Schema.Literals(["never_read", "work_allowlist", "self_capture"]);
export type PrivacyZone = typeof PrivacyZone.Type;

export const PrivacyAuditAction = Schema.Literals([
  "allowed",
  "redacted",
  "blocked_never_read",
  "blocked_unlisted",
  "paused",
]);
export type PrivacyAuditAction = typeof PrivacyAuditAction.Type;

export const PrivacyAuditSource = Schema.Literals([
  "whatsapp",
  "telegram",
  "discord",
  "slack",
  "life_capture",
  "calendar",
  "http_voice",
  "http_text",
  "memory",
]);
export type PrivacyAuditSource = typeof PrivacyAuditSource.Type;

export const PrivacyAuditEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  source: PrivacyAuditSource,
  zone: PrivacyZone,
  action: PrivacyAuditAction,
  senderLabel: Schema.String,
  redactedCategories: Schema.Array(Schema.String),
  summary: Schema.String,
  createdAt: Schema.String,
});
export type PrivacyAuditEntry = typeof PrivacyAuditEntry.Type;

export const PrivacyAuditListInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  source: Schema.optional(PrivacyAuditSource),
  action: Schema.optional(PrivacyAuditAction),
});
export type PrivacyAuditListInput = typeof PrivacyAuditListInput.Type;

export const PrivacyAuditListResult = Schema.Struct({
  entries: Schema.Array(PrivacyAuditEntry),
  paused: Schema.Boolean,
  pausedUntil: Schema.NullOr(Schema.String),
  totalToday: NonNegativeInt,
});
export type PrivacyAuditListResult = typeof PrivacyAuditListResult.Type;

export const PrivacyPurgeInput = Schema.Struct({
  scope: Schema.Literals(["audit", "work_context", "all_today"]),
});
export type PrivacyPurgeInput = typeof PrivacyPurgeInput.Type;

export const PrivacyPurgeResult = Schema.Struct({
  deletedAuditRows: NonNegativeInt,
  deletedContextRows: NonNegativeInt,
  message: Schema.String,
});
export type PrivacyPurgeResult = typeof PrivacyPurgeResult.Type;

export const PrivacySetPausedInput = Schema.Struct({
  paused: Schema.Boolean,
  durationMinutes: Schema.optional(
    Schema.Int.check(Schema.isBetween({ minimum: 5, maximum: 1440 })),
  ),
});
export type PrivacySetPausedInput = typeof PrivacySetPausedInput.Type;

export const PrivacySetPausedResult = Schema.Struct({
  paused: Schema.Boolean,
  pausedUntil: Schema.NullOr(Schema.String),
});
export type PrivacySetPausedResult = typeof PrivacySetPausedResult.Type;

export class PrivacyFirewallError extends Schema.TaggedError<PrivacyFirewallError>()(
  "PrivacyFirewallError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
