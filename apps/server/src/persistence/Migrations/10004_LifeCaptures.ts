import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS life_captures (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL,
      title TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      amount REAL,
      currency TEXT,
      category TEXT,
      project_name TEXT,
      due_at TEXT,
      obsidian_path TEXT NOT NULL,
      confidence REAL NOT NULL,
      source TEXT NOT NULL,
      scheduled_task_id TEXT,
      undone_at TEXT,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS life_captures_kind_created_idx
    ON life_captures (kind, created_at DESC)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS life_captures_project_created_idx
    ON life_captures (project_name, created_at DESC)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS life_captures_active_idx
    ON life_captures (undone_at, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS life_capture_rules (
      id TEXT PRIMARY KEY,
      pattern TEXT NOT NULL,
      target_kind TEXT NOT NULL,
      target_project_name TEXT,
      target_category TEXT,
      hit_count INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS life_capture_rules_pattern_idx
    ON life_capture_rules (pattern)
  `;
});
