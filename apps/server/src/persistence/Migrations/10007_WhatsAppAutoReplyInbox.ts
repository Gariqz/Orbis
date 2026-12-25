import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS whatsapp_inbox_messages (
      id TEXT PRIMARY KEY,
      jid TEXT NOT NULL,
      contact_name TEXT NOT NULL,
      is_group INTEGER NOT NULL DEFAULT 0,
      direction TEXT NOT NULL,
      message_type TEXT NOT NULL,
      body TEXT NOT NULL,
      media_summary TEXT,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_whatsapp_inbox_jid_created_at
    ON whatsapp_inbox_messages (jid, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS whatsapp_draft_replies (
      id TEXT PRIMARY KEY,
      jid TEXT NOT NULL,
      contact_name TEXT NOT NULL,
      incoming_summary TEXT NOT NULL,
      draft_text TEXT NOT NULL,
      reply_as_voice INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL,
      status TEXT NOT NULL,
      escalation_reason TEXT,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_whatsapp_drafts_status_created_at
    ON whatsapp_draft_replies (status, created_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS whatsapp_contact_state (
      jid TEXT PRIMARY KEY,
      contact_name TEXT NOT NULL,
      paused_until TEXT,
      manual_pause INTEGER NOT NULL DEFAULT 0,
      replies_in_window INTEGER NOT NULL DEFAULT 0,
      window_started_at TEXT,
      last_incoming_at TEXT,
      last_reply_at TEXT,
      updated_at TEXT NOT NULL
    )
  `;
});
