import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const LifeCaptureId = TrimmedNonEmptyString.pipe(Schema.brand("LifeCaptureId"));
export type LifeCaptureId = typeof LifeCaptureId.Type;

export const LifeCaptureKind = Schema.Literals([
  "expense",
  "income",
  "schedule",
  "job_update",
  "idea",
  "decision",
  "journal",
  "unsorted",
]);
export type LifeCaptureKind = typeof LifeCaptureKind.Type;

export const LifeCaptureSource = Schema.Literals([
  "whatsapp",
  "telegram",
  "discord",
  "slack",
  "http_voice",
  "http_text",
  "web",
  "mobile",
  "mcp",
]);
export type LifeCaptureSource = typeof LifeCaptureSource.Type;

export const LifeCapturePeriod = Schema.Literals(["today", "week", "month", "all"]);
export type LifeCapturePeriod = typeof LifeCapturePeriod.Type;

export const LifeCaptureEntry = Schema.Struct({
  id: LifeCaptureId,
  kind: LifeCaptureKind,
  title: Schema.String,
  rawText: Schema.String,
  amount: Schema.NullOr(Schema.Number),
  currency: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.String),
  projectName: Schema.NullOr(Schema.String),
  dueAt: Schema.NullOr(Schema.String),
  obsidianPath: Schema.String,
  confidence: Schema.Number,
  source: LifeCaptureSource,
  scheduledTaskId: Schema.NullOr(Schema.String),
  undoneAt: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
});
export type LifeCaptureEntry = typeof LifeCaptureEntry.Type;

export const LifeCaptureAddInput = Schema.Struct({
  text: TrimmedNonEmptyString,
  source: Schema.optional(LifeCaptureSource),
  projectHint: Schema.optional(Schema.String),
  currencyOverride: Schema.optional(Schema.String),
  timeZone: Schema.optional(Schema.String),
});
export type LifeCaptureAddInput = typeof LifeCaptureAddInput.Type;

export const LifeCaptureAddResult = Schema.Struct({
  entry: LifeCaptureEntry,
  createdReminderId: Schema.NullOr(Schema.String),
  summary: Schema.String,
  needsConfirmation: Schema.Boolean,
});
export type LifeCaptureAddResult = typeof LifeCaptureAddResult.Type;

export const LifeCaptureRecapInput = Schema.Struct({
  period: LifeCapturePeriod,
  kind: Schema.optional(LifeCaptureKind),
  projectName: Schema.optional(Schema.String),
  currency: Schema.optional(Schema.String),
  dateFrom: Schema.optional(Schema.String),
  dateTo: Schema.optional(Schema.String),
});
export type LifeCaptureRecapInput = typeof LifeCaptureRecapInput.Type;

export const LifeCaptureCurrencyTotal = Schema.Struct({
  currency: Schema.String,
  income: Schema.Number,
  expense: Schema.Number,
  net: Schema.Number,
  count: Schema.Int,
});
export type LifeCaptureCurrencyTotal = typeof LifeCaptureCurrencyTotal.Type;

export const LifeCaptureCategoryTotal = Schema.Struct({
  category: Schema.String,
  currency: Schema.String,
  total: Schema.Number,
  count: Schema.Int,
});
export type LifeCaptureCategoryTotal = typeof LifeCaptureCategoryTotal.Type;

export const LifeCaptureRecapResult = Schema.Struct({
  period: LifeCapturePeriod,
  dateFrom: Schema.String,
  dateTo: Schema.String,
  totalsByCurrency: Schema.Array(LifeCaptureCurrencyTotal),
  topExpenseCategories: Schema.Array(LifeCaptureCategoryTotal),
  upcomingSchedules: Schema.Array(LifeCaptureEntry),
  recentEntries: Schema.Array(LifeCaptureEntry),
  markdownSummary: Schema.String,
});
export type LifeCaptureRecapResult = typeof LifeCaptureRecapResult.Type;

export const LifeCaptureListInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
  kind: Schema.optional(LifeCaptureKind),
  projectName: Schema.optional(Schema.String),
  includeUndone: Schema.optional(Schema.Boolean),
});
export type LifeCaptureListInput = typeof LifeCaptureListInput.Type;

export const LifeCaptureListResult = Schema.Struct({
  entries: Schema.Array(LifeCaptureEntry),
});
export type LifeCaptureListResult = typeof LifeCaptureListResult.Type;

export const LifeCaptureUndoInput = Schema.Struct({
  id: Schema.optional(Schema.String),
});
export type LifeCaptureUndoInput = typeof LifeCaptureUndoInput.Type;

