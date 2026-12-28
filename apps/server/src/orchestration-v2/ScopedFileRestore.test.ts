// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

import { restoreScopedCheckpointFiles } from "./ScopedFileRestore.ts";

function git(cwd: string, ...args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
  }).trim();
}

describe("ScopedFileRestore", () => {
  it.effect(
    "restores only the requested scoped file while leaving edits in other files intact",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scoped-restore-" });

        git(repoDir, "init");
        git(repoDir, "config", "user.email", "test@example.com");
        git(repoDir, "config", "user.name", "Test User");

        const fileA = path.join(repoDir, "a.txt");
        const fileB = path.join(repoDir, "b.txt");
        yield* fs.writeFileString(fileA, "a-v1\n");
        yield* fs.writeFileString(fileB, "b-v1\n");
        git(repoDir, "add", "a.txt", "b.txt");
        git(repoDir, "commit", "-m", "initial");
        const initialSha = git(repoDir, "rev-parse", "HEAD");

        yield* fs.writeFileString(fileA, "a-dirty\n");
        yield* fs.writeFileString(fileB, "b-dirty\n");

        const restored = yield* restoreScopedCheckpointFiles({
          threadId: ThreadId.make("thread-scoped-1"),
          cwd: repoDir,
          targetCommitSha: initialSha,
          paths: ["a.txt", "../evil"],
        });

        expect(restored).toEqual({
          restoredPaths: ["a.txt"],
          skippedPaths: ["../evil"],
        });
        expect(yield* fs.readFileString(fileA)).toBe("a-v1\n");
        expect(yield* fs.readFileString(fileB)).toBe("b-dirty\n");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("rejects path traversal and flag-like commit SHAs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const repoDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-scoped-reject-" });

      const traversalExit = yield* restoreScopedCheckpointFiles({
        threadId: ThreadId.make("thread-scoped-2"),
        cwd: repoDir,
        targetCommitSha: "HEAD",
        paths: ["../evil"],
      }).pipe(Effect.result);

      expect(Result.isFailure(traversalExit)).toBe(true);

      const flagShaExit = yield* restoreScopedCheckpointFiles({
        threadId: ThreadId.make("thread-scoped-3"),
        cwd: repoDir,
        targetCommitSha: "--exec=evil",
        paths: ["a.txt"],
      }).pipe(Effect.result);

      expect(Result.isFailure(flagShaExit)).toBe(true);

      const leadingDashPathExit = yield* restoreScopedCheckpointFiles({
        threadId: ThreadId.make("thread-scoped-4"),
        cwd: repoDir,
        targetCommitSha: "HEAD",
        paths: ["-evil"],
      }).pipe(Effect.result);

      expect(Result.isFailure(leadingDashPathExit)).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});
