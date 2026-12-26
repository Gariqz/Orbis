// @effect-diagnostics nodeBuiltinImport:off -- fixtures write a native session database.
import * as NodeSqlite from "node:sqlite";
import * as NodeURL from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";

import {
  pruneAntigravityGeneratedArtifacts,
  removeAntigravitySessionFiles,
  retireAntigravityRuntimeTempDirs,
} from "./AntigravitySessionFiles.ts";

const SESSION_ID = "047c62f6-607b-44db-bfbe-f83b67e9e8b1";
const OTHER_SESSION_ID = "9b2b7a98-28db-4422-9f46-70e106319548";

const varint = (value: number): number[] => {
  const bytes: number[] = [];
  while (value >= 0x80) {
    bytes.push((value & 0x7f) | 0x80);
    value = Math.floor(value / 0x80);
  }
  return [...bytes, value];
};
const protoField = (number: number, value: string | Uint8Array) => {
  const bytes = typeof value === "string" ? new TextEncoder().encode(value) : value;
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
};
const proto = (...parts: number[][]) => Uint8Array.from(parts.flat());

function encodeTrajectoryMetadata(input: {
  readonly sessionId?: string;
  readonly workspaceUris: ReadonlyArray<string>;
}) {
  return proto(
    ...input.workspaceUris.map((uri) => protoField(1, proto(protoField(1, uri)))),
    ...(input.sessionId === undefined ? [] : [protoField(6, input.sessionId)]),
    ...input.workspaceUris.map((uri) => protoField(7, uri)),
  );
}

function writeNativeSessionDb(dbPath: string, blob?: Uint8Array) {
  const database = new NodeSqlite.DatabaseSync(dbPath);
  try {
    database.exec("CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)");
    if (blob !== undefined) {
      database
        .prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES (?, ?)")
        .run("main", blob);
    }
  } finally {
    database.close();
  }
}

