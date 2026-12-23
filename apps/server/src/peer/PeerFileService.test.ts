// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { ProjectId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as PeerFileService from "./PeerFileService.ts";

const projectA = ProjectId.make("proj_alpha");
const projectB = ProjectId.make("proj_beta");

function makeRow(projectId: ProjectId, workspaceRoot: string): ProjectStore.ProjectRow {
  return {
    projectId,
    title: projectId,
    hasCustomTitle: false,
    workspaceRoot,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    autoPull: false,
    faviconPath: null,
    projectIcon: null,
    scripts: [],
    trackedFolders: [],
    pinnedAt: null,
    archivedAt: null,
    createdAt: "2026-12-23T00:00:00.000Z" as never,
    updatedAt: "2026-12-23T00:00:00.000Z" as never,
    deletedAt: null,
  };
}

function makeTestLayer(projects: ReadonlyArray<{ id: ProjectId; root: string }>) {
  const rows = projects.map((p) => makeRow(p.id, p.root));
  const mockStore = ProjectStore.ProjectStoreV2.of({
    apply: () => Effect.void,
    get: (id) => Effect.succeed(Option.fromUndefinedOr(rows.find((r) => r.projectId === id))),
    list: () => Effect.succeed(rows),
    findActiveByWorkspaceRoot: () => Effect.succeedNone,
    getShell: () => Effect.succeedNone,
    listShells: () => Effect.succeed([]),
  });

  return PeerFileService.makeLayerForTest({ projectStore: mockStore }).pipe(
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
}

it("isSensitivePeerFilePath flags secret files and allows normal project files", () => {
  expect(PeerFileService.isSensitivePeerFilePath(".env")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("apps/server/.env.local")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("keys/my_id_rsa_prod")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("id_ed25519.pub")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("certs/server.pem")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("certs/private.key")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("certs/store.p12")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("certs/store.pfx")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("credentials.json")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("secrets/token.txt")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("statev2.sqlite")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath("statev2.sqlite-wal")).toBe(true);
  expect(PeerFileService.isSensitivePeerFilePath(".git/config")).toBe(true);

  expect(PeerFileService.isSensitivePeerFilePath("src/index.ts")).toBe(false);
  expect(PeerFileService.isSensitivePeerFilePath("apps/server/src/secrets/SecretRequests.ts")).toBe(
    false,
  );
  expect(PeerFileService.isSensitivePeerFilePath("README.md")).toBe(false);
});

it.effect(
  "denies secret files, path traversal, and symlink escapes across list/read/transfer",
  () =>
    Effect.gen(function* () {
      const baseDir = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "orbis-peer-sec-")),
      );
      const rootA = NodePath.join(baseDir, "a");
      const rootB = NodePath.join(baseDir, "b");
      const outside = NodePath.join(baseDir, "outside");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(NodePath.join(rootA, ".git"), { recursive: true });
        await NodeFSP.mkdir(NodePath.join(rootA, "secrets"), { recursive: true });
        await NodeFSP.mkdir(rootB, { recursive: true });
        await NodeFSP.mkdir(outside, { recursive: true });
        await NodeFSP.writeFile(NodePath.join(rootA, ".env"), "SECRET=123");
        await NodeFSP.writeFile(NodePath.join(rootA, ".env.production"), "PROD=456");
        await NodeFSP.writeFile(NodePath.join(rootA, "secrets", "api.key"), "key");
        await NodeFSP.writeFile(NodePath.join(rootA, ".git", "config"), "[core]");
        await NodeFSP.writeFile(NodePath.join(rootA, "hello.txt"), "hello world");
        await NodeFSP.writeFile(NodePath.join(outside, "secret.txt"), "outside");
        await NodeFSP.symlink(
          NodePath.join(outside, "secret.txt"),
          NodePath.join(rootA, "escape.txt"),
        );
        await NodeFSP.symlink(
          NodePath.join(rootA, ".env"),
          NodePath.join(rootA, "innocent-name.txt"),
        );
      });

      try {
        yield* Effect.gen(function* () {
          const svc = yield* PeerFileService.PeerFileService;

          // Listing omits sensitive entries and escaping symlinks.
          const listed = yield* svc.list({ projectId: projectA });
          expect(listed.entries.map((e) => e.name)).toEqual(["hello.txt"]);

          // Reading sensitive files and symlinks to sensitive files fails.
          for (const rel of [
            ".env",
            ".env.production",
            "secrets/api.key",
            ".git/config",
            "innocent-name.txt",
            "escape.txt",
            "../outside/secret.txt",
            "/etc/passwd",
          ]) {
            const err = yield* svc
              .read({ projectId: projectA, relativePath: rel })
              .pipe(Effect.flip);
            expect(err._tag).toBe("PeerFileError");
          }

          // Transfer denies sensitive files, .git/, and traversal.
          for (const sourceRelativePath of [".env", ".git/config", "../outside/secret.txt"]) {
            const err = yield* svc
              .transfer({
                sourceProjectId: projectA,
                sourceRelativePath,
                targetProjectId: projectB,
              })
              .pipe(Effect.flip);
            expect(err._tag).toBe("PeerFileError");
          }

          const dirErr = yield* svc
            .transfer({
              sourceProjectId: projectA,
              sourceRelativePath: "hello.txt",
              targetProjectId: projectB,
              targetRelativeDir: ".git/hooks",
            })
            .pipe(Effect.flip);
          expect(dirErr._tag).toBe("PeerFileError");
        }).pipe(
          Effect.provide(
            makeTestLayer([
              { id: projectA, root: rootA },
              { id: projectB, root: rootB },
            ]),
          ),
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(baseDir, { recursive: true, force: true }));
      }
    }),
);

