import {
  DailyBriefInput,
  DailyBriefResult,
  LifeCaptureError,
  TimeTravelRecallHit,
  TimeTravelRecallInput,
  TimeTravelRecallResult,
  TimeTravelRecallSource,
} from "@t3tools/contracts";
import { buildSpokenDailyBrief } from "@t3tools/shared/lifeCaptureParser";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as CalendarService from "../calendar/CalendarService.ts";
import * as LifeCaptureService from "./LifeCaptureService.ts";
import * as ProactivePredictionService from "./ProactivePredictionService.ts";

const ALL_SOURCES: ReadonlyArray<TimeTravelRecallSource> = [
  "obsidian_memory",
  "life_capture",
  "work_context",
  "calendar",
  "thread",
];

const DEFAULT_RECALL_LIMIT = 15;
const MAX_SNIPPET_CHARS = 200;
const MAX_QUERY_TERMS = 8;

const MemoryChunkFtsDbRow = Schema.Struct({
  id: Schema.String,
  relative_path: Schema.String,
  section_title: Schema.String,
  content: Schema.String,
  updated_at: Schema.String,
  bm25_score: Schema.Number,
});

const MemoryChunkLikeDbRow = Schema.Struct({
  id: Schema.String,
  relative_path: Schema.String,
  section_title: Schema.String,
  content: Schema.String,
  updated_at: Schema.String,
});

const LifeCaptureRecallDbRow = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  raw_text: Schema.String,
  category: Schema.NullOr(Schema.String),
  project_name: Schema.NullOr(Schema.String),
  obsidian_path: Schema.String,
  created_at: Schema.String,
});

const WorkContextRecallDbRow = Schema.Struct({
  id: Schema.String,
  channel: Schema.String,
  chat_label: Schema.String,
  scrubbed_text: Schema.String,
  project_name: Schema.NullOr(Schema.String),
  created_at: Schema.String,
});

const CalendarRecallDbRow = Schema.Struct({
  id: Schema.String,
  feed_name: Schema.String,
  title: Schema.String,
  description: Schema.String,
  location: Schema.String,
  start_at: Schema.String,
  matched_project: Schema.NullOr(Schema.String),
});

const ThreadRecallDbRow = Schema.Struct({
  thread_id: Schema.String,
  project_id: Schema.String,
  title: Schema.String,
  default_provider: Schema.String,
  updated_at: Schema.String,
});

const decodeMemoryChunkFtsRows = Schema.decodeUnknownEffect(Schema.Array(MemoryChunkFtsDbRow));
const decodeMemoryChunkLikeRows = Schema.decodeUnknownEffect(Schema.Array(MemoryChunkLikeDbRow));
const decodeLifeCaptureRows = Schema.decodeUnknownEffect(Schema.Array(LifeCaptureRecallDbRow));
const decodeWorkContextRows = Schema.decodeUnknownEffect(Schema.Array(WorkContextRecallDbRow));
const decodeCalendarRows = Schema.decodeUnknownEffect(Schema.Array(CalendarRecallDbRow));
const decodeThreadRows = Schema.decodeUnknownEffect(Schema.Array(ThreadRecallDbRow));

const isLifeCaptureError = Schema.is(LifeCaptureError);

function toRecallError(fallback: string, cause: unknown): LifeCaptureError {
  if (isLifeCaptureError(cause)) return cause;
  return new LifeCaptureError({ message: fallback, cause });
}

function extractSearchTerms(query: string): ReadonlyArray<string> {
  const matches = query.match(/[\p{L}\p{N}_]+/gu) ?? [];
  const seen = new Set<string>();
  const terms: Array<string> = [];
  for (const raw of matches) {
    const lower = raw.toLowerCase();
    if (lower.length === 0 || seen.has(lower)) continue;
    seen.add(lower);
    terms.push(lower);
    if (terms.length >= MAX_QUERY_TERMS) break;
  }
  return terms;
}

function buildFtsMatchQuery(terms: ReadonlyArray<string>): string {
  return terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(" OR ");
}

function escapeSqlLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function buildLikePatterns(query: string, terms: ReadonlyArray<string>): ReadonlyArray<string> {
  const seen = new Set<string>();
  const patterns: Array<string> = [];
  const addPattern = (raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) return;
    const pat = `%${escapeSqlLike(trimmed)}%`;
    if (!seen.has(pat)) {
      seen.add(pat);
      patterns.push(pat);
    }
  };
  addPattern(query);
  for (const term of terms) {
    addPattern(term);
  }
  return patterns;
}

