// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import {
  getHostHardwareProfile,
  isAllowedOllamaBaseUrl,
  pullOllamaModel,
} from "./OllamaModelPull.ts";

interface MockOllamaServer {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

async function startMockOllamaServer(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse, body: string) => void,
): Promise<MockOllamaServer> {
  const server = NodeHttp.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      handler(req, res, Buffer.concat(chunks).toString("utf8"));
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected numeric port from ephemeral HTTP server.");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

describe("OllamaModelPull", () => {
  it("validates allowed Ollama base URLs", () => {
    expect(isAllowedOllamaBaseUrl("http://127.0.0.1:11434")).toBe(true);
    expect(isAllowedOllamaBaseUrl("http://localhost:11434")).toBe(true);
    expect(isAllowedOllamaBaseUrl("http://[::1]:11434")).toBe(true);
    expect(isAllowedOllamaBaseUrl("https://[::1]:11434")).toBe(true);
    expect(isAllowedOllamaBaseUrl("https://ollama.example.com")).toBe(true);

    expect(isAllowedOllamaBaseUrl("http://ollama.example.com")).toBe(false);
    expect(isAllowedOllamaBaseUrl("http://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedOllamaBaseUrl("https://169.254.169.254/latest/meta-data")).toBe(false);
    expect(isAllowedOllamaBaseUrl("https://metadata.google.internal/")).toBe(false);
    expect(isAllowedOllamaBaseUrl("https://metadata.azure.com/")).toBe(false);
    expect(isAllowedOllamaBaseUrl("https://100.100.100.200/")).toBe(false);
    expect(isAllowedOllamaBaseUrl("file:///tmp/ollama")).toBe(false);
    expect(isAllowedOllamaBaseUrl("ftp://127.0.0.1:21")).toBe(false);
    expect(isAllowedOllamaBaseUrl("not-a-url")).toBe(false);
  });

  it("reads host hardware profile", () => {
    const profile = getHostHardwareProfile();
    expect(profile.totalRamGiB).toBeGreaterThan(0);
    expect(profile.platform.length).toBeGreaterThan(0);
    expect(profile.arch.length).toBeGreaterThan(0);
    expect(profile.cpuCores).toBeGreaterThan(0);
  });

  it.effect.each(["", "llama3; rm -rf /", "model with spaces", "bad$tag"])(
    "rejects invalid model tag: %s",
    (model) =>
      Effect.gen(function* () {
        const result = yield* pullOllamaModel({ model });
        expect(result.ok).toBe(false);
        expect(result.status).toBe("error");
        expect(result.error).toBeTruthy();
      }),
  );

  it.effect("pulls model from loopback mock server on success and handles non-2xx failure", () =>
    Effect.gen(function* () {
      let seenRequest: { path?: string | undefined; body?: string } = {};

      const mock = yield* Effect.acquireRelease(
        Effect.promise(() =>
          startMockOllamaServer((req, res, body) => {
            seenRequest = { path: req.url, body };
            const parsed = JSON.parse(body) as { name?: string };
            if (parsed.name === "missing-model:latest") {
              res.writeHead(404, { "content-type": "application/json" });
              res.end(JSON.stringify({ error: "pull model manifest: file does not exist" }));
              return;
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                status: "success",
                digest: "sha256:abc123",
                total: 4096,
              }),
            );
          }),
        ),
        (handle) => Effect.promise(() => handle.close()),
      );

      const okResult = yield* pullOllamaModel({
        baseUrl: mock.baseUrl,
        model: "qwen2.5-coder:7b",
      });
      expect(seenRequest.path).toBe("/api/pull");
      expect(JSON.parse(seenRequest.body ?? "{}")).toEqual({
        name: "qwen2.5-coder:7b",
        stream: false,
      });
      expect(okResult).toEqual({
        ok: true,
        model: "qwen2.5-coder:7b",
        status: "success",
        digest: "sha256:abc123",
        totalBytes: 4096,
      });

      const failResult = yield* pullOllamaModel({
        baseUrl: mock.baseUrl,
        model: "missing-model:latest",
      });
      expect(failResult).toEqual({
        ok: false,
        model: "missing-model:latest",
        status: "error",
        error: "pull model manifest: file does not exist",
      });
    }).pipe(Effect.scoped),
  );
});