it.effect("enforces search skip directories and 200-result cap", () =>
  Effect.gen(function* () {
    const rootA = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "orbis-peer-search-")),
    );
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(NodePath.join(rootA, "src"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(rootA, "node_modules", "pkg"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(rootA, "dist"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(rootA, "target"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(rootA, ".repos", "r"), { recursive: true });
      await NodeFSP.mkdir(NodePath.join(rootA, ".git"), { recursive: true });
      await NodeFSP.writeFile(NodePath.join(rootA, "node_modules", "pkg", "match.ts"), "");
      await NodeFSP.writeFile(NodePath.join(rootA, "dist", "match.ts"), "");
      await NodeFSP.writeFile(NodePath.join(rootA, "target", "match.ts"), "");
      await NodeFSP.writeFile(NodePath.join(rootA, ".repos", "r", "match.ts"), "");
      await NodeFSP.writeFile(NodePath.join(rootA, ".git", "match.ts"), "");

      for (let i = 0; i < 215; i += 1) {
        await NodeFSP.writeFile(
          NodePath.join(rootA, "src", `match-${String(i).padStart(3, "0")}.ts`),
          "export const x = 1;",
        );
      }
    });

    try {
      yield* Effect.gen(function* () {
        const svc = yield* PeerFileService.PeerFileService;
        const result = yield* svc.search({ query: "match", limit: 200 });
        expect(result.entries).toHaveLength(200);
        expect(result.truncated).toBe(true);
        expect(
          result.entries.every(
            (e) =>
              !e.relativePath.includes("node_modules") &&
              !e.relativePath.includes("dist/") &&
              !e.relativePath.includes("target/") &&
              !e.relativePath.includes(".repos") &&
              !e.relativePath.includes(".git"),
          ),
        ).toBe(true);
      }).pipe(Effect.provide(makeTestLayer([{ id: projectA, root: rootA }])));
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(rootA, { recursive: true, force: true }));
    }
  }),
);

it.effect("truncates read excerpts to maxBytes and rejects binary files", () =>
  Effect.gen(function* () {
    const rootA = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "orbis-peer-read-")),
    );
    yield* Effect.promise(async () => {
      await NodeFSP.writeFile(NodePath.join(rootA, "large.txt"), "A".repeat(70_000), "utf8");
      await NodeFSP.writeFile(NodePath.join(rootA, "bin.dat"), Buffer.from([0x00, 0x01, 0x02]));
    });

    try {
      yield* Effect.gen(function* () {
        const svc = yield* PeerFileService.PeerFileService;
        const readDefault = yield* svc.read({ projectId: projectA, relativePath: "large.txt" });
        expect(readDefault.content).toHaveLength(32_768);
        expect(readDefault.sizeBytes).toBe(70_000);
        expect(readDefault.truncated).toBe(true);

        const readMax = yield* svc.read({
          projectId: projectA,
          relativePath: "large.txt",
          maxBytes: 65_536,
        });
        expect(readMax.content).toHaveLength(65_536);
        expect(readMax.truncated).toBe(true);

        const binErr = yield* svc
          .read({ projectId: projectA, relativePath: "bin.dat" })
          .pipe(Effect.flip);
        expect(binErr._tag).toBe("PeerFileError");
      }).pipe(Effect.provide(makeTestLayer([{ id: projectA, root: rootA }])));
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(rootA, { recursive: true, force: true }));
    }
  }),
);

it.effect("transfers files across projects with collision disambiguation and overwrite", () =>
  Effect.gen(function* () {
    const baseDir = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "orbis-peer-xfer-")),
    );
    const rootA = NodePath.join(baseDir, "a");
    const rootB = NodePath.join(baseDir, "b");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(NodePath.join(rootA, "docs"), { recursive: true });
      await NodeFSP.mkdir(rootB, { recursive: true });
      await NodeFSP.writeFile(NodePath.join(rootA, "docs", "spec.md"), "# Spec v1", "utf8");
    });

    try {
      yield* Effect.gen(function* () {
        const svc = yield* PeerFileService.PeerFileService;

        const first = yield* svc.transfer({
          sourceProjectId: projectA,
          sourceRelativePath: "docs/spec.md",
          targetProjectId: projectB,
          targetRelativeDir: "imported",
        });
        expect(first).toEqual({
          targetProjectId: projectB,
          targetRelativePath: "imported/spec.md",
          sizeBytes: 9,
        });

        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(rootA, "docs", "spec.md"), "# Spec v2!", "utf8"),
        );

        const second = yield* svc.transfer({
          sourceProjectId: projectA,
          sourceRelativePath: "docs/spec.md",
          targetProjectId: projectB,
          targetRelativeDir: "imported",
        });
        expect(second).toEqual({
          targetProjectId: projectB,
          targetRelativePath: "imported/spec (1).md",
          sizeBytes: 10,
        });

        const third = yield* svc.transfer({
          sourceProjectId: projectA,
          sourceRelativePath: "docs/spec.md",
          targetProjectId: projectB,
          targetRelativeDir: "imported",
          overwrite: true,
        });
        expect(third).toEqual({
          targetProjectId: projectB,
          targetRelativePath: "imported/spec.md",
          sizeBytes: 10,
        });

        const contentOriginal = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(rootB, "imported", "spec.md"), "utf8"),
        );
        const contentDisambiguated = yield* Effect.promise(() =>
          NodeFSP.readFile(NodePath.join(rootB, "imported", "spec (1).md"), "utf8"),
        );
        expect(contentOriginal).toBe("# Spec v2!");
        expect(contentDisambiguated).toBe("# Spec v2!");
      }).pipe(
        Effect.provide(
          makeTestLayer([
            { id: projectA, root: rootA },
            { id: projectB, root: rootB },
          ]),
        ),
      );
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(baseDir, { recursive: true, force: true }));
    }
  }),
);