function truncateSnippet(text: string, maxChars = MAX_SNIPPET_CHARS): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) return normalized;
  const slice = normalized.slice(0, maxChars - 3);
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice;
  return `${cut.trimEnd()}...`;
}

function scoreMatch(input: {
  readonly queryLower: string;
  readonly terms: ReadonlyArray<string>;
  readonly primary: string;
  readonly secondary: string;
  readonly bm25Score?: number;
}): number {
  const primaryLower = input.primary.toLowerCase();
  const secondaryLower = input.secondary.toLowerCase();
  const combined = `${primaryLower} ${secondaryLower}`;

  let score = 0;
  if (input.queryLower.length > 0) {
    if (primaryLower.includes(input.queryLower)) {
      score += 0.55;
    } else if (secondaryLower.includes(input.queryLower)) {
      score += 0.3;
    }
  }

  if (input.terms.length > 0) {
    let primaryHits = 0;
    let combinedHits = 0;
    for (const term of input.terms) {
      if (primaryLower.includes(term)) primaryHits += 1;
      if (combined.includes(term)) combinedHits += 1;
    }
    score += 0.35 * (primaryHits / input.terms.length);
    score += 0.3 * (combinedHits / input.terms.length);
  }

  if (input.bm25Score !== undefined) {
    const rawBm25 = Math.max(0, -Number(input.bm25Score || 0));
    const bm25Norm = rawBm25 / (1 + rawBm25);
    score += 0.3 * bm25Norm;
  }

  const bounded = Math.max(0.1, score);
  return Math.round(bounded * 10_000) / 10_000;
}

function formatRecapSummaryLine(recap: {
  readonly totalsByCurrency: ReadonlyArray<{
    readonly currency: string;
    readonly income: number;
    readonly expense: number;
  }>;
}): string | null {
  const segments: Array<string> = [];
  for (const row of recap.totalsByCurrency.slice(0, 2)) {
    const parts: Array<string> = [];
    if (row.expense > 0) parts.push(`expense ${row.expense} ${row.currency}`);
    if (row.income > 0) parts.push(`income ${row.income} ${row.currency}`);
    if (parts.length > 0) {
      segments.push(parts.join(", "));
    }
  }
  return segments.length > 0 ? segments.join("; ") : null;
}

export class TimeTravelRecallService extends Context.Service<
  TimeTravelRecallService,
  {
    readonly recall: (
      input: TimeTravelRecallInput,
    ) => Effect.Effect<TimeTravelRecallResult, LifeCaptureError>;
    readonly buildDailyBrief: (
      input: DailyBriefInput,
    ) => Effect.Effect<DailyBriefResult, LifeCaptureError>;
  }
>()("t3/life/TimeTravelRecallService") {}

