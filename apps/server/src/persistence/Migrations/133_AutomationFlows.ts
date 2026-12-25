import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS automation_flows (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1,
      trigger_json TEXT NOT NULL,
      steps_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_run_at TEXT,
      last_status TEXT
    )
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS automation_flow_runs (
      id TEXT PRIMARY KEY,
      flow_id TEXT NOT NULL,
      status TEXT NOT NULL,
      dry_run INTEGER NOT NULL DEFAULT 0,
      trigger_payload_json TEXT NOT NULL,
      error_message TEXT,
      started_at TEXT NOT NULL,
      finished_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_automation_flow_runs_flow_started
    ON automation_flow_runs (flow_id, started_at DESC)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS automation_flow_step_runs (
      id TEXT PRIMARY KEY,
      run_id TEXT NOT NULL,
      step_id TEXT NOT NULL,
      step_kind TEXT NOT NULL,
      status TEXT NOT NULL,
      input_json TEXT NOT NULL,
      output_text TEXT NOT NULL,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      finished_at TEXT
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_automation_flow_step_runs_run
    ON automation_flow_step_runs (run_id, started_at ASC)
  `;
});
