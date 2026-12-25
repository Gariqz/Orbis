import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const LAST_CORE_MIGRATION_ID = 125;
export const ORBIS_FIRST_MIGRATION_ID = 10001;

export const ORBIS_LEGACY_MIGRATION_MAPPINGS = [
  [126, 10001, "MemoryChunksFts"],
  [127, 10002, "TaskBacklog"],
  [128, 10003, "AutomationPrimitives"],
  [129, 10004, "LifeCaptures"],
  [130, 10005, "OsControlAudit"],
  [131, 10006, "PrivacyAndCalendar"],
  [132, 10007, "WhatsAppAutoReplyInbox"],
  [133, 10008, "AutomationFlows"],
  [134, 10009, "SkillForgeAndEmail"],
] as const;

const LEGACY_MAPPING_BY_ID = new Map<number, { readonly newId: number; readonly name: string }>(
  ORBIS_LEGACY_MIGRATION_MAPPINGS.map(([legacyId, newId, name]) => [legacyId, { newId, name }]),
);

export function isLegacyOrbisMigrationRow(id: number, name: string): boolean {
  const mapping = LEGACY_MAPPING_BY_ID.get(id);
  return mapping !== undefined && mapping.name === name;
}

export function isUpstreamCompatMigrationId(id: number): boolean {
  return id > LAST_CORE_MIGRATION_ID && id < ORBIS_FIRST_MIGRATION_ID;
}

export const hasLegacyOrbisMigrations = Effect.fn("hasLegacyOrbisMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return false;
  const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
    SELECT migration_id, name FROM effect_sql_migrations WHERE migration_id BETWEEN 126 AND 134
  `;
  return rows.some((row) => isLegacyOrbisMigrationRow(row.migration_id, row.name));
});

export const reconcileOrbisMigrations = Effect.fn("reconcileOrbisMigrations")(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql.withTransaction(
    Effect.gen(function* () {
      const tables = yield* sql`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
      `;
      if (tables.length === 0) return [] as Array<readonly [id: number, name: string]>;

      const columns = yield* sql<{ readonly name: string }>`
        PRAGMA table_info(effect_sql_migrations)
      `;
      const hasCreatedAt = columns.some((column) => column.name === "created_at");

      const rows = hasCreatedAt
        ? yield* sql<{
            readonly migration_id: number;
            readonly name: string;
            readonly created_at: string | null;
          }>`
            SELECT migration_id, name, created_at
            FROM effect_sql_migrations
            WHERE migration_id BETWEEN 126 AND 134
            ORDER BY migration_id
          `
        : (yield* sql<{ readonly migration_id: number; readonly name: string }>`
            SELECT migration_id, name
            FROM effect_sql_migrations
            WHERE migration_id BETWEEN 126 AND 134
            ORDER BY migration_id
          `).map((row) => ({ ...row, created_at: null }));

      const remapped: Array<readonly [id: number, name: string]> = [];
      for (const row of rows) {
        const mapping = LEGACY_MAPPING_BY_ID.get(row.migration_id);
        if (!mapping || mapping.name !== row.name) continue;

        if (hasCreatedAt && row.created_at !== null) {
          yield* sql`
            INSERT OR IGNORE INTO effect_sql_migrations (migration_id, name, created_at)
            VALUES (${mapping.newId}, ${mapping.name}, ${row.created_at})
          `;
        } else {
          yield* sql`
            INSERT OR IGNORE INTO effect_sql_migrations (migration_id, name)
            VALUES (${mapping.newId}, ${mapping.name})
          `;
        }

        yield* sql`
          DELETE FROM effect_sql_migrations
          WHERE migration_id = ${row.migration_id} AND name = ${row.name}
        `;
        remapped.push([mapping.newId, mapping.name]);
      }

      if (remapped.length === 0) return remapped;

      yield* Effect.log("Reconciled legacy Orbis migration IDs to 10001+ namespace").pipe(
        Effect.annotateLogs({ count: remapped.length, remapped }),
      );
      return remapped;
    }),
  );
});
