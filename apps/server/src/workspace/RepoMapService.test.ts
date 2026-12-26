import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as SqlClient from "effect/sql/SqlClient";

import { runMigrations } from "../persistence/Migrations.ts";
import * as RepoMapService from "./RepoMapService.ts";

const FUTURE_MTIME_MS = Date.parse("2030-01-01T00:00:00.000Z");
const LATER_MTIME_MS = Date.parse("2031-01-01T00:00:00.000Z");

const makeTempWorkspaceDir = Effect.fn("makeTempWorkspaceDir")(function* () {
  const fs = yield* FileSystem.FileSystem;
  return yield* fs.makeTempDirectoryScoped({
    prefix: "t3code-repo-map-",
  });
});

const baseTestLayer = RepoMapService.layer.pipe(Layer.provideMerge(NodeServices.layer));

describe("extractExportedSymbolsAndImports", () => {
  it("extracts TS/JS exported symbols and relative imports while ignoring comments", () => {
    const source = [
      "// export const ignoredComment = 1;",
      'import { helper } from "./helper.js";',
      'import type { Config } from "../types";',
      'import "vitest";',
      'import("./lazy");',
      "export async function runTask() {}",
      "export class TaskRunner {}",
      "export const DEFAULT_TIMEOUT = 1000;",
      "export type TaskId = string;",
      "export interface TaskOptions { readonly name: string; }",
      "export enum TaskStatus { Pending, Done }",
    ].join("\n");

    const result = RepoMapService.extractExportedSymbolsAndImports(source, "src/runner.ts");
    expect(result.symbols).toEqual([
      { name: "runTask", kind: "function" },
      { name: "TaskRunner", kind: "class" },
      { name: "DEFAULT_TIMEOUT", kind: "const" },
      { name: "TaskId", kind: "type" },
      { name: "TaskOptions", kind: "interface" },
      { name: "TaskStatus", kind: "enum" },
    ]);
    expect(result.imports).toEqual(["./helper.js", "../types", "./lazy"]);
  });

  it("extracts Rust pub items and Python top-level defs/classes", () => {
    const rust = [
      "mod config;",
      "use crate::store::Db;",
      "pub fn start_server() {}",
      "pub struct ServerState {}",
      "pub enum Mode { Fast }",
      "pub trait Runnable { fn run(&self); }",
      "fn private_helper() {}",
    ].join("\n");

    expect(RepoMapService.extractExportedSymbolsAndImports(rust, "src/lib.rs")).toEqual({
      symbols: [
        { name: "start_server", kind: "fn" },
        { name: "ServerState", kind: "struct" },
        { name: "Mode", kind: "enum" },
        { name: "Runnable", kind: "trait" },
      ],
      imports: ["./config", "crate::store::Db"],
    });

    const python = [
      "from .utils import clean",
      "from ..core.db import connect",
      "class Pipeline:",
      "    def nested_method(self):",
      "        pass",
      "async def run_pipeline():",
      "    def inner():",
      "        pass",
    ].join("\n");

    expect(RepoMapService.extractExportedSymbolsAndImports(python, "pkg/main.py")).toEqual({
      symbols: [
        { name: "Pipeline", kind: "class" },
        { name: "run_pipeline", kind: "def" },
      ],
      imports: [".utils", "..core.db"],
    });
  });
});

