import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as SqlClient from "effect/sql/SqlClient";

const DEFAULT_MAX_BACKUPS = 3;

const nextTempToken = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  return yield* random.uuidV4();
}).pipe(Effect.provide(SecureRandom.layerWebCrypto));

export const createRollingSqliteBackup = Effect.fn("SqliteBackup.createRollingSqliteBackup")(
  function* (dbPath: string, maxBackups = DEFAULT_MAX_BACKUPS) {
    const limit = Math.floor(maxBackups);
    if (dbPath === ":memory:" || limit < 1) {
      return null;
    }

    const sql = yield* SqlClient.SqlClient;
    const tables = yield* sql<{
      readonly count: number;
    }>`SELECT COUNT(*) AS count FROM sqlite_schema WHERE type = 'table'`;
    if ((tables[0]?.count ?? 0) === 0) {
      return null;
    }

    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const uniqueSuffix = yield* nextTempToken;
    const dir = path.dirname(dbPath);
    const base = path.basename(dbPath);
    const tempPath = path.join(dir, `.${base}.bak.${process.pid}.${uniqueSuffix}.tmp`);
    const escapedTempPath = tempPath.replaceAll("'", "''");

    let movedTemp = false;
    return yield* Effect.gen(function* () {
      yield* sql.unsafe(`VACUUM INTO '${escapedTempPath}';`);

      const entries = yield* fs.readDirectory(dir);
      const backupPrefix = `${base}.bak.`;
      for (const entry of entries) {
        if (!entry.startsWith(backupPrefix)) continue;
        const suffix = entry.slice(backupPrefix.length);
        if (!/^\d+$/.test(suffix)) continue;
        if (Number(suffix) >= limit) {
          yield* fs.remove(path.join(dir, entry), { force: true });
        }
      }

      for (let i = limit - 1; i >= 1; i--) {
        const source = `${dbPath}.bak.${i}`;
        if (yield* fs.exists(source)) {
          yield* fs.rename(source, `${dbPath}.bak.${i + 1}`);
        }
      }

      const target = `${dbPath}.bak.1`;
      yield* fs.rename(tempPath, target);
      movedTemp = true;
      return target;
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() =>
          movedTemp ? Effect.void : fs.remove(tempPath, { force: true }).pipe(Effect.ignore),
        ),
      ),
    );
  },
);

export const runSqliteQuickCheck = Effect.fn("SqliteBackup.runSqliteQuickCheck")(function* () {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ readonly quick_check: string }>`PRAGMA quick_check(1);`;
  const result = rows[0]?.quick_check;
  if (result === "ok") {
    return true;
  }
  yield* Effect.logWarning("SQLite quick_check reported an integrity issue", {
    result: result?.slice(0, 200) ?? "missing",
  });
  return false;
});