const makeNativeSessionFixture = Effect.fn("makeNativeSessionFixture")(function* (input: {
  readonly sessionId?: string;
  readonly workspacePaths: ReadonlyArray<string>;
  readonly metadataSessionId?: string;
  readonly corruptBlob?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-session-files-" });
  const profileDirectory = path.join(root, "profile");
  const acpDirectory = path.join(profileDirectory, "antigravity-acp");
  const conversations = path.join(acpDirectory, "conversations");
  const annotations = path.join(acpDirectory, "annotations");
  const sessionId = input.sessionId ?? SESSION_ID;
  const brain = path.join(acpDirectory, "brain", sessionId);
  const base = path.join(conversations, sessionId);
  const annotationFile = path.join(annotations, `${sessionId}.pbtxt`);

  yield* fs.makeDirectory(conversations, { recursive: true });
  yield* fs.makeDirectory(annotations, { recursive: true });
  yield* fs.makeDirectory(brain, { recursive: true });

  const blob = input.corruptBlob
    ? Uint8Array.from([0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    : encodeTrajectoryMetadata({
        sessionId: input.metadataSessionId ?? sessionId,
        workspaceUris: input.workspacePaths.map((entry) => NodeURL.pathToFileURL(entry).href),
      });
  writeNativeSessionDb(`${base}.db`, blob);
  yield* fs.writeFileString(`${base}.db-wal`, "wal");
  yield* fs.writeFileString(`${base}.db-shm`, "shm");
  yield* fs.writeFileString(path.join(brain, "output.txt"), "artifact");
  yield* fs.writeFileString(annotationFile, "annotation");

  return { root, profileDirectory, base, brain, annotationFile, sessionId };
});

it.layer(NodeServices.layer)("removeAntigravitySessionFiles", (it) => {
  it.effect(
    "removes Antigravity 1.5+ session files without a .meta sidecar when the DB matches cwd",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-antigravity-setup-" });
        const realCwd = yield* fs.realPath(cwd);
        const fixture = yield* makeNativeSessionFixture({
          workspacePaths: [realCwd, cwd],
        });

        yield* removeAntigravitySessionFiles({
          profileDirectory: fixture.profileDirectory,
          sessionId: fixture.sessionId,
          cwd,
        });

        expect(yield* fs.exists(`${fixture.base}.db`)).toBe(false);
        expect(yield* fs.exists(`${fixture.base}.db-wal`)).toBe(false);
        expect(yield* fs.exists(`${fixture.base}.db-shm`)).toBe(false);
        expect(yield* fs.exists(fixture.brain)).toBe(false);
        expect(yield* fs.exists(fixture.annotationFile)).toBe(false);
        expect(yield* fs.exists(path.dirname(fixture.base))).toBe(true);
      }),
  );

  it.effect("matches a symlinked temporary cwd against the canonical path stored in the DB", () =>
    Effect.gen(function* () {
      if (!symlinksSupported) return;
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-symlink-" });
      const targetCwd = path.join(parent, "real-temp");
      const linkCwd = path.join(parent, "link-temp");
      yield* fs.makeDirectory(targetCwd, { recursive: true });
      yield* fs.symlink(targetCwd, linkCwd);
      const fixture = yield* makeNativeSessionFixture({
        workspacePaths: [yield* fs.realPath(targetCwd)],
      });

      yield* removeAntigravitySessionFiles({
        profileDirectory: fixture.profileDirectory,
        sessionId: fixture.sessionId,
        cwd: linkCwd,
      });

      expect(yield* fs.exists(`${fixture.base}.db`)).toBe(false);
      expect(yield* fs.exists(fixture.brain)).toBe(false);
      expect(yield* fs.exists(fixture.annotationFile)).toBe(false);
    }),
  );

  it.effect("keeps a 1.5+ session DB whose metadata belongs to a different workspace", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const projectCwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-project-" });
      const helperCwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-helper-" });
      const fixture = yield* makeNativeSessionFixture({
        workspacePaths: [projectCwd],
      });

      yield* removeAntigravitySessionFiles({
        profileDirectory: fixture.profileDirectory,
        sessionId: fixture.sessionId,
        cwd: helperCwd,
      });

      expect(yield* fs.exists(`${fixture.base}.db`)).toBe(true);
      expect(yield* fs.exists(fixture.brain)).toBe(true);
      expect(yield* fs.exists(fixture.annotationFile)).toBe(true);
    }),
  );

  it.effect("keeps a 1.5+ session DB that also includes an additional workspace", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const helperCwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-helper-" });
      const attachmentsDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-attachments-" });
      const fixture = yield* makeNativeSessionFixture({
        workspacePaths: [helperCwd, attachmentsDir],
      });

      yield* removeAntigravitySessionFiles({
        profileDirectory: fixture.profileDirectory,
        sessionId: fixture.sessionId,
        cwd: helperCwd,
      });

      expect(yield* fs.exists(`${fixture.base}.db`)).toBe(true);
      expect(yield* fs.exists(fixture.brain)).toBe(true);
      expect(yield* fs.exists(fixture.annotationFile)).toBe(true);
    }),
  );

  it.effect(
    "keeps a 1.5+ session DB when its embedded session id mismatches or metadata is corrupt",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const helperCwd = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-helper-" });
        const wrongId = yield* makeNativeSessionFixture({
          workspacePaths: [helperCwd],
          metadataSessionId: OTHER_SESSION_ID,
        });
        const corrupt = yield* makeNativeSessionFixture({
          workspacePaths: [helperCwd],
          corruptBlob: true,
        });

        yield* removeAntigravitySessionFiles({
          profileDirectory: wrongId.profileDirectory,
          sessionId: wrongId.sessionId,
          cwd: helperCwd,
        });
        yield* removeAntigravitySessionFiles({
          profileDirectory: corrupt.profileDirectory,
          sessionId: corrupt.sessionId,
          cwd: helperCwd,
        });

        expect(yield* fs.exists(`${wrongId.base}.db`)).toBe(true);
        expect(yield* fs.exists(`${corrupt.base}.db`)).toBe(true);
      }),
  );
});

