// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off globalJsonInEffect:off
import * as NodeChildProcess from "node:child_process";

import {
  mcpServerVariableRecord,
  type McpProbeServerInput,
  type McpProbeServerResult,
  type McpProbeToolInfo,
} from "@t3tools/contracts";
import { isCloudMetadataUrl } from "@t3tools/shared/autonomyPolicy";
import { normalizeHostname } from "@t3tools/shared/hostClassification";
import { discardResponseBody, responsePayloads } from "@t3tools/shared/mcpResponsePayloads";
import { scrubHostEnvForAgent } from "@t3tools/shared/osSandbox";
import { parseUrl } from "@t3tools/shared/url";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const DEFAULT_TIMEOUT_MS = 6_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 8_000;
const MCP_PROTOCOL_VERSION = "2024-11-05";

const BLOCKED_METADATA_HOSTS: ReadonlySet<string> = new Set([
  "169.254.169.254",
  "metadata.google.internal",
  "metadata.azure.com",
  "100.100.100.200",
  "fd00:ec2::254",
]);

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

interface JsonRpcEnvelope {
  readonly id?: unknown;
  readonly method?: unknown;
  readonly error?: unknown;
  readonly result?: unknown;
}

class McpProbeError {
  readonly _tag = "McpProbeError";
  readonly message: string;
  constructor(message: string) {
    this.message = message;
  }
}

const asEnvelope = (value: unknown): JsonRpcEnvelope | null =>
  Predicate.isObject(value) ? (value as JsonRpcEnvelope) : null;

const clampTimeoutMs = (timeoutMs?: number): number => {
  const value =
    timeoutMs !== undefined && Number.isFinite(timeoutMs) ? timeoutMs : DEFAULT_TIMEOUT_MS;
  return Math.min(Math.max(Math.round(value), MIN_TIMEOUT_MS), MAX_TIMEOUT_MS);
};

const safeErrorMessage = (cause: unknown): string => {
  const raw =
    cause instanceof Error || cause instanceof McpProbeError
      ? cause.message
      : Predicate.isObject(cause) && typeof cause.message === "string"
        ? cause.message
        : String(cause);
  const singleLine = raw.replace(/\s+/g, " ").trim();
  if (singleLine.length === 0) return "MCP probe failed.";
  return singleLine.length > 240 ? `${singleLine.slice(0, 237)}...` : singleLine;
};

const causeErrorMessage = (cause: Cause.Cause<unknown>): string => {
  const failReason = cause.reasons.find((reason) => reason._tag === "Fail");
  if (failReason?._tag === "Fail") {
    return safeErrorMessage(failReason.error);
  }
  const dieReason = cause.reasons.find((reason) => reason._tag === "Die");
  if (dieReason?._tag === "Die") {
    return safeErrorMessage(dieReason.defect);
  }
  return safeErrorMessage(Cause.pretty(cause));
};

const initializeParams = {
  protocolVersion: MCP_PROTOCOL_VERSION,
  capabilities: {},
  clientInfo: { name: "orbis", version: "1.0.0" },
} as const;

const parseServerInfo = (result: unknown): McpProbeServerResult["serverInfo"] | undefined => {
  if (!Predicate.isObject(result) || !Predicate.isObject(result.serverInfo)) {
    return undefined;
  }
  const { name, version } = result.serverInfo;
  if (typeof name !== "string") return undefined;
  return {
    name,
    ...(typeof version === "string" ? { version } : {}),
  };
};

const parseTools = (result: unknown): ReadonlyArray<McpProbeToolInfo> => {
  if (!Predicate.isObject(result) || !Array.isArray(result.tools)) return [];
  const tools: McpProbeToolInfo[] = [];
  for (const entry of result.tools) {
    if (!Predicate.isObject(entry) || typeof entry.name !== "string") continue;
    const name = entry.name.trim();
    if (name.length === 0) continue;
    tools.push({
      name,
      ...(typeof entry.description === "string" ? { description: entry.description } : {}),
    });
  }
  return tools;
};