describe("RepoMapService", () => {
  it.effect("caches parsed files on unchanged mtime and invalidates edited files", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* makeTempWorkspaceDir();
        const readCalls: Array<string> = [];

        const spyingFsLayer = Layer.succeed(
          FileSystem.FileSystem,
          FileSystem.FileSystem.of({
            ...fs,
            readFileString: (filePath, encoding) => {
              readCalls.push(filePath);
              return fs.readFileString(filePath, encoding);
            },
          }),
        );
        const testLayer = RepoMapService.layer.pipe(
          Layer.provide(Layer.mergeAll(NodeServices.layer, spyingFsLayer)),
        );

        yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });
        const alphaPath = path.join(repoDir, "src", "alpha.ts");
        const betaPath = path.join(repoDir, "src", "beta.ts");
        yield* fs.writeFileString(alphaPath, "export function alphaOne() {}\n");
        yield* fs.writeFileString(
          betaPath,
          'import { alphaOne } from "./alpha";\nexport const betaVal = 1;\n',
        );

        const result = yield* Effect.gen(function* () {
          const svc = yield* RepoMapService.RepoMapService;
          const first = yield* svc.getRepoMap({ workspaceRoot: repoDir });
          const readsAfterFirst = readCalls.length;

          const second = yield* svc.getRepoMap({ workspaceRoot: repoDir });
          const readsAfterSecond = readCalls.length;

          // Edit alpha.ts and advance its mtime deterministically so cache invalidates only alpha.ts.
          yield* fs.writeFileString(
            alphaPath,
            "export function alphaOne() {}\nexport class AlphaTwo {}\n",
          );
          yield* fs.utimes(alphaPath, FUTURE_MTIME_MS, FUTURE_MTIME_MS);

          const third = yield* svc.getRepoMap({ workspaceRoot: repoDir });
          const readsAfterThird = readCalls.length;

          return {
            first,
            second,
            third,
            readsAfterFirst,
            readsAfterSecond,
            readsAfterThird,
          };
        }).pipe(Effect.provide(testLayer));

        expect(result.first.fileCount).toBe(2);
        expect(result.first.parsedFiles).toBe(2);
        expect(result.first.cachedFiles).toBe(0);
        expect(result.readsAfterFirst).toBe(2);

        expect(result.second.parsedFiles).toBe(0);
        expect(result.second.cachedFiles).toBe(2);
        expect(result.readsAfterSecond).toBe(2);
        expect(result.second.map).toBe(result.first.map);

        expect(result.third.parsedFiles).toBe(1);
        expect(result.third.cachedFiles).toBe(1);
        expect(result.readsAfterThird).toBe(3);
        expect(result.third.map).toContain("class AlphaTwo");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect("skips symlinks, ignored directories, and files larger than 128 KiB", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* makeTempWorkspaceDir();
        const outsideDir = yield* makeTempWorkspaceDir();

        yield* fs.writeFileString(
          path.join(outsideDir, "secret.ts"),
          "export function outsideLeak() {}\n",
        );
        yield* fs.makeDirectory(path.join(outsideDir, "linkedDir"), { recursive: true });
        yield* fs.writeFileString(
          path.join(outsideDir, "linkedDir", "inside.ts"),
          "export function linkedDirLeak() {}\n",
        );

        yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });
        yield* fs.makeDirectory(path.join(repoDir, "node_modules", "pkg"), { recursive: true });
        yield* fs.makeDirectory(path.join(repoDir, ".git"), { recursive: true });
        yield* fs.makeDirectory(path.join(repoDir, "dist"), { recursive: true });
        yield* fs.makeDirectory(path.join(repoDir, "target"), { recursive: true });
        yield* fs.makeDirectory(path.join(repoDir, ".repos", "ref"), { recursive: true });

        yield* fs.writeFileString(
          path.join(repoDir, "src", "real.ts"),
          "export function realSymbol() {}\n",
        );
        yield* fs.writeFileString(
          path.join(repoDir, "node_modules", "pkg", "index.ts"),
          "export function depSymbol() {}\n",
        );
        yield* fs.writeFileString(
          path.join(repoDir, ".git", "hook.js"),
          "export function gitHook() {}\n",
        );
        yield* fs.writeFileString(
          path.join(repoDir, "dist", "bundle.js"),
          "export function distBundle() {}\n",
        );
        yield* fs.writeFileString(
          path.join(repoDir, "target", "build.rs"),
          "pub fn target_fn() {}\n",
        );
        yield* fs.writeFileString(
          path.join(repoDir, ".repos", "ref", "ref.ts"),
          "export function vendoredFn() {}\n",
        );
        yield* fs.writeFileString(
          path.join(repoDir, "src", "huge.ts"),
          `export function hugeFn() {}\n// ${"x".repeat(130 * 1024)}\n`,
        );

        yield* fs.symlink(path.join(outsideDir, "secret.ts"), path.join(repoDir, "src", "link.ts"));
        yield* fs.symlink(
          path.join(outsideDir, "linkedDir"),
          path.join(repoDir, "src", "linkedDir"),
        );

        const result = yield* Effect.gen(function* () {
          const svc = yield* RepoMapService.RepoMapService;
          return yield* svc.getRepoMap({ workspaceRoot: repoDir });
        }).pipe(Effect.provide(baseTestLayer));

        expect(result.fileCount).toBe(1);
        expect(result.map).toContain("src/real.ts");
        expect(result.map).toContain("realSymbol");
        expect(result.map).not.toContain("outsideLeak");
        expect(result.map).not.toContain("linkedDirLeak");
        expect(result.map).not.toContain("depSymbol");
        expect(result.map).not.toContain("gitHook");
        expect(result.map).not.toContain("distBundle");
        expect(result.map).not.toContain("target_fn");
        expect(result.map).not.toContain("vendoredFn");
        expect(result.map).not.toContain("hugeFn");
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect(
    "ranks files by inbound import frequency and strictly enforces maxChars truncation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const repoDir = yield* makeTempWorkspaceDir();

          yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });
          yield* fs.writeFileString(
            path.join(repoDir, "src", "core.ts"),
            "export function coreInit() {}\n",
          );
          yield* fs.writeFileString(
            path.join(repoDir, "src", "a_leaf.ts"),
            [
              'import { coreInit } from "./core.js";',
              "export function leafOne() {}",
              "export function leafTwo() {}",
              "export function leafThree() {}",
            ].join("\n"),
          );
          yield* fs.writeFileString(
            path.join(repoDir, "src", "b_mid.ts"),
            'import { coreInit } from "./core";\nexport function midHelper() {}\n',
          );
          yield* fs.writeFileString(
            path.join(repoDir, "src", "c_entry.ts"),
            [
              'import { coreInit } from "./core";',
              'import { midHelper } from "./b_mid";',
              "export function main() {}",
            ].join("\n"),
          );

          const { full, small, tiny } = yield* Effect.gen(function* () {
            const svc = yield* RepoMapService.RepoMapService;
            const full = yield* svc.getRepoMap({ workspaceRoot: repoDir });
            const small = yield* svc.getRepoMap({ workspaceRoot: repoDir, maxChars: 95 });
            const tiny = yield* svc.getRepoMap({ workspaceRoot: repoDir, maxChars: 24 });
            return { full, small, tiny };
          }).pipe(Effect.provide(baseTestLayer));

          const lines = full.map.split("\n");
          expect(lines[0]).toMatch(/^src\/core\.ts \(3\):/);
          expect(lines[1]).toMatch(/^src\/b_mid\.ts \(1\):/);
          expect(full.truncated).toBe(false);

          expect(small.truncated).toBe(true);
          expect(small.map.length).toBeLessThanOrEqual(95);
          expect(small.map).toContain("src/core.ts");

          expect(tiny.truncated).toBe(true);
          expect(tiny.map.length).toBeLessThanOrEqual(24);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect("indexes past 1,000 source files without a hard scan cap", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const repoDir = yield* makeTempWorkspaceDir();
        const srcDir = path.join(repoDir, "src");
        yield* fs.makeDirectory(srcDir, { recursive: true });

        const totalFiles = 1_050;
        for (let i = 0; i < totalFiles; i += 1) {
          yield* fs.writeFileString(
            path.join(srcDir, `m${String(i).padStart(4, "0")}.ts`),
            `export const v${i} = ${i};\n`,
          );
        }

        const result = yield* Effect.gen(function* () {
          const svc = yield* RepoMapService.RepoMapService;
          return yield* svc.getRepoMap({ workspaceRoot: repoDir });
        }).pipe(Effect.provide(baseTestLayer));

        expect(result.fileCount).toBe(totalFiles);
        expect(result.parsedFiles).toBe(totalFiles);
        expect(result.truncated).toBe(true);
      }).pipe(Effect.provide(NodeServices.layer)),
    ),
  );

  it.effect(
    "persists incremental symbol graph to SQLite, reuses content hash, cleans deletions, and hydrates on cold start",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const repoDir = yield* makeTempWorkspaceDir();
          yield* fs.makeDirectory(path.join(repoDir, "src"), { recursive: true });

          const alphaPath = path.join(repoDir, "src", "alpha.ts");
          const betaPath = path.join(repoDir, "src", "beta.ts");
          const tempPath = path.join(repoDir, "src", "temp.ts");

          yield* fs.writeFileString(alphaPath, "export function alphaInit() { return 1; }\n");
          yield* fs.writeFileString(
            betaPath,
            'import { alphaInit } from "./alpha";\nexport function runBeta() { return alphaInit(); }\n',
          );
          yield* fs.writeFileString(tempPath, "export const temporaryFlag = true;\n");

          const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
          const readCalls: Array<string> = [];
          const spyingFsLayer = Layer.succeed(
            FileSystem.FileSystem,
            FileSystem.FileSystem.of({
              ...fs,
              readFileString: (filePath, encoding) => {
                readCalls.push(filePath);
                return fs.readFileString(filePath, encoding);
              },
            }),
          );

          yield* Effect.gen(function* () {
            yield* runMigrations();
            const sql = yield* SqlClient.SqlClient;

            const serviceLayer1 = RepoMapService.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  spyingFsLayer,
                  Layer.succeed(SqlClient.SqlClient, sql),
                ),
              ),
            );

            const first = yield* Effect.gen(function* () {
              const svc = yield* RepoMapService.RepoMapService;
              return yield* svc.getRepoMap({ workspaceRoot: repoDir });
            }).pipe(Effect.provide(serviceLayer1));

            expect(first.fileCount).toBe(3);
            expect(first.parsedFiles).toBe(3);
            expect(readCalls.length).toBe(3);

            const fileRows1 = yield* sql<{ readonly rel_path: string }>`
              SELECT rel_path FROM repo_symbol_files WHERE repo_root = ${repoDir} ORDER BY rel_path
            `;
            expect(fileRows1.map((r) => r.rel_path)).toEqual([
              "src/alpha.ts",
              "src/beta.ts",
              "src/temp.ts",
            ]);

            const edgeRows1 = yield* sql<{
              readonly from_path: string;
              readonly from_symbol: string;
              readonly to_path: string;
              readonly to_symbol: string;
              readonly edge_kind: string;
            }>`
              SELECT from_path, from_symbol, to_path, to_symbol, edge_kind
              FROM repo_symbol_edges
              WHERE repo_root = ${repoDir}
              ORDER BY edge_kind, to_symbol
            `;
            expect(edgeRows1).toEqual([
              {
                from_path: "src/beta.ts",
                from_symbol: "runBeta",
                to_path: "src/alpha.ts",
                to_symbol: "alphaInit",
                edge_kind: "call",
              },
              {
                from_path: "src/beta.ts",
                from_symbol: "",
                to_path: "src/alpha.ts",
                to_symbol: "alphaInit",
                edge_kind: "import",
              },
            ]);

            // Touch mtime of alpha.ts without changing content -> SHA-256 content_hash skips re-parse!
            yield* fs.utimes(alphaPath, FUTURE_MTIME_MS, FUTURE_MTIME_MS);
            const afterTouch = yield* Effect.gen(function* () {
              const svc = yield* RepoMapService.RepoMapService;
              return yield* svc.getRepoMap({ workspaceRoot: repoDir });
            }).pipe(Effect.provide(serviceLayer1));

            expect(afterTouch.parsedFiles).toBe(0);
            expect(afterTouch.cachedFiles).toBe(3);

            // Cold start with a brand-new RepoMapService layer sharing the same Sqlite DB:
            // unchanged files should hydrate from SQLite without reading any files from disk.
            const readsBeforeColdStart = readCalls.length;
            const serviceLayer2 = RepoMapService.layer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  NodeServices.layer,
                  spyingFsLayer,
                  Layer.succeed(SqlClient.SqlClient, sql),
                ),
              ),
            );

            const coldResult = yield* Effect.gen(function* () {
              const svc = yield* RepoMapService.RepoMapService;
              return yield* svc.getRepoMap({ workspaceRoot: repoDir });
            }).pipe(Effect.provide(serviceLayer2));

            expect(readCalls.length).toBe(readsBeforeColdStart);
            expect(coldResult.cachedFiles).toBe(3);
            expect(coldResult.parsedFiles).toBe(0);

            // Delete temp.ts and edit alpha.ts -> verify SQLite cleanup & update.
            yield* fs.remove(tempPath);
            yield* fs.writeFileString(
              alphaPath,
              "export function alphaInit() { return 1; }\nexport function alphaExtra() { return 2; }\n",
            );
            yield* fs.utimes(alphaPath, LATER_MTIME_MS, LATER_MTIME_MS);

            const afterDelete = yield* Effect.gen(function* () {
              const svc = yield* RepoMapService.RepoMapService;
              return yield* svc.getRepoMap({ workspaceRoot: repoDir });
            }).pipe(Effect.provide(serviceLayer2));

            expect(afterDelete.fileCount).toBe(2);
            expect(afterDelete.parsedFiles).toBe(1);
            expect(afterDelete.cachedFiles).toBe(1);

            const fileRows2 = yield* sql<{ readonly rel_path: string }>`
              SELECT rel_path FROM repo_symbol_files WHERE repo_root = ${repoDir} ORDER BY rel_path
            `;
            expect(fileRows2.map((r) => r.rel_path)).toEqual(["src/alpha.ts", "src/beta.ts"]);

            const tempSymbols = yield* sql`
              SELECT id FROM repo_symbols WHERE repo_root = ${repoDir} AND rel_path = 'src/temp.ts'
            `;
            expect(tempSymbols).toEqual([]);

            // Invalidate clears SQLite rows for the workspace.
            yield* Effect.gen(function* () {
              const svc = yield* RepoMapService.RepoMapService;
              yield* svc.invalidate(repoDir);
            }).pipe(Effect.provide(serviceLayer2));

            const afterInvalidate = yield* sql`
              SELECT rel_path FROM repo_symbol_files WHERE repo_root = ${repoDir}
            `;
            expect(afterInvalidate).toEqual([]);
          }).pipe(Effect.provide(sqliteLayer));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );

  it.effect(
    "resolves tsconfig.json paths and baseUrl aliases, plus Rust/Python edges, subgraph, and impact radius",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const repoDir = yield* makeTempWorkspaceDir();

          yield* fs.makeDirectory(path.join(repoDir, "src", "core"), { recursive: true });
          yield* fs.makeDirectory(path.join(repoDir, "src", "features"), { recursive: true });
          yield* fs.makeDirectory(path.join(repoDir, "rust_pkg", "src"), { recursive: true });
          yield* fs.makeDirectory(path.join(repoDir, "py_pkg"), { recursive: true });

          yield* fs.writeFileString(
            path.join(repoDir, "tsconfig.base.json"),
            [
              "{",
              "  // Base tsconfig with JSONC comment",
              '  "compilerOptions": {',
              '    "baseUrl": ".",',
              '    "paths": {',
              '      "@core/*": ["src/core/*"],',
              "    },",
              "  },",
              "}",
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(repoDir, "tsconfig.json"),
            [
              "{",
              '  "extends": "./tsconfig.base.json",',
              '  "compilerOptions": {',
              '    "paths": {',
              '      "@core/*": ["src/core/*"],',
              '      "@shared": ["src/core/shared.ts"]',
              "    }",
              "  }",
              "}",
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(repoDir, "src", "core", "shared.ts"),
            [
              "export function computeScore(x: number): number {",
              "  return x * 2;",
              "}",
              "export function unusedHelper(): void {}",
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(repoDir, "src", "features", "scorer.ts"),
            [
              'import { computeScore } from "@shared";',
              "export function evaluateItem(v: number): number {",
              "  return computeScore(v);",
              "}",
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(repoDir, "src", "features", "unrelated.ts"),
            [
              'import { unusedHelper } from "@core/shared";',
              "export function runOther(): void {",
              "  unusedHelper();",
              "}",
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(repoDir, "src", "features", "scorer.test.ts"),
            [
              'import { evaluateItem } from "./scorer";',
              "export function testEvaluate() { return evaluateItem(3); }",
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(repoDir, "src", "core", "shared.spec.ts"),
            "// Naming-matched spec without direct import\nexport const specReady = true;\n",
          );

          yield* fs.writeFileString(
            path.join(repoDir, "rust_pkg", "src", "store.rs"),
            "pub struct Store {}\npub fn open_store() -> Store { Store {} }\n",
          );
          yield* fs.writeFileString(
            path.join(repoDir, "rust_pkg", "src", "lib.rs"),
            [
              "pub mod store;",
              "use self::store::{open_store, Store};",
              "pub fn boot() -> Store {",
              "    open_store()",
              "}",
            ].join("\n"),
          );

          yield* fs.writeFileString(
            path.join(repoDir, "py_pkg", "helpers.py"),
            '"""Docstring mentioning def fake_fn():"""\ndef clean_text(s: str) -> str:\n    return s.strip()\n',
          );
          yield* fs.writeFileString(
            path.join(repoDir, "py_pkg", "runner.py"),
            [
              "from .helpers import (",
              "    clean_text,",
              ")",
              "def execute(value: str) -> str:",
              "    return clean_text(value)",
            ].join("\n"),
          );

          const { subgraph, pySubgraph, impactAll, impactSymbol, cappedSubgraph } =
            yield* Effect.gen(function* () {
              const svc = yield* RepoMapService.RepoMapService;
              const subgraph = yield* svc.querySubgraph({
                workspaceRoot: repoDir,
                symbol: "computeScore",
                depth: 2,
                maxNodes: 20,
              });
              const pySubgraph = yield* svc.querySubgraph({
                workspaceRoot: repoDir,
                filePath: "py_pkg/runner.py",
                depth: 1,
                maxNodes: 10,
              });
              const impactAll = yield* svc.computeImpactRadius({
                workspaceRoot: repoDir,
                changedFiles: ["src/core/shared.ts"],
                maxDepth: 3,
              });
              const impactSymbol = yield* svc.computeImpactRadius({
                workspaceRoot: repoDir,
                changedFiles: ["src/core/shared.ts"],
                changedSymbols: ["computeScore"],
                maxDepth: 3,
              });
              const cappedSubgraph = yield* svc.querySubgraph({
                workspaceRoot: repoDir,
                filePath: "src/core/shared.ts",
                depth: 2,
                maxNodes: 2,
              });
              return { subgraph, pySubgraph, impactAll, impactSymbol, cappedSubgraph };
            }).pipe(Effect.provide(baseTestLayer));

          // Subgraph around computeScore includes shared.ts (0), scorer.ts & unrelated.ts (1), scorer.test.ts (2).
          const nodePaths = subgraph.nodes.map((n) => n.filePath);
          expect(nodePaths).toContain("src/core/shared.ts");
          expect(nodePaths).toContain("src/features/scorer.ts");
          expect(nodePaths).toContain("src/features/scorer.test.ts");
          expect(
            subgraph.edges.some(
              (e) =>
                e.fromPath === "src/features/scorer.ts" &&
                e.fromSymbol === "evaluateItem" &&
                e.toPath === "src/core/shared.ts" &&
                e.toSymbol === "computeScore" &&
                e.edgeKind === "call",
            ),
          ).toBe(true);

          // Python subgraph resolves multiline parenthesized import and ignores docstring fake_fn.
          expect(pySubgraph.nodes.map((n) => n.filePath)).toEqual([
            "py_pkg/runner.py",
            "py_pkg/helpers.py",
          ]);
          const pyHelperNode = pySubgraph.nodes.find((n) => n.filePath === "py_pkg/helpers.py");
          expect(pyHelperNode?.symbols.map((s) => s.name)).toEqual(["clean_text"]);

          // Impact radius with no symbol filter reaches both scorer.ts and unrelated.ts, plus scorer.test.ts.
          expect(impactAll.affectedFiles.map((a) => a.filePath)).toEqual([
            "src/features/scorer.ts",
            "src/features/unrelated.ts",
            "src/features/scorer.test.ts",
          ]);
          expect(impactAll.suggestedTestFiles).toEqual([
            {
              filePath: "src/core/shared.spec.ts",
              reason: "naming_match",
              distance: 1,
            },
            {
              filePath: "src/features/scorer.test.ts",
              reason: "transitive_dependent",
              distance: 2,
            },
          ]);

          // Impact radius filtered by changedSymbols: ["computeScore"] excludes unrelated.ts!
          expect(impactSymbol.affectedFiles.map((a) => a.filePath)).toEqual([
            "src/features/scorer.ts",
            "src/features/scorer.test.ts",
          ]);

          // Bounded maxNodes marks truncated = true when neighbors exceed limit.
          expect(cappedSubgraph.nodes.length).toBe(2);
          expect(cappedSubgraph.truncated).toBe(true);
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
