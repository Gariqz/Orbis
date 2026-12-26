// @effect-diagnostics nodeBuiltinImport:off - Fixtures drive git and cp directly and read raw stat data.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, describe, it } from "@effect/vitest";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as CheckoutCloner from "./CheckoutCloner.ts";
import { makeGitVcsDriverCore } from "./GitVcsDriverCore.ts";
import {
  computeLockfileHash,
  makeWorktreeCheckoutCache,
  seedWorktreeDependencies,
} from "./worktreeCheckoutCache.ts";

// Tests close their own scope first, so background cache builds finish before the temp folder goes.
const layerTest = ServerConfig.layerTest(process.cwd(), {
  prefix: "t3-worktree-checkout-cache-test-",
}).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

// macOS clones for real; elsewhere `cp -a` stands in, keeping mtimes like a clone does.
const testCloner = Effect.gen(function* () {
  const native = yield* CheckoutCloner.CheckoutCloner.pipe(Effect.provide(CheckoutCloner.layer));
  return (
    native ??
    ((source: string, destination: string) =>
      Effect.try({
        try: () => void NodeChildProcess.execFileSync("cp", ["-a", source, destination]),
        catch: (cause) => new CheckoutCloner.CheckoutCloneError({ source, destination, cause }),
      }))
  );
});

const sh = (cwd: string, args: ReadonlyArray<string>) =>
  NodeChildProcess.execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
  }).replace(/\r?\n$/u, "");

const setup = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "worktree-checkout-cache-" });
  const repo = NodePath.join(root, "repo");
  NodeFS.mkdirSync(repo);
  sh(repo, ["init", "-q", "-b", "main"]);
  sh(repo, ["config", "user.name", "Test"]);
  sh(repo, ["config", "user.email", "test@test.com"]);
  sh(repo, ["config", "filter.probe.smudge", "cat"]);
  sh(repo, ["config", "filter.probe.clean", "cat"]);
  NodeFS.writeFileSync(
    NodePath.join(repo, ".gitattributes"),
    "*.bat text eol=crlf\n*.gen filter=probe\n",
  );
  NodeFS.writeFileSync(NodePath.join(repo, "README.md"), "# test\n");
  NodeFS.writeFileSync(NodePath.join(repo, "run.bat"), "echo hi\r\n");
  NodeFS.mkdirSync(NodePath.join(repo, "src"));
  NodeFS.writeFileSync(NodePath.join(repo, "src", "tool.sh"), "#!/bin/sh\n", { mode: 0o755 });
  NodeFS.symlinkSync("README.md", NodePath.join(repo, "readme-link"));
  sh(repo, ["add", "."]);
  sh(repo, ["commit", "-qm", "initial"]);

  const spawned: Array<ReadonlyArray<string>> = [];
  const delegate = yield* ChildProcessSpawner.ChildProcessSpawner;
  const spawner = ChildProcessSpawner.make((command) => {
    if (ChildProcess.isStandardCommand(command)) spawned.push(command.args.map(String));
    return delegate.spawn(command);
  });
  const clone = yield* testCloner;
  const provide = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(CheckoutCloner.CheckoutCloner, clone),
      Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
      Effect.provideService(HostProcess.Environment, {
        ...process.env,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      }),
    );
  const driver = yield* provide(makeGitVcsDriverCore());
  const { worktreeCheckoutCacheDir } = yield* ServerConfig.ServerConfig;
  const cache = (yield* provide(
    makeWorktreeCheckoutCache({ cacheDir: worktreeCheckoutCacheDir, execute: driver.execute }),
  ))!;
  const create = (name: string, refName = "main", fastCheckout = true) =>
    provide(
      driver.createWorktree(
        { cwd: repo, refName, newRefName: name, path: NodePath.join(root, name) },
        { fastCheckout },
      ),
    ).pipe(Effect.map(({ worktree }) => worktree.path));
  // Whether the last creation of `name` checked out with Git rather than cloning.
  const checkedOutWithGit = (name: string) =>
    spawned.some(
      (args) =>
        args.includes("add") &&
        args.includes(NodePath.join(root, name)) &&
        !args.includes("--no-checkout"),
    );
  return {
    root,
    repo,
    create,
    checkedOutWithGit,
    cacheDir: worktreeCheckoutCacheDir,
    build: (worktreePath: string) => provide(cache.build(worktreePath, 0)),
  };
});

