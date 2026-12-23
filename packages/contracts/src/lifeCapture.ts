import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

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
