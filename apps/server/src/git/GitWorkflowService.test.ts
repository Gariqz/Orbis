import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";

import * as ServerConfig from "../config.ts";
import { GIT_APPLY_HUNK_MAX_PATCH_BYTES } from "@t3tools/contracts";
import { buildSingleHunkPatch } from "@t3tools/shared/diffReviewTriage";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as GitManager from "./GitManager.ts";
import * as GitWorkflowService from "./GitWorkflowService.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("GitWorkflowService", (it) => {
  it.effect("finds a name among the refs of every namespace", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-ref-named-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;
      for (const args of [
        ["init", "-b", "main"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-m", "init"],
        ["update-ref", "refs/remotes/upstream/feature/topic", "HEAD"],
        ["symbolic-ref", "refs/remotes/origin/alias", "refs/heads/main"],
        ["update-ref", "refs/mirror/origin/mirrored", "HEAD"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }
      const found = yield* Effect.forEach(
        ["main", "feature/topic", "alias", "mirrored", "t3/renamed", "feature/*"],
        (refName) => workflow.hasRefNamed({ cwd, refName }),
      );
      assert.deepEqual(found, [true, true, true, true, false, false]);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-ref-named-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );

  it.effect("removes a worktree of a project the registry cannot resolve, such as a bare one", () =>
    Effect.gen(function* () {
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      yield* workflow.removeWorktree({ cwd: "/repo.git", path: "/wt/feature", force: true });
    }).pipe(
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.die("a bare repository has no work tree to resolve"),
            }),
          ),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              removeWorktree: () => Effect.void,
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("reads no HEAD path from a removed worktree without spawning Git", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const parent = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-removed-wt-" });
      const removed = `${parent}/removed`;
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      assert.strictEqual(yield* workflow.headPath(removed), null);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({})),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              execute: (input) => Effect.die(`spawned Git in ${input.cwd}`),
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("validates patch inputs before invoking git apply", () =>
    Effect.gen(function* () {
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const emptyError = yield* workflow
        .applyHunk({ cwd: "/repo", patch: "   ", mode: "accept" })
        .pipe(Effect.flip);
      assert.strictEqual(emptyError._tag, "GitCommandError");

      const oversizedPatch = `diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-${"x".repeat(GIT_APPLY_HUNK_MAX_PATCH_BYTES)}\n+y\n`;
      const oversizedError = yield* workflow
        .applyHunk({ cwd: "/repo", patch: oversizedPatch, mode: "accept" })
        .pipe(Effect.flip);
      assert.strictEqual(oversizedError._tag, "GitCommandError");

      const traversalPatch =
        "diff --git a/../escape.ts b/../escape.ts\n--- a/../escape.ts\n+++ b/../escape.ts\n@@ -1 +1 @@\n-a\n+b\n";
      const traversalError = yield* workflow
        .applyHunk({ cwd: "/repo", patch: traversalPatch, mode: "revert" })
        .pipe(Effect.flip);
      assert.strictEqual(traversalError._tag, "GitCommandError");
    }).pipe(
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({})),
          Layer.provide(Layer.mock(GitManager.GitManager)({})),
          Layer.provide(
            Layer.mock(GitVcsDriver.GitVcsDriver)({
              execute: (input) => Effect.die(`spawned Git unexpectedly for ${input.operation}`),
            }),
          ),
        ),
      ),
    ),
  );

  it.effect("stages a single hunk on accept and reverts a single hunk on revert", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-apply-hunk-" });
      const workflow = yield* GitWorkflowService.GitWorkflowService;
      const driver = yield* GitVcsDriver.GitVcsDriver;

      const initialLines = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";
      yield* fileSystem.writeFileString(`${cwd}/notes.txt`, initialLines);
      for (const args of [
        ["init", "-b", "main"],
        ["add", "notes.txt"],
        ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "init"],
      ]) {
        yield* driver.execute({ operation: "test.setupRepo", cwd, args });
      }

      const modifiedLines = initialLines
        .replace("line 2\n", "line 2 edited\n")
        .replace("line 18\n", "line 18 edited\n");
      yield* fileSystem.writeFileString(`${cwd}/notes.txt`, modifiedLines);

      const firstHunkPatch = buildSingleHunkPatch(
        { oldPath: "notes.txt", newPath: "notes.txt", changeType: "change" },
        {
          deletionStart: 1,
          deletionCount: 3,
          additionStart: 1,
          additionCount: 3,
          lines: [" line 1", "-line 2", "+line 2 edited", " line 3"],
        },
      );
      const secondHunkPatch = buildSingleHunkPatch(
        { oldPath: "notes.txt", newPath: "notes.txt", changeType: "change" },
        {
          deletionStart: 17,
          deletionCount: 3,
          additionStart: 17,
          additionCount: 3,
          lines: [" line 17", "-line 18", "+line 18 edited", " line 19"],
        },
      );

      const acceptResult = yield* workflow.applyHunk({
        cwd,
        patch: firstHunkPatch,
        mode: "accept",
      });
      assert.deepEqual(acceptResult, { applied: true, mode: "accept" });

      const stagedDiff = (yield* driver.execute({
        operation: "test.stagedDiff",
        cwd,
        args: ["diff", "--cached"],
      })).stdout;
      assert.include(stagedDiff, "+line 2 edited");
      assert.notInclude(stagedDiff, "+line 18 edited");

      const revertResult = yield* workflow.applyHunk({
        cwd,
        patch: secondHunkPatch,
        mode: "revert",
      });
      assert.deepEqual(revertResult, { applied: true, mode: "revert" });

      const afterContent = yield* fileSystem.readFileString(`${cwd}/notes.txt`);
      assert.include(afterContent, "line 2 edited");
      assert.include(afterContent, "line 18\n");
      assert.notInclude(afterContent, "line 18 edited");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        GitWorkflowService.layer.pipe(
          Layer.provide(
            Layer.mock(VcsDriverRegistry.VcsDriverRegistry)({
              resolve: () => Effect.succeed({ kind: "git" } as VcsDriverRegistry.VcsDriverHandle),
            }),
          ),
          Layer.provide(
            Layer.mock(GitManager.GitManager)({
              invalidateLocalStatus: () => Effect.void,
            }),
          ),
          Layer.provideMerge(GitVcsDriver.layer),
          Layer.provideMerge(VcsProcess.layer),
          Layer.provideMerge(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-apply-hunk-" }).pipe(
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        ),
      ),
    ),
  );
});
