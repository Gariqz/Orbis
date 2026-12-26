// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off
import * as NodeChildProcess from "node:child_process";
import {
  McpAppRequestError,
  mcpServerVariableRecord,
  ProviderDriverKind,
  ProviderSessionId,
  type McpAppCallToolInput,
  type McpAppCallToolResult,
  type McpAppReadResourceInput,
  type McpAppReadResourceResult,
  type McpAppToolInfo,
  type McpAppToolInfoInput,
  type McpAppUpdateModelContextInput,
  type OrchestrationV2AppThread,
  type OrchestrationV2ProviderThread,
  type ResolvedMcpServer,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  MCP_APP_EXTENSION_ID,
  MCP_APP_MIME_TYPE,
  MCP_APP_PROTOCOL_VERSION,
  MCP_APP_RESOURCE_SCHEME,
  mcpAppToolCallableByApp,
  type McpAppReference,
} from "@t3tools/shared/mcpApp";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";
import { mcpAppFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { expandEnvironmentReferences } from "../mcp/mcpEnvironmentReferences.ts";
import { resolveAgentTools } from "../mcp/resolveAgentTools.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpAppModelContext from "./McpAppModelContext.ts";

/** Reports stopped sessions without starting them; app views must not spend provider turns. */
export class McpAppRequests extends Context.Service<
  McpAppRequests,
  {
    readonly callTool: (
      input: McpAppCallToolInput,
    ) => Effect.Effect<McpAppCallToolResult, McpAppRequestError>;
    readonly toolInfo: (
      input: McpAppToolInfoInput,
    ) => Effect.Effect<McpAppToolInfo, McpAppRequestError>;
    readonly readResource: (
      input: McpAppReadResourceInput,
    ) => Effect.Effect<McpAppReadResourceResult, McpAppRequestError>;
    readonly updateModelContext: (
      input: McpAppUpdateModelContextInput,
    ) => Effect.Effect<void, McpAppRequestError>;
  }
>()("t3/mcpApps/McpAppRequests") {}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const isMcpAppRequestError = Schema.is(McpAppRequestError);
const utf8 = new TextEncoder();

const DIRECT_MCP_TIMEOUT_MS = 15_000;
const FALLBACK_DRIVER = ProviderDriverKind.make("mcpDirect");

interface JsonRpcEnvelope {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly error?: unknown;
  readonly result?: unknown;
}

const asEnvelope = (value: unknown): JsonRpcEnvelope | null =>
  Predicate.isObject(value) ? (value as JsonRpcEnvelope) : null;

const readOnlyHint = (tool: ProviderAdapter.ProviderAdapterV2McpTool) =>
  Predicate.isObject(tool.annotations) && tool.annotations.readOnlyHint === true;

const toolTitle = (tool: ProviderAdapter.ProviderAdapterV2McpTool) =>
  Predicate.isObject(tool.annotations) && typeof tool.annotations.title === "string"
    ? tool.annotations.title
    : undefined;

const initializeParams = {
  protocolVersion: MCP_APP_PROTOCOL_VERSION,
  capabilities: {
    extensions: {
      [MCP_APP_EXTENSION_ID]: { mimeTypes: [MCP_APP_MIME_TYPE] },
    },
  },
  clientInfo: { name: "orbis", version: "1.0.0" },
} as const;

const parseListedTools = (
  result: unknown,
): ReadonlyArray<ProviderAdapter.ProviderAdapterV2McpTool> => {
  if (!Predicate.isObject(result) || !Array.isArray(result.tools)) return [];
  const tools: ProviderAdapter.ProviderAdapterV2McpTool[] = [];
  for (const entry of result.tools) {
    if (!Predicate.isObject(entry) || typeof entry.name !== "string") continue;
    tools.push({
      name: entry.name,
      inputSchema: entry.inputSchema ?? { type: "object" },
      ...(entry._meta === undefined ? {} : { _meta: entry._meta }),
      ...(entry.annotations === undefined ? {} : { annotations: entry.annotations }),
    });
  }
  return tools;
};

const parseCallToolResult = (
  result: unknown,
): ProviderAdapter.ProviderAdapterV2McpCallToolResult => {
  if (!Predicate.isObject(result)) return { content: [] };
  return {
    content: Array.isArray(result.content) ? result.content : [],
    ...(result.structuredContent === undefined
      ? {}
      : { structuredContent: result.structuredContent }),
    ...(result.isError === true ? { isError: true } : {}),
    ...(result._meta === undefined ? {} : { _meta: result._meta }),
  };
};

const parseReadResourceResult = (
  result: unknown,
): { readonly contents: ReadonlyArray<unknown> } => {
  if (!Predicate.isObject(result) || !Array.isArray(result.contents)) return { contents: [] };
  return { contents: result.contents };
};

interface DirectJsonRpcSession {
  readonly request: (
    method: string,
    params?: unknown,
  ) => Effect.Effect<unknown, ProviderAdapter.ProviderAdapterV2Error>;
}

const protocolError = (detail: string, cause?: unknown) =>
  new ProviderAdapter.ProviderAdapterProtocolError({
    driver: FALLBACK_DRIVER,
    detail,
    ...(cause === undefined ? {} : { cause }),
  });

const openDirectHttpSession = Effect.fn("McpAppRequests.openDirectHttpSession")(function* (
  server: ResolvedMcpServer,
  transport: Extract<ResolvedMcpServer["transport"], { readonly type: "http" }>,
) {
  const customHeaders = mcpServerVariableRecord(transport.headers);
  let sessionId: string | null = null;
  let protocolVersion: string | null = null;
  let nextId = 0;

  const baseHeaders = () => ({
    ...customHeaders,
    accept: "application/json, text/event-stream",
    ...(sessionId === null ? {} : { "mcp-session-id": sessionId }),
    ...(protocolVersion === null ? {} : { "mcp-protocol-version": protocolVersion }),
  });

  const send = Effect.fn("McpAppRequests.httpSend")(function* (
    message: unknown,
  ): Effect.fn.Return<ReadonlyArray<unknown>, ProviderAdapter.ProviderAdapterV2Error> {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(transport.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...baseHeaders(),
          },
          body: encodeJson(message),
          signal: AbortSignal.any([signal, AbortSignal.timeout(DIRECT_MCP_TIMEOUT_MS)]),
        }),
      catch: (cause) => protocolError(`Direct MCP HTTP request to ${server.name} failed.`, cause),
    });
    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    if (!response.ok) {
      yield* discardResponseBody(response);
      return yield* protocolError(
        `Direct MCP server ${server.name} responded with HTTP ${response.status}.`,
      );
    }
    const payloads: Array<unknown> = [];
    yield* Stream.runForEach(
      responsePayloads(response, (cause) =>
        protocolError(`Failed to parse MCP HTTP response from ${server.name}.`, cause),
      ),
      (payload) => {
        const envelope = asEnvelope(payload);
        if (
          Predicate.isObject(envelope?.result) &&
          typeof envelope.result.protocolVersion === "string"
        ) {
          protocolVersion = envelope.result.protocolVersion;
        }
        if (envelope?.id !== undefined && typeof envelope.method === "string") {
          const reply =
            envelope.method === "ping"
              ? { jsonrpc: "2.0", id: envelope.id, result: {} }
              : {
                  jsonrpc: "2.0",
                  id: envelope.id,
                  error: { code: -32601, message: "Method not found" },
                };
          return send(reply).pipe(Effect.asVoid);
        }
        payloads.push(payload);
        return Effect.void;
      },
    );
    return payloads;
  });

  const request = Effect.fn("McpAppRequests.httpRequest")(function* (
    method: string,
    params?: unknown,
  ): Effect.fn.Return<unknown, ProviderAdapter.ProviderAdapterV2Error> {
    const id = `orbis-app-${nextId++}`;
    const responses = yield* send({
      jsonrpc: "2.0",
      id,
      method,
      ...(params === undefined ? {} : { params }),
    });
    const envelope = asEnvelope(responses.find((entry) => asEnvelope(entry)?.id === id));
    if (envelope === null || envelope.error !== undefined) {
      return yield* protocolError(
        `Direct MCP ${method} on ${server.name} failed${
          envelope?.error === undefined ? "." : `: ${encodeJson(envelope.error)}`
        }`,
      );
    }
    return envelope.result;
  });

  yield* Effect.addFinalizer(() =>
    sessionId === null
      ? Effect.void
      : Effect.tryPromise({
          try: () =>
            fetch(transport.url, {
              method: "DELETE",
              headers: baseHeaders(),
              signal: AbortSignal.timeout(3_000),
            }),
          catch: (cause) =>
            protocolError(`Failed to terminate MCP session on ${server.name}.`, cause),
        }).pipe(Effect.flatMap(discardResponseBody), Effect.ignore),
  );

  yield* request("initialize", initializeParams);
  yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });

  return { request } satisfies DirectJsonRpcSession;
});

