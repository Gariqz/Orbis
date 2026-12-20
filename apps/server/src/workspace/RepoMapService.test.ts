import * as NodeFSP from "node:fs/promises";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as RepoMapService from "./RepoMapService.ts";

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
          const futureTime = new Date("2030-01-01T00:00:00.000Z");
          yield* Effect.promise(() => NodeFSP.utimes(alphaPath, futureTime, futureTime));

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
});
