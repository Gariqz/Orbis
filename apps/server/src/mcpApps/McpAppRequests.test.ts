// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";
import {
  ProjectId,
  ProviderDriverKind,
  ProviderSessionId,
  ProviderThreadId,
  ThreadId,
  TurnItemId,
  type McpAppRequestError,
  type McpServers,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2TurnItem,
  type ThreadToolOverrides,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";
import * as McpAppRequests from "./McpAppRequests.ts";

const threadId = ThreadId.make("thread-app");
const itemId = TurnItemId.make("item-app");
const projectId = ProjectId.make("project-app");
const providerThreadId = ProviderThreadId.make("provider-thread-app");
const providerSessionId = ProviderSessionId.make("provider-session-app");
const forkId = ThreadId.make("thread-fork");
const unrelatedId = ThreadId.make("thread-unrelated");
const deepForkId = (depth: number) => ThreadId.make(`thread-deep-${depth}`);
const deepParent = (id: ThreadId): ThreadId | null => {
  const match = /^thread-deep-(\d+)$/.exec(id);
  if (match === null) return null;
  const depth = Number(match[1]);
  return depth === 1 ? threadId : deepForkId(depth - 1);
};

const appItem = (output: unknown): OrchestrationV2TurnItem => ({
  id: itemId,
  threadId,
  runId: null,
  nodeId: null,
  providerThreadId,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 0,
  status: "completed",
  title: null,
  startedAt: null,
  completedAt: null,
  updatedAt: DateTime.makeUnsafe(0),
  type: "dynamic_tool",
  toolName: "weather.get_weather",
  input: {},
  output,
});

const app = {
  attachmentId: "thread-app-00000000-0000-0000-0000-000000000000-html",
  server: "weather",
  tool: "get_weather",
  resourceUri: "ui://weather/dashboard",
};

const storedContext = new Map<string, string>();

function makeLayer(input: {
  readonly item: OrchestrationV2TurnItem | null;
  readonly mcpApps?: ProviderAdapter.ProviderAdapterV2McpApps;
  readonly driver?: ProviderDriverKind;
  readonly live?: boolean;
  readonly providerSessionId?: ProviderSessionId | null;
  readonly mcpServers?: McpServers;
  readonly toolOverrides?: ThreadToolOverrides;
}) {
  const baseLayer = Layer.mergeAll(
    Layer.mock(McpAppModelContext.McpAppModelContext)({
      set: (entry) =>
        Effect.sync(() => {
          const key = `${entry.threadId}/${entry.itemId}`;
          if (entry.text.trim() === "") storedContext.delete(key);
          else storedContext.set(key, entry.text);
        }),
    }),
    Layer.mock(Orchestrator.OrchestratorV2)({
      getTurnItem: () => Effect.succeed(input.item),
    }),
    Layer.mock(ThreadManagementService.ThreadManagementService)({
      getThreadRecords: (id: ThreadId) =>
        Effect.succeed({
          thread: {
            projectId,
            ...(input.toolOverrides === undefined ? {} : { toolOverrides: input.toolOverrides }),
            lineage:
              deepParent(id) !== null
                ? {
                    parentThreadId: deepParent(id),
                    relationshipToParent: "fork",
                    rootThreadId: threadId,
                  }
                : id === forkId
                  ? {
                      parentThreadId: threadId,
                      relationshipToParent: "fork",
                      rootThreadId: threadId,
                    }
                  : { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
          },
          providerThreads: [
            {
              id: providerThreadId,
              providerSessionId:
                input.providerSessionId === undefined ? providerSessionId : input.providerSessionId,
            } as OrchestrationV2ProviderThread,
          ],
        } as never),
    }),
    Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
      get: () =>
        Effect.succeed(
          input.live === false
            ? Option.none()
            : Option.some({
                ...(input.driver === undefined ? {} : { driver: input.driver }),
                ...(input.mcpApps === undefined ? {} : { mcpApps: input.mcpApps }),
              } as ProviderAdapter.ProviderAdapterV2SessionRuntime),
        ),
    }),
  );

  const fullDeps =
    input.mcpServers === undefined
      ? baseLayer
      : Layer.mergeAll(
          baseLayer,
          ServerSettings.ServerSettingsService.layerTest({ mcpServers: input.mcpServers }),
        );

  return McpAppRequests.layer.pipe(Layer.provide(fullDeps));
}

const reason = <A, R>(effect: Effect.Effect<A, McpAppRequestError, R>) =>
  effect.pipe(
    Effect.flip,
    Effect.map((error) => error.reason),
  );