const openDirectStdioSession = Effect.fn("McpAppRequests.openDirectStdioSession")(function* (
  server: ResolvedMcpServer,
  transport: Extract<ResolvedMcpServer["transport"], { readonly type: "stdio" }>,
  baseEnv: NodeJS.ProcessEnv,
) {
  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        NodeChildProcess.spawn(transport.command, [...transport.args], {
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...baseEnv,
            ...mcpServerVariableRecord(transport.env),
          },
        }),
      catch: (cause) =>
        protocolError(`Failed to spawn MCP server ${server.name} (${transport.command}).`, cause),
    }),
    (proc) =>
      Effect.sync(() => {
        try {
          proc.stdin?.end();
        } catch {}
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill("SIGTERM");
        }
      }),
  );

  if (child.stdin === null || child.stdout === null) {
    return yield* protocolError(`MCP server ${server.name} opened without stdio pipes.`);
  }
  const stdin = child.stdin;
  const stdout = child.stdout;

  let nextId = 0;
  let buffer = "";
  let closedError: ProviderAdapter.ProviderAdapterV2Error | null = null;
  const pending = new Map<
    string,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: ProviderAdapter.ProviderAdapterV2Error) => void;
    }
  >();

  const failAll = (error: ProviderAdapter.ProviderAdapterV2Error) => {
    if (closedError === null) closedError = error;
    for (const entry of pending.values()) {
      entry.reject(error);
    }
    pending.clear();
  };

  const writeMessage = (message: unknown) => {
    stdin.write(`${encodeJson(message)}\n`);
  };

  const onData = (chunk: Buffer | string) => {
    buffer += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    while (true) {
      const newlineIndex = buffer.indexOf("\n");
      if (newlineIndex === -1) break;
      const line = buffer.slice(0, newlineIndex).trim();
      buffer = buffer.slice(newlineIndex + 1);
      if (line.length === 0) continue;
      const decoded = decodeJson(line);
      if (Option.isNone(decoded)) continue;
      const envelope = asEnvelope(decoded.value);
      if (envelope === null) continue;
      if (envelope.id !== undefined && typeof envelope.method === "string") {
        try {
          writeMessage(
            envelope.method === "ping"
              ? { jsonrpc: "2.0", id: envelope.id, result: {} }
              : {
                  jsonrpc: "2.0",
                  id: envelope.id,
                  error: { code: -32601, message: "Method not found" },
                },
          );
        } catch {}
        continue;
      }
      if (envelope.id === undefined) continue;
      const waiter = pending.get(String(envelope.id));
      if (!waiter) continue;
      pending.delete(String(envelope.id));
      if (envelope.error !== undefined) {
        waiter.reject(
          protocolError(
            `Direct MCP request on ${server.name} failed: ${encodeJson(envelope.error)}`,
          ),
        );
      } else {
        waiter.resolve(envelope.result);
      }
    }
  };

  const onError = (cause: Error) =>
    failAll(protocolError(`MCP server ${server.name} process errored.`, cause));
  const onClose = (code: number | null, signal: NodeJS.Signals | null) =>
    failAll(
      protocolError(
        `MCP server ${server.name} exited before replying (code=${String(code)}, signal=${String(signal)}).`,
      ),
    );

  yield* Effect.acquireRelease(
    Effect.sync(() => {
      stdout.on("data", onData);
      child.on("error", onError);
      child.on("close", onClose);
    }),
    () =>
      Effect.sync(() => {
        stdout.off("data", onData);
        child.off("error", onError);
        child.off("close", onClose);
      }),
  );

  const request = Effect.fn("McpAppRequests.stdioRequest")(function* (
    method: string,
    params?: unknown,
  ): Effect.fn.Return<unknown, ProviderAdapter.ProviderAdapterV2Error> {
    const id = `orbis-app-${nextId++}`;
    const timed = yield* Effect.callback<unknown, ProviderAdapter.ProviderAdapterV2Error>(
      (resume) => {
        if (closedError !== null) {
          resume(Effect.fail(closedError));
          return;
        }
        pending.set(id, {
          resolve: (value) => resume(Effect.succeed(value)),
          reject: (error) => resume(Effect.fail(error)),
        });
        try {
          writeMessage({
            jsonrpc: "2.0",
            id,
            method,
            ...(params === undefined ? {} : { params }),
          });
        } catch (cause) {
          pending.delete(id);
          resume(
            Effect.fail(protocolError(`Failed to write to MCP server ${server.name}.`, cause)),
          );
        }
        return Effect.sync(() => {
          pending.delete(id);
        });
      },
    ).pipe(Effect.timeoutOption(Duration.millis(DIRECT_MCP_TIMEOUT_MS)));
    if (Option.isNone(timed)) {
      return yield* protocolError(`Direct MCP ${method} on ${server.name} timed out.`);
    }
    return timed.value;
  });

  yield* request("initialize", initializeParams);
  yield* Effect.try({
    try: () => writeMessage({ jsonrpc: "2.0", method: "notifications/initialized" }),
    catch: (cause) =>
      protocolError(`Failed to send initialized notification to ${server.name}.`, cause),
  });

  return { request } satisfies DirectJsonRpcSession;
});

