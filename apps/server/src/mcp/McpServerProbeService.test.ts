// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import { describe, expect, it } from "@effect/vitest";
import { McpServerName } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { probeMcpServer } from "./McpServerProbeService.ts";

interface MockHttpServer {
  readonly url: string;
  readonly close: () => Promise<void>;
}

async function startMockHttpServer(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse, body: string) => void,
): Promise<MockHttpServer> {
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
    url: `http://127.0.0.1:${address.port}/mcp`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

describe("McpServerProbeService", () => {
  it.effect.each([
    "http://169.254.169.254/latest/meta-data/",
    "https://metadata.google.internal/computeMetadata/v1/",
    "https://metadata.azure.com/metadata/instance",
    "http://100.100.100.200/latest/meta-data/",
    "file:///etc/passwd",
    "not-a-valid-url",
  ])("rejects blocked or invalid HTTP URL: %s", (url) =>
    Effect.gen(function* () {
      const result = yield* probeMcpServer({
        name: McpServerName.make("test-http"),
        transport: { type: "http", url, headers: [] },
      });

      expect(result.ok).toBe(false);
      expect(result.tools).toEqual([]);
      expect(result.error).toBeTruthy();
    }),
  );

  it.effect(
    "performs HTTP JSON-RPC handshake and lists tools while preserving mcp-session-id",
    () =>
      Effect.gen(function* () {
        const seenSessionIds: Array<string | string[] | undefined> = [];
        const seenMethods: Array<string> = [];
        const seenCustomHeaders: Array<string | string[] | undefined> = [];

        const mock = yield* Effect.acquireRelease(
          Effect.promise(() =>
            startMockHttpServer((req, res, rawBody) => {
              const payload = JSON.parse(rawBody) as { id?: string; method: string };
              seenMethods.push(payload.method);
              seenSessionIds.push(req.headers["mcp-session-id"]);
              seenCustomHeaders.push(req.headers["x-probe-token"]);

              if (payload.method === "initialize") {
                res.writeHead(200, {
                  "content-type": "application/json",
                  "mcp-session-id": "session-42",
                });
                res.end(
                  JSON.stringify({
                    jsonrpc: "2.0",
                    id: payload.id,
                    result: {
                      protocolVersion: "2024-11-05",
                      capabilities: {},
                      serverInfo: { name: "mock-http-mcp", version: "2.1.0" },
                    },
                  }),
                );
                return;
              }

              if (payload.method === "notifications/initialized") {
                res.writeHead(202);
                res.end();
                return;
              }

              if (payload.method === "tools/list") {
                res.writeHead(200, { "content-type": "text/event-stream" });
                res.end(
                  `event: message\ndata: ${JSON.stringify({
                    jsonrpc: "2.0",
                    id: payload.id,
                    result: {
                      tools: [
                        { name: "search_docs", description: "Search docs" },
                        { name: "ping" },
                      ],
                    },
                  })}\n\n`,
                );
                return;
              }

              res.writeHead(404);
              res.end();
            }),
          ),
          (handle) => Effect.promise(() => handle.close()),
        );

        const result = yield* probeMcpServer({
          name: McpServerName.make("mock-http"),
          transport: {
            type: "http",
            url: mock.url,
            headers: [{ name: "x-probe-token", value: "secret-hdr", sensitive: false }],
          },
          timeoutMs: 3000,
        });

        expect(result.ok).toBe(true);
        expect(result.latencyMs).toBeGreaterThanOrEqual(0);
        expect(result.serverInfo).toEqual({ name: "mock-http-mcp", version: "2.1.0" });
        expect(result.tools).toEqual([
          { name: "search_docs", description: "Search docs" },
          { name: "ping" },
        ]);
        expect(seenMethods).toEqual(["initialize", "notifications/initialized", "tools/list"]);
        expect(seenSessionIds).toEqual([undefined, "session-42", "session-42"]);
        expect(seenCustomHeaders).toEqual(["secret-hdr", "secret-hdr", "secret-hdr"]);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "performs stdio JSON-RPC handshake with a mock node script and scrubs host secrets",
    () => {
      const pathEnv = process.env.PATH;
      return Effect.gen(function* () {
        const script = [
          "const rl = require('node:readline').createInterface({ input: process.stdin });",
          "rl.on('line', (line) => {",
          "  if (!line.trim()) return;",
          "  const msg = JSON.parse(line);",
          "  if (msg.method === 'initialize') {",
          "    process.stdout.write(JSON.stringify({",
          "      jsonrpc: '2.0',",
          "      id: msg.id,",
          "      result: {",
          "        protocolVersion: '2024-11-05',",
          "        serverInfo: {",
          "          name: process.env.SECRET_API_KEY ? 'leaked' : (process.env.CUSTOM_MCP_NAME || 'stdio-mcp'),",
          "          version: '1.2.3'",
          "        }",
          "      }",
          "    }) + '\\n');",
          "  } else if (msg.method === 'tools/list') {",
          "    process.stdout.write(JSON.stringify({",
          "      jsonrpc: '2.0',",
          "      id: msg.id,",
          "      result: { tools: [{ name: 'read_item', description: 'Reads an item' }] }",
          "    }) + '\\n');",
          "  }",
          "});",
        ].join(" ");

        const result = yield* probeMcpServer(
          {
            name: McpServerName.make("mock-stdio"),
            transport: {
              type: "stdio",
              command: process.execPath,
              args: ["-e", script],
              env: [{ name: "CUSTOM_MCP_NAME", value: "clean-stdio-mcp", sensitive: false }],
            },
            timeoutMs: 4000,
          },
          {
            hostEnv: {
              PATH: pathEnv,
              SECRET_API_KEY: "should-be-scrubbed",
            },
          },
        );

        expect(result.ok).toBe(true);
        expect(result.serverInfo).toEqual({ name: "clean-stdio-mcp", version: "1.2.3" });
        expect(result.tools).toEqual([{ name: "read_item", description: "Reads an item" }]);
      });
    },
  );

  it.effect("returns ok: false cleanly when stdio command fails to spawn", () =>
    Effect.gen(function* () {
      const result = yield* probeMcpServer({
        transport: {
          type: "stdio",
          command: "/nonexistent/orbis-missing-binary-xyz",
          args: [],
          env: [],
        },
      });

      expect(result.ok).toBe(false);
      expect(result.tools).toEqual([]);
      expect(result.error).toBeTruthy();
    }),
  );
});
