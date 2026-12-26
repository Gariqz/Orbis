// @effect-diagnostics nodeBuiltinImport:off -- Tests inspect symlinks, raw directory fixtures, and git CLI state directly.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as CheckoutCloner from "./CheckoutCloner.ts";
import * as GitVcsDriver from "./GitVcsDriver.ts";
import { seedCreatedWorktreeDependencies } from "./GitVcsDriverCore.ts";
import { seedWorktreeDependencies } from "./worktreeCheckoutCache.ts";

const layerServerConfig = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-checkout-cloner-test-",
});

const layerTest = GitVcsDriver.layer.pipe(
  Layer.provideMerge(layerServerConfig),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const git = (cwd: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).replace(/\r?\n$/u, "");

const initRepo = (repoPath: string, files: Record<string, string>) => {
  NodeFS.mkdirSync(repoPath, { recursive: true });
  git(repoPath, ["init", "-q", "-b", "main"]);
  git(repoPath, ["config", "user.name", "Test"]);
  git(repoPath, ["config", "user.email", "test@test.com"]);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = NodePath.join(repoPath, relPath);
    NodeFS.mkdirSync(NodePath.dirname(absPath), { recursive: true });
    NodeFS.writeFileSync(absPath, content);
  }
  git(repoPath, ["add", "-A"]);
  git(repoPath, ["commit", "-qm", "initial"]);
};

