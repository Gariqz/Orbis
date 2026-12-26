import { assert, describe, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Migrator from "effect/sql/Migrator";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import MemoryChunksFts from "./Migrations/10001_MemoryChunksFts.ts";
import TaskBacklog from "./Migrations/10002_TaskBacklog.ts";
import AutomationPrimitives from "./Migrations/10003_AutomationPrimitives.ts";
import LifeCaptures from "./Migrations/10004_LifeCaptures.ts";
import OsControlAudit from "./Migrations/10005_OsControlAudit.ts";
import PrivacyAndCalendar from "./Migrations/10006_PrivacyAndCalendar.ts";
import WhatsAppAutoReplyInbox from "./Migrations/10007_WhatsAppAutoReplyInbox.ts";
import AutomationFlows from "./Migrations/10008_AutomationFlows.ts";
import SkillForgeAndEmail from "./Migrations/10009_SkillForgeAndEmail.ts";
import {
  hasLegacyOrbisMigrations,
  isLegacyOrbisMigrationRow,
  isUpstreamCompatMigrationId,
  LAST_CORE_MIGRATION_ID,
  ORBIS_FIRST_MIGRATION_ID,
  ORBIS_LEGACY_MIGRATION_MAPPINGS,
  reconcileOrbisMigrations,
} from "./reconcileOrbisMigrations.ts";

const UPSTREAM_T3_CODE_MIGRATIONS = [
  [126, "ScheduledTaskPendingOutcome"],
  [127, "ScheduledRunPromptIndex"],
  [128, "RunRestartContinuationIndex"],
  [129, "PendingSettleScripts"],
  [130, "CleanMessageSearchIndex"],
  [131, "WorkflowRunResultPreviews"],
  [132, "DropCommandReceiptSequenceIndex"],
  [133, "StripStoredToolOutputImageBytes"],
] as const;

const orbisMigrations = migrationManifest.filter(([id]) => id >= ORBIS_FIRST_MIGRATION_ID);

const seedCoreRecords = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, default_model_selection_json, scripts_json, created_at, updated_at, deleted_at
    )
    VALUES (
      'project-1', 'T3 Code', '/tmp/t3code', NULL, '[]', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL
    )
  `;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads (
      thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
      active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
    )
    VALUES (
      'thread-1', 'project-1', 'Main thread', 'codex', 'full-access', 'default',
      NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', NULL, NULL, '{}'
    )
  `;
  yield* sql`
    INSERT INTO orchestration_events (
      event_id, aggregate_kind, stream_id, stream_version, event_type, occurred_at,
      command_id, causation_event_id, correlation_id, actor_kind, payload_json, metadata_json
    )
    VALUES (
      'event-1', 'thread', 'thread-1', 0, 'thread.created', '2026-01-01T00:00:00.000Z',
      'command-1', NULL, NULL, 'client', '{}', '{}'
    )
  `;
});

const assertCoreRecordsIntact = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  assert.deepStrictEqual(
    yield* sql<{ readonly project_id: string; readonly title: string }>`
      SELECT project_id, title FROM projection_projects WHERE project_id = 'project-1'
    `,
    [{ project_id: "project-1", title: "T3 Code" }],
  );
  assert.deepStrictEqual(
    yield* sql<{ readonly thread_id: string; readonly title: string }>`
      SELECT thread_id, title FROM orchestration_v2_projection_threads WHERE thread_id = 'thread-1'
    `,
    [{ thread_id: "thread-1", title: "Main thread" }],
  );
  assert.deepStrictEqual(
    yield* sql<{ readonly event_id: string; readonly stream_id: string }>`
      SELECT event_id, stream_id FROM orchestration_events WHERE event_id = 'event-1'
    `,
    [{ event_id: "event-1", stream_id: "thread-1" }],
  );
});

const tableNames = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly name: string }>`
    SELECT name FROM sqlite_master WHERE type = 'table'
  `;
  return new Set(rows.map((row) => row.name));
});

const columnNames = (table: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql.unsafe<{ readonly name: string }>(`PRAGMA table_info(${table})`);
    return new Set(rows.map((row) => row.name));
  });

