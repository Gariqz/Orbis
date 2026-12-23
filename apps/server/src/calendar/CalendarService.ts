import {
  CalendarError,
  CalendarEventItem,
  CalendarRefreshResult,
  CalendarUpcomingInput,
  CalendarUpcomingResult,
  DEFAULT_CALENDAR_CONFIG,
  DEFAULT_PRIVACY_FIREWALL,
} from "@t3tools/contracts";
import { matchKnownProject } from "@t3tools/shared/lifeCaptureParser";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { maskUrlQuerySecrets, scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { isBlockedPrivateOrMetadataUrl } from "../../../../packages/shared/src/autonomyPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { MAX_ICS_BYTES, parseIcsCalendar } from "./IcsParser.ts";

const FETCH_TIMEOUT = Duration.seconds(15);
const REFRESH_PAST_WINDOW_MS = 24 * 60 * 60 * 1000;
const REFRESH_FUTURE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const UPCOMING_GRACE_PAST_MS = 5 * 60 * 1000;

const CalendarEventDbRow = Schema.Struct({
  id: Schema.String,
  feed_id: Schema.String,
  feed_name: Schema.String,
  uid: Schema.String,
  title: Schema.String,
  description: Schema.String,
  location: Schema.String,
  start_at: Schema.String,
  end_at: Schema.String,
  all_day: Schema.Number,
  matched_project: Schema.NullOr(Schema.String),
  updated_at: Schema.String,
});

const CountDbRow = Schema.Struct({
  count: Schema.Number,
});

const MaxUpdatedDbRow = Schema.Struct({
  max_updated: Schema.NullOr(Schema.String),
});

const decodeCalendarEventRows = Schema.decodeUnknownEffect(Schema.Array(CalendarEventDbRow));
const decodeCountRows = Schema.decodeUnknownEffect(Schema.Array(CountDbRow));
const decodeMaxUpdatedRows = Schema.decodeUnknownEffect(Schema.Array(MaxUpdatedDbRow));

const isCalendarError = Schema.is(CalendarError);

function toCalendarError(fallback: string, cause: unknown): CalendarError {
  if (isCalendarError(cause)) return cause;
  return new CalendarError({ message: fallback, cause });
}

interface EtagCacheEntry {
  readonly etag: string;
  readonly syncedAt: string;
}

export interface CalendarServiceTestOptions {
  readonly httpClient?: HttpClient.HttpClient | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly env?: Readonly<Record<string, string | undefined>> | undefined;
}

export class CalendarService extends Context.Service<
  CalendarService,
  {
    readonly refresh: () => Effect.Effect<CalendarRefreshResult, CalendarError>;
    readonly getUpcoming: (
      input: CalendarUpcomingInput,
    ) => Effect.Effect<CalendarUpcomingResult, CalendarError>;
  }
>()("t3/calendar/CalendarService") {}

function matchEventProject(
  title: string,
  description: string,
  knownProjects: ReadonlyArray<string>,
): string | null {
  if (knownProjects.length === 0) return null;
  const combined = `${title}\n${description}`;
  const fuzzy = matchKnownProject(combined, knownProjects);
  if (fuzzy !== null) {
    return fuzzy;
  }
  const lower = combined.toLowerCase();
  for (const project of knownProjects) {
    if (lower.includes(project.toLowerCase())) {
      return project;
    }
  }
  return null;
}

function buildBriefSummary(input: {
  readonly events: ReadonlyArray<CalendarEventItem>;
  readonly hoursAhead: number;
  readonly nowMs: number;
  readonly preMeetingBriefMinutes: number;
}): string {
  if (input.events.length === 0) {
    return `No upcoming calendar events in the next ${input.hoursAhead}h.`;
  }

  const preMeetingLimitMs = input.nowMs + input.preMeetingBriefMinutes * 60_000;
  const imminent = input.events.filter((event) => {
    if (event.allDay) return false;
    const startMs = Date.parse(event.startAt);
    return (
      Number.isFinite(startMs) &&
      startMs >= input.nowMs - UPCOMING_GRACE_PAST_MS &&
      startMs <= preMeetingLimitMs
    );
  });

  const parts: Array<string> = [];
  if (imminent.length > 0) {
    const imminentSummary = imminent
      .map((event) =>
        event.matchedProject ? `${event.title} [${event.matchedProject}]` : event.title,
      )
      .join(", ");
    parts.push(`Starting within ${input.preMeetingBriefMinutes}m: ${imminentSummary}.`);
  }

  const next = input.events[0]!;
  const projectSuffix = next.matchedProject ? ` [${next.matchedProject}]` : "";
  parts.push(
    `Next: ${next.title}${projectSuffix} at ${next.startAt} (${input.events.length} total in next ${input.hoursAhead}h).`,
  );
  return parts.join(" ");
}

const makeLayer = () =>
  Layer.effect(
    CalendarService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const http = yield* HttpClient.HttpClient;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const secureRandom = yield* SecureRandom.SecureRandom;

      const etagCacheRef = yield* Ref.make(new Map<string, EtagCacheEntry>());
      const lastSyncedAtRef = yield* Ref.make<string | null>(null);

      const discoverKnownProjects = Effect.fn("CalendarService.discoverKnownProjects")(function* (
        rawVaultPath: string,
      ): Effect.fn.Return<ReadonlyArray<string>> {
        const trimmed = rawVaultPath.trim();
        if (trimmed.length === 0) return [];
        const vaultRoot = path.resolve(trimmed);
        const vaultInfo = yield* fs.lstat(vaultRoot).pipe(Effect.orElseSucceed(() => null));
        if (vaultInfo === null || vaultInfo.type !== "Directory") {
          return [];
        }
        const projectsDir = path.join(vaultRoot, "Projects");
        const dirInfo = yield* fs.stat(projectsDir).pipe(Effect.orElseSucceed(() => null));
        if (dirInfo === null || dirInfo.type !== "Directory") {
          return [];
        }
        const entries = yield* fs
          .readDirectory(projectsDir)
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
        const projects: Array<string> = [];
        for (const entry of entries) {
          if (entry.startsWith(".")) continue;
          const info = yield* fs
            .stat(path.join(projectsDir, entry))
            .pipe(Effect.orElseSucceed(() => null));
          if (info !== null && info.type === "Directory") {
            projects.push(entry);
          }
        }
        return projects.sort();
      });

      const refresh: CalendarService["Service"]["refresh"] = Effect.fn("CalendarService.refresh")(
        function* () {
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError((cause) => toCalendarError("Failed to read server settings.", cause)),
          );
          const calendarConfig = settings.calendar ?? DEFAULT_CALENDAR_CONFIG;
          const privacyConfig = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;

          if (!calendarConfig.enabled || calendarConfig.feeds.length === 0) {
            return { syncedFeeds: 0, eventCount: 0, errors: [] };
          }

          const knownProjects = yield* discoverKnownProjects(
            settings.projectMemory.obsidianVaultPath,
          );
          const now = yield* DateTime.now;
          const nowMs = DateTime.toEpochMillis(now);
          const syncedAt = DateTime.formatIso(DateTime.toUtc(now));
          const timeZone = settings.lifeCapture?.timeZone;

          let syncedFeeds = 0;
          let eventCount = 0;
          const errors: Array<string> = [];

          for (const feed of calendarConfig.feeds) {
            if (!feed.enabled) continue;

            const trimmedUrl = feed.url.trim();
            const safeUrl = maskUrlQuerySecrets(trimmedUrl);
            if (trimmedUrl.length === 0) {
              errors.push(`Feed "${feed.name}" has an empty URL.`);
              continue;
            }
            if (isBlockedPrivateOrMetadataUrl(trimmedUrl, false)) {
              errors.push(
                `Feed "${feed.name}" (${safeUrl}) rejected: private, loopback, or metadata URLs are blocked.`,
              );
              continue;
            }

            const etagMap = yield* Ref.get(etagCacheRef);
            const cached = etagMap.get(feed.id);
            let request = HttpClientRequest.get(trimmedUrl);
            if (cached?.etag) {
              request = request.pipe(HttpClientRequest.setHeader("if-none-match", cached.etag));
            }

            const fetchOutcome = yield* Effect.gen(function* () {
              const response = yield* http.execute(request).pipe(Effect.timeout(FETCH_TIMEOUT));
              if (response.status === 304) {
                return { kind: "not_modified" as const };
              }
              if (response.status < 200 || response.status >= 300) {
                return {
                  kind: "error" as const,
                  message: `Feed "${feed.name}" (${safeUrl}) returned HTTP ${response.status}.`,
                };
              }
              const contentLengthHeader = response.headers["content-length"];
              if (contentLengthHeader !== undefined) {
                const parsedLength = Number.parseInt(contentLengthHeader, 10);
                if (Number.isFinite(parsedLength) && parsedLength > MAX_ICS_BYTES) {
                  return {
                    kind: "error" as const,
                    message: `Feed "${feed.name}" (${safeUrl}) exceeded max size (${MAX_ICS_BYTES} bytes).`,
                  };
                }
              }
              const bodyText = yield* response.text;
              if (Buffer.byteLength(bodyText, "utf8") > MAX_ICS_BYTES) {
                return {
                  kind: "error" as const,
                  message: `Feed "${feed.name}" (${safeUrl}) exceeded max size (${MAX_ICS_BYTES} bytes).`,
                };
              }
              const etagHeader = response.headers["etag"]?.trim();
              return {
                kind: "ok" as const,
                bodyText,
                etag: etagHeader && etagHeader.length > 0 ? etagHeader : null,
              };
            }).pipe(
              Effect.catch((cause) =>
                Effect.succeed({
                  kind: "error" as const,
                  message: `Feed "${feed.name}" (${safeUrl}) fetch failed: ${
                    cause instanceof Error ? cause.message : String(cause)
                  }`,
                }),
              ),
            );

            if (fetchOutcome.kind === "error") {
              errors.push(fetchOutcome.message);
              continue;
            }

            if (fetchOutcome.kind === "not_modified") {
              if (cached !== undefined) {
                yield* Ref.update(etagCacheRef, (current) => {
                  const next = new Map(current);
                  next.set(feed.id, { etag: cached.etag, syncedAt });
                  return next;
                });
              }
              yield* Ref.set(lastSyncedAtRef, syncedAt);
              syncedFeeds += 1;
              const existingCountRaw = yield* sql`
                SELECT COUNT(*) AS count
                FROM calendar_events
                WHERE feed_id = ${feed.id}
              `.pipe(
                NodeSqliteClient.readOnly,
                Effect.flatMap(decodeCountRows),
                Effect.mapError((cause) =>
                  toCalendarError("Failed to count cached calendar events.", cause),
                ),
              );
              eventCount += Math.max(0, Math.trunc(existingCountRaw[0]?.count ?? 0));
              continue;
            }

            const parseOutcome = yield* Effect.try({
              try: () =>
                parseIcsCalendar(fetchOutcome.bodyText, {
                  windowStartMs: nowMs - REFRESH_PAST_WINDOW_MS,
                  windowEndMs: nowMs + REFRESH_FUTURE_WINDOW_MS,
                  ...(timeZone ? { defaultTimeZone: timeZone } : {}),
                }),
              catch: (cause) =>
                toCalendarError(
                  `Feed "${feed.name}" (${safeUrl}) parse failed: ${
                    cause instanceof Error ? cause.message : String(cause)
                  }`,
                  cause,
                ),
            }).pipe(Effect.result);

            if (parseOutcome._tag === "Failure") {
              errors.push(parseOutcome.failure.message);
              continue;
            }
            const parsedEvents = parseOutcome.success;

            const deduped = new Map<string, (typeof parsedEvents)[number]>();
            for (const event of parsedEvents) {
              const key = `${event.uid}\u0000${event.startAt}`;
              if (!deduped.has(key)) {
                deduped.set(key, event);
              }
            }
            const uniqueEvents = Array.from(deduped.values());

            const rowsToInsert = yield* Effect.forEach(uniqueEvents, (event) =>
              Effect.gen(function* () {
                const uuid = yield* secureRandom
                  .uuidV4()
                  .pipe(
                    Effect.mapError((cause) =>
                      toCalendarError("Failed to generate calendar event id.", cause),
                    ),
                  );
                const scrubbedDescription = privacyConfig.enabled
                  ? scrubSensitiveContent(event.description, {
                      strict: privacyConfig.strictPiiScrubbing,
                    }).scrubbedText
                  : event.description;
                const matchedProject = matchEventProject(
                  event.title,
                  scrubbedDescription,
                  knownProjects,
                );
                return {
                  id: `cal_${uuid.replace(/-/g, "").slice(0, 12)}`,
                  feedId: feed.id,
                  feedName: feed.name,
                  uid: event.uid,
                  title: event.title,
                  description: scrubbedDescription,
                  location: event.location,
                  startAt: event.startAt,
                  endAt: event.endAt,
                  allDay: event.allDay ? 1 : 0,
                  matchedProject,
                  updatedAt: syncedAt,
                };
              }),
            );

            yield* sql
              .withTransaction(
                Effect.gen(function* () {
                  yield* sql`DELETE FROM calendar_events WHERE feed_id = ${feed.id}`;
                  for (const row of rowsToInsert) {
                    yield* sql`
                      INSERT INTO calendar_events (
                        id,
                        feed_id,
                        feed_name,
                        uid,
                        title,
                        description,
                        location,
                        start_at,
                        end_at,
                        all_day,
                        matched_project,
                        updated_at
                      )
                      VALUES (
                        ${row.id},
                        ${row.feedId},
                        ${row.feedName},
                        ${row.uid},
                        ${row.title},
                        ${row.description},
                        ${row.location},
                        ${row.startAt},
                        ${row.endAt},
                        ${row.allDay},
                        ${row.matchedProject},
                        ${row.updatedAt}
                      )
                    `;
                  }
                }),
              )
              .pipe(
                Effect.mapError((cause) =>
                  toCalendarError(`Failed to persist calendar events for "${feed.name}".`, cause),
                ),
              );

            if (fetchOutcome.etag !== null) {
              const etagValue = fetchOutcome.etag;
              yield* Ref.update(etagCacheRef, (current) => {
                const next = new Map(current);
                next.set(feed.id, { etag: etagValue, syncedAt });
                return next;
              });
            }
            yield* Ref.set(lastSyncedAtRef, syncedAt);
            syncedFeeds += 1;
            eventCount += rowsToInsert.length;
          }

          return {
            syncedFeeds,
            eventCount,
            errors,
          } satisfies CalendarRefreshResult;
        },
      );

      const getUpcoming: CalendarService["Service"]["getUpcoming"] = Effect.fn(
        "CalendarService.getUpcoming",
      )(function* (input) {
        if (input.refresh === true) {
          yield* refresh();
        }

        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) => toCalendarError("Failed to read server settings.", cause)),
        );
        const calendarConfig = settings.calendar ?? DEFAULT_CALENDAR_CONFIG;
        const hoursAhead = input.hoursAhead ?? 48;
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const minStartIso = DateTime.formatIso(
          DateTime.toUtc(DateTime.makeUnsafe(nowMs - UPCOMING_GRACE_PAST_MS)),
        );
        const maxStartIso = DateTime.formatIso(
          DateTime.toUtc(DateTime.makeUnsafe(nowMs + hoursAhead * 60 * 60 * 1000)),
        );

        const [rawEvents, rawMaxUpdated] = yield* Effect.all([
          sql`
            SELECT
              id,
              feed_id,
              feed_name,
              uid,
              title,
              description,
              location,
              start_at,
              end_at,
              all_day,
              matched_project,
              updated_at
            FROM calendar_events
            WHERE start_at >= ${minStartIso} AND start_at <= ${maxStartIso}
            ORDER BY start_at ASC
          `.pipe(NodeSqliteClient.readOnly),
          sql`SELECT MAX(updated_at) AS max_updated FROM calendar_events`.pipe(
            NodeSqliteClient.readOnly,
          ),
        ]).pipe(
          Effect.mapError((cause) => toCalendarError("Failed to query upcoming events.", cause)),
        );

        const [rows, maxUpdatedRows] = yield* Effect.all([
          decodeCalendarEventRows(rawEvents),
          decodeMaxUpdatedRows(rawMaxUpdated),
        ]).pipe(
          Effect.mapError((cause) => toCalendarError("Failed to decode upcoming events.", cause)),
        );

        const events: ReadonlyArray<CalendarEventItem> = rows.map((row) => ({
          id: row.id,
          feedId: row.feed_id,
          feedName: row.feed_name,
          uid: row.uid,
          title: row.title,
          description: row.description,
          location: row.location,
          startAt: row.start_at,
          endAt: row.end_at,
          allDay: row.all_day !== 0,
          matchedProject: row.matched_project,
        }));

        const cachedSync = yield* Ref.get(lastSyncedAtRef);
        const lastSyncedAt = cachedSync ?? maxUpdatedRows[0]?.max_updated ?? null;

        return {
          events,
          lastSyncedAt,
          briefSummary: buildBriefSummary({
            events,
            hoursAhead,
            nowMs,
            preMeetingBriefMinutes: calendarConfig.preMeetingBriefMinutes,
          }),
        } satisfies CalendarUpcomingResult;
      });

      return CalendarService.of({
        refresh,
        getUpcoming,
      });
    }),
  );

export const layer = makeLayer().pipe(Layer.provide(FetchHttpClient.layer));

export const makeLayerForTest = (options?: CalendarServiceTestOptions) => {
  const httpLayer = options?.httpClient
    ? Layer.succeed(HttpClient.HttpClient, options.httpClient)
    : options?.fetch
      ? FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch, options.fetch)),
        )
      : FetchHttpClient.layer;

  return makeLayer().pipe(Layer.provide(httpLayer));
};