it.layer(NodeServices.layer)("retireAntigravityRuntimeTempDirs", (it) => {
  it.effect("moves leftovers aside at once and deletes them, plus older retirees, later", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const parent = yield* fs.makeTempDirectoryScoped();
      const runtimeTemp = path.join(parent, "abc123");
      const orphan = path.join(runtimeTemp, "run-orphan", "_MEI123");
      yield* fs.makeDirectory(orphan, { recursive: true });
      yield* fs.writeFileString(path.join(orphan, "payload.bin"), "stale");
      yield* fs.makeDirectory(path.join(parent, "abc123.old-unfinished", "runtime"), {
        recursive: true,
      });
      yield* fs.makeDirectory(path.join(parent, "other-instance"));

      const removeRetired = yield* retireAntigravityRuntimeTempDirs(runtimeTemp);
      expect(yield* fs.exists(runtimeTemp)).toBe(false);
      const retired = (yield* fs.readDirectory(parent)).filter((entry) =>
        entry.startsWith("abc123.old-"),
      );
      expect(retired).toHaveLength(2);

      yield* removeRetired;
      expect((yield* fs.readDirectory(parent)).toSorted()).toEqual(["other-instance"]);
    }),
  );

  it.effect(
    "deletes leftovers inline when they cannot be moved aside, such as on a full disk",
    () =>
      Effect.gen(function* () {
        const removed: Array<string> = [];
        const fs = FileSystem.makeNoop({
          exists: () => Effect.succeed(true),
          makeTempDirectory: () =>
            Effect.fail(
              PlatformError.systemError({
                _tag: "Unknown",
                module: "FileSystem",
                method: "makeTempDirectory",
                description: "ENOSPC",
              }),
            ),
          remove: (path) => Effect.sync(() => void removed.push(path)),
          readDirectory: () => Effect.succeed([]),
        });

        const removeRetired = yield* retireAntigravityRuntimeTempDirs(
          "/state/antigravity-tmp/abc123",
        ).pipe(Effect.provideService(FileSystem.FileSystem, fs));
        yield* removeRetired;
        expect(removed).toEqual(["/state/antigravity-tmp/abc123"]);
      }),
  );
});

