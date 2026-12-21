import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN delivery_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN chain_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN power_policy_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN pre_check_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN quiet_hours_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN missed_run_policy TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN last_delivery_hash TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN watch_state_json TEXT`;
  yield* sql`ALTER TABLE scheduled_tasks ADD COLUMN all_projects INTEGER NOT NULL DEFAULT 0`;

  yield* sql`ALTER TABLE task_backlog_items ADD COLUMN delivery_json TEXT`;
  yield* sql`ALTER TABLE task_backlog_items ADD COLUMN hook_chain_depth INTEGER NOT NULL DEFAULT 0`;

  yield* sql`ALTER TABLE event_hooks ADD COLUMN delivery_json TEXT`;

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
