// @effect-diagnostics globalFetch:off nodeBuiltinImport:off -- real HTTP boundary test against NodeHttpServer.layerTest.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  ProjectId,
  type AuthEnvironmentScope,
} from "@t3tools/contracts";
import { it } from "@effect/vitest";
import { expect } from "vite-plus/test";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as NetAddress from "effect/net/NetAddress";
import { HttpRouter, HttpServer } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as WorkspaceUpload from "./WorkspaceUpload.ts";

const projectId = ProjectId.make("proj_upload_test");

function makeAuthLayer() {
  return Layer.mock(EnvironmentAuth.EnvironmentAuth)({
    authenticateHttpRequest: (request) => {
      const auth = request.headers.authorization;
      if (auth === "Bearer operate") {
        return Effect.succeed({
          sessionId: AuthSessionId.make("upload-test-session"),
          subject: "test-user",
          method: "bearer-access-token" as const,
          scopes: [
            AuthOrchestrationOperateScope,
            AuthOrchestrationReadScope,
          ] as ReadonlyArray<AuthEnvironmentScope>,
        });
      }
      if (auth === "Bearer read-only") {
        return Effect.succeed({
          sessionId: AuthSessionId.make("upload-test-readonly"),
          subject: "test-user",
          method: "bearer-access-token" as const,
          scopes: [AuthOrchestrationReadScope] as ReadonlyArray<AuthEnvironmentScope>,
        });
      }
      return Effect.fail(
        new EnvironmentAuth.ServerAuthInvalidCredentialError({
          diagnostic: "Invalid credential.",
        }),
      );
    },
  });
}

