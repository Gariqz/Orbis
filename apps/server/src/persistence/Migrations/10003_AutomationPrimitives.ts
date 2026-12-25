import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

type AlterableTable = "scheduled_tasks" | "task_backlog_items" | "event_hooks";

const addColumnIfMissing = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  table: AlterableTable,
  column: string,
  columnSql: string,
) {
  let columns: ReadonlyArray<{ readonly name: string }>;
  switch (table) {
    case "scheduled_tasks":
      columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(scheduled_tasks)`;
      break;
    case "task_backlog_items":
      columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(task_backlog_items)`;
      break;
    case "event_hooks":
      columns = yield* sql<{ readonly name: string }>`PRAGMA table_info(event_hooks)`;
      break;
  }
  if (columns.some((row) => row.name === column)) return;
  yield* sql.unsafe(`ALTER TABLE ${table} ADD COLUMN ${column} ${columnSql}`);
});

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* addColumnIfMissing(sql, "scheduled_tasks", "delivery_json", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "chain_json", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "power_policy_json", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "pre_check_json", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "quiet_hours_json", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "missed_run_policy", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "last_delivery_hash", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "watch_state_json", "TEXT");
  yield* addColumnIfMissing(sql, "scheduled_tasks", "all_projects", "INTEGER NOT NULL DEFAULT 0");

  yield* addColumnIfMissing(sql, "task_backlog_items", "delivery_json", "TEXT");
  yield* addColumnIfMissing(
    sql,
    "task_backlog_items",
    "hook_chain_depth",
    "INTEGER NOT NULL DEFAULT 0",
  );

  yield* addColumnIfMissing(sql, "event_hooks", "delivery_json", "TEXT");

  yield* sql`
    CREATE TABLE IF NOT EXISTS event_hook_dedupe (
      event_key TEXT PRIMARY KEY,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS event_hook_dedupe_created_idx
    ON event_hook_dedupe (created_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS gateway_outbox (
      id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      text TEXT NOT NULL,
      thread_id TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      next_attempt_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS gateway_outbox_channel_next_idx
    ON gateway_outbox (channel, next_attempt_at)
  `;
});