describe("reconcileOrbisMigrations", () => {
  it.effect(
    "upgrades an official T3 Code DB with upstream 126..133 migrations without colliding or losing data",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: LAST_CORE_MIGRATION_ID });
        yield* seedCoreRecords;

        for (const [id, name] of UPSTREAM_T3_CODE_MIGRATIONS) {
          yield* sql`
            INSERT INTO effect_sql_migrations (migration_id, name, created_at)
            VALUES (${id}, ${name}, '2026-10-01 00:00:00')
          `;
        }

        assert.isFalse(yield* hasLegacyOrbisMigrations());
        assert.deepStrictEqual(yield* runMigrations(), orbisMigrations);

        const upstreamRows = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
          readonly created_at: string;
        }>`
          SELECT migration_id, name, created_at
          FROM effect_sql_migrations
          WHERE migration_id BETWEEN 126 AND 134
          ORDER BY migration_id
        `;
        assert.deepStrictEqual(
          upstreamRows.map((row) => [row.migration_id, row.name, row.created_at]),
          UPSTREAM_T3_CODE_MIGRATIONS.map(([id, name]) => [id, name, "2026-10-01 00:00:00"]),
        );

        const tables = yield* tableNames;
        for (const expectedTable of [
          "memory_chunks",
          "task_backlog_items",
          "whatsapp_inbox_messages",
          "automation_flows",
          "skill_forge_entries",
          "email_draft_replies",
        ]) {
          assert.isTrue(tables.has(expectedTable), `missing table ${expectedTable}`);
        }
        assert.isTrue((yield* columnNames("scheduled_tasks")).has("delivery_json"));
        yield* assertCoreRecordsIntact;

        yield* sql`PRAGMA query_only = ON`;
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "upgrades an existing Orbis v0.6.0 DB by remapping 126..134 to 10001..10009 without replaying",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: LAST_CORE_MIGRATION_ID });
        yield* seedCoreRecords;

        yield* Migrator.make({})({
          loader: Migrator.fromRecord({
            "126_MemoryChunksFts": MemoryChunksFts,
            "127_TaskBacklog": TaskBacklog,
            "128_AutomationPrimitives": AutomationPrimitives,
            "129_LifeCaptures": LifeCaptures,
            "130_OsControlAudit": OsControlAudit,
            "131_PrivacyAndCalendar": PrivacyAndCalendar,
            "132_WhatsAppAutoReplyInbox": WhatsAppAutoReplyInbox,
            "133_AutomationFlows": AutomationFlows,
            "134_SkillForgeAndEmail": SkillForgeAndEmail,
          }),
        });
        yield* sql`
          UPDATE effect_sql_migrations
          SET created_at = '2026-11-15 12:00:00'
          WHERE migration_id BETWEEN 126 AND 134
        `;

        yield* sql`
          INSERT INTO memory_chunks (
            id, vault_path, relative_path, scope, project_key, section_title, content,
            mtime_ms, size_bytes, content_hash, recall_count, last_recalled_at, updated_at
          )
          VALUES (
            'chunk-1', '/vault', 'Projects/t3code/Notes.md', 'project', 't3code', 'Title', 'Remember this',
            1000, 13, 'hash-1', 2, NULL, '2026-11-15T12:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO task_backlog_items (
            id, project_id, title, prompt, delivery_json, created_at, updated_at
          )
          VALUES (
            'backlog-1', 'project-1', 'Check status', 'Run checks', '{"channel":"telegram"}',
            '2026-11-15T12:00:00.000Z', '2026-11-15T12:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO whatsapp_inbox_messages (
            id, jid, contact_name, direction, message_type, body, created_at
          )
          VALUES (
            'wa-1', '12345@s.whatsapp.net', 'Alice', 'inbound', 'text', 'Hello Orbis', '2026-11-15T12:00:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO skill_forge_entries (
            slug, name, description, triggers_json, body_markdown, created_at, updated_at
          )
          VALUES (
            'daily-brief', 'Daily Brief', 'Summarize updates', '[]', '# Daily Brief',
            '2026-11-15T12:00:00.000Z', '2026-11-15T12:00:00.000Z'
          )
        `;

        assert.isTrue(yield* hasLegacyOrbisMigrations());
        assert.deepStrictEqual(yield* runMigrations(), [[10010, "RepoSymbolGraph"]]);
        assert.isFalse(yield* hasLegacyOrbisMigrations());

        const historyRows = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          historyRows.map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );

        const legacyRows = yield* sql`
          SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id BETWEEN 126 AND 134
        `;
        assert.deepStrictEqual(legacyRows, []);

        const remappedTimestamps = yield* sql<{
          readonly migration_id: number;
          readonly created_at: string;
        }>`
          SELECT migration_id, created_at
          FROM effect_sql_migrations
          WHERE migration_id BETWEEN ${ORBIS_FIRST_MIGRATION_ID} AND 10009
          ORDER BY migration_id
        `;
        assert.deepStrictEqual(
          remappedTimestamps.map((row) => [row.migration_id, row.created_at]),
          ORBIS_LEGACY_MIGRATION_MAPPINGS.map(([, newId]) => [newId, "2026-11-15 12:00:00"]),
        );

        yield* assertCoreRecordsIntact;
        assert.deepStrictEqual(
          yield* sql<{ readonly id: string; readonly content: string }>`
            SELECT id, content FROM memory_chunks WHERE id = 'chunk-1'
          `,
          [{ id: "chunk-1", content: "Remember this" }],
        );
        assert.deepStrictEqual(
          yield* sql<{ readonly id: string; readonly delivery_json: string | null }>`
            SELECT id, delivery_json FROM task_backlog_items WHERE id = 'backlog-1'
          `,
          [{ id: "backlog-1", delivery_json: '{"channel":"telegram"}' }],
        );
        assert.deepStrictEqual(
          yield* sql<{ readonly id: string; readonly body: string }>`
            SELECT id, body FROM whatsapp_inbox_messages WHERE id = 'wa-1'
          `,
          [{ id: "wa-1", body: "Hello Orbis" }],
        );
        assert.deepStrictEqual(
          yield* sql<{ readonly slug: string; readonly name: string }>`
            SELECT slug, name FROM skill_forge_entries WHERE slug = 'daily-brief'
          `,
          [{ slug: "daily-brief", name: "Daily Brief" }],
        );

        yield* sql`PRAGMA query_only = ON`;
        assert.deepStrictEqual(yield* runMigrations(), []);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect(
    "upgrades a partial legacy Orbis DB (126..129) by remapping 126..129 and running 10005..10009",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: LAST_CORE_MIGRATION_ID });

        yield* Migrator.make({})({
          loader: Migrator.fromRecord({
            "126_MemoryChunksFts": MemoryChunksFts,
            "127_TaskBacklog": TaskBacklog,
            "128_AutomationPrimitives": AutomationPrimitives,
            "129_LifeCaptures": LifeCaptures,
          }),
        });

        assert.isTrue(yield* hasLegacyOrbisMigrations());
        assert.deepStrictEqual(
          yield* runMigrations(),
          migrationManifest.filter(([id]) => id >= 10005),
        );
        assert.isFalse(yield* hasLegacyOrbisMigrations());

        const historyRows = yield* sql<{
          readonly migration_id: number;
          readonly name: string;
        }>`SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id`;
        assert.deepStrictEqual(
          historyRows.map((row) => [row.migration_id, row.name] as const),
          migrationManifest,
        );
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("10003_AutomationPrimitives is idempotent when columns already exist", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* runMigrations({ toMigrationInclusive: LAST_CORE_MIGRATION_ID });
      yield* TaskBacklog;

      yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN delivery_json TEXT`;
      yield* AutomationPrimitives;
      yield* AutomationPrimitives;

      const scheduledCols = yield* columnNames("scheduled_tasks");
      for (const col of [
        "delivery_json",
        "chain_json",
        "power_policy_json",
        "pre_check_json",
        "quiet_hours_json",
        "missed_run_policy",
        "last_delivery_hash",
        "watch_state_json",
        "all_projects",
      ]) {
        assert.isTrue(scheduledCols.has(col), `missing scheduled_tasks.${col}`);
      }
      const backlogCols = yield* columnNames("task_backlog_items");
      assert.isTrue(backlogCols.has("delivery_json"));
      assert.isTrue(backlogCols.has("hook_chain_depth"));
      assert.isTrue((yield* columnNames("event_hooks")).has("delivery_json"));

      const tables = yield* tableNames;
      assert.isTrue(tables.has("event_hook_dedupe"));
      assert.isTrue(tables.has("gateway_outbox"));
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it.effect("reconciles effect_sql_migrations tables without a created_at column", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        CREATE TABLE effect_sql_migrations (
          migration_id INTEGER PRIMARY KEY NOT NULL,
          name TEXT NOT NULL
        )
      `;
      yield* sql`
        INSERT INTO effect_sql_migrations (migration_id, name)
        VALUES (126, 'MemoryChunksFts'), (1260, 'NonOrbisRow'), (127, 'ScheduledRunPromptIndex')
      `;
      const remapped = yield* reconcileOrbisMigrations();
      assert.deepStrictEqual(remapped, [[10001, "MemoryChunksFts"]]);
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(rows, [
        { migration_id: 127, name: "ScheduledRunPromptIndex" },
        { migration_id: 1260, name: "NonOrbisRow" },
        { migration_id: 10001, name: "MemoryChunksFts" },
      ]);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
  );

  it("checks upstream compatibility and legacy Orbis migration ID boundaries", () => {
    assert.isFalse(isUpstreamCompatMigrationId(125));
    assert.isTrue(isUpstreamCompatMigrationId(126));
    assert.isTrue(isUpstreamCompatMigrationId(10000));
    assert.isFalse(isUpstreamCompatMigrationId(10001));

    assert.isTrue(isLegacyOrbisMigrationRow(126, "MemoryChunksFts"));
    assert.isFalse(isLegacyOrbisMigrationRow(126, "ScheduledTaskPendingOutcome"));
    assert.isFalse(isLegacyOrbisMigrationRow(10001, "MemoryChunksFts"));
  });
});
