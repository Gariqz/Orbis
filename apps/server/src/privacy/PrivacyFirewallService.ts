import {
  DEFAULT_PRIVACY_FIREWALL,
  PrivacyAuditAction,
  PrivacyAuditEntry,
  PrivacyAuditListInput,
  PrivacyAuditListResult,
  PrivacyAuditSource,
  PrivacyFirewallError,
  PrivacyPurgeInput,
  PrivacyPurgeResult,
  PrivacySetPausedInput,
  PrivacySetPausedResult,
  PrivacyZone,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  evaluateContactPrivacyZone,
  isPrivacyFirewallPaused,
  scrubSensitiveContent,
} from "@t3tools/shared/privacyFirewall";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as ServerSettings from "../serverSettings.ts";

const MAX_AUDIT_SUMMARY_CHARS = 120;

const AuditDbRow = Schema.Struct({
  id: Schema.String,
  source: Schema.String,
  zone: Schema.String,
  action: Schema.String,
  sender_label: Schema.String,
  redacted_categories_json: Schema.String,
  summary: Schema.String,
  created_at: Schema.String,
});

const CountDbRow = Schema.Struct({
  count: Schema.Number,
});

const decodeAuditDbRows = Schema.decodeUnknownEffect(Schema.Array(AuditDbRow));
const decodeCountDbRows = Schema.decodeUnknownEffect(Schema.Array(CountDbRow));
const decodeSource = Schema.decodeUnknownSync(PrivacyAuditSource);
const decodeZone = Schema.decodeUnknownSync(PrivacyZone);
const decodeAction = Schema.decodeUnknownSync(PrivacyAuditAction);
const encodeCategoriesJson = Schema.encodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);
const decodeCategoriesJson = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

const isPrivacyFirewallError = Schema.is(PrivacyFirewallError);

function toPrivacyFirewallError(fallback: string, cause: unknown): PrivacyFirewallError {
  if (isPrivacyFirewallError(cause)) return cause;
  return new PrivacyFirewallError({ message: fallback, cause });
}

function truncateSummary(text: string): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  if (collapsed.length <= MAX_AUDIT_SUMMARY_CHARS) {
    return collapsed;
  }
  return `${collapsed.slice(0, MAX_AUDIT_SUMMARY_CHARS - 3)}...`;
}

function resolveSenderLabel(input: {
  readonly senderName?: string | null;
  readonly senderId?: string | null;
  readonly groupName?: string | null;
  readonly chatId?: string | null;
  readonly isSelfChannel?: boolean;
}): string {
  const candidates = [input.senderName, input.senderId, input.groupName, input.chatId];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && trimmed.length > 0) {
      return trimmed;
    }
  }
  return input.isSelfChannel ? "self" : "unknown";
}

function utcDayStartIso(now: DateTime.DateTime): string {
  const utcIso = DateTime.formatIso(DateTime.toUtc(now));
  return `${utcIso.slice(0, 10)}T00:00:00.000Z`;
}

export interface ScrubAndEvaluateInput {
  readonly source: PrivacyAuditSource;
  readonly text: string;
  readonly senderId?: string | null;
  readonly chatId?: string | null;
  readonly senderName?: string | null;
  readonly groupName?: string | null;
  readonly isSelfChannel?: boolean;
}

export interface ScrubAndEvaluateResult {
  readonly allowed: boolean;
  readonly zone: PrivacyZone;
  readonly action: PrivacyAuditAction;
  readonly scrubbedText: string;
  readonly redactedCategories: ReadonlyArray<string>;
  readonly reason: string;
}

export interface RecordWorkContextNoteInput {
  readonly channel: string;
  readonly chatId: string;
  readonly chatLabel: string;
  readonly senderLabel: string;
  readonly scrubbedText: string;
  readonly projectName?: string | null;
}