// Every tracked file and its type, mode and contents, so two checkouts can be compared.
const snapshot = (worktreePath: string) =>
  sh(worktreePath, ["ls-files", "-z"])
    .split("\0")
    .filter(Boolean)
    .map((name) => {
      const file = NodePath.join(worktreePath, name);
      const stat = NodeFS.lstatSync(file);
      return [
        name,
        stat.mode,
        stat.isSymbolicLink() ? NodeFS.readlinkSync(file) : NodeFS.readFileSync(file, "utf8"),
      ];
    });

// Git's recorded stat data matches each file, so status will not re-read them.
const indexMatchesFiles = (worktreePath: string) => {
  const debug = sh(worktreePath, ["ls-files", "--debug"]);
  for (const block of debug.split(/\n(?=\S)/)) {
    const name = block.split("\n")[0]!;
    const ino = Number(block.match(/ino: (\d+)/)![1]);
    const size = Number(block.match(/size: (\d+)/)![1]);
    const stat = NodeFS.lstatSync(NodePath.join(worktreePath, name), { bigint: true });
    if (ino !== Number(stat.ino & 0xffff_ffffn) || size !== Number(stat.size)) return false;
  }
  return true;
};

// The feature is macOS-only; the fixtures need symlinks.
describe.skipIf(!symlinksSupported)("worktree checkout cache", () => {
  it.effect.each(["fast", "fast\u00a0"])(
    "clones a cached checkout that matches what git worktree add writes (%s)",
    (branch) =>
      Effect.gen(function* () {
        const fixture = yield* setup;
        const stock = yield* fixture.create("stock", "main", false);
        yield* fixture.build(stock);

        const fast = yield* fixture.create(branch);
        assert.isFalse(fixture.checkedOutWithGit(branch));
        assert.deepStrictEqual(snapshot(fast), snapshot(stock));
        assert.equal(sh(fast, ["status", "--porcelain"]), "");
        assert.equal(sh(fast, ["rev-parse", "--abbrev-ref", "HEAD"]), branch);
        assert.isTrue(indexMatchesFiles(fast));
        // The clone has its own files: editing one leaves the cache and the other worktree alone.
        NodeFS.writeFileSync(NodePath.join(fast, "README.md"), "changed\n");
        assert.equal(sh(stock, ["status", "--porcelain"]), "");
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("moves an older cached checkout to the requested commit", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      yield* fixture.build(yield* fixture.create("base", "main", false));
      NodeFS.writeFileSync(NodePath.join(fixture.repo, "README.md"), "# newer\n");
      NodeFS.writeFileSync(NodePath.join(fixture.repo, "added.txt"), "new file\n");
      NodeFS.rmSync(NodePath.join(fixture.repo, "run.bat"));
      sh(fixture.repo, ["add", "-A"]);
      sh(fixture.repo, ["commit", "-qm", "newer"]);

      const fast = yield* fixture.create("fast");
      assert.isFalse(fixture.checkedOutWithGit("fast"));
      const stock = yield* fixture.create("stock", "main", false);
      assert.deepStrictEqual(snapshot(fast), snapshot(stock));
      assert.equal(sh(fast, ["status", "--porcelain"]), "");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("caches a far newer commit by moving the older cached checkout", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      yield* fixture.build(yield* fixture.create("base", "main", false));
      NodeFS.mkdirSync(NodePath.join(fixture.repo, "many"));
      for (let index = 0; index < 600; index++) {
        NodeFS.writeFileSync(NodePath.join(fixture.repo, "many", `${index}.txt`), `${index}\n`);
      }
      NodeFS.writeFileSync(NodePath.join(fixture.repo, "README.md"), "# newer\n");
      sh(fixture.repo, ["add", "-A"]);
      sh(fixture.repo, ["commit", "-qm", "many files"]);
      const stock = yield* fixture.create("stock", "main", false);
      yield* fixture.build(stock);

      const fast = yield* fixture.create("fast");
      assert.isFalse(fixture.checkedOutWithGit("fast"));
      assert.deepStrictEqual(snapshot(fast), snapshot(stock));
      assert.equal(sh(fast, ["status", "--porcelain"]), "");
      assert.isTrue(indexMatchesFiles(fast));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("runs the post-checkout hook as git worktree add would", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      yield* fixture.build(yield* fixture.create("base", "main", false));
      const marker = NodePath.join(fixture.root, "hook-args");
      const hook = NodePath.join(fixture.repo, ".git", "hooks", "post-checkout");
      NodeFS.writeFileSync(hook, `#!/bin/sh\necho "$@" > "${marker}"\n`, { mode: 0o755 });

      yield* fixture.create("fast");
      assert.isFalse(fixture.checkedOutWithGit("fast"));
      const commit = sh(fixture.repo, ["rev-parse", "main"]);
      assert.equal(NodeFS.readFileSync(marker, "utf8").trim(), `${"0".repeat(40)} ${commit} 1`);
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("checks out with Git when the checkout adds a post-index-change hook", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const marker = NodePath.join(fixture.root, "index-hook-runs");
      NodeFS.mkdirSync(NodePath.join(fixture.repo, ".hooks"));
      const hook = NodePath.join(fixture.repo, ".hooks", "post-index-change");
      NodeFS.writeFileSync(hook, `#!/bin/sh\necho ran >> "${marker}"\n`);
      sh(fixture.repo, ["add", "--chmod=+x", hook]);
      sh(fixture.repo, ["commit", "-qm", "tracked hooks"]);
      yield* fixture.build(yield* fixture.create("base", "main", false));
      sh(fixture.repo, ["config", "core.hooksPath", ".hooks"]);
      NodeFS.rmSync(marker, { force: true });

      yield* fixture.create("fallback");
      assert.isTrue(fixture.checkedOutWithGit("fallback"));
      assert.isTrue(NodeFS.existsSync(marker));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("clones the branch Git checks out when a tag has the same name", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      sh(fixture.repo, ["tag", "fast"]);
      NodeFS.writeFileSync(NodePath.join(fixture.repo, "README.md"), "# newer\n");
      sh(fixture.repo, ["commit", "-qam", "newer"]);
      const stock = yield* fixture.create("stock", "main", false);
      yield* fixture.build(stock);

      const fast = yield* fixture.create("fast");
      assert.isFalse(fixture.checkedOutWithGit("fast"));
      assert.deepStrictEqual(snapshot(fast), snapshot(stock));
      assert.equal(sh(fast, ["status", "--porcelain"]), "");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("does not cache checkouts whose attributes name a filter", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      NodeFS.writeFileSync(NodePath.join(fixture.repo, ".gitattributes"), "*.bin filter=lfs\n");
      NodeFS.writeFileSync(NodePath.join(fixture.repo, "asset.bin"), "pointer\n");
      sh(fixture.repo, ["add", "-A"]);
      sh(fixture.repo, ["commit", "-qm", "lfs"]);
      yield* fixture.build(yield* fixture.create("stock", "main", false));
      yield* fixture.create("next");
      assert.isTrue(fixture.checkedOutWithGit("next"));
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("keeps submodules working when the user's config sets submodule.recurse", () =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      const library = NodePath.join(fixture.root, "library");
      NodeFS.mkdirSync(library);
      sh(library, ["init", "-q", "-b", "main"]);
      NodeFS.writeFileSync(NodePath.join(library, "lib.txt"), "library\n");
      sh(library, ["add", "."]);
      sh(library, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@test.com",
        "commit",
        "-qm",
        "lib",
      ]);
      const allowFile = ["-c", "protocol.file.allow=always"];
      sh(fixture.repo, [...allowFile, "submodule", "add", "-q", library, "lib"]);
      // T3's own submodule step can't clone a local path, so the test checks it out like a setup script.
      NodeFS.writeFileSync(
        NodePath.join(fixture.repo, "t3.json"),
        JSON.stringify({ worktreeSubmodules: "none" }),
      );
      sh(fixture.repo, ["add", "t3.json"]);
      sh(fixture.repo, ["commit", "-qm", "add submodule"]);
      // Set in the repository rather than globally, because the fixture ignores global config.
      sh(fixture.repo, ["config", "submodule.recurse", "true"]);

      const stock = yield* fixture.create("stock", "main", false);
      // Background builds swallow their failures, so the damage shows up afterwards.
      yield* fixture.build(stock).pipe(Effect.ignore);
      sh(stock, [...allowFile, "submodule", "update", "--init"]);
      assert.match(sh(stock, ["submodule", "status"]), /^ [0-9a-f]{40} lib/u);
      // A newer submodule commit makes the fast checkout move the cached one to another tree.
      NodeFS.writeFileSync(NodePath.join(library, "lib.txt"), "newer\n");
      sh(library, [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@test.com",
        "commit",
        "-qam",
        "newer",
      ]);
      sh(NodePath.join(fixture.repo, "lib"), ["pull", "-q"]);
      sh(fixture.repo, ["commit", "-qam", "bump lib"]);

      const fast = yield* fixture.create("fast");
      assert.isFalse(fixture.checkedOutWithGit("fast"));
      sh(fast, [...allowFile, "submodule", "update", "--init"]);
      assert.match(sh(fast, ["submodule", "status"]), /^ [0-9a-f]{40} lib/u);
      assert.equal(sh(fast, ["status", "--porcelain"]), "");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  const cacheEntry = (fixture: { cacheDir: string }) => {
    const [bucket] = NodeFS.readdirSync(fixture.cacheDir);
    const [entry] = NodeFS.readdirSync(NodePath.join(fixture.cacheDir, bucket!));
    return NodePath.join(fixture.cacheDir, bucket!, entry!, "files");
  };

  it.effect.each([
    {
      name: "a cached file changed",
      change: (fixture: { cacheDir: string; repo: string; root: string }) =>
        NodeFS.writeFileSync(NodePath.join(cacheEntry(fixture), "README.md"), "tampered with\n"),
    },
    {
      name: "a file was added to the cache",
      change: (fixture: { cacheDir: string; repo: string; root: string }) =>
        NodeFS.writeFileSync(NodePath.join(cacheEntry(fixture), "src", "extra.txt"), "extra\n"),
    },
    {
      name: "the repository's checkout settings changed",
      change: (fixture: { cacheDir: string; repo: string; root: string }) =>
        sh(fixture.repo, ["config", "core.autocrlf", "true"]),
    },
    {
      // Moving the cached checkout forward would keep README.md's old line endings.
      name: "attributes changed since the cached commit",
      change: (fixture: { cacheDir: string; repo: string; root: string }) => {
        NodeFS.appendFileSync(
          NodePath.join(fixture.repo, ".gitattributes"),
          "*.md text eol=crlf\n",
        );
        sh(fixture.repo, ["commit", "-qam", "crlf markdown"]);
      },
    },
    {
      // On a case-insensitive volume the new file would land in the cached `src` folder.
      name: "a new folder's name differs only in case",
      change: (fixture: { cacheDir: string; repo: string; root: string }) => {
        // Plumbing, because a case-insensitive volume cannot hold both folders.
        NodeFS.writeFileSync(NodePath.join(fixture.root, "b.txt"), "b\n");
        const blob = sh(fixture.repo, ["hash-object", "-w", NodePath.join(fixture.root, "b.txt")]);
        sh(fixture.repo, ["update-index", "--add", "--cacheinfo", `100644,${blob},Src/b.txt`]);
        sh(fixture.repo, ["commit", "-qm", "case folder"]);
      },
    },
    {
      // Git would run this hook during its own checkout, with its own environment.
      name: "the move adds a post-index-change hook",
      change: (fixture: { cacheDir: string; repo: string; root: string }) => {
        const hook = NodePath.join(fixture.repo, ".hooks", "post-index-change");
        NodeFS.mkdirSync(NodePath.dirname(hook));
        NodeFS.writeFileSync(hook, "#!/bin/sh\n");
        sh(fixture.repo, ["add", "--chmod=+x", hook]);
        sh(fixture.repo, ["commit", "-qm", "hook"]);
        sh(fixture.repo, ["config", "core.hooksPath", ".hooks"]);
      },
    },
    {
      // The cached tree has the rule but no matching file; the move would run the filter itself.
      name: "the move adds a file that uses a filter",
      change: (fixture: { cacheDir: string; repo: string; root: string }) => {
        NodeFS.writeFileSync(NodePath.join(fixture.repo, "asset.gen"), "generated\n");
        sh(fixture.repo, ["add", "-A"]);
        sh(fixture.repo, ["commit", "-qm", "generated asset"]);
      },
    },
  ])("checks out with Git when $name", ({ change }) =>
    Effect.gen(function* () {
      const fixture = yield* setup;
      yield* fixture.build(yield* fixture.create("base", "main", false));
      change(fixture);

      const created = yield* fixture.create("fallback");
      assert.isTrue(fixture.checkedOutWithGit("fallback"));
      const stock = yield* fixture.create("stock", "main", false);
      assert.deepStrictEqual(snapshot(created), snapshot(stock));
      assert.equal(sh(created, ["status", "--porcelain"]), "");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});

describe("cross-platform CoW cloner and dependency seeding", () => {
  it("selects the expected CoW clone command per platform", () => {
    assert.deepStrictEqual(CheckoutCloner.resolveCowCloneCommand("darwin", "/src", "/dst"), {
      strategy: "apfs-cp",
      command: "cp",
      args: ["-cR", "/src", "/dst"],
    });
    assert.deepStrictEqual(CheckoutCloner.resolveCowCloneCommand("linux", "/src", "/dst"), {
      strategy: "reflink-cp",
      command: "cp",
      args: ["-a", "--reflink=auto", "/src", "/dst"],
    });
    assert.deepStrictEqual(CheckoutCloner.resolveCowCloneCommand("win32", "C:\\src", "C:\\dst"), {
      strategy: "robocopy",
      command: "robocopy",
      args: [
        "C:\\src",
        "C:\\dst",
        "/E",
        "/SL",
        "/COPY:DAT",
        "/DCOPY:T",
        "/R:0",
        "/W:0",
        "/NFL",
        "/NDL",
        "/NJH",
        "/NJS",
        "/NP",
      ],
    });
    assert.deepStrictEqual(CheckoutCloner.resolveCowCloneCommand("freebsd", "/src", "/dst"), {
      strategy: "fs-cp",
      command: null,
      args: [],
    });
    assert.deepStrictEqual(CheckoutCloner.resolveCowCloneCommand("darwin", "-src", "/dst"), {
      strategy: "apfs-cp",
      command: "cp",
      args: ["-cR", "--", "-src", "/dst"],
    });
  });

  it.effect("cloneDirectoryCow clones nested directories and falls back cleanly on ENOTSUP", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "cow-cloner-" });
      const src = NodePath.join(root, "src");
      NodeFS.mkdirSync(NodePath.join(src, "nested"), { recursive: true });
      NodeFS.writeFileSync(NodePath.join(src, "a.txt"), "alpha\n");
      NodeFS.writeFileSync(NodePath.join(src, "nested", "b.txt"), "beta\n");
      if (symlinksSupported) {
        NodeFS.symlinkSync("a.txt", NodePath.join(src, "a-link"));
      }

      const platform = yield* HostProcess.Platform;
      const nativeDst = NodePath.join(root, "native-dst");
      const nativeStrategy = yield* CheckoutCloner.cloneDirectoryCow(src, nativeDst);
      assert.strictEqual(
        nativeStrategy,
        platform === "darwin"
          ? "apfs-cp"
          : platform === "linux"
            ? "reflink-cp"
            : platform === "win32"
              ? "robocopy"
              : "fs-cp",
      );
      assert.strictEqual(NodeFS.readFileSync(NodePath.join(nativeDst, "a.txt"), "utf8"), "alpha\n");
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(nativeDst, "nested", "b.txt"), "utf8"),
        "beta\n",
      );
      if (symlinksSupported) {
        assert.strictEqual(NodeFS.readlinkSync(NodePath.join(nativeDst, "a-link")), "a.txt");
      }

      // Simulate unsupported CoW filesystem (ENOTSUP / EXDEV) leaving partial files in staging.
      const fallbackDst = NodePath.join(root, "fallback-dst");
      const fallbackStrategy = yield* CheckoutCloner.cloneDirectoryCow(src, fallbackDst, {
        platform: "linux",
        runCommand: (_command, args) =>
          Effect.sync(() => {
            const stagingPath = args[args.length - 1]!;
            NodeFS.mkdirSync(stagingPath, { recursive: true });
            NodeFS.writeFileSync(NodePath.join(stagingPath, "partial.tmp"), "incomplete");
            return { exitCode: 1, stderr: "cp: failed to clone: Operation not supported" };
          }),
      });
      assert.strictEqual(fallbackStrategy, "fs-cp");
      assert.isFalse(NodeFS.existsSync(NodePath.join(fallbackDst, "partial.tmp")));
      assert.strictEqual(
        NodeFS.readFileSync(NodePath.join(fallbackDst, "nested", "b.txt"), "utf8"),
        "beta\n",
      );
      assert.deepStrictEqual(
        NodeFS.readdirSync(root).filter((name) => name.startsWith(".t3-cow-")),
        [],
      );

      // Non-CoW command error must fail without leaving destination or staging behind.
      const failedDst = NodePath.join(root, "failed-dst");
      const failedExit = yield* CheckoutCloner.cloneDirectoryCow(src, failedDst, {
        platform: "darwin",
        runCommand: (_command, args) =>
          Effect.sync(() => {
            const stagingPath = args[args.length - 1]!;
            NodeFS.mkdirSync(stagingPath, { recursive: true });
            NodeFS.writeFileSync(NodePath.join(stagingPath, "half.tmp"), "half");
            return { exitCode: 1, stderr: "cp: permission denied" };
          }),
      }).pipe(Effect.exit);
      assert.isTrue(Exit.isFailure(failedExit));
      assert.isFalse(NodeFS.existsSync(failedDst));
      assert.deepStrictEqual(
        NodeFS.readdirSync(root).filter((name) => name.startsWith(".t3-cow-")),
        [],
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("computes deterministic SHA-256 lockfile hashes across supported lockfiles", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "lockfile-hash-" });
      const repoA = NodePath.join(root, "repo-a");
      const repoB = NodePath.join(root, "repo-b");
      NodeFS.mkdirSync(repoA);
      NodeFS.mkdirSync(repoB);

      assert.isNull(yield* computeLockfileHash(repoA));

      NodeFS.writeFileSync(NodePath.join(repoA, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");
      NodeFS.writeFileSync(NodePath.join(repoA, "Cargo.lock"), "version = 3\n");
      NodeFS.writeFileSync(NodePath.join(repoB, "Cargo.lock"), "version = 3\n");
      NodeFS.writeFileSync(NodePath.join(repoB, "pnpm-lock.yaml"), "lockfileVersion: '9.0'\n");

      const hashA = yield* computeLockfileHash(repoA);
      const hashB = yield* computeLockfileHash(repoB);
      assert.isNotNull(hashA);
      assert.match(hashA!, /^[0-9a-f]{64}$/);
      assert.strictEqual(hashA, hashB);

      for (const extraLock of [
        "package-lock.json",
        "bun.lock",
        "bun.lockb",
        "yarn.lock",
      ] as const) {
        NodeFS.writeFileSync(NodePath.join(repoB, extraLock), `${extraLock}\n`);
        const nextHash = yield* computeLockfileHash(repoB);
        assert.notStrictEqual(nextHash, hashA);
      }

      if (symlinksSupported) {
        const outside = NodePath.join(root, "outside.lock");
        NodeFS.writeFileSync(outside, "secret\n");
        const repoEscape = NodePath.join(root, "repo-escape");
        NodeFS.mkdirSync(repoEscape);
        NodeFS.symlinkSync(outside, NodePath.join(repoEscape, "pnpm-lock.yaml"));
        const escapeExit = yield* computeLockfileHash(repoEscape).pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(escapeExit));
      }
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect(
    "seedWorktreeDependencies clones matching deps via CoW and enforces containment and overwrite guards",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "seed-deps-" });
        const sourceRoot = NodePath.join(root, "source");
        const targetRoot = NodePath.join(root, "worktree");
        NodeFS.mkdirSync(NodePath.join(sourceRoot, "node_modules", ".bin"), { recursive: true });
        NodeFS.mkdirSync(NodePath.join(sourceRoot, "apps", "web", "node_modules", "pkg"), {
          recursive: true,
        });
        NodeFS.mkdirSync(targetRoot, { recursive: true });

        NodeFS.writeFileSync(
          NodePath.join(sourceRoot, "pnpm-lock.yaml"),
          "lockfileVersion: '9.0'\n",
        );
        NodeFS.writeFileSync(
          NodePath.join(targetRoot, "pnpm-lock.yaml"),
          "lockfileVersion: '9.0'\n",
        );
        NodeFS.writeFileSync(NodePath.join(sourceRoot, "node_modules", "dep.txt"), "v1\n");
        NodeFS.writeFileSync(
          NodePath.join(sourceRoot, "apps", "web", "node_modules", "pkg", "index.js"),
          "export const ok = true;\n",
        );
        if (symlinksSupported) {
          NodeFS.symlinkSync(
            "../dep.txt",
            NodePath.join(sourceRoot, "node_modules", ".bin", "dep"),
          );
        }

        const seeded = yield* seedWorktreeDependencies({
          sourceRoot,
          targetRoot,
          sourceBoundaryRoot: root,
          targetBoundaryRoot: root,
          dependencyDirs: ["node_modules", "apps/web/node_modules"],
        });
        assert.isNotNull(seeded.lockfileHash);
        assert.deepStrictEqual(seeded.seededDirs, ["node_modules", "apps/web/node_modules"]);
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(targetRoot, "node_modules", "dep.txt"), "utf8"),
          "v1\n",
        );
        assert.strictEqual(
          NodeFS.readFileSync(
            NodePath.join(targetRoot, "apps", "web", "node_modules", "pkg", "index.js"),
            "utf8",
          ),
          "export const ok = true;\n",
        );
        if (symlinksSupported) {
          assert.strictEqual(
            NodeFS.readlinkSync(NodePath.join(targetRoot, "node_modules", ".bin", "dep")),
            "../dep.txt",
          );
        }

        // Never overwrite an already-populated target dir unless explicitly requested.
        NodeFS.writeFileSync(NodePath.join(targetRoot, "node_modules", "dep.txt"), "local-edit\n");
        const skippedPopulated = yield* seedWorktreeDependencies({
          sourceRoot,
          targetRoot,
          dependencyDirs: ["node_modules"],
        });
        assert.deepStrictEqual(skippedPopulated.seededDirs, []);
        assert.strictEqual(skippedPopulated.skippedReason, "target-already-populated");
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(targetRoot, "node_modules", "dep.txt"), "utf8"),
          "local-edit\n",
        );

        const overwritten = yield* seedWorktreeDependencies({
          sourceRoot,
          targetRoot,
          dependencyDirs: ["node_modules"],
          overwrite: true,
        });
        assert.deepStrictEqual(overwritten.seededDirs, ["node_modules"]);
        assert.strictEqual(
          NodeFS.readFileSync(NodePath.join(targetRoot, "node_modules", "dep.txt"), "utf8"),
          "v1\n",
        );

        // Lockfile mismatch skips cloning.
        NodeFS.writeFileSync(
          NodePath.join(targetRoot, "pnpm-lock.yaml"),
          "lockfileVersion: '9.1'\n",
        );
        const mismatched = yield* seedWorktreeDependencies({ sourceRoot, targetRoot });
        assert.deepStrictEqual(mismatched.seededDirs, []);
        assert.strictEqual(mismatched.skippedReason, "lockfile-mismatch");

        // Containment checks: reject traversal and boundary escapes.
        NodeFS.writeFileSync(
          NodePath.join(targetRoot, "pnpm-lock.yaml"),
          "lockfileVersion: '9.0'\n",
        );
        const traversalExit = yield* seedWorktreeDependencies({
          sourceRoot,
          targetRoot,
          dependencyDirs: ["../escape"],
        }).pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(traversalExit));
        if (Exit.isFailure(traversalExit)) {
          const error = Cause.findErrorOption(traversalExit.cause);
          assert.isTrue(Option.isSome(error) && error.value._tag === "WorktreeCheckoutCacheError");
        }

        const outsideTarget = NodePath.join(root, "outside-target");
        NodeFS.mkdirSync(outsideTarget);
        NodeFS.writeFileSync(
          NodePath.join(outsideTarget, "pnpm-lock.yaml"),
          "lockfileVersion: '9.0'\n",
        );
        const boundaryExit = yield* seedWorktreeDependencies({
          sourceRoot,
          targetRoot: outsideTarget,
          sourceBoundaryRoot: sourceRoot,
          targetBoundaryRoot: targetRoot,
        }).pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(boundaryExit));

        if (symlinksSupported) {
          const outsideMods = NodePath.join(root, "outside-mods");
          NodeFS.mkdirSync(outsideMods);
          NodeFS.writeFileSync(NodePath.join(outsideMods, "leak.txt"), "secret\n");
          const symTarget = NodePath.join(root, "sym-worktree");
          NodeFS.mkdirSync(symTarget);
          NodeFS.writeFileSync(
            NodePath.join(symTarget, "pnpm-lock.yaml"),
            "lockfileVersion: '9.0'\n",
          );
          NodeFS.symlinkSync(outsideMods, NodePath.join(symTarget, "node_modules"));
          const symlinkExit = yield* seedWorktreeDependencies({
            sourceRoot,
            targetRoot: symTarget,
            overwrite: true,
          }).pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(symlinkExit));
          assert.strictEqual(
            NodeFS.readFileSync(NodePath.join(outsideMods, "leak.txt"), "utf8"),
            "secret\n",
          );
        }
      }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