function validateMcpProbeHttpUrl(
  rawUrl: string,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly error: string } {
  const parsed = parseUrl(rawUrl.trim());
  if (parsed === null) {
    return { ok: false, error: "Invalid MCP server URL." };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { ok: false, error: `Unsupported MCP URL protocol: ${parsed.protocol}` };
  }
  const normalizedHost = normalizeHostname(parsed.hostname);
  if (
    normalizedHost.length === 0 ||
    isCloudMetadataUrl(parsed.toString()) ||
    BLOCKED_METADATA_HOSTS.has(normalizedHost) ||
    normalizedHost.endsWith(".metadata.google.internal") ||
    normalizedHost.endsWith(".metadata.azure.com")
  ) {
    return { ok: false, error: "Blocked metadata or invalid host for MCP HTTP probe." };
  }
  return { ok: true, url: parsed.toString() };
}

const probeHttpServer = Effect.fn("McpServerProbeService.probeHttpServer")(function* (
  transport: Extract<McpProbeServerInput["transport"], { readonly type: "http" }>,
) {
  const validated = validateMcpProbeHttpUrl(transport.url);
  if (!validated.ok) {
    return yield* Effect.fail(new McpProbeError(validated.error));
  }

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

  const send = Effect.fn("McpServerProbeService.httpSend")(function* (
    message: unknown,
  ): Effect.fn.Return<ReadonlyArray<unknown>, McpProbeError> {
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        fetch(validated.url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...baseHeaders(),
          },
          body: encodeJson(message),
          signal,
        }),
      catch: (cause) => new McpProbeError(`MCP HTTP request failed: ${safeErrorMessage(cause)}`),
    });

    sessionId = response.headers.get("mcp-session-id") ?? sessionId;
    if (!response.ok) {
      yield* discardResponseBody(response);
      return yield* Effect.fail(
        new McpProbeError(`MCP server responded with HTTP ${response.status}.`),
      );
    }

    const payloads: Array<unknown> = [];
    yield* Stream.runForEach(
      responsePayloads(
        response,
        (cause) => new McpProbeError(`Invalid MCP HTTP response: ${safeErrorMessage(cause)}`),
      ),
      (payload) => {
        const envelope = asEnvelope(payload);
        if (
          Predicate.isObject(envelope?.result) &&
          typeof envelope.result.protocolVersion === "string"
        ) {
          protocolVersion = envelope.result.protocolVersion;
        }
        payloads.push(payload);
        return Effect.void;
      },
    );
    return payloads;
  });

  const request = Effect.fn("McpServerProbeService.httpRequest")(function* (
    method: string,
    params?: unknown,
  ): Effect.fn.Return<unknown, McpProbeError> {
    const id = `orbis-probe-${nextId++}`;
    const responses = yield* send({
      jsonrpc: "2.0",
      id,
      method,
      ...(params === undefined ? {} : { params }),
    });
    const envelope = asEnvelope(responses.find((entry) => asEnvelope(entry)?.id === id));
    if (envelope === null) {
      return yield* Effect.fail(new McpProbeError(`MCP ${method} returned no matching response.`));
    }
    if (envelope.error !== undefined) {
      return yield* Effect.fail(
        new McpProbeError(`MCP ${method} failed: ${safeErrorMessage(envelope.error)}`),
      );
    }
    return envelope.result;
  });

  const initResult = yield* request("initialize", initializeParams);
  yield* send({ jsonrpc: "2.0", method: "notifications/initialized" });
  const toolsResult = yield* request("tools/list", {});

  const serverInfo = parseServerInfo(initResult);
  return {
    ...(serverInfo === undefined ? {} : { serverInfo }),
    tools: parseTools(toolsResult),
  };
});