function makeProjectRow(workspaceRoot: string): ProjectStore.ProjectRow {
  return {
    projectId,
    title: "Upload Test Project",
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

function makeTestLayer(workspaceRoot: string) {
  const projectRow = makeProjectRow(workspaceRoot);
  const projectStoreLayer = Layer.mock(ProjectStore.ProjectStoreV2)({
    get: (id) => Effect.succeed(id === projectId ? Option.some(projectRow) : Option.none()),
    list: () => Effect.succeed([projectRow]),
    getShell: () => Effect.succeedNone,
    listShells: () => Effect.succeed([]),
    findActiveByWorkspaceRoot: () => Effect.succeedNone,
    apply: () => Effect.void,
  });

  return Layer.mergeAll(makeAuthLayer(), projectStoreLayer, NodeServices.layer, NodeCrypto.layer);
}

const withServer = Effect.fn("test.workspaceUpload.withServer")(function* (
  workspaceRoot: string,
  run: (baseUrl: string) => Promise<void>,
) {
  yield* Layer.build(
    HttpRouter.serve(WorkspaceUpload.layer, { disableLogger: true, disableListenLog: true }).pipe(
      Layer.provide(makeTestLayer(workspaceRoot)),
    ),
  );
  const server = yield* HttpServer.HttpServer;
  const address = server.address as NetAddress.InetAddress;
  const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
  yield* Effect.promise(() => run(`http://${host}:${address.port}`));
});

it.live("enforces 401 and 403 authentication and scope checks on POST /api/projects/upload", () =>
  Effect.gen(function* () {
    const tmpRoot = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "orbis-upload-auth-")),
    );
    try {
      yield* withServer(tmpRoot, async (baseUrl) => {
        const noAuth = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: {
            "x-orbis-project-id": projectId,
            "x-orbis-file-name": "hello.txt",
          },
          body: "hello",
        });
        expect(noAuth.status).toBe(401);

        const badAuth = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: {
            authorization: "Bearer invalid",
            "x-orbis-project-id": projectId,
            "x-orbis-file-name": "hello.txt",
          },
          body: "hello",
        });
        expect(badAuth.status).toBe(401);

        const readOnly = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: {
            authorization: "Bearer read-only",
            "x-orbis-project-id": projectId,
            "x-orbis-file-name": "hello.txt",
          },
          body: "hello",
        });
        expect(readOnly.status).toBe(403);
      });
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(tmpRoot, { recursive: true, force: true }));
    }
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("rejects traversal, absolute paths, control characters, .git/, and symlink escapes", () =>
  Effect.gen(function* () {
    const baseDir = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "orbis-upload-sec-")),
    );
    const projectRoot = NodePath.join(baseDir, "project");
    const outsideDir = NodePath.join(baseDir, "outside");
    yield* Effect.promise(async () => {
      await NodeFSP.mkdir(projectRoot, { recursive: true });
      await NodeFSP.mkdir(outsideDir, { recursive: true });
      await NodeFSP.symlink(outsideDir, NodePath.join(projectRoot, "escape-link"));
    });

    try {
      yield* withServer(projectRoot, async (baseUrl) => {
        const sendRaw = (headers: Record<string, string>, body = "payload") =>
          fetch(`${baseUrl}/api/projects/upload`, {
            method: "POST",
            headers: {
              authorization: "Bearer operate",
              "x-orbis-project-id": projectId,
              ...headers,
            },
            body,
          });

        expect(
          (await sendRaw({ "x-orbis-relative-dir": "../outside", "x-orbis-file-name": "a.txt" }))
            .status,
        ).toBe(400);
        expect(
          (await sendRaw({ "x-orbis-relative-dir": "/etc", "x-orbis-file-name": "a.txt" })).status,
        ).toBe(400);
        expect(
          (await sendRaw({ "x-orbis-relative-dir": "a/../../b", "x-orbis-file-name": "a.txt" }))
            .status,
        ).toBe(400);
        expect((await sendRaw({ "x-orbis-file-name": "../evil.txt" })).status).toBe(400);
        expect(
          (await sendRaw({ "x-orbis-relative-dir": ".git", "x-orbis-file-name": "config" })).status,
        ).toBe(400);
        expect(
          (
            await sendRaw({
              "x-orbis-relative-dir": "sub/.git/hooks",
              "x-orbis-file-name": "pre-commit",
            })
          ).status,
        ).toBe(400);
        expect((await sendRaw({ "x-orbis-file-name": ".git" })).status).toBe(400);
        expect(
          (await sendRaw({ "x-orbis-relative-dir": "escape-link", "x-orbis-file-name": "pwn.txt" }))
            .status,
        ).toBe(400);

        const badDirForm = new FormData();
        badDirForm.append("projectId", projectId);
        badDirForm.append("relativeDir", "bad\x01dir");
        badDirForm.append("file", new File(["payload"], "a.txt", { type: "text/plain" }));
        expect(
          (
            await fetch(`${baseUrl}/api/projects/upload`, {
              method: "POST",
              headers: { authorization: "Bearer operate" },
              body: badDirForm,
            })
          ).status,
        ).toBe(400);

        const badNameForm = new FormData();
        badNameForm.append("projectId", projectId);
        badNameForm.append(
          "file",
          new File(["payload"], "bad\x01name.txt", { type: "text/plain" }),
        );
        expect(
          (
            await fetch(`${baseUrl}/api/projects/upload`, {
              method: "POST",
              headers: { authorization: "Bearer operate" },
              body: badNameForm,
            })
          ).status,
        ).toBe(400);

        const oversized = new Uint8Array(WorkspaceUpload.MAX_WORKSPACE_UPLOAD_BYTES + 1);
        expect(
          (
            await fetch(`${baseUrl}/api/projects/upload`, {
              method: "POST",
              headers: {
                authorization: "Bearer operate",
                "x-orbis-project-id": projectId,
                "x-orbis-file-name": "huge.bin",
              },
              body: oversized,
            })
          ).status,
        ).toBe(413);

        const outsideFiles = await NodeFSP.readdir(outsideDir);
        expect(outsideFiles).toEqual([]);
      });
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(baseDir, { recursive: true, force: true }));
    }
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);

