import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS os_control_audit_log (
      id TEXT PRIMARY KEY,
      thread_id TEXT,
      run_id TEXT,
      step_index INTEGER NOT NULL,
      action TEXT NOT NULL,
      risk_tier TEXT NOT NULL,
      decision TEXT NOT NULL,
      target_summary TEXT NOT NULL,
      outcome TEXT NOT NULL,
      error_message TEXT,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS os_control_audit_created_idx
    ON os_control_audit_log (created_at DESC)
  `;
});
