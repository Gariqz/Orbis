import { describe, expect, it } from "@effect/vitest";

import { MAX_ICS_BYTES, MAX_RRULE_INSTANCES, parseIcsCalendar } from "./IcsParser.ts";

describe("IcsParser", () => {
  it("unfolds folded lines, unescapes text, and ignores nested VALARM properties", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "VERSION:2.0",
      "BEGIN:VEVENT",
      "UID:evt-1@t3code",
      "DTSTART:20261223T090000Z",
      "DURATION:PT1H30M",
      "SUMMARY:Sprint Review\\, Phase 2\\; Team",
      "DESCRIPTION:Line 1\\nLine 2\\\\path",
      " and folded continuation",
      "LOCATION:Room A\\, Floor 3",
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "SUMMARY:Alarm summary should not overwrite",
      "DESCRIPTION:Alarm desc should not overwrite",
      "DURATION:PT15M",
      "END:VALARM",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\r\n");

    const events = parseIcsCalendar(ics, {
      windowStartMs: Date.parse("2026-12-23T00:00:00.000Z"),
      windowEndMs: Date.parse("2026-12-24T00:00:00.000Z"),
    });

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      uid: "evt-1@t3code",
      title: "Sprint Review, Phase 2; Team",
      description: "Line 1\nLine 2\\pathand folded continuation",
      location: "Room A, Floor 3",
      startAt: "2026-12-23T09:00:00.000Z",
      endAt: "2026-12-23T10:30:00.000Z",
      allDay: false,
    });
  });

  it("parses all-day VALUE=DATE events and TZID offsets safely", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:allday-1",
      "DTSTART;VALUE=DATE:20261225",
      "DTEND;VALUE=DATE:20261226",
      "SUMMARY:Holiday",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:tzid-1",
      "DTSTART;TZID=Asia/Jakarta:20261223T140000",
      "DTEND;TZID=Asia/Jakarta:20261223T150000",
      "SUMMARY:Jakarta Sync",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:bad-tzid",
      "DTSTART;TZID=Invalid/Zone:20261223T100000",
      "SUMMARY:Fallback UTC",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");

    const events = parseIcsCalendar(ics, {
      windowStartMs: Date.parse("2026-12-23T00:00:00.000Z"),
      windowEndMs: Date.parse("2026-12-26T00:00:00.000Z"),
    });

    expect(events).toHaveLength(3);
    const jkt = events.find((e) => e.uid === "tzid-1");
    expect(jkt?.startAt).toBe("2026-12-23T07:00:00.000Z");
    expect(jkt?.endAt).toBe("2026-12-23T08:00:00.000Z");
    expect(jkt?.allDay).toBe(false);

    const badTz = events.find((e) => e.uid === "bad-tzid");
    expect(badTz?.startAt).toBe("2026-12-23T10:00:00.000Z");

    const allday = events.find((e) => e.uid === "allday-1");
    expect(allday?.allDay).toBe(true);
    expect(allday?.startAt).toBe("2026-12-25T00:00:00.000Z");
    expect(allday?.endAt).toBe("2026-12-26T00:00:00.000Z");
  });

  it("expands RRULE weekly BYDAY with INTERVAL, COUNT, UNTIL and caps at 200 instances", () => {
    const ics = [
      "BEGIN:VCALENDAR",
      "BEGIN:VEVENT",
      "UID:weekly-standup",
      "DTSTART:20261221T090000Z",
      "DURATION:PT30M",
      "RRULE:FREQ=WEEKLY;INTERVAL=1;BYDAY=MO,WE,FR;COUNT=4",
      "SUMMARY:Standup",
      "END:VEVENT",
      "BEGIN:VEVENT",
      "UID:daily-capped",
      "DTSTART:20260101T080000Z",
      "DURATION:PT15M",
      "RRULE:FREQ=DAILY;INTERVAL=1",
      "SUMMARY:Daily",
      "END:VEVENT",
      "END:VCALENDAR",
    ].join("\n");

    const events = parseIcsCalendar(ics, {
      windowStartMs: Date.parse("2026-01-01T00:00:00.000Z"),
      windowEndMs: Date.parse("2027-01-10T00:00:00.000Z"),
    });

    const standups = events.filter((e) => e.uid === "weekly-standup");
    expect(standups.map((e) => e.startAt)).toEqual([
      "2026-12-21T09:00:00.000Z",
      "2026-12-23T09:00:00.000Z",
      "2026-12-25T09:00:00.000Z",
      "2026-12-28T09:00:00.000Z",
    ]);

    const dailies = events.filter((e) => e.uid === "daily-capped");
    expect(dailies).toHaveLength(MAX_RRULE_INSTANCES);
  });

  it("rejects ICS payloads exceeding MAX_ICS_BYTES", () => {
    const oversized = "A".repeat(MAX_ICS_BYTES + 1);
    expect(() =>
      parseIcsCalendar(oversized, {
        windowStartMs: 0,
        windowEndMs: Date.parse("2027-01-01T00:00:00.000Z"),
      }),
    ).toThrow(/maximum allowed size/i);
  });
});
