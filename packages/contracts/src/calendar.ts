import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString, TrimmedString } from "./baseSchemas.ts";

export const CalendarFeedConfig = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  url: TrimmedString.check(Schema.isMaxLength(2048)),
  enabled: Schema.Boolean,
});
export type CalendarFeedConfig = typeof CalendarFeedConfig.Type;

export const CalendarEventItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  feedId: Schema.String,
  feedName: Schema.String,
  uid: Schema.String,
  title: Schema.String,
  description: Schema.String,
  location: Schema.String,
  startAt: Schema.String,
  endAt: Schema.String,
  allDay: Schema.Boolean,
  matchedProject: Schema.NullOr(Schema.String),
});
export type CalendarEventItem = typeof CalendarEventItem.Type;

export const CalendarUpcomingInput = Schema.Struct({
  hoursAhead: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 168 }))),
  refresh: Schema.optional(Schema.Boolean),
});
export type CalendarUpcomingInput = typeof CalendarUpcomingInput.Type;

export const CalendarUpcomingResult = Schema.Struct({
  events: Schema.Array(CalendarEventItem),
  lastSyncedAt: Schema.NullOr(Schema.String),
  briefSummary: Schema.String,
});
export type CalendarUpcomingResult = typeof CalendarUpcomingResult.Type;

export const CalendarRefreshResult = Schema.Struct({
  syncedFeeds: NonNegativeInt,
  eventCount: NonNegativeInt,
  errors: Schema.Array(Schema.String),
});
export type CalendarRefreshResult = typeof CalendarRefreshResult.Type;

export class CalendarError extends Schema.TaggedError<CalendarError>()("CalendarError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export const ProactivePredictionKind = Schema.Literals([
  "spending_spike",
  "recurring_bill",
  "schedule_conflict",
  "pre_meeting_brief",
  "obsidian_followup",
]);
export type ProactivePredictionKind = typeof ProactivePredictionKind.Type;

export const ProactivePredictionItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: ProactivePredictionKind,
  title: Schema.String,
  detail: Schema.String,
  severity: Schema.Literals(["info", "warn"]),
  suggestedAction: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  dismissedAt: Schema.NullOr(Schema.String),
});
export type ProactivePredictionItem = typeof ProactivePredictionItem.Type;

export const ProactivePredictionsListInput = Schema.Struct({
  includeDismissed: Schema.optional(Schema.Boolean),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type ProactivePredictionsListInput = typeof ProactivePredictionsListInput.Type;

export const ProactivePredictionsListResult = Schema.Struct({
  items: Schema.Array(ProactivePredictionItem),
});
export type ProactivePredictionsListResult = typeof ProactivePredictionsListResult.Type;

export const ProactivePredictionDismissInput = Schema.Struct({
  id: TrimmedNonEmptyString,
});
export type ProactivePredictionDismissInput = typeof ProactivePredictionDismissInput.Type;

export const ProactivePredictionDismissResult = Schema.Struct({
  dismissed: Schema.Boolean,
});
export type ProactivePredictionDismissResult = typeof ProactivePredictionDismissResult.Type;

export class ProactivePredictionError extends Schema.TaggedError<ProactivePredictionError>()(
  "ProactivePredictionError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