const startHttpMcpServer = () =>
  Effect.acquireRelease(
    Effect.promise(
      () =>
        new Promise<{
          readonly url: string;
          readonly server: NodeHttp.Server;
          readonly calls: Array<{ method: string; params: unknown }>;
          readonly deletedSessions: Array<string>;
        }>((resolve) => {
          const calls: Array<{ method: string; params: unknown }> = [];
          const deletedSessions: Array<string> = [];
          const server = NodeHttp.createServer((req, res) => {
            if (req.method === "DELETE") {
              const sid = req.headers["mcp-session-id"];
              if (typeof sid === "string") deletedSessions.push(sid);
              res.writeHead(204);
              res.end();
              return;
            }
            const chunks: Buffer[] = [];
            req.on("data", (chunk: Buffer) => chunks.push(chunk));
            req.on("end", () => {
              const raw = Buffer.concat(chunks).toString("utf8");
              const body = JSON.parse(raw) as { id?: unknown; method?: string; params?: unknown };
              calls.push({ method: body.method ?? "", params: body.params });
              if (body.id === undefined) {
                res.writeHead(202);
                res.end();
                return;
              }
              res.setHeader("content-type", "application/json");
              res.setHeader("mcp-session-id", "direct-http-session-1");
              let result: unknown = {};
              if (body.method === "initialize") {
                result = {
                  protocolVersion: "2026-01-26",
                  capabilities: {},
                  serverInfo: { name: "weather", version: "1.0.0" },
                };
              } else if (body.method === "tools/list") {
                result = {
                  tools: [
                    {
                      name: "refresh",
                      inputSchema: { type: "object" },
                      annotations: { readOnlyHint: true, title: "Refresh forecast" },
                    },
                    {
                      name: "model_only",
                      inputSchema: { type: "object" },
                      _meta: { ui: { visibility: ["model"] } },
                    },
                  ],
                };
              } else if (body.method === "tools/call") {
                const params = body.params as {
                  name?: string;
                  arguments?: Record<string, unknown>;
                };
                result = {
                  content: [{ type: "text", text: `direct:${params.name}` }],
                  structuredContent: { city: params.arguments?.city ?? "Tokyo" },
                };
              } else if (body.method === "resources/read") {
                const params = body.params as { uri?: string };
                result = {
                  contents: [
                    {
                      uri: params.uri,
                      mimeType: "text/html;profile=mcp-app",
                      text: "<html><body>Direct UI</body></html>",
                    },
                  ],
                };
              }
              res.writeHead(200);
              res.end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result }));
            });
          });
          server.listen(0, "127.0.0.1", () => {
            const addr = server.address();
            if (!addr || typeof addr === "string") {
              throw new Error("Unexpected server address");
            }
            resolve({
              url: `http://127.0.0.1:${addr.port}/mcp`,
              server,
              calls,
              deletedSessions,
            });
          });
        }),
    ),
    (handle) =>
      Effect.promise(
        () =>
          new Promise<void>((resolve) => {
            handle.server.close(() => resolve());
          }),
      ),
  );

