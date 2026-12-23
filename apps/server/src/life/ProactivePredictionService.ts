import {
  DEFAULT_CALENDAR_CONFIG,
  DEFAULT_PROACTIVE_PREDICTIONS,
  MarkBillPaidInput,
  MarkBillPaidResult,
  ProactivePredictionDismissInput,
  ProactivePredictionDismissResult,
  ProactivePredictionError,
  ProactivePredictionItem,
  ProactivePredictionKind,
  ProactivePredictionsListInput,
  ProactivePredictionsListResult,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as LifeCaptureService from "./LifeCaptureService.ts";
import * as ServerSettings from "../serverSettings.ts";

const MS_PER_DAY = 24 * 60 * 60 * 1000;
const MS_PER_HOUR = 60 * 60 * 1000;
const MS_PER_MINUTE = 60 * 1000;

const PredictionDbRow = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  title: Schema.String,
  detail: Schema.String,
  severity: Schema.String,
  suggested_action: Schema.NullOr(Schema.String),
  dismissed_at: Schema.NullOr(Schema.String),
  created_at: Schema.String,
});

const ExpenseCaptureDbRow = Schema.Struct({
  title: Schema.String,
  amount: Schema.Number,
  currency: Schema.NullOr(Schema.String),
  category: Schema.NullOr(Schema.String),
  created_at: Schema.String,
});

const CalendarEventDbRow = Schema.Struct({
  feed_id: Schema.String,
  uid: Schema.String,
  title: Schema.String,
  description: Schema.String,
  location: Schema.String,
  start_at: Schema.String,
  end_at: Schema.String,
  all_day: Schema.Number,
  matched_project: Schema.NullOr(Schema.String),
});

const CountDbRow = Schema.Struct({
  count: Schema.Number,
});

const decodePredictionRows = Schema.decodeUnknownEffect(Schema.Array(PredictionDbRow));
const decodeExpenseRows = Schema.decodeUnknownEffect(Schema.Array(ExpenseCaptureDbRow));
const decodeCalendarRows = Schema.decodeUnknownEffect(Schema.Array(CalendarEventDbRow));
const decodeCountRows = Schema.decodeUnknownEffect(Schema.Array(CountDbRow));
const decodeKind = Schema.decodeUnknownSync(ProactivePredictionKind);
const decodeSeverity = Schema.decodeUnknownSync(Schema.Literals(["info", "warn"]));

const isProactivePredictionError = Schema.is(ProactivePredictionError);

function toPredictionError(fallback: string, cause: unknown): ProactivePredictionError {
  if (isProactivePredictionError(cause)) return cause;
  return new ProactivePredictionError({ message: fallback, cause });
}

function parseHmMinutes(hm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hm.trim());
  if (!match) return null;
  return Number.parseInt(match[1]!, 10) * 60 + Number.parseInt(match[2]!, 10);
}

export function isWithinQuietHours(nowHm: string, startHm: string, endHm: string): boolean {
  const nowMin = parseHmMinutes(nowHm);
  const startMin = parseHmMinutes(startHm);
  const endMin = parseHmMinutes(endHm);
  if (nowMin === null || startMin === null || endMin === null || startMin === endMin) {
    return false;
  }
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  return nowMin >= startMin || nowMin < endMin;
}

