import {
  type AutomationMissedRunPolicy,
  type AutomationQuietHours,
  MIN_SCHEDULED_TASK_INTERVAL_MS,
  type ScheduledTaskSchedule,
} from "@t3tools/contracts";
import { nextCronOccurrence } from "@t3tools/shared/cron";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

const MINUTE_MS = 60_000;
const MAX_QUIET_HOURS_SKIP_ITERATIONS = 16;

export function parseTimeOfDay(value: string): { hour: number; minute: number } | null {
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value.trim());
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

function effectiveIntervalMs(everyMs: number): number {
  return Math.max(everyMs, MIN_SCHEDULED_TASK_INTERVAL_MS);
}

function applyOptionalTimeZone(
  dt: DateTime.DateTime,
  timeZone: string | undefined,
): DateTime.DateTime | null {
  const trimmed = timeZone?.trim();
  if (!trimmed) return dt;
  const zone = DateTime.zoneFromString(trimmed);
  if (Option.isNone(zone)) return null;
  return DateTime.setZone(dt, zone.value);
}

function resolveCronTimeZone(
  explicitTimeZone: string | undefined,
  from: DateTime.DateTime,
): string | undefined {
  const trimmed = explicitTimeZone?.trim();
  if (trimmed) return trimmed;
  if (DateTime.isZoned(from) && DateTime.isTimeZoneNamed(from.zone)) {
    return DateTime.zoneToString(from.zone);
  }
  return undefined;
}

function nextFixedTimeOccurrence(
  input: {
    readonly timeOfDay: string;
    readonly weekdays?: ReadonlyArray<number> | undefined;
    readonly timeZone?: string | undefined;
  },
  from: DateTime.DateTime,
): DateTime.DateTime | null {
  const time = parseTimeOfDay(input.timeOfDay);
  if (time === null) return null;
  const zonedFrom = applyOptionalTimeZone(from, input.timeZone);
  if (zonedFrom === null) return null;

  const weekdays = input.weekdays && input.weekdays.length > 0 ? new Set(input.weekdays) : null;
  for (let offset = 0; offset <= 7; offset += 1) {
    // Resolve the wall time afresh: keeping the offset of `from` would pick the
    // repeated fall-back hour once `from` is in it, scheduling the slot twice.
    const candidate = DateTime.mutate(DateTime.add(zonedFrom, { days: offset }), (date) =>
      date.setUTCHours(time.hour, time.minute, 0, 0),
    );
    if (DateTime.toEpochMillis(candidate) <= DateTime.toEpochMillis(zonedFrom)) continue;
    if (weekdays !== null && !weekdays.has(DateTime.toParts(candidate).weekDay)) continue;
    return candidate;
  }
  return null;
}

function nextRawScheduledRunAt(
  schedule: ScheduledTaskSchedule,
  from: DateTime.DateTime,
): DateTime.DateTime | null {
  if (schedule.type === "webhook") return null;
  if (schedule.type === "once") {
    const runAt = DateTime.make(schedule.runAt);
    return Option.isSome(runAt) &&
      DateTime.toEpochMillis(runAt.value) > DateTime.toEpochMillis(from)
      ? runAt.value
      : null;
  }
  if (schedule.type === "interval" || schedule.type === "url_watch") {
    // Intervals advance elapsed time, including across daylight-saving changes.
    return DateTime.addDuration(from, effectiveIntervalMs(schedule.everyMs));
  }
  if (schedule.type === "cron") {
    const tz = resolveCronTimeZone(schedule.timeZone, from);
    const nextMs = nextCronOccurrence(schedule.expression, DateTime.toEpochMillis(from), tz);
    return nextMs === null ? null : DateTime.makeUnsafe(nextMs);
  }
  if (schedule.type === "digest") {
    if (schedule.expression !== undefined) {
      const tz = resolveCronTimeZone(schedule.timeZone, from);
      const nextMs = nextCronOccurrence(schedule.expression, DateTime.toEpochMillis(from), tz);
      return nextMs === null ? null : DateTime.makeUnsafe(nextMs);
    }
    return nextFixedTimeOccurrence(
      {
        timeOfDay: schedule.timeOfDay ?? "09:00",
        weekdays: schedule.weekdays,
        timeZone: schedule.timeZone,
      },
      from,
    );
  }
  return nextFixedTimeOccurrence(schedule, from);
}

export function isInQuietHours(at: DateTime.DateTime, quietHours: AutomationQuietHours): boolean {
  const start = parseTimeOfDay(quietHours.start);
  const end = parseTimeOfDay(quietHours.end);
  if (start === null || end === null) return false;
  const startMin = start.hour * 60 + start.minute;
  const endMin = end.hour * 60 + end.minute;
  if (startMin === endMin) return false;

  const zoned = applyOptionalTimeZone(at, quietHours.timeZone);
  if (zoned === null) return false;
  const parts = DateTime.toParts(zoned);
  const currentMin = parts.hour * 60 + parts.minute;

  if (startMin < endMin) {
    return currentMin >= startMin && currentMin < endMin;
  }
  return currentMin >= startMin || currentMin < endMin;
}

