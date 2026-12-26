import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS repo_symbol_files (
      repo_root TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      language TEXT NOT NULL,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      indexed_at TEXT NOT NULL,
      PRIMARY KEY (repo_root, rel_path)
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_repo_symbol_files_repo_path
    ON repo_symbol_files (repo_root, rel_path)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS repo_symbols (
      id TEXT PRIMARY KEY,
      repo_root TEXT NOT NULL,
      rel_path TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT NOT NULL,
      exported INTEGER NOT NULL DEFAULT 0,
      line INTEGER NOT NULL,
      signature TEXT NOT NULL DEFAULT '',
      FOREIGN KEY (repo_root, rel_path) REFERENCES repo_symbol_files (repo_root, rel_path) ON DELETE CASCADE
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_repo_symbols_repo_path
    ON repo_symbols (repo_root, rel_path)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_repo_symbols_repo_name
    ON repo_symbols (repo_root, name)
  `;

  yield* sql`
    CREATE TABLE IF NOT EXISTS repo_symbol_edges (
      repo_root TEXT NOT NULL,
      from_path TEXT NOT NULL,
      from_symbol TEXT NOT NULL DEFAULT '',
      to_path TEXT NOT NULL,
      to_symbol TEXT NOT NULL DEFAULT '',
      edge_kind TEXT NOT NULL,
      PRIMARY KEY (repo_root, from_path, from_symbol, to_path, to_symbol, edge_kind),
      FOREIGN KEY (repo_root, from_path) REFERENCES repo_symbol_files (repo_root, rel_path) ON DELETE CASCADE
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_repo_symbol_edges_from
    ON repo_symbol_edges (repo_root, from_path)
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS idx_repo_symbol_edges_to
    ON repo_symbol_edges (repo_root, to_path)
  `;
});