function resolveTimeZone(timeZone?: string): string {
  const candidate = timeZone?.trim() ?? "";
  if (candidate.length > 0) {
    try {
      return new Intl.DateTimeFormat("en-US", { timeZone: candidate }).resolvedOptions().timeZone;
    } catch {
      // Fall back to host timezone.
    }
  }
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

function getLocalDateTimeParts(
  epochMs: number,
  timeZone: string,
): {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hm: string;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(epochMs);
  const map = new Map<string, string>();
  for (const part of parts) {
    if (part.type !== "literal") {
      map.set(part.type, part.value);
    }
  }
  const hour = map.get("hour") ?? "00";
  const minute = map.get("minute") ?? "00";
  return {
    year: Number.parseInt(map.get("year") ?? "1970", 10),
    month: Number.parseInt(map.get("month") ?? "1", 10),
    day: Number.parseInt(map.get("day") ?? "1", 10),
    hm: `${hour}:${minute}`,
  };
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeBillTitle(title: string): string {
  return title.toLowerCase().replace(/\d+/g, "").replace(/\s+/g, " ").trim();
}

interface CandidatePrediction {
  readonly dedupeKey: string;
  readonly kind: ProactivePredictionKind;
  readonly title: string;
  readonly detail: string;
  readonly severity: "info" | "warn";
  readonly suggestedAction: string | null;
}

export class ProactivePredictionService extends Context.Service<
  ProactivePredictionService,
  {
    readonly evaluateNow: () => Effect.Effect<
      { readonly created: number; readonly quietHours: boolean },
      ProactivePredictionError
    >;
    readonly list: (
      input: ProactivePredictionsListInput,
    ) => Effect.Effect<ProactivePredictionsListResult, ProactivePredictionError>;
    readonly dismiss: (
      input: ProactivePredictionDismissInput,
    ) => Effect.Effect<ProactivePredictionDismissResult, ProactivePredictionError>;
    readonly markBillPaid: (
      input: MarkBillPaidInput,
    ) => Effect.Effect<MarkBillPaidResult, ProactivePredictionError>;
  }
>()("t3/life/ProactivePredictionService") {}

const makeLayer = () =>
  Layer.effect(
    ProactivePredictionService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const secureRandom = yield* SecureRandom.SecureRandom;

      const evaluateNow: ProactivePredictionService["Service"]["evaluateNow"] = Effect.fn(
        "ProactivePredictionService.evaluateNow",
      )(function* () {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) => toPredictionError("Failed to read server settings.", cause)),
        );
        const config = settings.proactivePredictions ?? DEFAULT_PROACTIVE_PREDICTIONS;
        const calendarConfig = settings.calendar ?? DEFAULT_CALENDAR_CONFIG;
        const defaultCurrency = (settings.lifeCapture?.defaultCurrency || "IDR").toUpperCase();
        const timeZone = resolveTimeZone(settings.lifeCapture?.timeZone);

        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const nowIso = DateTime.formatIso(DateTime.toUtc(now));
        const localNow = getLocalDateTimeParts(nowMs, timeZone);
        const quietHours = isWithinQuietHours(
          localNow.hm,
          config.quietHoursStart,
          config.quietHoursEnd,
        );

        if (!config.enabled) {
          return { created: 0, quietHours };
        }

        const utcDateStr = nowIso.slice(0, 10);
        const todayStartIso = `${utcDateStr}T00:00:00.000Z`;
        const thirtyFiveDaysAgoIso = DateTime.formatIso(
          DateTime.toUtc(DateTime.makeUnsafe(nowMs - 35 * MS_PER_DAY)),
        );
        const nowMinus5mIso = DateTime.formatIso(
          DateTime.toUtc(DateTime.makeUnsafe(nowMs - 5 * MS_PER_MINUTE)),
        );
        const nowPlus48hIso = DateTime.formatIso(
          DateTime.toUtc(DateTime.makeUnsafe(nowMs + 48 * MS_PER_HOUR)),
        );
        const nowPlusBriefIso = DateTime.formatIso(
          DateTime.toUtc(
            DateTime.makeUnsafe(nowMs + calendarConfig.preMeetingBriefMinutes * MS_PER_MINUTE),
          ),
        );

        const [rawAllExpenses, rawUpcomingEvents, rawBriefEvents, rawTodayCount] =
          yield* Effect.all([
            sql`
              SELECT title, amount, currency, category, created_at
              FROM life_captures
              WHERE undone_at IS NULL AND kind = 'expense' AND amount IS NOT NULL
            `.pipe(NodeSqliteClient.readOnly),
            sql`
              SELECT feed_id, uid, title, description, location, start_at, end_at, all_day, matched_project
              FROM calendar_events
              WHERE all_day = 0 AND start_at >= ${nowMinus5mIso} AND start_at <= ${nowPlus48hIso}
              ORDER BY start_at ASC
            `.pipe(NodeSqliteClient.readOnly),
            sql`
              SELECT feed_id, uid, title, description, location, start_at, end_at, all_day, matched_project
              FROM calendar_events
              WHERE all_day = 0 AND start_at >= ${nowIso} AND start_at <= ${nowPlusBriefIso}
              ORDER BY start_at ASC
            `.pipe(NodeSqliteClient.readOnly),
            sql`
              SELECT COUNT(*) AS count
              FROM proactive_predictions
              WHERE created_at >= ${todayStartIso}
            `.pipe(NodeSqliteClient.readOnly),
          ]).pipe(
            Effect.mapError((cause) =>
              toPredictionError("Failed to query proactive prediction inputs.", cause),
            ),
          );

        const [expenses, upcomingEvents, briefEvents, todayCountRows] = yield* Effect.all([
          decodeExpenseRows(rawAllExpenses),
          decodeCalendarRows(rawUpcomingEvents),
          decodeCalendarRows(rawBriefEvents),
          decodeCountRows(rawTodayCount),
        ]).pipe(
          Effect.mapError((cause) =>
            toPredictionError("Failed to decode proactive prediction inputs.", cause),
          ),
        );

        const candidates: Array<CandidatePrediction> = [];

        // 1. Spending spike (last 7d vs previous 28d weekly average, >= 3 prior rows)
        const last7StartMs = nowMs - 7 * MS_PER_DAY;
        const prev28StartMs = Date.parse(thirtyFiveDaysAgoIso);
        const byCurrency = new Map<
          string,
          { last7Total: number; prev28Total: number; prev28Count: number }
        >();
        for (const row of expenses) {
          const createdMs = Date.parse(row.created_at);
          if (!Number.isFinite(createdMs) || createdMs > nowMs || createdMs < prev28StartMs) {
            continue;
          }
          const currency = (row.currency ?? defaultCurrency).toUpperCase();
          const bucket = byCurrency.get(currency) ?? {
            last7Total: 0,
            prev28Total: 0,
            prev28Count: 0,
          };
          if (createdMs >= last7StartMs) {
            bucket.last7Total += row.amount;
          } else {
            bucket.prev28Total += row.amount;
            bucket.prev28Count += 1;
          }
          byCurrency.set(currency, bucket);
        }

        for (const [currency, stats] of byCurrency) {
          if (stats.prev28Count < 3 || stats.prev28Total <= 0) continue;
          const weeklyAvg = stats.prev28Total / 4;
          if (stats.last7Total >= weeklyAvg * config.spendingSpikeMultiplier) {
            const ratio = (stats.last7Total / weeklyAvg).toFixed(1);
            candidates.push({
              dedupeKey: `spending_spike:${currency}:${utcDateStr}`,
              kind: "spending_spike",
              title: `Spending spike (${currency})`,
              detail: `Last 7 days spending (${roundMoney(stats.last7Total)} ${currency}) is ${ratio}x your 4-week weekly average (${roundMoney(weeklyAvg)} ${currency}).`,
              severity: "warn",
              suggestedAction: "Review expenses via life recap",
            });
          }
        }

        // 2. Schedule conflict (overlapping non-all-day events in next 48h)
        const parsedUpcoming = upcomingEvents
          .map((row) => ({
            row,
            startMs: Date.parse(row.start_at),
            endMs: Date.parse(row.end_at),
          }))
          .filter(
            (item) =>
              Number.isFinite(item.startMs) &&
              Number.isFinite(item.endMs) &&
              item.endMs > item.startMs,
          );

        for (let i = 0; i < parsedUpcoming.length; i += 1) {
          const a = parsedUpcoming[i]!;
          for (let j = i + 1; j < parsedUpcoming.length; j += 1) {
            const b = parsedUpcoming[j]!;
            if (b.startMs >= a.endMs) break;
            candidates.push({
              dedupeKey: `schedule_conflict:${a.row.feed_id}:${a.row.uid}:${a.row.start_at}::${b.row.feed_id}:${b.row.uid}:${b.row.start_at}`,
              kind: "schedule_conflict",
              title: `Schedule conflict: ${a.row.title} & ${b.row.title}`,
              detail: `"${a.row.title}" (${a.row.start_at} to ${a.row.end_at}) overlaps with "${b.row.title}" (${b.row.start_at} to ${b.row.end_at}).`,
              severity: "warn",
              suggestedAction: "Reschedule one of the overlapping events",
            });
          }
        }

        // 3. Pre-meeting brief (within preMeetingBriefMinutes)
        for (const event of briefEvents) {
          const projectSuffix = event.matched_project ? ` [${event.matched_project}]` : "";
          const detailParts = [`Starts at ${event.start_at}.`];
          if (event.matched_project) {
            detailParts.push(`Project: ${event.matched_project}.`);
          }
          if (event.location.trim().length > 0) {
            detailParts.push(`Location: ${event.location.trim()}.`);
          }
          if (event.description.trim().length > 0) {
            detailParts.push(event.description.trim().slice(0, 140));
          }
          candidates.push({
            dedupeKey: `pre_meeting_brief:${event.feed_id}:${event.uid}:${event.start_at}`,
            kind: "pre_meeting_brief",
            title: `Pre-meeting brief: ${event.title}${projectSuffix}`,
            detail: detailParts.join(" "),
            severity: "info",
            suggestedAction: event.matched_project
              ? `Open ${event.matched_project} context before meeting`
              : "Prepare for upcoming meeting",
          });
        }

        // 4. Recurring bill (>= 2 distinct prior months within +/- 3 days of today's DOM, missing this month)
        const currentYm = localNow.year * 12 + (localNow.month - 1);
        const currentYmStr = `${localNow.year}-${String(localNow.month).padStart(2, "0")}`;
        const billGroups = new Map<
          string,
          {
            label: string;
            priorMonths: Set<number>;
            loggedThisMonth: boolean;
          }
        >();

        for (const row of expenses) {
          const createdMs = Date.parse(row.created_at);
          if (!Number.isFinite(createdMs) || createdMs > nowMs) continue;
          const parts = getLocalDateTimeParts(createdMs, timeZone);
          const rowYm = parts.year * 12 + (parts.month - 1);
          const category = row.category?.trim() ?? "";
          const normalizedTitle = normalizeBillTitle(row.title);
          const key =
            category.length > 0
              ? `cat:${category.toLowerCase()}`
              : `title:${normalizedTitle || row.title.trim().toLowerCase()}`;
          const label = category.length > 0 ? category : row.title.trim();

          const group = billGroups.get(key) ?? {
            label,
            priorMonths: new Set<number>(),
            loggedThisMonth: false,
          };

          if (rowYm === currentYm) {
            group.loggedThisMonth = true;
          } else if (rowYm < currentYm && Math.abs(parts.day - localNow.day) <= 3) {
            group.priorMonths.add(rowYm);
          }
          billGroups.set(key, group);
        }

        for (const [key, group] of billGroups) {
          if (!group.loggedThisMonth && group.priorMonths.size >= 2) {
            candidates.push({
              dedupeKey: `recurring_bill:${key}:${currentYmStr}`,
              kind: "recurring_bill",
              title: `Recurring bill check: ${group.label}`,
              detail: `"${group.label}" appeared in ${group.priorMonths.size} previous months around day ${localNow.day} and has not been logged this month yet.`,
              severity: "info",
              suggestedAction: `Log ${group.label} expense if paid`,
            });
          }
        }

        const existingToday = Math.max(0, Math.trunc(todayCountRows[0]?.count ?? 0));
        const remainingBudget = Math.max(0, config.maxNudgesPerDay - existingToday);
        if (remainingBudget === 0 || candidates.length === 0) {
          return { created: 0, quietHours };
        }

        let created = 0;
        yield* sql
          .withTransaction(
            Effect.gen(function* () {
              for (const candidate of candidates) {
                if (created >= remainingBudget) break;
                const uuid = yield* secureRandom.uuidV4();
                const id = `prd_${uuid.replace(/-/g, "").slice(0, 12)}`;
                yield* sql`
                  INSERT OR IGNORE INTO proactive_predictions (
                    id,
                    dedupe_key,
                    kind,
                    title,
                    detail,
                    severity,
                    suggested_action,
                    dismissed_at,
                    created_at
                  )
                  VALUES (
                    ${id},
                    ${candidate.dedupeKey},
                    ${candidate.kind},
                    ${candidate.title},
                    ${candidate.detail},
                    ${candidate.severity},
                    ${candidate.suggestedAction},
                    ${null},
                    ${nowIso}
                  )
                `;
                const insertedCheck = yield* sql`
                  SELECT COUNT(*) AS count
                  FROM proactive_predictions
                  WHERE id = ${id}
                `.pipe(Effect.flatMap(decodeCountRows));
                if ((insertedCheck[0]?.count ?? 0) > 0) {
                  created += 1;
                }
              }
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              toPredictionError("Failed to persist proactive predictions.", cause),
            ),
          );

        return { created, quietHours };
      });

      const list: ProactivePredictionService["Service"]["list"] = Effect.fn(
        "ProactivePredictionService.list",
      )(function* (input) {
        const limit = input.limit ?? 20;
        const whereClause =
          input.includeDismissed === true ? sql`` : sql`WHERE dismissed_at IS NULL`;
        const raw = yield* sql`
          SELECT
            id,
            kind,
            title,
            detail,
            severity,
            suggested_action,
            dismissed_at,
            created_at
          FROM proactive_predictions
          ${whereClause}
          ORDER BY created_at DESC, rowid DESC
          LIMIT ${limit}
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) =>
            toPredictionError("Failed to list proactive predictions.", cause),
          ),
        );

        const rows = yield* decodePredictionRows(raw).pipe(
          Effect.mapError((cause) =>
            toPredictionError("Failed to decode proactive predictions.", cause),
          ),
        );

        const items: ReadonlyArray<ProactivePredictionItem> = rows.map((row) => ({
          id: row.id,
          kind: decodeKind(row.kind),
          title: row.title,
          detail: row.detail,
          severity: decodeSeverity(row.severity),
          suggestedAction: row.suggested_action,
          createdAt: row.created_at,
          dismissedAt: row.dismissed_at,
        }));

        return { items } satisfies ProactivePredictionsListResult;
      });

      const dismiss: ProactivePredictionService["Service"]["dismiss"] = Effect.fn(
        "ProactivePredictionService.dismiss",
      )(function* (input) {
        const now = yield* DateTime.now;
        const dismissedAt = DateTime.formatIso(DateTime.toUtc(now));

        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              const existingRaw = yield* sql`
                SELECT COUNT(*) AS count
                FROM proactive_predictions
                WHERE id = ${input.id} AND dismissed_at IS NULL
              `;
              const existing = yield* decodeCountRows(existingRaw);
              if ((existing[0]?.count ?? 0) === 0) {
                return { dismissed: false } satisfies ProactivePredictionDismissResult;
              }
              yield* sql`
                UPDATE proactive_predictions
                SET dismissed_at = ${dismissedAt}
                WHERE id = ${input.id} AND dismissed_at IS NULL
              `;
              return { dismissed: true } satisfies ProactivePredictionDismissResult;
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              toPredictionError("Failed to dismiss proactive prediction.", cause),
            ),
          );
      });

      const markBillPaid: ProactivePredictionService["Service"]["markBillPaid"] = Effect.fn(
        "ProactivePredictionService.markBillPaid",
      )(function* (input) {
        const raw = yield* sql`
          SELECT
            id,
            kind,
            title,
            detail,
            severity,
            suggested_action,
            dismissed_at,
            created_at
          FROM proactive_predictions
          WHERE id = ${input.predictionId}
          LIMIT 1
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.mapError((cause) =>
            toPredictionError("Failed to look up proactive prediction.", cause),
          ),
        );

        const rows = yield* decodePredictionRows(raw).pipe(
          Effect.mapError((cause) =>
            toPredictionError("Failed to decode proactive prediction.", cause),
          ),
        );
        const row = rows[0];
        if (row === undefined) {
          return yield* new ProactivePredictionError({
            message: `Proactive prediction "${input.predictionId}" not found.`,
          });
        }

        const resolvedTitle =
          input.title?.trim() ||
          row.title.replace(/^Recurring bill check:\s*/i, "").trim() ||
          row.title;

        if (row.dismissed_at !== null) {
          return {
            dismissed: false,
            captureId: null,
            message: `Prediction "${resolvedTitle}" was already dismissed.`,
          } satisfies MarkBillPaidResult;
        }

        let captureId: string | null = null;
        if (input.amount !== undefined && Number.isFinite(input.amount) && input.amount > 0) {
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError((cause) => toPredictionError("Failed to read server settings.", cause)),
          );
          const currency = (
            input.currency?.trim() ||
            settings.lifeCapture?.defaultCurrency ||
            "IDR"
          ).toUpperCase();
          const lifeCaptureOpt = yield* Effect.serviceOption(LifeCaptureService.LifeCaptureService);
          if (Option.isSome(lifeCaptureOpt)) {
            captureId = yield* lifeCaptureOpt.value
              .capture({
                text: `${resolvedTitle} ${input.amount} ${currency}`,
                source: "web",
                currencyOverride: currency,
              })
              .pipe(
                Effect.map((result) => result.entry.id as string),
                Effect.catch((error) =>
                  Effect.logWarning("Failed to capture paid bill expense", {
                    predictionId: row.id,
                    error: error.message,
                  }).pipe(Effect.as(null)),
                ),
              );
          }
        }

        const now = yield* DateTime.now;
        const dismissedAt = DateTime.formatIso(DateTime.toUtc(now));
        yield* sql`
          UPDATE proactive_predictions
          SET dismissed_at = ${dismissedAt}
          WHERE id = ${row.id} AND dismissed_at IS NULL
        `.pipe(
          Effect.mapError((cause) =>
            toPredictionError("Failed to dismiss paid bill prediction.", cause),
          ),
        );

        return {
          dismissed: true,
          captureId,
          message:
            captureId !== null
              ? `Marked "${resolvedTitle}" paid and logged expense (${captureId}).`
              : `Marked "${resolvedTitle}" paid.`,
        } satisfies MarkBillPaidResult;
      });

      return ProactivePredictionService.of({
        evaluateNow,
        list,
        dismiss,
        markBillPaid,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = () => makeLayer();