export const LifeCaptureUndoResult = Schema.Struct({
  ok: Schema.Boolean,
  undoneId: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type LifeCaptureUndoResult = typeof LifeCaptureUndoResult.Type;

export const LifeCaptureMoveInput = Schema.Struct({
  id: LifeCaptureId,
  targetKind: Schema.optional(LifeCaptureKind),
  targetProjectName: Schema.optional(Schema.NullOr(Schema.String)),
  targetCategory: Schema.optional(Schema.NullOr(Schema.String)),
});
export type LifeCaptureMoveInput = typeof LifeCaptureMoveInput.Type;

export const LifeCaptureMoveResult = Schema.Struct({
  entry: LifeCaptureEntry,
  previousObsidianPath: Schema.String,
  learnedRulePattern: Schema.NullOr(Schema.String),
});
export type LifeCaptureMoveResult = typeof LifeCaptureMoveResult.Type;

export class LifeCaptureError extends Schema.TaggedError<LifeCaptureError>()("LifeCaptureError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const TimeTravelRecallSource = Schema.Literals([
  "obsidian_memory",
  "life_capture",
  "work_context",
  "calendar",
  "thread",
]);
export type TimeTravelRecallSource = typeof TimeTravelRecallSource.Type;

export const TimeTravelRecallHit = Schema.Struct({
  id: TrimmedNonEmptyString,
  source: TimeTravelRecallSource,
  title: Schema.String,
  snippet: Schema.String,
  timestamp: Schema.NullOr(Schema.String),
  reference: Schema.NullOr(Schema.String),
  score: Schema.Number,
});
export type TimeTravelRecallHit = typeof TimeTravelRecallHit.Type;

export const TimeTravelRecallInput = Schema.Struct({
  query: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  sources: Schema.optional(Schema.Array(TimeTravelRecallSource)),
});
export type TimeTravelRecallInput = typeof TimeTravelRecallInput.Type;

export const TimeTravelRecallResult = Schema.Struct({
  query: Schema.String,
  hits: Schema.Array(TimeTravelRecallHit),
  elapsedMs: NonNegativeInt,
});
export type TimeTravelRecallResult = typeof TimeTravelRecallResult.Type;

export const DailyBriefInput = Schema.Struct({
  language: Schema.optional(Schema.Literals(["auto", "id", "en"])),
  hoursAhead: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 72 }))),
});
export type DailyBriefInput = typeof DailyBriefInput.Type;

export const DailyBriefResult = Schema.Struct({
  spokenText: Schema.String,
  markdownSummary: Schema.String,
  upcomingEventCount: NonNegativeInt,
  activeAlertCount: NonNegativeInt,
  generatedAt: Schema.String,
});
export type DailyBriefResult = typeof DailyBriefResult.Type;

export const ClipboardHandoffItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: Schema.String,
  sourceDevice: Schema.String,
  redactedCategories: Schema.Array(Schema.String),
  createdAt: Schema.String,
  expiresAt: Schema.String,
});
export type ClipboardHandoffItem = typeof ClipboardHandoffItem.Type;

export const ClipboardPushInput = Schema.Struct({
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(32_000)),
  sourceDevice: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(80))),
  ttlMinutes: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 60 }))),
});
export type ClipboardPushInput = typeof ClipboardPushInput.Type;

export const ClipboardPushResult = Schema.Struct({
  item: ClipboardHandoffItem,
});
export type ClipboardPushResult = typeof ClipboardPushResult.Type;

export const ClipboardLatestInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 20 }))),
});
export type ClipboardLatestInput = typeof ClipboardLatestInput.Type;

export const ClipboardLatestResult = Schema.Struct({
  items: Schema.Array(ClipboardHandoffItem),
});
export type ClipboardLatestResult = typeof ClipboardLatestResult.Type;

export class ClipboardHandoffError extends Schema.TaggedError<ClipboardHandoffError>()(
  "ClipboardHandoffError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const MarkBillPaidInput = Schema.Struct({
  predictionId: TrimmedNonEmptyString,
  amount: Schema.optional(Schema.Number),
  currency: Schema.optional(TrimmedNonEmptyString),
  title: Schema.optional(TrimmedNonEmptyString),
});
export type MarkBillPaidInput = typeof MarkBillPaidInput.Type;

export const MarkBillPaidResult = Schema.Struct({
  dismissed: Schema.Boolean,
  captureId: Schema.NullOr(Schema.String),
  message: Schema.String,
});
export type MarkBillPaidResult = typeof MarkBillPaidResult.Type;
