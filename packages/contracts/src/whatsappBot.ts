import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const WhatsAppAutoReplyMode = Schema.Literals([
  "off",
  "draft-approval",
  "auto-reply",
  "away-only",
]);
export type WhatsAppAutoReplyMode = typeof WhatsAppAutoReplyMode.Type;

export const WhatsAppPersonaPreset = Schema.Literals([
  "personal-assistant",
  "customer-support",
  "out-of-office",
  "lead-capture",
  "custom",
]);
export type WhatsAppPersonaPreset = typeof WhatsAppPersonaPreset.Type;

export const WhatsAppVoiceNoteReplyMode = Schema.Literals(["mirror", "text-only", "always-voice"]);
export type WhatsAppVoiceNoteReplyMode = typeof WhatsAppVoiceNoteReplyMode.Type;

export const WhatsAppFaqMatchMode = Schema.Literals(["contains", "exact", "regex"]);
export type WhatsAppFaqMatchMode = typeof WhatsAppFaqMatchMode.Type;

export const WhatsAppDraftStatus = Schema.Literals([
  "pending",
  "escalated",
  "approved",
  "dismissed",
]);
export type WhatsAppDraftStatus = typeof WhatsAppDraftStatus.Type;

export const WhatsAppDraftSource = Schema.Literals(["faq", "ai", "escalation", "manual"]);
export type WhatsAppDraftSource = typeof WhatsAppDraftSource.Type;

export const WhatsAppInboxDirection = Schema.Literals(["in", "out"]);
export type WhatsAppInboxDirection = typeof WhatsAppInboxDirection.Type;

export const WhatsAppInboxMessageType = Schema.Literals([
  "text",
  "audio",
  "image",
  "document",
  "other",
]);
export type WhatsAppInboxMessageType = typeof WhatsAppInboxMessageType.Type;

export const WhatsAppContactRule = Schema.Struct({
  id: TrimmedNonEmptyString,
  contactMatch: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  mode: WhatsAppAutoReplyMode,
  label: Schema.optional(Schema.String.check(Schema.isMaxLength(120))),
  customInstructions: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
});
export type WhatsAppContactRule = typeof WhatsAppContactRule.Type;

export const WhatsAppFaqRule = Schema.Struct({
  id: TrimmedNonEmptyString,
  keywords: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(120))).check(
    Schema.isMaxLength(24),
  ),
  matchMode: WhatsAppFaqMatchMode,
  replyText: TrimmedNonEmptyString.check(Schema.isMaxLength(2000)),
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type WhatsAppFaqRule = typeof WhatsAppFaqRule.Type;

export const WhatsAppAwaySchedule = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  startHour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(22)),
  ),
  endHour: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 23 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(8)),
  ),
  respectCalendarBusy: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
});
export type WhatsAppAwaySchedule = typeof WhatsAppAwaySchedule.Type;
const DEFAULT_WHATSAPP_AWAY_SCHEDULE: WhatsAppAwaySchedule = Schema.decodeSync(
  WhatsAppAwaySchedule,
)({});

const DEFAULT_WHATSAPP_ESCALATION_KEYWORDS = [
  "otp",
  "transfer",
  "rekening",
  "refund",
  "urgent",
  "marah",
  "komplain",
  "password",
  "pin",
] as const;

export const WhatsAppAutoReplyConfig = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  defaultMode: WhatsAppAutoReplyMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("draft-approval" as const)),
  ),
  allowGroups: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  personaPreset: WhatsAppPersonaPreset.pipe(
    Schema.withDecodingDefault(Effect.succeed("personal-assistant" as const)),
  ),
  customPersonaPrompt: Schema.String.check(Schema.isMaxLength(2000)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  debounceMs: Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 15000 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(3500)),
  ),
  humanTakeoverCooldownMinutes: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: 240 }),
  ).pipe(Schema.withDecodingDefault(Effect.succeed(15))),
  maxRepliesPerContactPerHour: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 })).pipe(
    Schema.withDecodingDefault(Effect.succeed(12)),
  ),
  awaySchedule: WhatsAppAwaySchedule.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_WHATSAPP_AWAY_SCHEDULE)),
  ),
  voiceNoteReplyMode: WhatsAppVoiceNoteReplyMode.pipe(
    Schema.withDecodingDefault(Effect.succeed("mirror" as const)),
  ),
  escalationKeywords: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(80)))
    .check(Schema.isMaxLength(100))
    .pipe(Schema.withDecodingDefault(Effect.succeed([...DEFAULT_WHATSAPP_ESCALATION_KEYWORDS]))),
  useObsidianKnowledge: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  faqRules: Schema.Array(WhatsAppFaqRule)
    .check(Schema.isMaxLength(100))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  contactRules: Schema.Array(WhatsAppContactRule)
    .check(Schema.isMaxLength(200))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type WhatsAppAutoReplyConfig = typeof WhatsAppAutoReplyConfig.Type;

