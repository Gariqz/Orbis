import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";
import { createRollingSqliteBackup, runSqliteQuickCheck } from "./SqliteBackup.ts";

const readNotes = (dbPath: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly value: string }>`SELECT value FROM notes ORDER BY id`;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath, readonly: true })));

it.effect("creates a rolling SQLite backup with single-quote-safe path escaping", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-backup-" });
    const quotedDir = path.join(tempDir, "user's db");
    yield* fs.makeDirectory(quotedDir, { recursive: true });
    const dbPath = path.join(quotedDir, "state's.sqlite");

    const backupPath = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`;
      yield* sql`INSERT INTO notes (value) VALUES ('hello')`;
      return yield* createRollingSqliteBackup(dbPath);
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

    assert.equal(backupPath, `${dbPath}.bak.1`);
    assert.isTrue(yield* fs.exists(`${dbPath}.bak.1`));
    assert.deepEqual(yield* readNotes(`${dbPath}.bak.1`), [{ value: "hello" }]);
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "rotates backups capped at maxBackups and removes older ones when maxBackups shrinks",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-rotate-" });
      const dbPath = path.join(tempDir, "state.sqlite");

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`;

        for (const label of ["v1", "v2", "v3", "v4"]) {
          yield* sql`DELETE FROM notes`;
          yield* sql`INSERT INTO notes (value) VALUES (${label})`;
          yield* createRollingSqliteBackup(dbPath, 3);
        }

        assert.isTrue(yield* fs.exists(`${dbPath}.bak.1`));
        assert.isTrue(yield* fs.exists(`${dbPath}.bak.2`));
        assert.isTrue(yield* fs.exists(`${dbPath}.bak.3`));
        assert.isFalse(yield* fs.exists(`${dbPath}.bak.4`));

        assert.deepEqual(yield* readNotes(`${dbPath}.bak.1`), [{ value: "v4" }]);
        assert.deepEqual(yield* readNotes(`${dbPath}.bak.2`), [{ value: "v3" }]);
        assert.deepEqual(yield* readNotes(`${dbPath}.bak.3`), [{ value: "v2" }]);

        yield* sql`DELETE FROM notes`;
        yield* sql`INSERT INTO notes (value) VALUES ('v5')`;
        yield* createRollingSqliteBackup(dbPath, 2);

        assert.isTrue(yield* fs.exists(`${dbPath}.bak.1`));
        assert.isTrue(yield* fs.exists(`${dbPath}.bak.2`));
        assert.isFalse(yield* fs.exists(`${dbPath}.bak.3`));
        assert.deepEqual(yield* readNotes(`${dbPath}.bak.1`), [{ value: "v5" }]);
        assert.deepEqual(yield* readNotes(`${dbPath}.bak.2`), [{ value: "v4" }]);
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("skips :memory: and empty databases with zero tables", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-skip-" });
    const emptyDbPath = path.join(tempDir, "empty.sqlite");

    const memoryResult = yield* createRollingSqliteBackup(":memory:").pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" })),
    );
    assert.isNull(memoryResult);

    const emptyResult = yield* createRollingSqliteBackup(emptyDbPath).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: emptyDbPath })),
    );
    assert.isNull(emptyResult);
    assert.isFalse(yield* fs.exists(`${emptyDbPath}.bak.1`));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("cleans up temp backup file on error", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-cleanup-" });
    const dbPath = path.join(tempDir, "state.sqlite");

    const result = yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`;
      yield* sql`INSERT INTO notes (value) VALUES ('v1')`;
      const failingFs = FileSystem.makeNoop({
        readDirectory: () => Effect.fail(new Error("readDirectory failed") as never),
        remove: (target, options) => fs.remove(target, options),
      });
      return yield* createRollingSqliteBackup(dbPath).pipe(
        Effect.provideService(FileSystem.FileSystem, failingFs),
        Effect.result,
      );
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

    assert.equal(result._tag, "Failure");
    const entries = yield* fs.readDirectory(tempDir);
    assert.deepEqual(
      entries.filter((entry) => entry.endsWith(".tmp")),
      [],
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect("creates a pre-migration backup only when pending migrations exist", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-premigration-" });
    const dbPath = path.join(tempDir, "state.sqlite");
    const previousMigrationId = Math.max(...migrationManifest.map(([id]) => id)) - 1;

    yield* runMigrations({ toMigrationInclusive: previousMigrationId }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
    assert.isFalse(yield* fs.exists(`${dbPath}.bak.1`));

    yield* Effect.void.pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    assert.isTrue(yield* fs.exists(`${dbPath}.bak.1`));
    assert.isFalse(yield* fs.exists(`${dbPath}.bak.2`));

    // Reopening with no pending migrations must not create or rotate backups.
    yield* Effect.void.pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    assert.isFalse(yield* fs.exists(`${dbPath}.bak.2`));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);

it.effect(
  "runSqliteQuickCheck returns true on healthy DBs and logs a warning on non-ok results",
  () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-sqlite-quickcheck-" });
      const dbPath = path.join(tempDir, "state.sqlite");

      const healthyWarnings: Array<unknown> = [];
      const healthyLogger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") healthyWarnings.push(message);
      });

      const healthy = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, value TEXT NOT NULL)`;
        yield* sql`INSERT INTO notes (value) VALUES ('ok')`;
        return yield* runSqliteQuickCheck();
      }).pipe(
        Effect.provide(
          Layer.mergeAll(
            NodeSqliteClient.layer({ filename: dbPath }),
            Logger.layer([healthyLogger], { mergeWithExisting: false }),
          ),
        ),
      );
      assert.isTrue(healthy);
      assert.deepEqual(healthyWarnings, []);

      const corruptWarnings: Array<unknown> = [];
      const corruptLogger = Logger.make(({ logLevel, message }) => {
        if (logLevel === "Warn") corruptWarnings.push(message);
      });
      const fakeSql = {
        unsafe: () => Effect.succeed([]),
      } as unknown as SqlClient.SqlClient;
      const taggedTemplateSql = Object.assign(
        () => Effect.succeed([{ quick_check: "*** in database main ***\npage 2: btree error" }]),
        fakeSql,
      ) as unknown as SqlClient.SqlClient;

      const unhealthy = yield* runSqliteQuickCheck().pipe(
        Effect.provideService(SqlClient.SqlClient, taggedTemplateSql),
        Effect.provide(Logger.layer([corruptLogger], { mergeWithExisting: false })),
      );
      assert.isFalse(unhealthy);
      assert.equal(corruptWarnings.length, 1);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