const makeLayer = () =>
  Layer.effect(
    TimeTravelRecallService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const queryObsidianMemory = (
        queryLower: string,
        terms: ReadonlyArray<string>,
        likePatterns: ReadonlyArray<string>,
        sourceLimit: number,
      ): Effect.Effect<ReadonlyArray<TimeTravelRecallHit>, LifeCaptureError> => {
        const queryLikeFallback = () =>
          likePatterns.length === 0
            ? Effect.succeed([] as ReadonlyArray<TimeTravelRecallHit>)
            : sql`
                SELECT
                  id,
                  relative_path,
                  section_title,
                  content,
                  updated_at
                FROM memory_chunks
                WHERE ${sql.or(
                  likePatterns.flatMap((pattern) => [
                    sql`section_title LIKE ${pattern} ESCAPE '\\'`,
                    sql`content LIKE ${pattern} ESCAPE '\\'`,
                    sql`relative_path LIKE ${pattern} ESCAPE '\\'`,
                  ]),
                )}
                ORDER BY updated_at DESC
                LIMIT ${sourceLimit}
              `.pipe(
                NodeSqliteClient.readOnly,
                Effect.flatMap(decodeMemoryChunkLikeRows),
                Effect.map((rows) =>
                  rows.map((row): TimeTravelRecallHit => ({
                    id: row.id,
                    source: "obsidian_memory",
                    title: row.section_title || row.relative_path,
                    snippet: truncateSnippet(row.content || row.relative_path),
                    timestamp: row.updated_at,
                    reference: row.relative_path,
                    score: scoreMatch({
                      queryLower,
                      terms,
                      primary: `${row.section_title} ${row.relative_path}`,
                      secondary: row.content,
                    }),
                  })),
                ),
                Effect.mapError((cause) =>
                  toRecallError("Failed to query obsidian memory.", cause),
                ),
              );

        if (terms.length === 0) {
          return queryLikeFallback();
        }

        const ftsMatch = buildFtsMatchQuery(terms);
        return sql`
          SELECT
            mc.id AS id,
            mc.relative_path AS relative_path,
            mc.section_title AS section_title,
            mc.content AS content,
            mc.updated_at AS updated_at,
            bm25(memory_chunks_fts) AS bm25_score
          FROM memory_chunks_fts
          INNER JOIN memory_chunks AS mc ON mc.id = memory_chunks_fts.chunk_id
          WHERE memory_chunks_fts MATCH ${ftsMatch}
          ORDER BY bm25(memory_chunks_fts) ASC
          LIMIT ${sourceLimit}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap(decodeMemoryChunkFtsRows),
          Effect.map((rows) =>
            rows.map((row): TimeTravelRecallHit => ({
              id: row.id,
              source: "obsidian_memory",
              title: row.section_title || row.relative_path,
              snippet: truncateSnippet(row.content || row.relative_path),
              timestamp: row.updated_at,
              reference: row.relative_path,
              score: scoreMatch({
                queryLower,
                terms,
                primary: `${row.section_title} ${row.relative_path}`,
                secondary: row.content,
                bm25Score: row.bm25_score,
              }),
            })),
          ),
          // Fall back to LIKE when FTS5 table is unavailable in older SQLite builds or minimal test DBs.
          Effect.catch(() => queryLikeFallback()),
        );
      };

      const queryLifeCaptures = (
        queryLower: string,
        terms: ReadonlyArray<string>,
        likePatterns: ReadonlyArray<string>,
        sourceLimit: number,
      ): Effect.Effect<ReadonlyArray<TimeTravelRecallHit>, LifeCaptureError> => {
        if (likePatterns.length === 0) return Effect.succeed([]);
        return sql`
          SELECT
            id,
            kind,
            title,
            raw_text,
            category,
            project_name,
            obsidian_path,
            created_at
          FROM life_captures
          WHERE undone_at IS NULL
            AND (${sql.or(
              likePatterns.flatMap((pattern) => [
                sql`title LIKE ${pattern} ESCAPE '\\'`,
                sql`raw_text LIKE ${pattern} ESCAPE '\\'`,
                sql`COALESCE(category, '') LIKE ${pattern} ESCAPE '\\'`,
                sql`COALESCE(project_name, '') LIKE ${pattern} ESCAPE '\\'`,
              ]),
            )})
          ORDER BY created_at DESC, rowid DESC
          LIMIT ${sourceLimit}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap(decodeLifeCaptureRows),
          Effect.map((rows) =>
            rows.map((row): TimeTravelRecallHit => ({
              id: row.id,
              source: "life_capture",
              title: row.title,
              snippet: truncateSnippet(row.raw_text || row.title),
              timestamp: row.created_at,
              reference: row.obsidian_path.trim().length > 0 ? row.obsidian_path : row.project_name,
              score: scoreMatch({
                queryLower,
                terms,
                primary: row.title,
                secondary: `${row.raw_text} ${row.category ?? ""} ${row.project_name ?? ""}`,
              }),
            })),
          ),
          Effect.mapError((cause) => toRecallError("Failed to query life captures.", cause)),
        );
      };

      const queryWorkContext = (
        queryLower: string,
        terms: ReadonlyArray<string>,
        likePatterns: ReadonlyArray<string>,
        sourceLimit: number,
      ): Effect.Effect<ReadonlyArray<TimeTravelRecallHit>, LifeCaptureError> => {
        if (likePatterns.length === 0) return Effect.succeed([]);
        return sql`
          SELECT
            id,
            channel,
            chat_label,
            scrubbed_text,
            project_name,
            created_at
          FROM work_context_notes
          WHERE ${sql.or(
            likePatterns.flatMap((pattern) => [
              sql`scrubbed_text LIKE ${pattern} ESCAPE '\\'`,
              sql`chat_label LIKE ${pattern} ESCAPE '\\'`,
              sql`COALESCE(project_name, '') LIKE ${pattern} ESCAPE '\\'`,
            ]),
          )}
          ORDER BY created_at DESC
          LIMIT ${sourceLimit}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap(decodeWorkContextRows),
          Effect.map((rows) =>
            rows.map((row): TimeTravelRecallHit => ({
              id: row.id,
              source: "work_context",
              title: row.project_name ? `${row.chat_label} [${row.project_name}]` : row.chat_label,
              snippet: truncateSnippet(row.scrubbed_text),
              timestamp: row.created_at,
              reference: row.project_name ?? row.channel,
              score: scoreMatch({
                queryLower,
                terms,
                primary: `${row.chat_label} ${row.project_name ?? ""}`,
                secondary: row.scrubbed_text,
              }),
            })),
          ),
          Effect.mapError((cause) => toRecallError("Failed to query work context notes.", cause)),
        );
      };

      const queryCalendar = (
        queryLower: string,
        terms: ReadonlyArray<string>,
        likePatterns: ReadonlyArray<string>,
        sourceLimit: number,
      ): Effect.Effect<ReadonlyArray<TimeTravelRecallHit>, LifeCaptureError> => {
        if (likePatterns.length === 0) return Effect.succeed([]);
        return sql`
          SELECT
            id,
            feed_name,
            title,
            description,
            location,
            start_at,
            matched_project
          FROM calendar_events
          WHERE ${sql.or(
            likePatterns.flatMap((pattern) => [
              sql`title LIKE ${pattern} ESCAPE '\\'`,
              sql`description LIKE ${pattern} ESCAPE '\\'`,
              sql`location LIKE ${pattern} ESCAPE '\\'`,
            ]),
          )}
          ORDER BY start_at DESC
          LIMIT ${sourceLimit}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap(decodeCalendarRows),
          Effect.map((rows) =>
            rows.map((row): TimeTravelRecallHit => {
              const snippetSource =
                row.description.trim().length > 0
                  ? row.description
                  : row.location.trim().length > 0
                    ? `${row.location} (${row.start_at})`
                    : row.start_at;
              return {
                id: row.id,
                source: "calendar",
                title: row.title,
                snippet: truncateSnippet(snippetSource),
                timestamp: row.start_at,
                reference:
                  row.matched_project ??
                  (row.location.trim().length > 0 ? row.location : row.feed_name),
                score: scoreMatch({
                  queryLower,
                  terms,
                  primary: row.title,
                  secondary: `${row.description} ${row.location} ${row.matched_project ?? ""}`,
                }),
              };
            }),
          ),
          Effect.mapError((cause) => toRecallError("Failed to query calendar events.", cause)),
        );
      };

      const queryThreads = (
        queryLower: string,
        terms: ReadonlyArray<string>,
        likePatterns: ReadonlyArray<string>,
        sourceLimit: number,
      ): Effect.Effect<ReadonlyArray<TimeTravelRecallHit>> => {
        if (likePatterns.length === 0) return Effect.succeed([]);
        return sql`
          SELECT
            thread_id,
            project_id,
            title,
            default_provider,
            updated_at
          FROM orchestration_v2_projection_threads
          WHERE deleted_at IS NULL
            AND (${sql.or(likePatterns.map((pattern) => sql`title LIKE ${pattern} ESCAPE '\\'`))})
          ORDER BY updated_at DESC
          LIMIT ${sourceLimit}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap(decodeThreadRows),
          Effect.map((rows) =>
            rows.map((row): TimeTravelRecallHit => ({
              id: row.thread_id,
              source: "thread",
              title: row.title,
              snippet: truncateSnippet(`${row.default_provider} thread: ${row.title}`),
              timestamp: row.updated_at,
              reference: row.project_id,
              score: scoreMatch({
                queryLower,
                terms,
                primary: row.title,
                secondary: row.default_provider,
              }),
            })),
          ),
          // Minimal test DBs may omit orchestration V2 projection tables.
          Effect.orElseSucceed(() => [] as ReadonlyArray<TimeTravelRecallHit>),
        );
      };

      const recall: TimeTravelRecallService["Service"]["recall"] = Effect.fn(
        "TimeTravelRecallService.recall",
      )(function* (input) {
        const startMs = yield* Clock.currentTimeMillis;
        const query = input.query.trim();
        const limit = Math.max(1, Math.min(50, Math.trunc(input.limit ?? DEFAULT_RECALL_LIMIT)));
        const sources = input.sources ?? ALL_SOURCES;
        const enabled = new Set<TimeTravelRecallSource>(sources);

        if (query.length === 0 || enabled.size === 0) {
          const endMs = yield* Clock.currentTimeMillis;
          return {
            query,
            hits: [],
            elapsedMs: Math.max(0, Math.round(endMs - startMs)),
          } satisfies TimeTravelRecallResult;
        }

        const queryLower = query.toLowerCase();
        const terms = extractSearchTerms(query);
        const likePatterns = buildLikePatterns(query, terms);
        const sourceLimit = Math.max(limit * 2, 25);

        const batches = yield* Effect.all([
          enabled.has("obsidian_memory")
            ? queryObsidianMemory(queryLower, terms, likePatterns, sourceLimit)
            : Effect.succeed([] as ReadonlyArray<TimeTravelRecallHit>),
          enabled.has("life_capture")
            ? queryLifeCaptures(queryLower, terms, likePatterns, sourceLimit)
            : Effect.succeed([] as ReadonlyArray<TimeTravelRecallHit>),
          enabled.has("work_context")
            ? queryWorkContext(queryLower, terms, likePatterns, sourceLimit)
            : Effect.succeed([] as ReadonlyArray<TimeTravelRecallHit>),
          enabled.has("calendar")
            ? queryCalendar(queryLower, terms, likePatterns, sourceLimit)
            : Effect.succeed([] as ReadonlyArray<TimeTravelRecallHit>),
          enabled.has("thread")
            ? queryThreads(queryLower, terms, likePatterns, sourceLimit)
            : Effect.succeed([] as ReadonlyArray<TimeTravelRecallHit>),
        ]);

        const merged = batches
          .flat()
          .toSorted(
            (a, b) =>
              b.score - a.score ||
              (b.timestamp ?? "").localeCompare(a.timestamp ?? "") ||
              a.id.localeCompare(b.id),
          )
          .slice(0, limit);

        const endMs = yield* Clock.currentTimeMillis;
        return {
          query,
          hits: merged,
          elapsedMs: Math.max(0, Math.round(endMs - startMs)),
        } satisfies TimeTravelRecallResult;
      });

      const buildDailyBrief: TimeTravelRecallService["Service"]["buildDailyBrief"] = Effect.fn(
        "TimeTravelRecallService.buildDailyBrief",
      )(function* (input) {
        const now = yield* DateTime.now;
        const generatedAt = DateTime.formatIso(DateTime.toUtc(now));
        const hoursAhead = Math.max(1, Math.min(72, Math.trunc(input.hoursAhead ?? 24)));

        const [calendarOpt, lifeOpt, predictionOpt] = yield* Effect.all([
          Effect.serviceOption(CalendarService.CalendarService),
          Effect.serviceOption(LifeCaptureService.LifeCaptureService),
          Effect.serviceOption(ProactivePredictionService.ProactivePredictionService),
        ]);

        const upcomingEvents = Option.isSome(calendarOpt)
          ? yield* calendarOpt.value.getUpcoming({ hoursAhead }).pipe(
              Effect.map((res) =>
                res.events.map((event) => ({
                  title: event.title,
                  startAt: event.startAt,
                  matchedProject: event.matchedProject,
                })),
              ),
              Effect.catch((error) =>
                Effect.logWarning("Failed to load upcoming calendar events for daily brief", {
                  error: error.message,
                }).pipe(
                  Effect.as(
                    [] as ReadonlyArray<{
                      readonly title: string;
                      readonly startAt: string;
                      readonly matchedProject: string | null;
                    }>,
                  ),
                ),
              ),
            )
          : [];

        let recapSummary: string | null = null;
        if (Option.isSome(lifeOpt)) {
          const todayRecap = yield* lifeOpt.value
            .recap({ period: "today" })
            .pipe(Effect.orElseSucceed(() => null));
          recapSummary = todayRecap ? formatRecapSummaryLine(todayRecap) : null;
          if (recapSummary === null) {
            const monthRecap = yield* lifeOpt.value
              .recap({ period: "month" })
              .pipe(Effect.orElseSucceed(() => null));
            const monthLine = monthRecap ? formatRecapSummaryLine(monthRecap) : null;
            if (monthLine !== null) {
              recapSummary = `Month: ${monthLine}`;
            }
          }
        }

        const alerts = Option.isSome(predictionOpt)
          ? yield* predictionOpt.value.list({ limit: 10 }).pipe(
              Effect.map((res) => res.items.map((item) => ({ title: item.title }))),
              Effect.catch((error) =>
                Effect.logWarning("Failed to load proactive predictions for daily brief", {
                  error: error.message,
                }).pipe(Effect.as([] as ReadonlyArray<{ readonly title: string }>)),
              ),
            )
          : [];

        const formatted = buildSpokenDailyBrief({
          upcomingEvents,
          recapSummary,
          alerts,
          ...(input.language !== undefined ? { language: input.language } : {}),
        });

        return {
          spokenText: formatted.spokenText,
          markdownSummary: formatted.markdownSummary,
          upcomingEventCount: upcomingEvents.length,
          activeAlertCount: alerts.length,
          generatedAt,
        } satisfies DailyBriefResult;
      });

      return TimeTravelRecallService.of({
        recall,
        buildDailyBrief,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = () => makeLayer();