it.live("handles raw and multipart uploads, collision disambiguation, and overwrite", () =>
  Effect.gen(function* () {
    const projectRoot = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "orbis-upload-ok-")),
    );
    try {
      yield* withServer(projectRoot, async (baseUrl) => {
        const raw1 = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: {
            authorization: "Bearer operate",
            "content-type": "application/octet-stream",
            "x-orbis-project-id": projectId,
            "x-orbis-relative-dir": "assets/docs",
            "x-orbis-file-name": "notes.txt",
          },
          body: "first version",
        });
        expect(raw1.status, await raw1.clone().text()).toBe(200);
        expect(await raw1.json()).toEqual({
          ok: true,
          projectId,
          files: [{ relativePath: "assets/docs/notes.txt", sizeBytes: 13 }],
        });

        // Second upload with same name disambiguates to "notes (1).txt".
        const raw2 = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: {
            authorization: "Bearer operate",
            "content-type": "text/plain",
            "x-orbis-project-id": projectId,
            "x-orbis-relative-dir": "assets/docs",
            "x-orbis-file-name": "notes.txt",
          },
          body: "second version",
        });
        expect(raw2.status).toBe(200);
        expect(await raw2.json()).toEqual({
          ok: true,
          projectId,
          files: [{ relativePath: "assets/docs/notes (1).txt", sizeBytes: 14 }],
        });

        // Overwrite replaces original file.
        const raw3 = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: {
            authorization: "Bearer operate",
            "x-orbis-project-id": projectId,
            "x-orbis-relative-dir": "assets/docs",
            "x-orbis-file-name": "notes.txt",
            "x-orbis-overwrite": "true",
          },
          body: "overwritten",
        });
        expect(raw3.status).toBe(200);
        expect(await raw3.json()).toEqual({
          ok: true,
          projectId,
          files: [{ relativePath: "assets/docs/notes.txt", sizeBytes: 11 }],
        });

        expect(
          await NodeFSP.readFile(NodePath.join(projectRoot, "assets/docs/notes.txt"), "utf8"),
        ).toBe("overwritten");
        expect(
          await NodeFSP.readFile(NodePath.join(projectRoot, "assets/docs/notes (1).txt"), "utf8"),
        ).toBe("second version");

        // Multipart upload with multiple files and collision disambiguation.
        const form = new FormData();
        form.append("projectId", projectId);
        form.append("relativeDir", "uploads");
        form.append("file", new File(["hello-a"], "a.bin", { type: "application/octet-stream" }));
        form.append("file", new File(["hello-b"], "b.bin", { type: "application/octet-stream" }));
        const multiRes = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: { authorization: "Bearer operate" },
          body: form,
        });
        expect(multiRes.status, await multiRes.clone().text()).toBe(200);
        expect(await multiRes.json()).toEqual({
          ok: true,
          projectId,
          files: [
            { relativePath: "uploads/a.bin", sizeBytes: 7 },
            { relativePath: "uploads/b.bin", sizeBytes: 7 },
          ],
        });
        expect(await NodeFSP.readFile(NodePath.join(projectRoot, "uploads/a.bin"), "utf8")).toBe(
          "hello-a",
        );
        expect(await NodeFSP.readFile(NodePath.join(projectRoot, "uploads/b.bin"), "utf8")).toBe(
          "hello-b",
        );

        // Unknown project returns 404.
        const missingProj = await fetch(`${baseUrl}/api/projects/upload`, {
          method: "POST",
          headers: {
            authorization: "Bearer operate",
            "x-orbis-project-id": "proj_missing",
            "x-orbis-file-name": "a.txt",
          },
          body: "x",
        });
        expect(missingProj.status).toBe(404);
      });
    } finally {
      yield* Effect.promise(() => NodeFSP.rm(projectRoot, { recursive: true, force: true }));
    }
  }).pipe(Effect.scoped, Effect.provide(NodeHttpServer.layerTest)),
);
