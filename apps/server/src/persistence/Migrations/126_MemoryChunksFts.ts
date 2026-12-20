import * as Effect from "effect/Effect";
import * as Predicate from "effect/Predicate";
import * as SqlClient from "effect/sql/SqlClient";

/**
 * Stores heading-scoped Obsidian memory chunks for incremental (mtime_ms, size_bytes) sync,
 * recall utility tracking, and BM25 full-text ranking via FTS5.
 */
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE IF NOT EXISTS memory_chunks (
      id TEXT PRIMARY KEY,
      vault_path TEXT NOT NULL,
      relative_path TEXT NOT NULL,
      scope TEXT NOT NULL,
      project_key TEXT,
      section_title TEXT NOT NULL,
      content TEXT NOT NULL,
      mtime_ms REAL NOT NULL,
      size_bytes INTEGER NOT NULL,
      content_hash TEXT NOT NULL,
      recall_count INTEGER NOT NULL DEFAULT 0,
      last_recalled_at TEXT,
      updated_at TEXT NOT NULL
    )
  `;

  yield* sql`
    CREATE INDEX IF NOT EXISTS memory_chunks_vault_path_rel_idx
    ON memory_chunks (vault_path, relative_path)
  `;

  // Older system SQLite builds may lack FTS5; retrieval falls back to scanning memory_chunks.
  yield* sql`
    CREATE VIRTUAL TABLE IF NOT EXISTS memory_chunks_fts USING fts5(
      chunk_id UNINDEXED,
      section_title,
      content,
      relative_path,
      tokenize = 'porter unicode61'
    )
  `.pipe(
    Effect.as(true),
    Effect.catchIf(
      (cause) =>
        Predicate.hasProperty(cause.reason.cause, "errcode") && cause.reason.cause.errcode === 1,
      (cause) =>
        Effect.logWarning(
          "Memory chunks FTS5 index unavailable; retrieval will fall back to scanning memory_chunks.",
          cause,
        ).pipe(Effect.as(false)),
    ),
  );
});