describe("seedCreatedWorktreeDependencies", () => {
  it.effect("guards against invalid, missing, non-directory, and same-path roots", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-seed-guards-" });
      const repoDir = NodePath.join(root, "repo");
      const filePath = NodePath.join(root, "file.txt");
      NodeFS.mkdirSync(repoDir);
      NodeFS.writeFileSync(filePath, "hello\n");

      const emptyOutcome = yield* seedCreatedWorktreeDependencies({
        sourceRoot: "   ",
        targetRoot: repoDir,
      });
      assert.strictEqual(emptyOutcome.status, "skipped");
      assert.strictEqual(emptyOutcome.skippedReason, "invalid-path");
      assert.deepStrictEqual(emptyOutcome.seededDirs, []);

      const nullByteOutcome = yield* seedCreatedWorktreeDependencies({
        sourceRoot: `${repoDir}\0bad`,
        targetRoot: repoDir,
      });
      assert.strictEqual(nullByteOutcome.status, "skipped");
      assert.strictEqual(nullByteOutcome.skippedReason, "invalid-path");

      const missingOutcome = yield* seedCreatedWorktreeDependencies({
        sourceRoot: NodePath.join(root, "does-not-exist"),
        targetRoot: repoDir,
      });
      assert.strictEqual(missingOutcome.status, "skipped");
      assert.strictEqual(missingOutcome.skippedReason, "missing-root");

      const notDirOutcome = yield* seedCreatedWorktreeDependencies({
        sourceRoot: filePath,
        targetRoot: repoDir,
      });
      assert.strictEqual(notDirOutcome.status, "skipped");
      assert.strictEqual(notDirOutcome.skippedReason, "not-a-directory");

      const samePathOutcome = yield* seedCreatedWorktreeDependencies({
        sourceRoot: repoDir,
        targetRoot: repoDir,
      });
      assert.strictEqual(samePathOutcome.status, "skipped");
      assert.strictEqual(samePathOutcome.skippedReason, "same-path");

      if (symlinksSupported) {
        const symlinkToRepo = NodePath.join(root, "repo-link");
        NodeFS.symlinkSync(repoDir, symlinkToRepo);
        const sameViaSymlink = yield* seedCreatedWorktreeDependencies({
          sourceRoot: symlinkToRepo,
          targetRoot: repoDir,
        });
        assert.strictEqual(sameViaSymlink.status, "skipped");
        assert.strictEqual(sameViaSymlink.skippedReason, "same-path");
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("catches seeding failures and defects softly while still propagating interrupts", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-seed-soft-fail-" });
      const sourceRoot = NodePath.join(root, "source");
      const targetRoot = NodePath.join(root, "target");
      NodeFS.mkdirSync(sourceRoot);
      NodeFS.mkdirSync(targetRoot);

      const defectOutcome = yield* seedCreatedWorktreeDependencies({
        sourceRoot,
        targetRoot,
        seedFn: () =>
          Effect.die(new Error("boom")) as unknown as ReturnType<typeof seedWorktreeDependencies>,
      });
      assert.strictEqual(defectOutcome.status, "failed");
      assert.deepStrictEqual(defectOutcome.seededDirs, []);
      assert.isAtLeast(defectOutcome.durationMs, 0);

      const fiber = yield* seedCreatedWorktreeDependencies({
        sourceRoot,
        targetRoot,
        seedFn: () => Effect.never,
      }).pipe(Effect.forkChild);
      yield* Fiber.interrupt(fiber);
      const interruptedExit = yield* Fiber.await(fiber);
      assert.isTrue(
        Exit.isFailure(interruptedExit) && Cause.hasInterruptsOnly(interruptedExit.cause),
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("records seededDirs and duration when dependency directories are seeded", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-seed-success-" });
      const sourceRoot = NodePath.join(root, "source");
      const targetRoot = NodePath.join(root, "target");
      NodeFS.mkdirSync(NodePath.join(sourceRoot, "node_modules", "pkg"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(sourceRoot, ".venv", "lib"), { recursive: true });
      NodeFS.mkdirSync(NodePath.join(sourceRoot, "target", "debug"), { recursive: true });
      NodeFS.mkdirSync(targetRoot, { recursive: true });
      NodeFS.writeFileSync(NodePath.join(sourceRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      NodeFS.writeFileSync(NodePath.join(targetRoot, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      NodeFS.writeFileSync(NodePath.join(sourceRoot, "node_modules", "pkg", "index.js"), "ok\n");
      NodeFS.writeFileSync(NodePath.join(sourceRoot, ".venv", "lib", "site.py"), "ok = True\n");
      NodeFS.writeFileSync(NodePath.join(sourceRoot, "target", "debug", "app"), "bin\n");

      const outcome = yield* seedCreatedWorktreeDependencies({
        sourceRoot,
        targetRoot,
      });
      assert.strictEqual(outcome.status, "seeded");
      assert.deepStrictEqual(outcome.seededDirs, [
        ...CheckoutCloner.DEFAULT_WORKTREE_SEED_DEPENDENCY_DIRS,
      ]);
      assert.isAtLeast(outcome.durationMs, 0);
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(targetRoot, ".venv", "lib", "site.py"), "utf8"),
        "ok = True\n",
      );
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(targetRoot, "target", "debug", "app"), "utf8"),
        "bin\n",
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("GitVcsDriver.createWorktree automatic CoW dependency seeding", () => {
  it.effect(
    "automatically seeds node_modules, .venv, and target via CoW after worktree creation",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-wt-seed-" });
        const repoPath = NodePath.join(root, "repo");
        initRepo(repoPath, {
          ".gitignore": "node_modules/\n.venv/\ntarget/\n",
          "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
          "README.md": "# test\n",
        });

        NodeFS.mkdirSync(NodePath.join(repoPath, "node_modules", ".bin"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(repoPath, "node_modules", "dep.txt"), "source-v1\n");
        if (symlinksSupported) {
          NodeFS.symlinkSync("../dep.txt", NodePath.join(repoPath, "node_modules", ".bin", "dep"));
        }
        NodeFS.mkdirSync(NodePath.join(repoPath, ".venv", "bin"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(repoPath, ".venv", "bin", "python"), "#!/bin/sh\n");
        NodeFS.mkdirSync(NodePath.join(repoPath, "target", "release"), { recursive: true });
        NodeFS.writeFileSync(NodePath.join(repoPath, "target", "release", "bin"), "rust\n");

        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktreePath = NodePath.join(root, "wt-seeded");
        const created = yield* driver.createWorktree({
          cwd: repoPath,
          refName: "main",
          newRefName: "feat/seeded",
          path: worktreePath,
        });
        assert.strictEqual(created.worktree.path, worktreePath);
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(worktreePath, "node_modules", "dep.txt"), "utf8"),
          "source-v1\n",
        );
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(worktreePath, ".venv", "bin", "python"), "utf8"),
          "#!/bin/sh\n",
        );
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(worktreePath, "target", "release", "bin"), "utf8"),
          "rust\n",
        );
        if (symlinksSupported) {
          assert.strictEqual(
            NodeFS.readlinkSync(NodePath.join(worktreePath, "node_modules", ".bin", "dep")),
            "../dep.txt",
          );
        }

        // Verify CoW isolation: mutating the new worktree does not mutate the source repo.
        NodeFS.writeFileSync(NodePath.join(worktreePath, "node_modules", "dep.txt"), "wt-edit\n");
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(repoPath, "node_modules", "dep.txt"), "utf8"),
          "source-v1\n",
        );
        assert.strictEqual(git(worktreePath, ["status", "--porcelain"]), "");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("seeds Cargo target directory when Cargo.lock matches and skips on mismatch", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-wt-cargo-" });
      const repoPath = NodePath.join(root, "cargo-repo");
      initRepo(repoPath, {
        ".gitignore": "target/\n",
        "Cargo.lock": "version = 3\n",
      });
      NodeFS.mkdirSync(NodePath.join(repoPath, "target", "debug"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(repoPath, "target", "debug", "app"), "v1\n");

      const driver = yield* GitVcsDriver.GitVcsDriver;
      const matchingWt = NodePath.join(root, "wt-cargo-match");
      yield* driver.createWorktree({
        cwd: repoPath,
        refName: "main",
        newRefName: "feat/cargo-match",
        path: matchingWt,
      });
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(matchingWt, "target", "debug", "app"), "utf8"),
        "v1\n",
      );

      // Modify the working tree's Cargo.lock without committing so HEAD mismatches sourceRoot.
      NodeFS.writeFileSync(NodePath.join(repoPath, "Cargo.lock"), "version = 4\n");
      const mismatchedWt = NodePath.join(root, "wt-cargo-mismatch");
      yield* driver.createWorktree({
        cwd: repoPath,
        refName: "main",
        newRefName: "feat/cargo-mismatch",
        path: mismatchedWt,
      });
      assert.isFalse(NodeFS.existsSync(NodePath.join(mismatchedWt, "target")));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "resolves repository root when createWorktree is invoked from a tracked subdirectory",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-wt-subdir-" });
        const repoPath = NodePath.join(root, "mono-repo");
        initRepo(repoPath, {
          ".gitignore": "node_modules/\n",
          "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
          "apps/web/package.json": '{"name":"web"}\n',
        });
        NodeFS.mkdirSync(NodePath.join(repoPath, "node_modules", "root-pkg"), { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(repoPath, "node_modules", "root-pkg", "index.js"),
          "root\n",
        );
        NodeFS.mkdirSync(NodePath.join(repoPath, "apps", "web", "node_modules", "web-pkg"), {
          recursive: true,
        });
        NodeFS.writeFileSync(
          NodePath.join(repoPath, "apps", "web", "node_modules", "web-pkg", "index.js"),
          "web\n",
        );

        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktreePath = NodePath.join(root, "wt-subdir");
        yield* driver.createWorktree({
          cwd: NodePath.join(repoPath, "apps", "web"),
          refName: "main",
          newRefName: "feat/subdir",
          path: worktreePath,
        });

        assert.strictEqual(
          NodeFS.readFileSync(
            NodePath.join(worktreePath, "node_modules", "root-pkg", "index.js"),
            "utf8",
          ),
          "root\n",
        );
        assert.strictEqual(
          NodeFS.readFileSync(
            NodePath.join(worktreePath, "apps", "web", "node_modules", "web-pkg", "index.js"),
            "utf8",
          ),
          "web\n",
        );
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect.skipIf(!symlinksSupported)(
    "never fails worktree creation when CoW seeding hits a symlink error",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-wt-resilient-" });
        const repoPath = NodePath.join(root, "sym-repo");
        const outsideMods = NodePath.join(root, "outside-mods");
        NodeFS.mkdirSync(outsideMods);
        NodeFS.writeFileSync(NodePath.join(outsideMods, "dep.txt"), "outside\n");
        initRepo(repoPath, {
          ".gitignore": "node_modules/\n",
          "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
          "README.md": "# resilient\n",
        });
        NodeFS.symlinkSync(outsideMods, NodePath.join(repoPath, "node_modules"));

        const driver = yield* GitVcsDriver.GitVcsDriver;
        const worktreePath = NodePath.join(root, "wt-resilient");
        const created = yield* driver.createWorktree({
          cwd: repoPath,
          refName: "main",
          newRefName: "feat/resilient",
          path: worktreePath,
        });

        assert.strictEqual(created.worktree.path, worktreePath);
        assert.strictEqual(created.worktree.refName, "feat/resilient");
        assert.isTrue(NodeFS.existsSync(NodePath.join(worktreePath, "README.md")));
        assert.isFalse(NodeFS.existsSync(NodePath.join(worktreePath, "node_modules")));
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
