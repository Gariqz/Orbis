import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS privacy_audit_log (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL,
      zone TEXT NOT NULL,
      action TEXT NOT NULL,
      sender_label TEXT NOT NULL,
      redacted_categories_json TEXT NOT NULL,
      summary TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_privacy_audit_log_created_at
    ON privacy_audit_log (created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS work_context_notes (
      id TEXT PRIMARY KEY,
      channel TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      chat_label TEXT NOT NULL,
      sender_label TEXT NOT NULL,
      scrubbed_text TEXT NOT NULL,
      project_name TEXT,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_work_context_notes_created_at
    ON work_context_notes (created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS calendar_events (
      id TEXT PRIMARY KEY,
      feed_id TEXT NOT NULL,
      feed_name TEXT NOT NULL,
      uid TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      location TEXT NOT NULL,
      start_at TEXT NOT NULL,
      end_at TEXT NOT NULL,
      all_day INTEGER NOT NULL DEFAULT 0,
      matched_project TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_calendar_events_feed_uid_start
    ON calendar_events (feed_id, uid, start_at)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_calendar_events_start_at
    ON calendar_events (start_at)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS proactive_predictions (
      id TEXT PRIMARY KEY,
      dedupe_key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      detail TEXT NOT NULL,
      severity TEXT NOT NULL,
      suggested_action TEXT,
      dismissed_at TEXT,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_proactive_predictions_created_at
    ON proactive_predictions (created_at DESC)
  `;
});