const makeDirectMcpApps = Effect.fn("McpAppRequests.makeDirectMcpApps")(function* (
  server: ResolvedMcpServer,
  baseEnv: NodeJS.ProcessEnv,
) {
  const session =
    server.transport.type === "http"
      ? yield* openDirectHttpSession(server, server.transport)
      : yield* openDirectStdioSession(server, server.transport, baseEnv);

  return {
    listTools: () => session.request("tools/list", {}).pipe(Effect.map(parseListedTools)),
    callTool: (call) =>
      session
        .request("tools/call", {
          name: call.tool,
          arguments: call.arguments,
        })
        .pipe(Effect.map(parseCallToolResult)),
    readResource: (read) =>
      read.uri.startsWith(MCP_APP_RESOURCE_SCHEME)
        ? session
            .request("resources/read", { uri: read.uri })
            .pipe(Effect.map(parseReadResourceResult))
        : Effect.fail(protocolError(`Unsupported MCP app resource URI: ${read.uri}`)),
  } satisfies ProviderAdapter.ProviderAdapterV2McpApps;
});

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadManagement = yield* ThreadManagementService.ThreadManagementService;
  const providerSessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const modelContext = yield* McpAppModelContext.McpAppModelContext;
  const serverSettings = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  const hostEnvironment = yield* Effect.serviceOption(HostProcess.Environment);

  const fail = (threadId: ThreadId, reason: McpAppRequestError["reason"], cause?: unknown) =>
    new McpAppRequestError({ threadId, reason, ...(cause === undefined ? {} : { cause }) });
  const adapterFailure = (threadId: ThreadId) => (cause: ProviderAdapter.ProviderAdapterV2Error) =>
    fail(
      threadId,
      cause._tag === "ProviderAdapterSessionStoppedError" ? "session-stopped" : "request-failed",
      cause,
    );

  const resolveApp = Effect.fn("McpAppRequests.resolveApp")(function* (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) {
    const item = yield* orchestrator
      .getTurnItem({ threadId: input.threadId, itemId: input.itemId })
      .pipe(Effect.mapError((cause) => fail(input.threadId, "request-failed", cause)));
    const app: McpAppReference | undefined =
      item?.type === "dynamic_tool" ? mcpAppFromToolItem(item) : undefined;
    if (item === null || app === undefined || item.providerThreadId === null) {
      return yield* fail(input.threadId, "not-an-app");
    }
    return { app, providerThreadId: item.providerThreadId };
  });

  const resolveDirectServer = Effect.fn("McpAppRequests.resolveDirectServer")(function* (
    thread: OrchestrationV2AppThread,
    serverName: string,
  ): Effect.fn.Return<ResolvedMcpServer | undefined> {
    if (Option.isNone(serverSettings)) return undefined;
    const settings = yield* serverSettings.value.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null) return undefined;
    const resolvedTools = resolveAgentTools(
      settings,
      thread.projectId ?? null,
      thread.toolOverrides,
    );
    const candidate = resolvedTools.servers.find((server) => server.name === serverName);
    if (candidate === undefined) return undefined;
    const envLookup: NodeJS.ProcessEnv = Option.isSome(hostEnvironment)
      ? hostEnvironment.value
      : process.env;
    const expanded = expandEnvironmentReferences([candidate], (name) => envLookup[name]);
    return expanded.servers[0];
  });

  const runDirectFallback = Effect.fn("McpAppRequests.runDirectFallback")(function* <A>(
    threadId: ThreadId,
    server: ResolvedMcpServer,
    providerThread: OrchestrationV2ProviderThread,
    execute: (
      mcpApps: ProviderAdapter.ProviderAdapterV2McpApps,
      providerThread: OrchestrationV2ProviderThread,
    ) => Effect.Effect<A, ProviderAdapter.ProviderAdapterV2Error | McpAppRequestError>,
  ): Effect.fn.Return<A, McpAppRequestError> {
    const baseEnv: NodeJS.ProcessEnv = Option.isSome(hostEnvironment)
      ? hostEnvironment.value
      : process.env;
    return yield* Effect.scoped(
      makeDirectMcpApps(server, baseEnv).pipe(
        Effect.flatMap((directMcpApps) => execute(directMcpApps, providerThread)),
      ),
    ).pipe(
      Effect.mapError((cause) =>
        isMcpAppRequestError(cause) ? cause : adapterFailure(threadId)(cause),
      ),
    );
  });

  const executeWithResolvedApp = Effect.fn("McpAppRequests.executeWithResolvedApp")(function* <A>(
    input: { readonly threadId: ThreadId; readonly itemId: TurnItemId },
    execute: (
      app: McpAppReference,
      mcpApps: ProviderAdapter.ProviderAdapterV2McpApps,
      providerThread: OrchestrationV2ProviderThread,
    ) => Effect.Effect<A, ProviderAdapter.ProviderAdapterV2Error | McpAppRequestError>,
  ): Effect.fn.Return<A, McpAppRequestError> {
    const { app, providerThreadId } = yield* resolveApp(input);
    const projection = yield* threadManagement
      .getThreadRecords(input.threadId, ["providerThreads"])
      .pipe(Effect.mapError((cause) => fail(input.threadId, "request-failed", cause)));
    const providerThread = projection.providerThreads.find(
      (candidate) => candidate.id === providerThreadId,
    );
    const runtime =
      providerThread?.providerSessionId == null
        ? undefined
        : Option.getOrUndefined(
            yield* providerSessions
              .get(providerThread.providerSessionId)
              .pipe(Effect.mapError((cause) => fail(input.threadId, "request-failed", cause))),
          );

    const fallbackProviderThread: OrchestrationV2ProviderThread =
      providerThread ??
      ({
        id: providerThreadId,
        providerSessionId: ProviderSessionId.make("mcp-direct-fallback"),
      } as OrchestrationV2ProviderThread);

    if (runtime !== undefined && providerThread !== undefined && runtime.mcpApps !== undefined) {
      const nativeMcpApps = runtime.mcpApps;
      const nativeExit = yield* Effect.exit(execute(app, nativeMcpApps, providerThread));
      if (nativeExit._tag === "Success") {
        return nativeExit.value;
      }
      const nativeCause = nativeExit.cause;
      const failureOption = nativeCause.reasons.find((reason) => reason._tag === "Fail");
      const failureError = failureOption?._tag === "Fail" ? failureOption.error : undefined;
      if (isMcpAppRequestError(failureError)) {
        return yield* failureError;
      }
      if (Predicate.isTagged(failureError, "ProviderAdapterSessionStoppedError")) {
        const directServer = yield* resolveDirectServer(projection.thread, app.server);
        if (directServer !== undefined) {
          return yield* runDirectFallback(
            input.threadId,
            directServer,
            fallbackProviderThread,
            (directMcpApps, targetThread) => execute(app, directMcpApps, targetThread),
          );
        }
        return yield* adapterFailure(input.threadId)(
          failureError as ProviderAdapter.ProviderAdapterV2Error,
        );
      }
      return yield* Effect.failCause(nativeCause).pipe(
        Effect.mapError((cause) =>
          isMcpAppRequestError(cause)
            ? cause
            : adapterFailure(input.threadId)(cause as ProviderAdapter.ProviderAdapterV2Error),
        ),
      );
    }

    // Universal direct MCP reconnection fallback: covers providers without native mcpApps
    // tunneling across all provider families and recovers gracefully after server restart.
    const directServer = yield* resolveDirectServer(projection.thread, app.server);
    if (directServer !== undefined) {
      return yield* runDirectFallback(
        input.threadId,
        directServer,
        fallbackProviderThread,
        (directMcpApps, targetThread) => execute(app, directMcpApps, targetThread),
      );
    }

    if (runtime !== undefined && runtime.mcpApps === undefined) {
      return yield* fail(input.threadId, "provider-unsupported");
    }
    return yield* fail(input.threadId, "session-stopped");
  });

  const findTool = Effect.fn("McpAppRequests.findTool")(function* (
    mcpApps: ProviderAdapter.ProviderAdapterV2McpApps,
    providerThread: OrchestrationV2ProviderThread,
    server: string,
    name: string,
  ) {
    const tools = yield* mcpApps.listTools({ providerThread, server });
    return tools.find((tool) => tool.name === name);
  });

  const toolInfo = Effect.fn("McpAppRequests.toolInfo")(function* (input: McpAppToolInfoInput) {
    return yield* executeWithResolvedApp(input, (app, mcpApps, providerThread) =>
      Effect.gen(function* () {
        const tool = yield* findTool(mcpApps, providerThread, app.server, input.name);
        const title = tool === undefined ? undefined : toolTitle(tool);
        return {
          callable: tool !== undefined && mcpAppToolCallableByApp(tool._meta),
          readOnly: tool !== undefined && readOnlyHint(tool),
          ...(title === undefined ? {} : { title }),
          ...(tool === undefined ? {} : { tool }),
        } satisfies McpAppToolInfo;
      }),
    );
  });

  const callTool = Effect.fn("McpAppRequests.callTool")(function* (input: McpAppCallToolInput) {
    return yield* executeWithResolvedApp(input, (app, mcpApps, providerThread) =>
      Effect.gen(function* () {
        // Enforce hidden-tool restrictions server-side; client checks cannot enforce the spec.
        const tool = yield* findTool(mcpApps, providerThread, app.server, input.name);
        if (tool === undefined || !mcpAppToolCallableByApp(tool._meta)) {
          return yield* fail(input.threadId, "tool-not-callable");
        }
        return yield* mcpApps.callTool({
          providerThread,
          server: app.server,
          tool: input.name,
          arguments: input.arguments,
        });
      }),
    );
  });

  const readResource = Effect.fn("McpAppRequests.readResource")(function* (
    input: McpAppReadResourceInput,
  ) {
    return yield* executeWithResolvedApp(input, (app, mcpApps, providerThread) =>
      mcpApps.readResource({
        providerThread,
        server: app.server,
        uri: input.uri,
      }),
    );
  });

  const descendsFrom = Effect.fn("McpAppRequests.descendsFrom")(function* (
    threadId: ThreadId,
    ancestorId: ThreadId,
  ) {
    const seen = new Set<ThreadId>();
    let current: ThreadId | null = threadId;
    while (current !== null && !seen.has(current)) {
      if (current === ancestorId) return true;
      seen.add(current);
      const records: { readonly thread: OrchestrationV2AppThread } = yield* threadManagement
        .getThreadRecords(current, [])
        .pipe(Effect.mapError((cause) => fail(threadId, "request-failed", cause)));
      const { lineage } = records.thread;
      current = lineage.relationshipToParent === "fork" ? lineage.parentThreadId : null;
    }
    return false;
  });

  const updateModelContext = Effect.fn("McpAppRequests.updateModelContext")(function* (
    input: McpAppUpdateModelContextInput,
  ) {
    const { app } = yield* resolveApp(input);
    // Context belongs only to the app's thread or its descendants.
    if (!(yield* descendsFrom(input.conversationThreadId, input.threadId))) {
      return yield* fail(input.threadId, "not-an-app");
    }
    const texts: Array<string> = [];
    for (const block of input.content ?? []) {
      if (!Predicate.isObject(block) || block.type !== "text" || typeof block.text !== "string") {
        return yield* fail(input.threadId, "unsupported-content");
      }
      texts.push(block.text);
    }
    if (input.structuredContent !== undefined) {
      texts.push(encodeJson(input.structuredContent));
    }
    const text = texts.join("\n");
    if (utf8.encode(text).byteLength > McpAppModelContext.MCP_APP_MODEL_CONTEXT_MAX_BYTES) {
      return yield* fail(
        input.threadId,
        "request-failed",
        new Error("Model context is too large."),
      );
    }
    yield* modelContext
      .set({
        threadId: input.conversationThreadId,
        itemId: input.itemId,
        server: app.server,
        tool: app.tool,
        text,
      })
      .pipe(Effect.mapError((cause) => fail(input.threadId, "request-failed", cause)));
  });

  return McpAppRequests.of({ callTool, toolInfo, readResource, updateModelContext });
});

export const layer = Layer.effect(McpAppRequests, make);
