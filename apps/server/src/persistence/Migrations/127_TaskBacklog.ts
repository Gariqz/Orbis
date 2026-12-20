import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS task_backlog_items (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      priority INTEGER NOT NULL DEFAULT 50,
      status TEXT NOT NULL DEFAULT 'queued',
      depends_on_json TEXT NOT NULL DEFAULT '[]',
      use_worktree INTEGER NOT NULL DEFAULT 1,
      verification_required INTEGER NOT NULL DEFAULT 1,
      thread_id TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS task_backlog_items_dispatch_idx
    ON task_backlog_items (status, priority DESC, created_at ASC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS event_hooks (
      id TEXT PRIMARY KEY,
      project_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      prompt_template TEXT NOT NULL,
      use_worktree INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS event_hooks_project_kind_enabled_idx
    ON event_hooks (project_id, kind, enabled)
  `;
});