export class PrivacyFirewallService extends Context.Service<
  PrivacyFirewallService,
  {
    readonly scrubAndEvaluate: (
      input: ScrubAndEvaluateInput,
    ) => Effect.Effect<ScrubAndEvaluateResult, PrivacyFirewallError>;
    readonly recordWorkContextNote: (
      input: RecordWorkContextNoteInput,
    ) => Effect.Effect<{ readonly id: string }, PrivacyFirewallError>;
    readonly listAudit: (
      input: PrivacyAuditListInput,
    ) => Effect.Effect<PrivacyAuditListResult, PrivacyFirewallError>;
    readonly purge: (
      input: PrivacyPurgeInput,
    ) => Effect.Effect<PrivacyPurgeResult, PrivacyFirewallError>;
    readonly setPaused: (
      input: PrivacySetPausedInput,
    ) => Effect.Effect<PrivacySetPausedResult, PrivacyFirewallError>;
  }
>()("t3/privacy/PrivacyFirewallService") {}

const makeLayer = () =>
  Layer.effect(
    PrivacyFirewallService,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const secureRandom = yield* SecureRandom.SecureRandom;

      const makeId = Effect.fn("PrivacyFirewallService.makeId")(function* (prefix: string) {
        const uuid = yield* secureRandom
          .uuidV4()
          .pipe(
            Effect.mapError((cause) =>
              toPrivacyFirewallError("Failed to generate privacy firewall id.", cause),
            ),
          );
        return `${prefix}_${uuid.replace(/-/g, "").slice(0, 12)}`;
      });

      const insertAuditRow = Effect.fn("PrivacyFirewallService.insertAuditRow")(function* (entry: {
        readonly source: PrivacyAuditSource;
        readonly zone: PrivacyZone;
        readonly action: PrivacyAuditAction;
        readonly senderLabel: string;
        readonly redactedCategories: ReadonlyArray<string>;
        readonly summary: string;
        readonly createdAt: string;
      }) {
        const id = yield* makeId("pfa");
        const categoriesJson = yield* encodeCategoriesJson(entry.redactedCategories).pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to encode redacted categories.", cause),
          ),
        );
        yield* sql`
          INSERT INTO privacy_audit_log (
            id,
            source,
            zone,
            action,
            sender_label,
            redacted_categories_json,
            summary,
            created_at
          )
          VALUES (
            ${id},
            ${entry.source},
            ${entry.zone},
            ${entry.action},
            ${entry.senderLabel},
            ${categoriesJson},
            ${entry.summary},
            ${entry.createdAt}
          )
        `.pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to write privacy audit log.", cause),
          ),
        );
      });

      const scrubAndEvaluate: PrivacyFirewallService["Service"]["scrubAndEvaluate"] = Effect.fn(
        "PrivacyFirewallService.scrubAndEvaluate",
      )(function* (input) {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to read server settings.", cause),
          ),
        );
        const config = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const createdAt = DateTime.formatIso(DateTime.toUtc(now));
        const senderLabel = resolveSenderLabel(input);

        if (!input.isSelfChannel) {
          const evaluation = evaluateContactPrivacyZone({
            senderId: input.senderId ?? null,
            chatId: input.chatId ?? null,
            senderName: input.senderName ?? null,
            groupName: input.groupName ?? null,
            config,
            nowMs,
          });
          if (!evaluation.allowed) {
            const paused = isPrivacyFirewallPaused(config, nowMs);
            const action: PrivacyAuditAction = paused
              ? "paused"
              : evaluation.zone === "never_read"
                ? "blocked_never_read"
                : "blocked_unlisted";
            const summary = paused
              ? `Paused ingestion from ${senderLabel}`
              : `Blocked message from ${senderLabel}`;
            yield* insertAuditRow({
              source: input.source,
              zone: evaluation.zone,
              action,
              senderLabel,
              redactedCategories: [],
              summary: truncateSummary(summary),
              createdAt,
            });
            return {
              allowed: false,
              zone: evaluation.zone,
              action,
              scrubbedText: "",
              redactedCategories: [],
              reason: evaluation.reason,
            };
          }
        }

        const scrubResult = config.enabled
          ? scrubSensitiveContent(input.text, { strict: config.strictPiiScrubbing })
          : { scrubbedText: input.text, redactedCategories: [], hadRedactions: false };
        const zone: PrivacyZone = input.isSelfChannel ? "self_capture" : "work_allowlist";
        const action: PrivacyAuditAction = scrubResult.hadRedactions ? "redacted" : "allowed";

        yield* insertAuditRow({
          source: input.source,
          zone,
          action,
          senderLabel,
          redactedCategories: scrubResult.redactedCategories,
          summary: truncateSummary(scrubResult.scrubbedText),
          createdAt,
        });

        return {
          allowed: true,
          zone,
          action,
          scrubbedText: scrubResult.scrubbedText,
          redactedCategories: scrubResult.redactedCategories,
          reason: "Allowed",
        };
      });

      const recordWorkContextNote: PrivacyFirewallService["Service"]["recordWorkContextNote"] =
        Effect.fn("PrivacyFirewallService.recordWorkContextNote")(function* (input) {
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError((cause) =>
              toPrivacyFirewallError("Failed to read server settings.", cause),
            ),
          );
          const config = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
          const scrubbed = scrubSensitiveContent(input.scrubbedText, {
            strict: config.strictPiiScrubbing,
          }).scrubbedText;
          const now = yield* DateTime.now;
          const createdAt = DateTime.formatIso(DateTime.toUtc(now));
          const id = yield* makeId("wcn");

          yield* sql`
            INSERT INTO work_context_notes (
              id,
              channel,
              chat_id,
              chat_label,
              sender_label,
              scrubbed_text,
              project_name,
              created_at
            )
            VALUES (
              ${id},
              ${input.channel},
              ${input.chatId},
              ${input.chatLabel},
              ${input.senderLabel},
              ${scrubbed},
              ${input.projectName ?? null},
              ${createdAt}
            )
          `.pipe(
            Effect.mapError((cause) =>
              toPrivacyFirewallError("Failed to record work context note.", cause),
            ),
          );

          return { id };
        });

      const listAudit: PrivacyFirewallService["Service"]["listAudit"] = Effect.fn(
        "PrivacyFirewallService.listAudit",
      )(function* (input) {
        const settings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to read server settings.", cause),
          ),
        );
        const config = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
        const now = yield* DateTime.now;
        const nowMs = DateTime.toEpochMillis(now);
        const todayStart = utcDayStartIso(now);
        const limit = input.limit ?? 50;

        const conditions = [
          ...(input.source === undefined ? [] : [sql`source = ${input.source}`]),
          ...(input.action === undefined ? [] : [sql`action = ${input.action}`]),
        ];
        const whereClause = conditions.length > 0 ? sql`WHERE ${sql.and(conditions)}` : sql``;

        const [rawEntries, rawTotalToday] = yield* Effect.all([
          sql`
            SELECT
              id,
              source,
              zone,
              action,
              sender_label,
              redacted_categories_json,
              summary,
              created_at
            FROM privacy_audit_log
            ${whereClause}
            ORDER BY created_at DESC, rowid DESC
            LIMIT ${limit}
          `.pipe(NodeSqliteClient.readOnly),
          sql`
            SELECT COUNT(*) AS count
            FROM privacy_audit_log
            WHERE created_at >= ${todayStart}
          `.pipe(NodeSqliteClient.readOnly),
        ]).pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to query privacy audit log.", cause),
          ),
        );

        const [rows, countRows] = yield* Effect.all([
          decodeAuditDbRows(rawEntries),
          decodeCountDbRows(rawTotalToday),
        ]).pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to decode privacy audit log.", cause),
          ),
        );

        const entries: ReadonlyArray<PrivacyAuditEntry> = yield* Effect.forEach(rows, (row) =>
          Effect.gen(function* () {
            const redactedCategories = yield* decodeCategoriesJson(
              row.redacted_categories_json,
            ).pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<string>));
            return {
              id: row.id,
              source: decodeSource(row.source),
              zone: decodeZone(row.zone),
              action: decodeAction(row.action),
              senderLabel: row.sender_label,
              redactedCategories,
              summary: row.summary,
              createdAt: row.created_at,
            } satisfies PrivacyAuditEntry;
          }),
        ).pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to normalize privacy audit entries.", cause),
          ),
        );

        return {
          entries,
          paused: isPrivacyFirewallPaused(config, nowMs),
          pausedUntil: config.pausedUntil ?? null,
          totalToday: Math.max(0, Math.trunc(countRows[0]?.count ?? 0)),
        };
      });

      const purge: PrivacyFirewallService["Service"]["purge"] = Effect.fn(
        "PrivacyFirewallService.purge",
      )(function* (input) {
        const now = yield* DateTime.now;
        const todayStart = utcDayStartIso(now);

        return yield* sql
          .withTransaction(
            Effect.gen(function* () {
              let deletedAuditRows = 0;
              let deletedContextRows = 0;

              if (input.scope === "audit") {
                const countRaw = yield* sql`SELECT COUNT(*) AS count FROM privacy_audit_log`;
                const countRows = yield* decodeCountDbRows(countRaw);
                deletedAuditRows = Math.max(0, Math.trunc(countRows[0]?.count ?? 0));
                yield* sql`DELETE FROM privacy_audit_log`;
              } else if (input.scope === "work_context") {
                const countRaw = yield* sql`SELECT COUNT(*) AS count FROM work_context_notes`;
                const countRows = yield* decodeCountDbRows(countRaw);
                deletedContextRows = Math.max(0, Math.trunc(countRows[0]?.count ?? 0));
                yield* sql`DELETE FROM work_context_notes`;
              } else {
                const [auditCountRaw, contextCountRaw] = yield* Effect.all([
                  sql`SELECT COUNT(*) AS count FROM privacy_audit_log WHERE created_at >= ${todayStart}`,
                  sql`SELECT COUNT(*) AS count FROM work_context_notes WHERE created_at >= ${todayStart}`,
                ]);
                const [auditCountRows, contextCountRows] = yield* Effect.all([
                  decodeCountDbRows(auditCountRaw),
                  decodeCountDbRows(contextCountRaw),
                ]);
                deletedAuditRows = Math.max(0, Math.trunc(auditCountRows[0]?.count ?? 0));
                deletedContextRows = Math.max(0, Math.trunc(contextCountRows[0]?.count ?? 0));
                yield* sql`DELETE FROM privacy_audit_log WHERE created_at >= ${todayStart}`;
                yield* sql`DELETE FROM work_context_notes WHERE created_at >= ${todayStart}`;
              }

              return {
                deletedAuditRows,
                deletedContextRows,
                message: `Purged ${deletedAuditRows} audit row(s) and ${deletedContextRows} work context note(s).`,
              } satisfies PrivacyPurgeResult;
            }),
          )
          .pipe(
            Effect.mapError((cause) =>
              toPrivacyFirewallError("Failed to purge privacy data.", cause),
            ),
          );
      });

      const setPaused: PrivacyFirewallService["Service"]["setPaused"] = Effect.fn(
        "PrivacyFirewallService.setPaused",
      )(function* (input) {
        const currentSettings = yield* serverSettings.getSettings.pipe(
          Effect.mapError((cause) =>
            toPrivacyFirewallError("Failed to read server settings.", cause),
          ),
        );
        const currentConfig = currentSettings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
        const now = yield* DateTime.now;
        const pausedUntil =
          input.paused && input.durationMinutes !== undefined
            ? DateTime.formatIso(
                DateTime.toUtc(DateTime.add(now, { minutes: input.durationMinutes })),
              )
            : null;

        yield* serverSettings
          .updateSettings({
            privacyFirewall: {
              ...currentConfig,
              paused: input.paused,
              pausedUntil,
            },
          })
          .pipe(
            Effect.mapError((cause) =>
              toPrivacyFirewallError("Failed to update privacy firewall pause state.", cause),
            ),
          );

        return {
          paused: input.paused,
          pausedUntil,
        } satisfies PrivacySetPausedResult;
      });

      return PrivacyFirewallService.of({
        scrubAndEvaluate,
        recordWorkContextNote,
        listAudit,
        purge,
        setPaused,
      });
    }),
  );

export const layer = makeLayer();

export const makeLayerForTest = () => makeLayer();