export const DEFAULT_WHATSAPP_AUTO_REPLY: WhatsAppAutoReplyConfig = Schema.decodeSync(
  WhatsAppAutoReplyConfig,
)({});

export const WhatsAppInboxMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  jid: TrimmedNonEmptyString,
  contactName: Schema.String,
  isGroup: Schema.Boolean,
  direction: WhatsAppInboxDirection,
  messageType: WhatsAppInboxMessageType,
  body: Schema.String,
  mediaSummary: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type WhatsAppInboxMessage = typeof WhatsAppInboxMessage.Type;

export const WhatsAppContactState = Schema.Struct({
  jid: TrimmedNonEmptyString,
  contactName: Schema.String,
  pausedUntil: Schema.NullOr(Schema.String),
  manualPause: Schema.Boolean,
  repliesInWindow: NonNegativeInt,
  lastIncomingAt: Schema.NullOr(Schema.String),
  lastReplyAt: Schema.NullOr(Schema.String),
  updatedAt: Schema.String,
});
export type WhatsAppContactState = typeof WhatsAppContactState.Type;

export const WhatsAppDraftReply = Schema.Struct({
  id: TrimmedNonEmptyString,
  jid: TrimmedNonEmptyString,
  contactName: Schema.String,
  incomingSummary: Schema.String,
  draftText: Schema.String,
  replyAsVoice: Schema.Boolean,
  source: WhatsAppDraftSource,
  status: WhatsAppDraftStatus,
  escalationReason: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  resolvedAt: Schema.NullOr(Schema.String),
});
export type WhatsAppDraftReply = typeof WhatsAppDraftReply.Type;

export const WhatsAppInboxListInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  jid: Schema.optional(TrimmedNonEmptyString),
});
export type WhatsAppInboxListInput = typeof WhatsAppInboxListInput.Type;

export const WhatsAppInboxListResult = Schema.Struct({
  messages: Schema.Array(WhatsAppInboxMessage),
  contacts: Schema.Array(WhatsAppContactState),
  globalPaused: Schema.Boolean,
  pendingDraftCount: NonNegativeInt,
  escalatedDraftCount: NonNegativeInt,
});
export type WhatsAppInboxListResult = typeof WhatsAppInboxListResult.Type;

export const WhatsAppDraftsListInput = Schema.Struct({
  status: Schema.optional(Schema.Union([WhatsAppDraftStatus, Schema.Literal("all")])),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type WhatsAppDraftsListInput = typeof WhatsAppDraftsListInput.Type;

export const WhatsAppDraftsListResult = Schema.Struct({
  drafts: Schema.Array(WhatsAppDraftReply),
  globalPaused: Schema.Boolean,
});
export type WhatsAppDraftsListResult = typeof WhatsAppDraftsListResult.Type;

export const WhatsAppDraftApproveInput = Schema.Struct({
  draftId: TrimmedNonEmptyString,
  editedText: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(4000))),
  sendAsVoice: Schema.optional(Schema.Boolean),
});
export type WhatsAppDraftApproveInput = typeof WhatsAppDraftApproveInput.Type;

export const WhatsAppDraftApproveResult = Schema.Struct({
  draft: WhatsAppDraftReply,
  sent: Schema.Boolean,
});
export type WhatsAppDraftApproveResult = typeof WhatsAppDraftApproveResult.Type;

export const WhatsAppDraftDismissInput = Schema.Struct({
  draftId: TrimmedNonEmptyString,
});
export type WhatsAppDraftDismissInput = typeof WhatsAppDraftDismissInput.Type;

export const WhatsAppDraftDismissResult = Schema.Struct({
  draft: WhatsAppDraftReply,
});
export type WhatsAppDraftDismissResult = typeof WhatsAppDraftDismissResult.Type;

export const WhatsAppContactTakeoverInput = Schema.Struct({
  jid: TrimmedNonEmptyString,
  paused: Schema.Boolean,
  durationMinutes: Schema.optional(
    Schema.NullOr(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1440 }))),
  ),
  contactName: Schema.optional(Schema.String.check(Schema.isMaxLength(160))),
});
export type WhatsAppContactTakeoverInput = typeof WhatsAppContactTakeoverInput.Type;

export const WhatsAppContactTakeoverResult = Schema.Struct({
  contact: WhatsAppContactState,
});
export type WhatsAppContactTakeoverResult = typeof WhatsAppContactTakeoverResult.Type;

export const WhatsAppBotSetGlobalPauseInput = Schema.Struct({
  paused: Schema.Boolean,
});
export type WhatsAppBotSetGlobalPauseInput = typeof WhatsAppBotSetGlobalPauseInput.Type;

export const WhatsAppBotSetGlobalPauseResult = Schema.Struct({
  globalPaused: Schema.Boolean,
});
export type WhatsAppBotSetGlobalPauseResult = typeof WhatsAppBotSetGlobalPauseResult.Type;

export class WhatsAppBotError extends Schema.TaggedError<WhatsAppBotError>()("WhatsAppBotError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}