it.layer(NodeServices.layer)("pruneAntigravityGeneratedArtifacts", (it) => {
  const ONE_DAY_MS = 24 * 60 * 60 * 1000;
  const NOW_MS = Date.UTC(2026, 11, 23, 12, 0, 0);
  const STALE_DATE = DateTime.toDateUtc(DateTime.makeUnsafe(NOW_MS - 8 * ONE_DAY_MS));
  const RECENT_DATE = DateTime.toDateUtc(DateTime.makeUnsafe(NOW_MS - 2 * ONE_DAY_MS));

  it.effect(
    "prunes tasks and step output.txt from >7d sessions while preserving transcripts, scratch, media, annotations, and conversations DB",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-prune-stale-" });
        const profileDirectory = path.join(root, "profile");
        const acpDir = path.join(profileDirectory, "antigravity-acp");
        const sessionDir = path.join(acpDir, "brain", SESSION_ID);
        const generatedDir = path.join(sessionDir, ".system_generated");
        const tasksDir = path.join(generatedDir, "tasks");
        const taskLog = path.join(tasksDir, "task-1.log");
        const step1Dir = path.join(generatedDir, "steps", "step-1");
        const step1Output = path.join(step1Dir, "output.txt");
        const step1Meta = path.join(step1Dir, "step.json");
        const logsDir = path.join(generatedDir, "logs");
        const transcript = path.join(logsDir, "transcript.jsonl");
        const transcriptFull = path.join(logsDir, "transcript_full.jsonl");
        const scratchDir = path.join(sessionDir, "scratch");
        const scratchNote = path.join(scratchDir, "notes.md");
        const mediaFile = path.join(sessionDir, "media", "shot.png");
        const dbFile = path.join(acpDir, "conversations", `${SESSION_ID}.db`);
        const annotationFile = path.join(acpDir, "annotations", `${SESSION_ID}.pbtxt`);

        for (const dir of [
          tasksDir,
          step1Dir,
          logsDir,
          scratchDir,
          path.dirname(mediaFile),
          path.dirname(dbFile),
          path.dirname(annotationFile),
        ]) {
          yield* fs.makeDirectory(dir, { recursive: true });
        }

        yield* fs.writeFileString(taskLog, "huge task log");
        yield* fs.writeFileString(step1Output, "huge step output");
        yield* fs.writeFileString(step1Meta, "{}");
        yield* fs.writeFileString(transcript, '{"ok":true}\n');
        yield* fs.writeFileString(transcriptFull, '{"full":true}\n');
        yield* fs.writeFileString(scratchNote, "keep me");
        yield* fs.writeFileString(mediaFile, "png");
        yield* fs.writeFileString(dbFile, "sqlite");
        yield* fs.writeFileString(annotationFile, "ann");

        // Set mtimes oldest-to-newest (children before parent dirs) so directory mtimes stay stale.
        for (const target of [
          taskLog,
          tasksDir,
          step1Output,
          step1Meta,
          step1Dir,
          transcript,
          transcriptFull,
          logsDir,
          generatedDir,
          scratchNote,
          scratchDir,
          mediaFile,
          path.dirname(mediaFile),
          sessionDir,
        ]) {
          yield* fs.utimes(target, STALE_DATE, STALE_DATE);
        }

        yield* pruneAntigravityGeneratedArtifacts(profileDirectory, { nowMs: NOW_MS });

        expect(yield* fs.exists(tasksDir)).toBe(false);
        expect(yield* fs.exists(step1Output)).toBe(false);
        expect(yield* fs.exists(step1Meta)).toBe(true);
        expect(yield* fs.exists(transcript)).toBe(true);
        expect(yield* fs.exists(transcriptFull)).toBe(true);
        expect(yield* fs.exists(scratchNote)).toBe(true);
        expect(yield* fs.exists(mediaFile)).toBe(true);
        expect(yield* fs.exists(dbFile)).toBe(true);
        expect(yield* fs.exists(annotationFile)).toBe(true);
      }),
  );

  it.effect("leaves recent (<7d) sessions completely untouched", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-prune-recent-" });
      const profileDirectory = path.join(root, "profile");
      const sessionDir = path.join(profileDirectory, "antigravity-acp", "brain", OTHER_SESSION_ID);
      const generatedDir = path.join(sessionDir, ".system_generated");
      const taskLog = path.join(generatedDir, "tasks", "task-1.log");
      const stepOutput = path.join(generatedDir, "steps", "step-1", "output.txt");
      const transcript = path.join(generatedDir, "logs", "transcript.jsonl");

      for (const file of [taskLog, stepOutput, transcript]) {
        yield* fs.makeDirectory(path.dirname(file), { recursive: true });
        yield* fs.writeFileString(file, "recent");
        yield* fs.utimes(file, RECENT_DATE, RECENT_DATE);
      }
      // Even if sessionDir itself looks older, a recent transcript keeps the session alive.
      yield* fs.utimes(generatedDir, STALE_DATE, STALE_DATE);
      yield* fs.utimes(sessionDir, STALE_DATE, STALE_DATE);

      yield* pruneAntigravityGeneratedArtifacts(profileDirectory, { nowMs: NOW_MS });

      expect(yield* fs.exists(taskLog)).toBe(true);
      expect(yield* fs.exists(stepOutput)).toBe(true);
      expect(yield* fs.exists(transcript)).toBe(true);
    }),
  );

  it.effect("prunes stale (>7d) antigravity-acp/log/*.log files while keeping recent logs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-agy-prune-logs-" });
      const profileDirectory = path.join(root, "profile");
      const logDir = path.join(profileDirectory, "antigravity-acp", "log");
      const staleLog = path.join(logDir, "old.log");
      const recentLog = path.join(logDir, "new.log");
      const nonLogFile = path.join(logDir, "old.txt");

      yield* fs.makeDirectory(logDir, { recursive: true });
      yield* fs.writeFileString(staleLog, "old");
      yield* fs.writeFileString(recentLog, "new");
      yield* fs.writeFileString(nonLogFile, "keep");

      yield* fs.utimes(staleLog, STALE_DATE, STALE_DATE);
      yield* fs.utimes(nonLogFile, STALE_DATE, STALE_DATE);
      yield* fs.utimes(recentLog, RECENT_DATE, RECENT_DATE);

      yield* pruneAntigravityGeneratedArtifacts(profileDirectory, { nowMs: NOW_MS });

      expect(yield* fs.exists(staleLog)).toBe(false);
      expect(yield* fs.exists(recentLog)).toBe(true);
      expect(yield* fs.exists(nonLogFile)).toBe(true);
    }),
  );
});
