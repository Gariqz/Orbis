import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { CalendarConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { HttpClient, HttpClientResponse } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CalendarService from "./CalendarService.ts";

function buildTestLayer(options: {
  readonly calendar?: Partial<CalendarConfig>;
  readonly obsidianVaultPath?: string;
  readonly httpClient?: HttpClient.HttpClient;
}) {
  const baseLayer = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.ServerSettingsService.layerTest({
      ...(options.calendar !== undefined ? { calendar: options.calendar } : {}),
      projectMemory: {
        obsidianVaultPath: options.obsidianVaultPath ?? "",
      },
    }),
    NodeServices.layer,
    NodeCrypto.layer,
  );
  return CalendarService.makeLayerForTest(
    options.httpClient ? { httpClient: options.httpClient } : undefined,
  ).pipe(Layer.provideMerge(baseLayer));
}

describe("CalendarService", () => {
  it.effect("does not perform HTTP calls when calendar is disabled or has no feeds", () =>
    Effect.gen(function* () {
      const testLayer = buildTestLayer({
        calendar: { enabled: false, feeds: [] },
        httpClient: HttpClient.make(() => Effect.die("must not make HTTP requests when disabled")),
      });

      yield* Effect.gen(function* () {
        const svc = yield* CalendarService.CalendarService;
        const result = yield* svc.refresh();
        expect(result).toEqual({ syncedFeeds: 0, eventCount: 0, errors: [] });
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect("rejects private/loopback/metadata feed URLs and masks query secrets in errors", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-12-23T08:00:00.000Z"));
      const requestedUrls: Array<string> = [];
      const testLayer = buildTestLayer({
        calendar: {
          enabled: true,
          feeds: [
            {
              id: "feed-imds",
              name: "IMDS",
              url: "http://169.254.169.254/cal.ics?token=supersecret",
              enabled: true,
            },
            {
              id: "feed-loopback",
              name: "Local",
              url: "http://127.0.0.1/cal.ics?secret=abc",
              enabled: true,
            },
          ],
        },
        httpClient: HttpClient.make((request) => {
          requestedUrls.push(request.url);
          return Effect.die("SSRF URLs must be rejected before HTTP execution");
        }),
      });

      yield* Effect.gen(function* () {
        const svc = yield* CalendarService.CalendarService;
        const result = yield* svc.refresh();
        expect(requestedUrls).toEqual([]);
        expect(result.syncedFeeds).toBe(0);
        expect(result.eventCount).toBe(0);
        expect(result.errors).toHaveLength(2);
        expect(result.errors[0]).not.toContain("supersecret");
        expect(result.errors[0]).toContain("token=***");
        expect(result.errors[1]).not.toContain("secret=abc");
      }).pipe(Effect.provide(testLayer));
    }),
  );

  it.effect(
    "syncs ICS events, scrubs PII from descriptions, matches Obsidian Projects/*, reuses ETag 304, and builds briefSummary",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-12-23T08:55:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const vaultDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-cal-vault-" });
        yield* fs.makeDirectory(path.join(vaultDir, "Projects", "OrbisCore"), { recursive: true });
        yield* fs.makeDirectory(path.join(vaultDir, "Projects", ".hidden"), { recursive: true });

        const seenIfNoneMatch: Array<string | undefined> = [];
        let callCount = 0;

        const icsBody = [
          "BEGIN:VCALENDAR",
          "VERSION:2.0",
          "BEGIN:VEVENT",
          "UID:sync-1",
          "DTSTART:20261223T090000Z",
          "DTEND:20261223T094500Z",
          "SUMMARY:OrbisCore Architecture Review",
          "DESCRIPTION:Join with password=secret123 and OTP 998877",
          "LOCATION:Google Meet",
          "END:VEVENT",
          "BEGIN:VEVENT",
          "UID:sync-2",
          "DTSTART:20261223T140000Z",
          "DTEND:20261223T150000Z",
          "SUMMARY:Dentist",
          "DESCRIPTION:Routine checkup",
          "END:VEVENT",
          "END:VCALENDAR",
        ].join("\r\n");

        const httpClient = HttpClient.make((request) => {
          callCount += 1;
          seenIfNoneMatch.push(request.headers["if-none-match"]);
          if (callCount === 1) {
            return Effect.succeed(
              HttpClientResponse.fromWeb(
                request,
                new Response(icsBody, {
                  status: 200,
                  headers: { etag: '"cal-etag-v1"', "content-type": "text/calendar" },
                }),
              ),
            );
          }
          return Effect.succeed(
            HttpClientResponse.fromWeb(
              request,
              new Response(null, {
                status: 304,
                headers: { etag: '"cal-etag-v1"' },
              }),
            ),
          );
        });

        const testLayer = buildTestLayer({
          obsidianVaultPath: vaultDir,
          calendar: {
            enabled: true,
            preMeetingBriefMinutes: 10,
            feeds: [
              {
                id: "work-cal",
                name: "Work",
                url: "https://calendar.example.com/private/basic.ics",
                enabled: true,
              },
            ],
          },
          httpClient,
        });

        yield* Effect.gen(function* () {
          const svc = yield* CalendarService.CalendarService;

          const firstRefresh = yield* svc.refresh();
          expect(firstRefresh).toEqual({ syncedFeeds: 1, eventCount: 2, errors: [] });
          expect(seenIfNoneMatch[0]).toBeUndefined();

          const upcoming = yield* svc.getUpcoming({ hoursAhead: 24 });
          expect(upcoming.events).toHaveLength(2);
          expect(upcoming.lastSyncedAt).toBe("2026-12-23T08:55:00.000Z");

          const orbEvent = upcoming.events.find((e) => e.uid === "sync-1");
          expect(orbEvent?.matchedProject).toBe("OrbisCore");
          expect(orbEvent?.description).not.toContain("secret123");
          expect(orbEvent?.description).not.toContain("998877");
          expect(orbEvent?.description).toContain("[REDACTED:PASSWORD]");
          expect(orbEvent?.description).toContain("[REDACTED:OTP]");

          expect(upcoming.briefSummary).toContain("Starting within 10m");
          expect(upcoming.briefSummary).toContain("OrbisCore Architecture Review [OrbisCore]");

          const secondRefresh = yield* svc.getUpcoming({ hoursAhead: 24, refresh: true });
          expect(seenIfNoneMatch[1]).toBe('"cal-etag-v1"');
          expect(secondRefresh.events).toHaveLength(2);
        }).pipe(Effect.provide(testLayer));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