function quietWindowEndAt(
  at: DateTime.DateTime,
  quietHours: AutomationQuietHours,
): DateTime.DateTime {
  const start = parseTimeOfDay(quietHours.start);
  const end = parseTimeOfDay(quietHours.end);
  if (start === null || end === null) return at;
  const zoned = applyOptionalTimeZone(at, quietHours.timeZone);
  if (zoned === null) return at;

  const startMin = start.hour * 60 + start.minute;
  const endMin = end.hour * 60 + end.minute;
  const parts = DateTime.toParts(zoned);
  const currentMin = parts.hour * 60 + parts.minute;
  const dayOffset = startMin > endMin && currentMin >= startMin ? 1 : 0;

  return DateTime.mutate(DateTime.add(zoned, { days: dayOffset }), (date) =>
    date.setUTCHours(end.hour, end.minute, 0, 0),
  );
}

export function nextScheduledRunAt(
  schedule: ScheduledTaskSchedule,
  from: DateTime.DateTime,
  quietHours?: AutomationQuietHours,
): DateTime.DateTime | null {
  let candidate = nextRawScheduledRunAt(schedule, from);
  if (candidate === null || quietHours === undefined) return candidate;
  if (!isInQuietHours(candidate, quietHours)) return candidate;

  if (quietHours.mode === "defer") {
    const windowEnd = quietWindowEndAt(candidate, quietHours);
    return DateTime.toEpochMillis(windowEnd) > DateTime.toEpochMillis(from) ? windowEnd : candidate;
  }

  for (let i = 0; i < MAX_QUIET_HOURS_SKIP_ITERATIONS; i += 1) {
    const windowEnd = quietWindowEndAt(candidate, quietHours);
    const cursor = DateTime.subtractDuration(windowEnd, 1);
    const nextCandidate = nextRawScheduledRunAt(schedule, cursor);
    if (nextCandidate === null) return null;
    if (DateTime.toEpochMillis(nextCandidate) <= DateTime.toEpochMillis(candidate)) {
      return schedule.type === "once" ? null : candidate;
    }
    candidate = nextCandidate;
    if (!isInQuietHours(candidate, quietHours)) {
      return candidate;
    }
  }
  return schedule.type === "once" ? null : candidate;
}

function weekdayKey(weekdays: ReadonlyArray<number> | undefined): string {
  const unique = [...new Set(weekdays ?? [])].toSorted((x, y) => x - y);
  if (unique.length === 0 || unique.length === 7) return "daily";
  return unique.join(",");
}

export function isSameSchedule(a: ScheduledTaskSchedule, b: ScheduledTaskSchedule): boolean {
  if (a.type === "interval") {
    return (
      b.type === "interval" && effectiveIntervalMs(a.everyMs) === effectiveIntervalMs(b.everyMs)
    );
  }
  if (a.type === "url_watch") {
    return (
      b.type === "url_watch" &&
      a.url === b.url &&
      effectiveIntervalMs(a.everyMs) === effectiveIntervalMs(b.everyMs) &&
      (a.extractPath ?? "") === (b.extractPath ?? "") &&
      (a.extractRegex ?? "") === (b.extractRegex ?? "") &&
      (a.alertOnStatusChange ?? false) === (b.alertOnStatusChange ?? false)
    );
  }
  if (a.type === "cron") {
    return (
      b.type === "cron" &&
      a.expression.trim() === b.expression.trim() &&
      (a.timeZone?.trim() ?? "") === (b.timeZone?.trim() ?? "")
    );
  }
  if (a.type === "digest") {
    if (b.type !== "digest") return false;
    const aExpr = a.expression?.trim() ?? "";
    const bExpr = b.expression?.trim() ?? "";
    const timeMatches =
      aExpr.length > 0 && bExpr.length > 0
        ? (a.timeOfDay ?? "") === (b.timeOfDay ?? "")
        : (() => {
            const aTime = parseTimeOfDay(a.timeOfDay ?? "09:00");
            const bTime = parseTimeOfDay(b.timeOfDay ?? "09:00");
            return (
              aTime !== null &&
              bTime !== null &&
              aTime.hour === bTime.hour &&
              aTime.minute === bTime.minute
            );
          })();
    return (
      aExpr === bExpr &&
      timeMatches &&
      weekdayKey(a.weekdays) === weekdayKey(b.weekdays) &&
      (a.timeZone?.trim() ?? "") === (b.timeZone?.trim() ?? "") &&
      (a.includeProjects ?? "task_project") === (b.includeProjects ?? "task_project")
    );
  }
  if (a.type === "webhook") return b.type === "webhook";
  if (a.type === "once") return b.type === "once" && Date.parse(a.runAt) === Date.parse(b.runAt);
  if (b.type !== "fixed_time") return false;
  // Compare parsed times so padded-hour edits do not reschedule pending runs.
  const aTime = parseTimeOfDay(a.timeOfDay);
  const bTime = parseTimeOfDay(b.timeOfDay);
  return (
    aTime !== null &&
    bTime !== null &&
    aTime.hour === bTime.hour &&
    aTime.minute === bTime.minute &&
    weekdayKey(a.weekdays) === weekdayKey(b.weekdays) &&
    (a.timeZone?.trim() ?? "") === (b.timeZone?.trim() ?? "")
  );
}

const MISSED_FIXED_TIME_GRACE_MS = 10 * MINUTE_MS;

export function isMissedFixedTimeRun(
  schedule: ScheduledTaskSchedule,
  dueAt: DateTime.DateTime,
  now: DateTime.DateTime,
  missedRunPolicy: AutomationMissedRunPolicy = "skip",
): boolean {
  if (missedRunPolicy === "catch_up_once") return false;
  if (schedule.type !== "fixed_time" && schedule.type !== "cron" && schedule.type !== "digest") {
    return false;
  }
  return DateTime.toEpochMillis(now) - DateTime.toEpochMillis(dueAt) > MISSED_FIXED_TIME_GRACE_MS;
}
