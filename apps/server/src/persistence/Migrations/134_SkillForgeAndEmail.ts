import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS skill_forge_entries (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      triggers_json TEXT NOT NULL,
      body_markdown TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      scope TEXT NOT NULL DEFAULT 'global',
      project_key TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL DEFAULT 'manual',
      usage_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS user_style_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      profile_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS email_draft_replies (
      id TEXT PRIMARY KEY,
      uid TEXT NOT NULL,
      from_address TEXT NOT NULL,
      subject TEXT NOT NULL,
      original_snippet TEXT NOT NULL,
      draft_body TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      sent_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_email_draft_replies_status_created
    ON email_draft_replies (status, created_at DESC)
  `;
});
