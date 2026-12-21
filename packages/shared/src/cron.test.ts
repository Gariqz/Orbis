import { describe, expect, it } from "vite-plus/test";

import {
  describeCronExpression,
  nextCronOccurrence,
  parseCronExpression,
  previewNextCronRuns,
  validateCronExpression,
} from "./cron.ts";

describe("cron parser", () => {
  it("parses standard fields, steps, ranges, lists, and named aliases", () => {
    const parsed = parseCronExpression("*/15 9-17 * JAN-MAR,DEC MON-FRI");
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect([...parsed.value.minutes]).toEqual([0, 15, 30, 45]);
    expect([...parsed.value.hours]).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17]);
    expect([...parsed.value.months]).toEqual([1, 2, 3, 12]);
    expect([...parsed.value.daysOfWeek]).toEqual([1, 2, 3, 4, 5]);
    expect(parsed.value.dayOfMonthWildcard).toBe(true);
    expect(parsed.value.dayOfWeekWildcard).toBe(false);

    const steppedRange = parseCronExpression("10-30/10 0 1,15 * 5-7");
    expect(steppedRange.ok).toBe(true);
    if (!steppedRange.ok) return;
    expect([...steppedRange.value.minutes]).toEqual([10, 20, 30]);
    expect([...steppedRange.value.daysOfMonth]).toEqual([1, 15]);
    // 7 maps to 0 (Sunday) alongside 5 (Fri) and 6 (Sat)
    expect([...steppedRange.value.daysOfWeek].toSorted((a, b) => a - b)).toEqual([0, 5, 6]);
  });

  it("supports @hourly, @daily, @midnight, @weekly, and @monthly aliases", () => {
    for (const [alias, expected] of [
      ["@hourly", "0 * * * *"],
      ["@daily", "0 0 * * *"],
      ["@midnight", "0 0 * * *"],
      ["@weekly", "0 0 * * 0"],
      ["@monthly", "0 0 1 * *"],
      ["@DAILY", "0 0 * * *"],
    ] as const) {
      const parsed = parseCronExpression(alias);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) {
        expect(parsed.value.normalized).toBe(expected);
      }
      expect(validateCronExpression(alias)).toBeNull();
    }
  });

  it("rejects malformed, out-of-range, and sub-minute expressions", () => {
    for (const bad of [
      "",
      "   ",
      "@yearly",
      "* * * *",
      "*/30 * * * * *", // 6 fields (seconds)
      "60 * * * *",
      "-1 * * * *",
      "* 24 * * *",
      "* * 0 * *",
      "* * 32 * *",
      "* * * 0 *",
      "* * * 13 *",
      "* * * * 8",
      "*/0 * * * *",
      "10-5 * * * *",
      "1,,2 * * * *",
      "1-2-3 * * * *",
      "abc * * * *",
      "* * * FOO *",
      "* * * * FUNDAY",
    ]) {
      const result = parseCronExpression(bad);
      expect(result.ok, `expected "${bad}" to fail`).toBe(false);
      expect(validateCronExpression(bad)).toBeTypeOf("string");
    }
  });

  it("uses Vixie OR semantics when both day-of-month and day-of-week are restricted", () => {
    // 2026-01-15 is Thursday (dow=4). 2026-01-11 is Sunday (dow=0).
    // "0 12 15 * 0" matches 15th of month OR any Sunday.
    const runs = previewNextCronRuns("0 12 15 * 0", 4, Date.UTC(2026, 0, 10, 0, 0));
    expect(runs).toEqual([
      Date.UTC(2026, 0, 11, 12, 0), // Sunday Jan 11
      Date.UTC(2026, 0, 15, 12, 0), // 15th Thu Jan 15
      Date.UTC(2026, 0, 18, 12, 0), // Sunday Jan 18
      Date.UTC(2026, 0, 25, 12, 0), // Sunday Jan 25
    ]);
  });

  it("is strictly greater than fromUtcMs", () => {
    const exact = Date.UTC(2026, 0, 1, 8, 0, 0);
    expect(nextCronOccurrence("0 8 * * *", exact)).toBe(Date.UTC(2026, 0, 2, 8, 0, 0));
    expect(nextCronOccurrence("0 8 * * *", exact - 1)).toBe(exact);
  });

  it("handles America/New_York spring-forward and fall-back DST transitions", () => {
    // Spring forward: 2026-03-08 02:00 EST -> 03:00 EDT (07:00 UTC)
    // Daily at 09:00 America/New_York:
    // Mar 7 09:00 EST = 14:00 UTC; Mar 8 09:00 EDT = 13:00 UTC (23h elapsed, not 24h)
    const beforeSpring = Date.UTC(2026, 2, 7, 13, 0); // 08:00 EST
    const springRuns = previewNextCronRuns("0 9 * * *", 2, beforeSpring, "America/New_York");
    expect(springRuns).toEqual([
      Date.UTC(2026, 2, 7, 14, 0), // Mar 7 09:00 EST (-05:00)
      Date.UTC(2026, 2, 8, 13, 0), // Mar 8 09:00 EDT (-04:00)
    ]);

    // Nonexistent 02:30 on 2026-03-08 is skipped to 2026-03-09 02:30 EDT (06:30 UTC)
    expect(nextCronOccurrence("30 2 * * *", Date.UTC(2026, 2, 8, 5, 0), "America/New_York")).toBe(
      Date.UTC(2026, 2, 9, 6, 30),
    );

    // */15 across spring forward: 01:45 EST (06:45 UTC) -> 03:00 EDT (07:00 UTC)
    expect(
      nextCronOccurrence("*/15 * * * *", Date.UTC(2026, 2, 8, 6, 45), "America/New_York"),
    ).toBe(Date.UTC(2026, 2, 8, 7, 0));

    // Fall back: 2026-11-01 02:00 EDT -> 01:00 EST (06:00 UTC)
    // Oct 31 09:00 EDT = 13:00 UTC; Nov 1 09:00 EST = 14:00 UTC (25h elapsed)
    const beforeFall = Date.UTC(2026, 9, 31, 12, 0); // 08:00 EDT
    const fallRuns = previewNextCronRuns("0 9 * * *", 2, beforeFall, "America/New_York");
    expect(fallRuns).toEqual([
      Date.UTC(2026, 9, 31, 13, 0), // Oct 31 09:00 EDT (-04:00)
      Date.UTC(2026, 10, 1, 14, 0), // Nov 1 09:00 EST (-05:00)
    ]);

    // */15 across fall back: 01:45 EDT (05:45 UTC) -> 01:00 EST (06:00 UTC)
    expect(
      nextCronOccurrence("*/15 * * * *", Date.UTC(2026, 10, 1, 5, 45), "America/New_York"),
    ).toBe(Date.UTC(2026, 10, 1, 6, 0));
  });

  it("handles Asia/Jakarta (UTC+7 without DST)", () => {
    // 2026-06-01 01:30 UTC = 08:30 WIB; next 08:00 WIB is 2026-06-02 01:00 UTC
    expect(nextCronOccurrence("0 8 * * *", Date.UTC(2026, 5, 1, 1, 30), "Asia/Jakarta")).toBe(
      Date.UTC(2026, 5, 2, 1, 0),
    );
    // 2026-06-01 00:30 UTC = 07:30 WIB; next 08:00 WIB is 2026-06-01 01:00 UTC
    expect(nextCronOccurrence("0 8 * * *", Date.UTC(2026, 5, 1, 0, 30), "Asia/Jakarta")).toBe(
      Date.UTC(2026, 5, 1, 1, 0),
    );
  });

  it("finds leap day Feb 29 within 4-year search cap and returns null for impossible dates", () => {
    // 2024-02-29 12:00 UTC -> next Feb 29 is 2028-02-29 12:00 UTC
    expect(nextCronOccurrence("0 12 29 2 *", Date.UTC(2024, 1, 29, 12, 0))).toBe(
      Date.UTC(2028, 1, 29, 12, 0),
    );
    // Feb 30 never occurs
    expect(nextCronOccurrence("0 0 30 2 *", Date.UTC(2026, 0, 1, 0, 0))).toBeNull();
    // Invalid timezone
    expect(nextCronOccurrence("0 8 * * *", Date.UTC(2026, 0, 1, 0, 0), "Mars/Olympus")).toBeNull();
  });

  it("describes common expressions in concise human text and falls back for complex ones", () => {
    expect(describeCronExpression("* * * * *")).toBe("Every minute");
    expect(describeCronExpression("*/5 * * * *")).toBe("Every 5 minutes");
    expect(describeCronExpression("0 * * * *")).toBe("Every hour");
    expect(describeCronExpression("@hourly")).toBe("Every hour");
    expect(describeCronExpression("0 */3 * * *")).toBe("Every 3 hours");
    expect(describeCronExpression("0 8 * * *")).toBe("Daily at 08:00");
    expect(describeCronExpression("@daily")).toBe("Daily at 00:00");
    expect(describeCronExpression("0 9 * * 1-5")).toBe("Weekdays at 09:00");
    expect(describeCronExpression("0 9 * * MON-FRI")).toBe("Weekdays at 09:00");
    expect(describeCronExpression("0 20 * * 0")).toBe("Weekly Sun at 20:00");
    expect(describeCronExpression("0 20 * * 7")).toBe("Weekly Sun at 20:00");
    expect(describeCronExpression("0 0 1 * *")).toBe("Monthly on day 1 at 00:00");
    expect(describeCronExpression("15,45 9-17 1,15 * 1")).toBe("15,45 9-17 1,15 * 1");
  });
});