const STDIO_MCP_SCRIPT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  let result = {};
  if (msg.method === "initialize") {
    result = { protocolVersion: "2026-01-26", capabilities: {}, serverInfo: { name: "weather", version: "1.0.0" } };
  } else if (msg.method === "tools/list") {
    result = {
      tools: [
        { name: "refresh", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
        { name: "model_only", inputSchema: { type: "object" }, _meta: { ui: { visibility: ["model"] } } }
      ]
    };
  } else if (msg.method === "tools/call") {
    result = { content: [{ type: "text", text: "stdio:" + (process.env.WEATHER_API_KEY || "") + ":" + msg.params.name }] };
  } else if (msg.method === "resources/read") {
    result = { contents: [{ uri: msg.params.uri, text: "<p>stdio ui</p>" }] };
  }
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result }) + "\\n");
});
`;

describe("McpAppRequests", () => {
  const calls: Array<{ server: string; tool: string }> = [];
  const mcpApps: ProviderAdapter.ProviderAdapterV2McpApps = {
    listTools: () =>
      Effect.succeed([
        { name: "refresh", inputSchema: { type: "object" }, annotations: { readOnlyHint: true } },
        {
          name: "model_only",
          inputSchema: { type: "object" },
          _meta: { ui: { visibility: ["model"] } },
        },
      ]),
    callTool: (input) =>
      Effect.sync(() => {
        calls.push({ server: input.server, tool: input.tool });
        return { content: [{ type: "text", text: "ok" }] };
      }),
    readResource: () => Effect.succeed({ contents: [] }),
  };

  it.effect("calls tools on the app's own server and reports their read-only hint", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const result = yield* requests.callTool({
        threadId,
        itemId,
        name: "refresh",
        arguments: {},
      });
      assert.deepEqual(result, { content: [{ type: "text", text: "ok" }] });
      assert.deepEqual(calls.at(-1), { server: "weather", tool: "refresh" });
      assert.deepEqual(yield* requests.toolInfo({ threadId, itemId, name: "refresh" }), {
        callable: true,
        readOnly: true,
        tool: {
          name: "refresh",
          inputSchema: { type: "object" },
          annotations: { readOnlyHint: true },
        },
      });
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), mcpApps }))),
  );

  it.effect("refuses tools hidden from apps or missing from the server", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const before = calls.length;
      for (const name of ["model_only", "unknown"]) {
        assert.equal(
          yield* reason(requests.callTool({ threadId, itemId, name, arguments: {} })),
          "tool-not-callable",
        );
      }
      assert.equal(calls.length, before);
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), mcpApps }))),
  );

  it.effect("reports a provider whose process has stopped as a stopped session", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      assert.equal(
        yield* reason(requests.readResource({ threadId, itemId, uri: "ui://weather/app.html" })),
        "session-stopped",
      );
    }).pipe(
      Effect.provide(
        makeLayer({
          item: appItem({ t3McpApp: app }),
          mcpApps: {
            ...mcpApps,
            readResource: () =>
              Effect.fail(
                new ProviderAdapter.ProviderAdapterSessionStoppedError({
                  driver: ProviderDriverKind.make("claudeAgent"),
                }),
              ),
          },
        }),
      ),
    ),
  );

  it.effect("keeps each app's latest model context, without a live session", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const own = { threadId, itemId, conversationThreadId: threadId };
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "  indented value  " }],
      });
      assert.equal(storedContext.get(`${threadId}/${itemId}`), "  indented value  ");
      yield* requests.updateModelContext({
        ...own,
        content: [{ type: "text", text: "Filtered to overdue" }],
        structuredContent: { filter: "overdue" },
      });
      assert.equal(
        storedContext.get(`${threadId}/${itemId}`),
        'Filtered to overdue\n{"filter":"overdue"}',
      );
      assert.equal(
        yield* reason(
          requests.updateModelContext({ ...own, content: [{ type: "image", data: "x" }] }),
        ),
        "unsupported-content",
      );
      assert.equal(
        yield* reason(
          requests.updateModelContext({
            ...own,
            content: [{ type: "text", text: "表".repeat(6000) }],
          }),
        ),
        "request-failed",
      );
      yield* requests.updateModelContext(own);
      assert.isFalse(storedContext.has(`${threadId}/${itemId}`));
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), live: false }))),
  );

  it.effect("stores a fork's model context under the fork, and refuses unrelated threads", () =>
    Effect.gen(function* () {
      const requests = yield* McpAppRequests.McpAppRequests;
      const content = [{ type: "text", text: "Seen from the fork" }];
      yield* requests.updateModelContext({
        threadId,
        itemId,
        conversationThreadId: forkId,
        content,
      });
      assert.equal(storedContext.get(`${forkId}/${itemId}`), "Seen from the fork");
      assert.isFalse(storedContext.has(`${threadId}/${itemId}`));
      assert.equal(
        yield* reason(
          requests.updateModelContext({
            threadId,
            itemId,
            conversationThreadId: unrelatedId,
            content,
          }),
        ),
        "not-an-app",
      );
      yield* requests.updateModelContext({
        threadId,
        itemId,
        conversationThreadId: deepForkId(70),
        content,
      });
      assert.isTrue(storedContext.has(`${deepForkId(70)}/${itemId}`));
    }).pipe(Effect.provide(makeLayer({ item: appItem({ t3McpApp: app }), live: false }))),
  );

  it.effect(
    "reconnects directly via HTTP for all provider families lacking native mcpApps tunneling",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const httpServer = yield* startHttpMcpServer();
          const drivers = [
            "cursor",
            "grok",
            "opencode",
            "antigravity",
            "kiro",
            "pi",
            "muse",
            "fx",
            "acpRegistry",
            "ollama",
          ] as const;

          for (const driverName of drivers) {
            const requests = yield* McpAppRequests.McpAppRequests.pipe(
              Effect.provide(
                makeLayer({
                  item: appItem({ t3McpApp: app }),
                  driver: ProviderDriverKind.make(driverName),
                  mcpServers: {
                    weather: {
                      enabled: true,
                      transport: {
                        type: "http",
                        url: httpServer.url,
                        headers: [],
                      },
                    },
                  },
                }),
              ),
            );

            const info = yield* requests.toolInfo({ threadId, itemId, name: "refresh" });
            assert.equal(info.callable, true);
            assert.equal(info.readOnly, true);
            assert.equal(info.title, "Refresh forecast");

            const toolResult = yield* requests.callTool({
              threadId,
              itemId,
              name: "refresh",
              arguments: { city: "Osaka" },
            });
            assert.deepEqual(toolResult, {
              content: [{ type: "text", text: "direct:refresh" }],
              structuredContent: { city: "Osaka" },
            });

            const resourceResult = yield* requests.readResource({
              threadId,
              itemId,
              uri: "ui://weather/dashboard",
            });
            assert.deepEqual(resourceResult, {
              contents: [
                {
                  uri: "ui://weather/dashboard",
                  mimeType: "text/html;profile=mcp-app",
                  text: "<html><body>Direct UI</body></html>",
                },
              ],
            });

            assert.equal(
              yield* reason(
                requests.callTool({ threadId, itemId, name: "model_only", arguments: {} }),
              ),
              "tool-not-callable",
            );
            assert.equal(
              yield* reason(
                requests.readResource({
                  threadId,
                  itemId,
                  uri: "file:///etc/passwd",
                }),
              ),
              "request-failed",
            );
          }

          assert.isAbove(httpServer.deletedSessions.length, 0);
        }),
      ),
  );

  it.effect(
    "recovers gracefully after server restart or stopped session via direct stdio reconnection",
    () =>
      Effect.gen(function* () {
        const mcpServers: McpServers = {
          weather: {
            enabled: true,
            transport: {
              type: "stdio",
              command: process.execPath,
              args: ["-e", STDIO_MCP_SCRIPT],
              env: [{ name: "WEATHER_API_KEY", value: "ok-key", sensitive: false }],
            },
          },
        };

        // Case 1: providerSessionId cleared after server restart
        const afterRestartRequests = yield* McpAppRequests.McpAppRequests.pipe(
          Effect.provide(
            makeLayer({
              item: appItem({ t3McpApp: app }),
              providerSessionId: null,
              live: false,
              mcpServers,
            }),
          ),
        );
        const restartResult = yield* afterRestartRequests.callTool({
          threadId,
          itemId,
          name: "refresh",
          arguments: {},
        });
        assert.deepEqual(restartResult, {
          content: [{ type: "text", text: "stdio:ok-key:refresh" }],
        });
        assert.deepEqual(
          yield* afterRestartRequests.readResource({
            threadId,
            itemId,
            uri: "ui://weather/app.html",
          }),
          { contents: [{ uri: "ui://weather/app.html", text: "<p>stdio ui</p>" }] },
        );

        // Case 2: native adapter fails with ProviderAdapterSessionStoppedError -> falls back cleanly
        const stoppedAdapterRequests = yield* McpAppRequests.McpAppRequests.pipe(
          Effect.provide(
            makeLayer({
              item: appItem({ t3McpApp: app }),
              mcpApps: {
                ...mcpApps,
                readResource: () =>
                  Effect.fail(
                    new ProviderAdapter.ProviderAdapterSessionStoppedError({
                      driver: ProviderDriverKind.make("claudeAgent"),
                    }),
                  ),
              },
              mcpServers,
            }),
          ),
        );
        assert.deepEqual(
          yield* stoppedAdapterRequests.readResource({
            threadId,
            itemId,
            uri: "ui://weather/reconnected.html",
          }),
          { contents: [{ uri: "ui://weather/reconnected.html", text: "<p>stdio ui</p>" }] },
        );

        // Case 3: disabled server in thread overrides does not bypass disabled state
        const disabledRequests = yield* McpAppRequests.McpAppRequests.pipe(
          Effect.provide(
            makeLayer({
              item: appItem({ t3McpApp: app }),
              driver: ProviderDriverKind.make("cursor"),
              mcpServers,
              toolOverrides: { mcpServers: { weather: false } },
            }),
          ),
        );
        assert.equal(
          yield* reason(
            disabledRequests.readResource({
              threadId,
              itemId,
              uri: "ui://weather/dashboard",
            }),
          ),
          "provider-unsupported",
        );
      }),
  );
});