const probeStdioServer = Effect.fn("McpServerProbeService.probeStdioServer")(function* (
  transport: Extract<McpProbeServerInput["transport"], { readonly type: "stdio" }>,
  hostEnv: NodeJS.ProcessEnv,
) {
  const child = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        NodeChildProcess.spawn(transport.command, [...transport.args], {
          shell: false,
          stdio: ["pipe", "pipe", "pipe"],
          env: {
            ...scrubHostEnvForAgent(hostEnv),
            ...mcpServerVariableRecord(transport.env),
          },
        }),
      catch: (cause) => new McpProbeError(`Failed to spawn MCP server: ${safeErrorMessage(cause)}`),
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
    return yield* Effect.fail(new McpProbeError("MCP server opened without stdio pipes."));
  }
  const stdin = child.stdin;
  const stdout = child.stdout;

  let nextId = 0;
  let buffer = "";
  let closedError: McpProbeError | null = null;
  const pending = new Map<
    string,
    {
      readonly resolve: (value: unknown) => void;
      readonly reject: (error: McpProbeError) => void;
    }
  >();

  const failAll = (error: McpProbeError) => {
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
      if (envelope === null || envelope.id === undefined) continue;
      if (typeof envelope.method === "string") {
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
      const waiter = pending.get(String(envelope.id));
      if (!waiter) continue;
      pending.delete(String(envelope.id));
      if (envelope.error !== undefined) {
        waiter.reject(new McpProbeError(`MCP request failed: ${safeErrorMessage(envelope.error)}`));
      } else {
        waiter.resolve(envelope.result);
      }
    }
  };

  const onError = (cause: Error) =>
    failAll(new McpProbeError(`MCP server process error: ${safeErrorMessage(cause)}`));
  const onClose = (code: number | null, signal: NodeJS.Signals | null) =>
    failAll(
      new McpProbeError(
        `MCP server exited before replying (code=${String(code)}, signal=${String(signal)}).`,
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

  const request = Effect.fn("McpServerProbeService.stdioRequest")(function* (
    method: string,
    params?: unknown,
  ): Effect.fn.Return<unknown, McpProbeError> {
    const id = `orbis-probe-${nextId++}`;
    return yield* Effect.callback<unknown, McpProbeError>((resume) => {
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
          Effect.fail(
            new McpProbeError(`Failed to write to MCP server: ${safeErrorMessage(cause)}`),
          ),
        );
      }
      return Effect.sync(() => {
        pending.delete(id);
      });
    });
  });

  const initResult = yield* request("initialize", initializeParams);
  yield* Effect.try({
    try: () => writeMessage({ jsonrpc: "2.0", method: "notifications/initialized" }),
    catch: (cause) =>
      new McpProbeError(`Failed to send initialized notification: ${safeErrorMessage(cause)}`),
  });
  const toolsResult = yield* request("tools/list", {});

  const serverInfo = parseServerInfo(initResult);
  return {
    ...(serverInfo === undefined ? {} : { serverInfo }),
    tools: parseTools(toolsResult),
  };
});

export function probeMcpServer(
  input: McpProbeServerInput,
  options?: { readonly hostEnv?: NodeJS.ProcessEnv },
): Effect.Effect<McpProbeServerResult> {
  const hostEnv = options?.hostEnv ?? process.env;
  return Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    const timeoutMs = clampTimeoutMs(input.timeoutMs);
    const probeEffect =
      input.transport.type === "http"
        ? probeHttpServer(input.transport)
        : probeStdioServer(input.transport, hostEnv);

    const exit = yield* Effect.scoped(probeEffect).pipe(
      Effect.timeoutOption(Duration.millis(timeoutMs)),
      Effect.exit,
    );

    const finishedAt = yield* Clock.currentTimeMillis;
    const latencyMs = Math.max(0, finishedAt - startedAt);
    if (exit._tag === "Failure") {
      return {
        ok: false,
        latencyMs,
        tools: [],
        error: causeErrorMessage(exit.cause),
      } satisfies McpProbeServerResult;
    }

    if (Option.isNone(exit.value)) {
      return {
        ok: false,
        latencyMs,
        tools: [],
        error: `MCP server probe timed out after ${timeoutMs}ms.`,
      } satisfies McpProbeServerResult;
    }

    return {
      ok: true,
      latencyMs,
      ...exit.value.value,
    } satisfies McpProbeServerResult;
  });
}
