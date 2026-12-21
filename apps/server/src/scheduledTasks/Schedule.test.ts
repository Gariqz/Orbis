import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";

import {
  isInQuietHours,
  isMissedFixedTimeRun,
  isSameSchedule,
  nextScheduledRunAt,
} from "./Schedule.ts";

describe("scheduled task schedule calculation", () => {
  it("skips to the next matching fixed-time weekday", () => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      DateTime.makeZonedUnsafe(
        {
          year: 2026,
          month: 7,
          day: 3,
          hour: 10,
          minute: 0,
          second: 0,
          millisecond: 0,
        },
        { timeZone: "America/Los_Angeles", adjustForTimeZone: true },
      ),
    );
    const parts = next ? DateTime.toParts(next) : null;
    expect(parts?.weekDay).toBe(1);
    expect(parts?.hour).toBe(9);
    expect(parts?.minute).toBe(0);
  });

  it.each([
    { from: "2026-11-01T05:00:00.000Z", expected: "2026-11-01T05:30:00.000Z" },
    { from: "2026-11-01T05:31:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
    { from: "2026-11-01T06:00:00.000Z", expected: "2026-11-08T06:30:00.000Z" },
  ])("schedules a repeated fall-back time once from $from", ({ from, expected }) => {
    const next = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "01:30", weekdays: [0] },
      DateTime.makeZonedUnsafe(from, { timeZone: "America/New_York" }),
    );
    expect(next ? DateTime.formatIso(next) : null).toBe(expected);
  });

  it("compares schedules structurally", () => {
    expect(
      isSameSchedule(
        { type: "once", runAt: "2026-11-01T03:00:00-05:00" },
        { type: "once", runAt: "2026-11-01T08:00:00.000Z" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 60_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 30_000 }),
    ).toBe(true);
    expect(
      isSameSchedule({ type: "interval", everyMs: 60_000 }, { type: "interval", everyMs: 120_000 }),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [5, 1] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 5, 5] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [0, 1, 2, 3, 4, 5, 6] },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [] },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2] },
        { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 3] },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "fixed_time", timeOfDay: "09:00" },
        { type: "fixed_time", timeOfDay: "09:30" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "interval", everyMs: 60_000 },
        { type: "fixed_time", timeOfDay: "09:00" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "cron", expression: "0 9 * * 1-5", timeZone: "UTC" },
        { type: "cron", expression: "0 9 * * 1-5", timeZone: "UTC" },
      ),
    ).toBe(true);
    expect(
      isSameSchedule(
        { type: "cron", expression: "0 9 * * 1-5", timeZone: "UTC" },
        { type: "cron", expression: "0 9 * * 1-5", timeZone: "America/New_York" },
      ),
    ).toBe(false);
    expect(
      isSameSchedule(
        { type: "url_watch", url: "https://example.com", everyMs: 60_000 },
        { type: "url_watch", url: "https://example.com", everyMs: 60_000 },
      ),
    ).toBe(true);
  });

  it("supports cron, url_watch, digest, and fixed_time.timeZone schedules", () => {
    const from = DateTime.makeUnsafe("2026-07-03T10:00:00.000Z");

    const cronNext = nextScheduledRunAt(
      { type: "cron", expression: "30 9 * * *", timeZone: "America/New_York" },
      from,
    );
    expect(cronNext ? DateTime.formatIso(DateTime.toUtc(cronNext)) : null).toBe(
      "2026-07-03T13:30:00.000Z",
    );

    const fixedTzNext = nextScheduledRunAt(
      { type: "fixed_time", timeOfDay: "09:00", timeZone: "America/New_York" },
      from,
    );
    expect(fixedTzNext ? DateTime.formatIso(DateTime.toUtc(fixedTzNext)) : null).toBe(
      "2026-07-03T13:00:00.000Z",
    );

    const watchNext = nextScheduledRunAt(
      { type: "url_watch", url: "https://example.com/status", everyMs: 120_000 },
      from,
    );
    expect(watchNext ? DateTime.formatIso(DateTime.toUtc(watchNext)) : null).toBe(
      "2026-07-03T10:02:00.000Z",
    );

    const digestCronNext = nextScheduledRunAt(
      { type: "digest", expression: "0 12 * * *", timeZone: "UTC" },
      from,
    );
    expect(digestCronNext ? DateTime.formatIso(DateTime.toUtc(digestCronNext)) : null).toBe(
      "2026-07-03T12:00:00.000Z",
    );
  });

  it("handles quietHours skip/defer and missedRunPolicy", () => {
    const night = DateTime.makeUnsafe("2026-07-03T23:30:00.000Z");
    const quiet = { start: "22:00", end: "07:00", timeZone: "UTC" } as const;

    expect(isInQuietHours(night, quiet)).toBe(true);
    expect(isInQuietHours(DateTime.makeUnsafe("2026-07-03T07:00:00.000Z"), quiet)).toBe(false);

    const deferred = nextScheduledRunAt({ type: "interval", everyMs: 60_000 }, night, {
      ...quiet,
      mode: "defer",
    });
    expect(deferred ? DateTime.formatIso(DateTime.toUtc(deferred)) : null).toBe(
      "2026-07-04T07:00:00.000Z",
    );

    const skipped = nextScheduledRunAt(
      { type: "cron", expression: "*/30 * * * *", timeZone: "UTC" },
      night,
      { ...quiet, mode: "skip" },
    );
    expect(skipped ? DateTime.formatIso(DateTime.toUtc(skipped)) : null).toBe(
      "2026-07-04T07:00:00.000Z",
    );

    const due = DateTime.makeUnsafe("2026-07-03T10:00:00.000Z");
    const late = DateTime.makeUnsafe("2026-07-03T10:20:00.000Z");
    expect(isMissedFixedTimeRun({ type: "cron", expression: "0 10 * * *" }, due, late)).toBe(true);
    expect(
      isMissedFixedTimeRun({ type: "cron", expression: "0 10 * * *" }, due, late, "catch_up_once"),
    ).toBe(false);
  });
});
