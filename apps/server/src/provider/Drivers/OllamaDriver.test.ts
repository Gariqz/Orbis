// @effect-diagnostics nodeBuiltinImport:off -- Tests start an ephemeral local node:http server and verify OS symlink containment.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { expect, it } from "@effect/vitest";
import {
  DEFAULT_RUNTIME_MODE,
  MessageId,
  NodeId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as BackgroundPolicy from "../../background/BackgroundPolicy.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import * as ModelManifest from "../ModelManifest.ts";
import * as PortScanner from "../../preview/PortScanner.ts";
import * as ProviderHostLive from "../ProviderHostLive.ts";
import { BUILT_IN_DRIVERS } from "../builtInDrivers.ts";
import {
  DEFAULT_OLLAMA_BASE_URL,
  OLLAMA_DRIVER_KIND,
  OllamaDriver,
  checkOllamaProviderStatus,
  resolveContainedPath,
} from "./OllamaDriver.ts";

const decodeOllamaConfig = Schema.decodeUnknownSync(OllamaDriver.configSchema);

const layerDeps = ServerConfig.layerTest(NodeOS.tmpdir(), {
  prefix: "t3-ollama-driver-test-",
}).pipe(
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  Layer.provideMerge(IdAllocator.layer),
  Layer.provideMerge(PortScanner.layerTest),
  Layer.provideMerge(Layer.mock(ServerSecretStore.ServerSecretStore)({})),
  Layer.provideMerge(
    Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
      getEnvironmentId: Effect.succeed("00000000-0000-4000-8000-000000000001" as never),
    }),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ModelManifest.layerTest),
  Layer.provideMerge(
    Layer.mock(BackgroundPolicy.BackgroundPolicy)({
      shouldRunScopeWork: () => Effect.succeed(false),
    }),
  ),
);

const layerTest = ProviderHostLive.layer.pipe(Layer.provideMerge(layerDeps));

interface MockServerHandle {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

async function startMockServer(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => Promise<void> | void,
): Promise<MockServerHandle> {
  const server = NodeHttp.createServer((req, res) => {
    void Promise.resolve(handler(req, res)).catch((error) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(error instanceof Error ? error.message : String(error));
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

async function allocateClosedPortUrl(): Promise<string> {
  const server = NodeHttp.createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  const url = `http://127.0.0.1:${address.port}`;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return url;
}

function readRequestBody(req: NodeHttp.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      body += chunk;
    });
    req.on("end", () => resolve(body));
    req.on("error", reject);
  });
}

function makeTurnInput(input: {
  readonly cwd: string;
  readonly model: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly runOrdinal: number;
  readonly providerThread: Parameters<
    ProviderAdapter.ProviderAdapterV2SessionRuntime["startTurn"]
  >[0]["providerThread"];
  readonly text: string;
}): ProviderAdapter.ProviderAdapterV2TurnInput {
  const messageId = MessageId.make(`msg-${input.runId}`);
  const rootNodeId = NodeId.make(`node-${input.runId}`);
  return {
    appThread: {
      id: input.threadId,
      projectId: "proj-test" as never,
      title: "Ollama Test Thread",
      modelSelection: {
        instanceId: ProviderInstanceId.make("ollama-local"),
        model: input.model,
      },
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: "default",
      branch: null,
      worktreePath: null,
      archivedAt: null,
      deletedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z" as never,
      updatedAt: "2026-01-01T00:00:00.000Z" as never,
    } as unknown as ProviderAdapter.ProviderAdapterV2TurnInput["appThread"],
    threadId: input.threadId,
    runId: input.runId,
    runOrdinal: input.runOrdinal,
    providerTurnOrdinal: input.runOrdinal,
    attemptId: RunAttemptId.make(`attempt-${input.runId}`),
    rootNodeId,
    providerThread: input.providerThread,
    message: {
      messageId,
      text: input.text,
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      scheduledTaskId: undefined,
      senderThreadId: undefined,
    },
    modelSelection: {
      instanceId: ProviderInstanceId.make("ollama-local"),
      model: input.model,
    },
    runtimePolicy: {
      runtimeMode: DEFAULT_RUNTIME_MODE,
      interactionMode: "default",
      cwd: input.cwd,
    },
  };
}

const withMockServer = <A, E, R>(
  handler: (req: NodeHttp.IncomingMessage, res: NodeHttp.ServerResponse) => Promise<void> | void,
  use: (server: MockServerHandle) => Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    Effect.promise(() => startMockServer(handler)),
    use,
    (server) => Effect.promise(() => server.close()),
  );

const withTempWorkspace = <A, E, R>(use: (workspaceDir: string) => Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-ollama-ws-"))),
    use,
    (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
  );

it.layer(layerTest)("OllamaDriver", (it) => {
  it.effect("registers OllamaDriver in BUILT_IN_DRIVERS with expected metadata and defaults", () =>
    Effect.sync(() => {
      expect(BUILT_IN_DRIVERS.some((driver) => driver.driverKind === OLLAMA_DRIVER_KIND)).toBe(
        true,
      );
      expect(OllamaDriver.metadata).toEqual({
        displayName: "Ollama (Local)",
        supportsMultipleInstances: true,
        hasDefaultInstance: false,
      });
      expect(OllamaDriver.defaultConfig()).toEqual({ baseUrl: DEFAULT_OLLAMA_BASE_URL });
      expect(decodeOllamaConfig({})).toEqual({ baseUrl: DEFAULT_OLLAMA_BASE_URL });
    }),
  );

  it.effect("discovers models via /api/tags and falls back to /v1/models", () =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* withMockServer(
          (req, res) => {
            if (req.url === "/api/tags") {
              res.setHeader("Content-Type", "application/json");
              res.end(
                JSON.stringify({
                  models: [{ name: "qwen2.5-coder:7b" }, { name: "llama3.2:latest" }],
                }),
              );
              return;
            }
            if (req.url === "/api/version") {
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ version: "0.6.5" }));
              return;
            }
            res.statusCode = 404;
            res.end();
          },
          (server) =>
            Effect.gen(function* () {
              const instance = yield* OllamaDriver.create({
                instanceId: ProviderInstanceId.make("ollama-tags"),
                displayName: "Ollama Tags",
                environment: [],
                enabled: true,
                config: { baseUrl: server.baseUrl, defaultModel: "qwen2.5-coder:7b" },
              });
              const snapshot = yield* instance.snapshot.refresh;
              expect(snapshot.status).toBe("ready");
              expect(snapshot.availability).toBe("available");
              expect(snapshot.installed).toBe(true);
              expect(snapshot.version).toBe("0.6.5");
              expect(snapshot.models.map((m) => m.slug)).toEqual([
                "qwen2.5-coder:7b",
                "llama3.2:latest",
              ]);
              expect(snapshot.models[0]?.isDefault).toBe(true);
            }),
        );

        yield* withMockServer(
          (req, res) => {
            if (req.url === "/api/tags") {
              res.statusCode = 404;
              res.end();
              return;
            }
            if (req.url === "/v1/models") {
              res.setHeader("Content-Type", "application/json");
              res.end(
                JSON.stringify({
                  data: [{ id: "mlx-community/Qwen2.5-Coder-7B" }],
                }),
              );
              return;
            }
            res.statusCode = 404;
            res.end();
          },
          (server) =>
            Effect.gen(function* () {
              const snapshot = yield* checkOllamaProviderStatus({ baseUrl: server.baseUrl }, true);
              expect(snapshot.status).toBe("ready");
              expect(snapshot.availability).toBe("available");
              expect(snapshot.models.map((m) => m.slug)).toEqual([
                "mlx-community/Qwen2.5-Coder-7B",
              ]);
            }),
        );
      }),
    ),
  );

  it.effect("returns unavailable snapshot without throwing when offline", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const closedUrl = yield* Effect.promise(() => allocateClosedPortUrl());
        const instance = yield* OllamaDriver.create({
          instanceId: ProviderInstanceId.make("ollama-offline"),
          displayName: "Ollama Offline",
          environment: [],
          enabled: true,
          config: { baseUrl: closedUrl },
        });
        const snapshot = yield* instance.snapshot.refresh;
        expect(snapshot.status).toBe("error");
        expect(snapshot.availability).toBe("unavailable");
        expect(snapshot.installed).toBe(false);
        expect(snapshot.unavailableReason).toContain("127.0.0.1:11434");
        expect(snapshot.message).toContain("Start Ollama on");
      }),
    ),
  );

  it.effect("rejects path traversal and escaping symlinks in resolveContainedPath", () =>
    withTempWorkspace((workspace) =>
      withTempWorkspace((outsideDir) =>
        Effect.sync(() => {
          const outsideFile = NodePath.join(outsideDir, "secret.txt");
          NodeFS.writeFileSync(outsideFile, "secret", "utf8");
          NodeFS.symlinkSync(outsideDir, NodePath.join(workspace, "escape-dir"));
          NodeFS.symlinkSync(outsideFile, NodePath.join(workspace, "escape-file.txt"));
          NodeFS.symlinkSync(
            NodePath.join(outsideDir, "missing.txt"),
            NodePath.join(workspace, "broken-escape.txt"),
          );

          expect(resolveContainedPath(workspace, "../secret.txt").ok).toBe(false);
          expect(resolveContainedPath(workspace, "/etc/passwd").ok).toBe(false);
          expect(resolveContainedPath(workspace, "escape-file.txt").ok).toBe(false);
          expect(
            resolveContainedPath(workspace, "escape-dir/new.txt", { allowMissing: true }).ok,
          ).toBe(false);
          expect(
            resolveContainedPath(workspace, "broken-escape.txt", { allowMissing: true }).ok,
          ).toBe(false);

          const valid = resolveContainedPath(workspace, "nested/ok.txt", { allowMissing: true });
          expect(valid.ok).toBe(true);
        }),
      ),
    ),
  );

  it.effect("streams SSE reasoning and text deltas and executes multi-round tool calls", () =>
    Effect.scoped(
      withTempWorkspace((workspace) =>
        withTempWorkspace((outsideDir) =>
          Effect.gen(function* () {
            const outsideSecretPath = NodePath.join(outsideDir, "outside.txt");
            NodeFS.writeFileSync(outsideSecretPath, "TOP_SECRET", "utf8");
            NodeFS.symlinkSync(outsideSecretPath, NodePath.join(workspace, "escape-link.txt"));

            const capturedRequests: Array<{
              readonly messages: ReadonlyArray<{
                readonly role: string;
                readonly content: string | null;
              }>;
            }> = [];
            let round = 0;

            yield* withMockServer(
              async (req, res) => {
                if (req.url === "/v1/chat/completions" && req.method === "POST") {
                  const bodyText = await readRequestBody(req);
                  capturedRequests.push(JSON.parse(bodyText));
                  round += 1;

                  res.setHeader("Content-Type", "text/event-stream");
                  res.setHeader("Cache-Control", "no-cache");

                  const sendChunk = (payload: unknown) => {
                    res.write(`data: ${JSON.stringify(payload)}\n\n`);
                  };

                  if (round === 1) {
                    // Round 1: attempt traversal (rejected) and valid write_file
                    sendChunk({
                      model: "qwen2.5-coder:7b",
                      choices: [
                        {
                          delta: {
                            reasoning_content: "Planning edits...",
                            tool_calls: [
                              {
                                index: 0,
                                id: "call_escape",
                                type: "function",
                                function: {
                                  name: "read_file",
                                  arguments: '{"path":"escape-link.txt"}',
                                },
                              },
                              {
                                index: 1,
                                id: "call_write",
                                type: "function",
                                function: {
                                  name: "write_file",
                                  arguments:
                                    '{"path":"notes/hello.txt","content":"hello from ollama"}',
                                },
                              },
                            ],
                          },
                        },
                      ],
                    });
                    res.write("data: [DONE]\n\n");
                    res.end();
                    return;
                  }

                  if (round === 2) {
                    // Round 2: read_file on the file we just wrote
                    sendChunk({
                      model: "qwen2.5-coder:7b",
                      choices: [
                        {
                          delta: {
                            tool_calls: [
                              {
                                index: 0,
                                id: "call_read",
                                type: "function",
                                function: {
                                  name: "read_file",
                                  arguments: '{"path":"notes/hello.txt"}',
                                },
                              },
                            ],
                          },
                        },
                      ],
                    });
                    res.write("data: [DONE]\n\n");
                    res.end();
                    return;
                  }

                  // Round 3: stream final text response
                  sendChunk({
                    model: "qwen2.5-coder:7b",
                    choices: [{ delta: { content: "Verified: " } }],
                  });
                  sendChunk({
                    model: "qwen2.5-coder:7b",
                    choices: [{ delta: { content: "hello from ollama" } }],
                    usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
                  });
                  res.write("data: [DONE]\n\n");
                  res.end();
                  return;
                }
                res.statusCode = 404;
                res.end();
              },
              (server) =>
                Effect.gen(function* () {
                  const instance = yield* OllamaDriver.create({
                    instanceId: ProviderInstanceId.make("ollama-local"),
                    displayName: "Ollama Local",
                    environment: [],
                    enabled: true,
                    config: { baseUrl: server.baseUrl, defaultModel: "qwen2.5-coder:7b" },
                  });

                  const threadId = ThreadId.make("thread-ollama-loop");
                  const runId = RunId.make("run-1");
                  const session = yield* instance.orchestrationAdapter.openSession({
                    threadId,
                    providerSessionId: ProviderSessionId.make("session-ollama-1"),
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("ollama-local"),
                      model: "qwen2.5-coder:7b",
                    },
                    runtimePolicy: {
                      runtimeMode: DEFAULT_RUNTIME_MODE,
                      interactionMode: "default",
                      cwd: workspace,
                    },
                  });

                  const providerThread = yield* session.ensureThread({
                    threadId,
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("ollama-local"),
                      model: "qwen2.5-coder:7b",
                    },
                    runtimePolicy: {
                      runtimeMode: DEFAULT_RUNTIME_MODE,
                      interactionMode: "default",
                      cwd: workspace,
                    },
                  });

                  const collectedEvents: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
                  const terminalDeferred = yield* Deferred.make<void>();
                  const subscription = yield* session.subscribeEvents!;
                  const consumerFiber = yield* subscription.events.pipe(
                    Stream.runForEach((event) =>
                      Effect.sync(() => {
                        collectedEvents.push(event);
                      }).pipe(
                        Effect.andThen(
                          event.type === "turn.terminal"
                            ? Deferred.succeed(terminalDeferred, undefined).pipe(Effect.asVoid)
                            : Effect.void,
                        ),
                      ),
                    ),
                    Effect.forkScoped,
                  );

                  yield* session.startTurn(
                    makeTurnInput({
                      cwd: workspace,
                      model: "qwen2.5-coder:7b",
                      threadId,
                      runId,
                      runOrdinal: 1,
                      providerThread,
                      text: "Write hello.txt and read it back",
                    }),
                  );

                  yield* Deferred.await(terminalDeferred);
                  yield* subscription.close;
                  yield* Fiber.await(consumerFiber);

                  expect(round).toBe(3);
                  expect(
                    NodeFS.readFileSync(NodePath.join(workspace, "notes/hello.txt"), "utf8"),
                  ).toBe("hello from ollama");

                  // Round 2 request should contain tool output rejecting escape-link.txt and confirming notes/hello.txt
                  const round2Tools = capturedRequests[1]?.messages.filter(
                    (m) => m.role === "tool",
                  );
                  expect(round2Tools?.[0]?.content).toContain("escapes the workspace root");
                  expect(round2Tools?.[0]?.content).not.toContain("TOP_SECRET");
                  expect(round2Tools?.[1]?.content).toContain('"ok":true');

                  // Round 3 request should contain read_file content in its latest tool message
                  const round3Tools = capturedRequests[2]?.messages.filter(
                    (m) => m.role === "tool",
                  );
                  expect(round3Tools?.at(-1)?.content).toContain("hello from ollama");

                  const terminal = collectedEvents.find((e) => e.type === "turn.terminal");
                  expect(terminal?.type).toBe("turn.terminal");
                  if (terminal?.type === "turn.terminal") {
                    expect(terminal.status).toBe("completed");
                  }

                  const completedMessages = collectedEvents.filter(
                    (e) => e.type === "message.updated" && !e.message.streaming,
                  );
                  expect(
                    completedMessages.some(
                      (e) =>
                        e.type === "message.updated" &&
                        e.message.text === "Verified: hello from ollama",
                    ),
                  ).toBe(true);

                  const fileChangeItems = collectedEvents.filter(
                    (e) =>
                      e.type === "turn_item.updated" &&
                      e.turnItem.type === "file_change" &&
                      e.turnItem.status === "completed",
                  );
                  expect(fileChangeItems.length).toBe(1);

                  const reasoningItems = collectedEvents.filter(
                    (e) =>
                      e.type === "turn_item.updated" &&
                      e.turnItem.type === "reasoning" &&
                      e.turnItem.status === "completed",
                  );
                  expect(reasoningItems.length).toBe(1);

                  const snapshot = yield* session.readThreadSnapshot({ providerThread });
                  expect(snapshot.messages.length).toBeGreaterThanOrEqual(2);
                }),
            );
          }),
        ),
      ),
    ),
  );

  it.effect(
    "runs sandboxed commands with scrubbed env and supports turn interruption & text generation",
    () =>
      Effect.scoped(
        withTempWorkspace((workspace) =>
          Effect.gen(function* () {
            const execPath = yield* HostProcess.ExecutablePath;
            let resolveTurnStarted!: () => void;
            const turnStartedPromise = new Promise<void>((resolve) => {
              resolveTurnStarted = resolve;
            });
            let resolveInterruptRelease!: () => void;
            const interruptReleasePromise = new Promise<void>((resolve) => {
              resolveInterruptRelease = resolve;
            });
            let callIndex = 0;

            yield* withMockServer(
              async (req, res) => {
                if (req.url === "/v1/chat/completions" && req.method === "POST") {
                  const body = JSON.parse(await readRequestBody(req)) as {
                    readonly stream?: boolean;
                  };
                  if (!body.stream) {
                    res.setHeader("Content-Type", "application/json");
                    res.end(
                      JSON.stringify({
                        choices: [
                          { message: { content: JSON.stringify({ title: "Sandbox Check" }) } },
                        ],
                      }),
                    );
                    return;
                  }
                  callIndex += 1;
                  res.setHeader("Content-Type", "text/event-stream");
                  if (callIndex === 1) {
                    res.write(
                      `data: ${JSON.stringify({
                        choices: [
                          {
                            delta: {
                              tool_calls: [
                                {
                                  index: 0,
                                  id: "call_cmd",
                                  type: "function",
                                  function: {
                                    name: "run_command",
                                    arguments: JSON.stringify({
                                      command: execPath,
                                      args: [
                                        "-e",
                                        "console.log(JSON.stringify({ok:true,secret:process.env.T3CODE_SECRET||null}))",
                                      ],
                                    }),
                                  },
                                },
                              ],
                            },
                          },
                        ],
                      })}\n\n`,
                    );
                    res.write("data: [DONE]\n\n");
                    res.end();
                    return;
                  }
                  if (callIndex === 2) {
                    res.write(
                      `data: ${JSON.stringify({ choices: [{ delta: { content: "Env clean" } }] })}\n\n`,
                    );
                    res.write("data: [DONE]\n\n");
                    res.end();
                    return;
                  }
                  // Call 3: flush SSE headers and stay open until client aborts via interruptTurn
                  res.writeHead(200, { "Content-Type": "text/event-stream" });
                  res.write(": keepalive\n\n");
                  res.on("close", () => {
                    resolveInterruptRelease();
                  });
                  resolveTurnStarted();
                  return;
                }
                res.statusCode = 404;
                res.end();
              },
              (server) =>
                Effect.gen(function* () {
                  const instance = yield* OllamaDriver.create({
                    instanceId: ProviderInstanceId.make("ollama-cmd"),
                    displayName: "Ollama Cmd",
                    environment: [],
                    enabled: true,
                    config: { baseUrl: server.baseUrl, defaultModel: "llama3.2" },
                  }).pipe(
                    Effect.provideService(HostProcess.Environment, {
                      PATH: (yield* HostProcess.Environment).PATH,
                      T3CODE_SECRET: "must-be-scrubbed",
                    }),
                  );

                  // Verify text generation for thread titles
                  const titleResult = yield* instance.textGeneration.generateThreadTitle({
                    cwd: workspace,
                    message: "Check sandbox env",
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("ollama-cmd"),
                      model: "llama3.2",
                    },
                  });
                  expect(titleResult.title).toBe("Sandbox Check");

                  const threadId = ThreadId.make("thread-ollama-cmd");
                  const session = yield* instance.orchestrationAdapter.openSession({
                    threadId,
                    providerSessionId: ProviderSessionId.make("session-ollama-cmd"),
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("ollama-cmd"),
                      model: "llama3.2",
                    },
                    runtimePolicy: {
                      runtimeMode: DEFAULT_RUNTIME_MODE,
                      interactionMode: "default",
                      cwd: workspace,
                    },
                  });
                  const providerThread = yield* session.ensureThread({
                    threadId,
                    modelSelection: {
                      instanceId: ProviderInstanceId.make("ollama-cmd"),
                      model: "llama3.2",
                    },
                    runtimePolicy: {
                      runtimeMode: DEFAULT_RUNTIME_MODE,
                      interactionMode: "default",
                      cwd: workspace,
                    },
                  });

                  const events: Array<ProviderAdapter.ProviderAdapterV2Event> = [];
                  const firstTerminal = yield* Deferred.make<void>();
                  const secondTerminal = yield* Deferred.make<void>();
                  const sub = yield* session.subscribeEvents!;
                  const consumer = yield* sub.events.pipe(
                    Stream.runForEach((ev) =>
                      Effect.sync(() => {
                        events.push(ev);
                      }).pipe(
                        Effect.andThen(
                          ev.type === "turn.terminal"
                            ? ev.runOrdinal === 1
                              ? Deferred.succeed(firstTerminal, undefined).pipe(Effect.asVoid)
                              : Deferred.succeed(secondTerminal, undefined).pipe(Effect.asVoid)
                            : Effect.void,
                        ),
                      ),
                    ),
                    Effect.forkScoped,
                  );

                  yield* session.startTurn(
                    makeTurnInput({
                      cwd: workspace,
                      model: "llama3.2",
                      threadId,
                      runId: RunId.make("run-cmd-1"),
                      runOrdinal: 1,
                      providerThread,
                      text: "Run node",
                    }),
                  );
                  yield* Deferred.await(firstTerminal);

                  const cmdItem = events.find(
                    (e) =>
                      e.type === "turn_item.updated" &&
                      e.turnItem.type === "command_execution" &&
                      e.turnItem.status === "completed",
                  );
                  expect(cmdItem?.type).toBe("turn_item.updated");
                  if (
                    cmdItem?.type === "turn_item.updated" &&
                    cmdItem.turnItem.type === "command_execution"
                  ) {
                    expect(cmdItem.turnItem.output).toContain('"secret":null');
                  }

                  // Test interruptTurn
                  const run2Id = RunId.make("run-cmd-2");
                  yield* session.startTurn(
                    makeTurnInput({
                      cwd: workspace,
                      model: "llama3.2",
                      threadId,
                      runId: run2Id,
                      runOrdinal: 2,
                      providerThread,
                      text: "Long turn",
                    }),
                  );
                  yield* Effect.promise(() => turnStartedPromise);
                  const startedTurnEvent = events.find(
                    (e) =>
                      e.type === "provider_turn.updated" &&
                      e.providerTurn.ordinal === 2 &&
                      e.providerTurn.status === "running",
                  );
                  expect(startedTurnEvent?.type).toBe("provider_turn.updated");
                  if (startedTurnEvent?.type === "provider_turn.updated") {
                    yield* session.interruptTurn({
                      providerThread,
                      providerTurnId: startedTurnEvent.providerTurn.id,
                    });
                  }

                  yield* Effect.promise(() => interruptReleasePromise);
                  yield* Deferred.await(secondTerminal);
                  yield* sub.close;
                  yield* Fiber.await(consumer);

                  const interruptedTerminal = events.find(
                    (e) => e.type === "turn.terminal" && e.runOrdinal === 2,
                  );
                  expect(interruptedTerminal?.type).toBe("turn.terminal");
                  if (interruptedTerminal?.type === "turn.terminal") {
                    expect(interruptedTerminal.status).toBe("interrupted");
                  }
                }),
            );
          }),
        ),
      ),
  );
});
