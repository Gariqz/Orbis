// @effect-diagnostics nodeBuiltinImport:off globalFetch:off globalFetchInEffect:off globalTimers:off globalDate:off abortControllerInEffect:off globalJsonInEffect:off -- Local OpenAI-compatible SSE streaming, sandboxed child_process timeouts, and async loop event bridging run at the provider adapter boundary.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2FileSearchResult,
  type OrchestrationV2ProviderCapabilities,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2TurnItem,
  NonNegativeInt,
  PositiveInt,
  ProviderDriverKind,
  type ServerProviderModel,
  TextGenerationError,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import {
  type ProviderDriver,
  type ProviderInstance,
  defaultProviderContinuationIdentity,
} from "@t3tools/provider-core/server/driver";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import { withInstanceIdentity } from "@t3tools/provider-core/server/instanceIdentity";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
import { makeManagedServerProvider } from "@t3tools/provider-core/server/managedProvider";
import { turnScopedSelectionTransition } from "@t3tools/provider-core/server/selectionTransition";
import {
  type ServerProviderDraft,
  buildServerProvider,
} from "@t3tools/provider-core/server/snapshotProbe";
import {
  haveProviderSnapshotSettingsChanged,
  makeProviderSnapshotSettingsSource,
  type ProviderSnapshotSettings,
} from "@t3tools/provider-core/server/snapshotSettings";
import * as TextGenerationOperations from "@t3tools/provider-core/server/textGenerationOperations";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveOsSandboxInvocation, scrubHostEnvForAgent } from "@t3tools/shared/osSandbox";
import type * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

export const OLLAMA_DRIVER_KIND = ProviderDriverKind.make("ollama");
export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434";

const PROBE_TIMEOUT_MS = 2_000;
const TEXT_GENERATION_TIMEOUT_MS = 60_000;
const MAX_TOOL_LOOP_ROUNDS = 12;
const DEFAULT_COMMAND_TIMEOUT_MS = 30_000;
const MAX_COMMAND_TIMEOUT_MS = 120_000;
const MAX_COMMAND_OUTPUT_CHARS = 64 * 1024;
const MAX_READ_FILE_BYTES = 256 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const DEFAULT_LIST_LIMIT = 200;
const MAX_LIST_LIMIT = 500;
const DEFAULT_SEARCH_LIMIT = 50;
const MAX_SEARCH_LIMIT = 200;

const IGNORED_WALK_DIRS: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
  ".vite-plus",
  "dist",
  "dist-electron",
  ".next",
  ".turbo",
]);

export const OllamaConfig = Schema.Struct({
  baseUrl: Schema.String.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_OLLAMA_BASE_URL))),
  apiKey: Schema.optional(Schema.String),
  defaultModel: Schema.optional(Schema.String),
});
export type OllamaConfig = typeof OllamaConfig.Type;

const decodeOllamaConfig = Schema.decodeSync(OllamaConfig);

const OllamaTagsResponse = Schema.Struct({
  models: Schema.Array(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      model: Schema.optional(Schema.String),
    }),
  ),
});
const decodeOllamaTagsResponse = Schema.decodeUnknownOption(OllamaTagsResponse);

const OpenAIModelsResponse = Schema.Struct({
  data: Schema.Array(
    Schema.Struct({
      id: Schema.String,
    }),
  ),
});
const decodeOpenAIModelsResponse = Schema.decodeUnknownOption(OpenAIModelsResponse);

const OllamaVersionResponse = Schema.Struct({
  version: Schema.optional(Schema.String),
});
const decodeOllamaVersionResponse = Schema.decodeUnknownOption(OllamaVersionResponse);

const OpenAIToolCallDelta = Schema.Struct({
  index: Schema.optional(Schema.Number),
  id: Schema.optional(Schema.String),
  type: Schema.optional(Schema.String),
  function: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      arguments: Schema.optional(Schema.String),
    }),
  ),
});

const OpenAIStreamChunk = Schema.Struct({
  model: Schema.optional(Schema.String),
  choices: Schema.optional(
    Schema.Array(
      Schema.Struct({
        delta: Schema.optional(
          Schema.Struct({
            content: Schema.optional(Schema.NullOr(Schema.String)),
            reasoning_content: Schema.optional(Schema.NullOr(Schema.String)),
            reasoning: Schema.optional(Schema.NullOr(Schema.String)),
            tool_calls: Schema.optional(Schema.Array(OpenAIToolCallDelta)),
          }),
        ),
        message: Schema.optional(
          Schema.Struct({
            content: Schema.optional(Schema.NullOr(Schema.String)),
            reasoning_content: Schema.optional(Schema.NullOr(Schema.String)),
            reasoning: Schema.optional(Schema.NullOr(Schema.String)),
            tool_calls: Schema.optional(Schema.Array(OpenAIToolCallDelta)),
          }),
        ),
        finish_reason: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    ),
  ),
  usage: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        prompt_tokens: Schema.optional(Schema.Number),
        completion_tokens: Schema.optional(Schema.Number),
        total_tokens: Schema.optional(Schema.Number),
      }),
    ),
  ),
});
const decodeOpenAIStreamChunk = Schema.decodeUnknownOption(OpenAIStreamChunk);
const decodeJsonUnknown = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

const ReadFileArgsSchema = Schema.Struct({
  path: Schema.String,
  start_line: Schema.optional(Schema.Number),
  end_line: Schema.optional(Schema.Number),
});
const decodeReadFileArgs = Schema.decodeUnknownOption(ReadFileArgsSchema);

const WriteFileArgsSchema = Schema.Struct({
  path: Schema.String,
  content: Schema.String,
});
const decodeWriteFileArgs = Schema.decodeUnknownOption(WriteFileArgsSchema);

const EditFileArgsSchema = Schema.Struct({
  path: Schema.String,
  old_text: Schema.String,
  new_text: Schema.String,
});
const decodeEditFileArgs = Schema.decodeUnknownOption(EditFileArgsSchema);

const ListFilesArgsSchema = Schema.Struct({
  path: Schema.optional(Schema.String),
  max_entries: Schema.optional(Schema.Number),
});
const decodeListFilesArgs = Schema.decodeUnknownOption(ListFilesArgsSchema);

const SearchFilesArgsSchema = Schema.Struct({
  pattern: Schema.String,
  path: Schema.optional(Schema.String),
  max_results: Schema.optional(Schema.Number),
});
const decodeSearchFilesArgs = Schema.decodeUnknownOption(SearchFilesArgsSchema);

const RunCommandArgsSchema = Schema.Struct({
  command: Schema.String,
  args: Schema.optional(Schema.Array(Schema.String)),
  timeout_ms: Schema.optional(Schema.Number),
});
const decodeRunCommandArgs = Schema.decodeUnknownOption(RunCommandArgsSchema);

const OLLAMA_PROVIDER_CAPABILITIES: OrchestrationV2ProviderCapabilities = {
  sessions: {
    supportsMultipleProviderThreadsPerSession: true,
    supportsModelSwitchInSession: true,
    supportsProviderSwitchingViaHandoff: true,
    supportsRuntimeModeSwitchInSession: true,
    pendingRequestsSurviveRestart: false,
  },
  threads: {
    canCreateEmptyThread: true,
    canReadThreadSnapshot: true,
    canRollbackThread: false,
    canForkThread: false,
    canForkFromTurn: false,
    canForkFromSubagentThread: false,
    exposesNativeThreadId: true,
  },
  turns: {
    exposesNativeTurnId: true,
    emitsTurnStarted: true,
    emitsTurnCompleted: true,
    supportsInterrupt: true,
    supportsActiveSteering: false,
    supportsSteeringByInterruptRestart: true,
    supportsQueuedMessages: false,
    terminalStatusQuality: "strong",
  },
  streaming: {
    streamsAssistantText: true,
    streamsReasoning: true,
    streamsToolOutput: false,
    streamsPlanText: false,
    emitsMessageCompleted: true,
  },
  tools: {
    exposesToolItemIds: true,
    emitsToolStarted: true,
    emitsToolCompleted: true,
    emitsToolOutput: true,
    supportsMcpTools: false,
    supportsDynamicToolCallbacks: true,
  },
  approvals: {
    supportsCommandApproval: false,
    supportsFileReadApproval: false,
    supportsFileChangeApproval: false,
    supportsApplyPatchApproval: false,
    approvalsHaveNativeRequestIds: false,
    approvalCallbacksAreLiveOnly: false,
    approvalsCanOriginateFromSubagents: false,
  },
  planning: {
    emitsPlanUpdated: false,
    emitsTodoList: false,
    emitsProposedPlan: false,
    supportsStructuredQuestions: false,
    planDeltasHaveItemIds: false,
  },
  subagents: {
    supportsSubagents: false,
    exposesSubagentThreadIds: false,
    emitsSubagentLifecycle: false,
    canWaitForSubagents: false,
    canCloseSubagents: false,
    canForkSubagentThread: false,
  },
  context: {
    acceptsSystemContext: true,
    acceptsDeveloperContext: true,
    acceptsSyntheticUserContext: true,
    canGenerateSummaries: false,
    canConsumeHandoffSummaries: true,
    supportsDeltaHandoff: false,
    supportsFullThreadHandoff: true,
    maxRecommendedHandoffChars: null,
  },
  checkpointing: {
    appCanCheckpointFilesystem: true,
    supportsNestedCheckpointScopes: false,
    providerCanRollbackConversation: false,
    providerRollbackReturnsSnapshot: false,
    providerCanReadConversationSnapshot: true,
  },
  identity: {
    nativeThreadIds: "strong",
    nativeTurnIds: "strong",
    nativeItemIds: "strong",
    nativeRequestIds: "none",
  },
  runtimePolicy: {
    enforcement: "client-boundary",
  },
};

function normalizeBaseUrl(rawBaseUrl: string | undefined): string {
  const trimmed = rawBaseUrl?.trim() || DEFAULT_OLLAMA_BASE_URL;
  return trimmed.replace(/\/+$/, "");
}

function offlineHintForBaseUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    if (
      (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
      (parsed.port === "11434" || parsed.port === "")
    ) {
      return "Start Ollama on 127.0.0.1:11434";
    }
    return `Start Ollama on ${parsed.host} (default 127.0.0.1:11434)`;
  } catch {
    return "Start Ollama on 127.0.0.1:11434";
  }
}

function authHeaders(apiKey: string | undefined): Record<string, string> {
  const trimmed = apiKey?.trim();
  return trimmed ? { Authorization: `Bearer ${trimmed}` } : {};
}

function isAbortOrTimeoutError(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError" || error.name === "DOMException")
  );
}

function buildModelsList(
  discoveredIds: ReadonlyArray<string>,
  defaultModel: string | undefined,
): ReadonlyArray<ServerProviderModel> {
  const trimmedDefault = defaultModel?.trim() || undefined;
  const seen = new Set<string>();
  const models: Array<ServerProviderModel> = [];

  if (trimmedDefault && !discoveredIds.includes(trimmedDefault)) {
    seen.add(trimmedDefault);
    models.push({
      slug: trimmedDefault,
      name: trimmedDefault,
      isCustom: true,
      isDefault: true,
      capabilities: null,
    });
  }

  for (const rawId of discoveredIds) {
    const slug = rawId.trim();
    if (!slug || seen.has(slug)) continue;
    seen.add(slug);
    models.push({
      slug,
      name: slug,
      isCustom: false,
      ...(trimmedDefault
        ? slug === trimmedDefault
          ? { isDefault: true }
          : {}
        : models.length === 0
          ? { isDefault: true }
          : {}),
      capabilities: null,
    });
  }

  return models;
}

export interface OllamaProbeOutcome {
  readonly status: "ready" | "unavailable";
  readonly hint?: string;
  readonly version: string | null;
  readonly models: ReadonlyArray<ServerProviderModel>;
}

async function fetchJsonWithTimeout(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ readonly ok: boolean; readonly json: unknown } | null> {
  const response = await globalThis.fetch(url, {
    method: "GET",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (!response.ok) {
    return { ok: false, json: undefined };
  }
  const json: unknown = await response.json().catch(() => undefined);
  return { ok: true, json };
}

const probeOllamaModels = Effect.fn("probeOllamaModels")(function* (
  config: OllamaConfig,
): Effect.fn.Return<OllamaProbeOutcome> {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const headers = authHeaders(config.apiKey);
  const hint = offlineHintForBaseUrl(baseUrl);

  return yield* Effect.promise(async (): Promise<OllamaProbeOutcome> => {
    let tagsResponse: { readonly ok: boolean; readonly json: unknown } | null = null;
    try {
      tagsResponse = await fetchJsonWithTimeout(`${baseUrl}/api/tags`, headers, PROBE_TIMEOUT_MS);
    } catch (error) {
      if (isAbortOrTimeoutError(error)) {
        return {
          status: "unavailable",
          hint,
          version: null,
          models: buildModelsList([], config.defaultModel),
        };
      }
    }

    if (tagsResponse?.ok) {
      const decodedTags = decodeOllamaTagsResponse(tagsResponse.json);
      if (Option.isSome(decodedTags)) {
        const ids = decodedTags.value.models
          .map((entry) => (entry.name ?? entry.model ?? "").trim())
          .filter((id) => id.length > 0);
        const version = await fetchJsonWithTimeout(`${baseUrl}/api/version`, headers, 1_000)
          .then((res) =>
            res?.ok
              ? (Option.getOrUndefined(decodeOllamaVersionResponse(res.json))?.version?.trim() ??
                null)
              : null,
          )
          .catch(() => null);
        return {
          status: "ready",
          version,
          models: buildModelsList(ids, config.defaultModel),
        };
      }
    }

    try {
      const modelsResponse = await fetchJsonWithTimeout(
        `${baseUrl}/v1/models`,
        headers,
        PROBE_TIMEOUT_MS,
      );
      if (modelsResponse?.ok) {
        const decodedOpenAI = decodeOpenAIModelsResponse(modelsResponse.json);
        if (Option.isSome(decodedOpenAI)) {
          const ids = decodedOpenAI.value.data
            .map((entry) => entry.id.trim())
            .filter((id) => id.length > 0);
          return {
            status: "ready",
            version: null,
            models: buildModelsList(ids, config.defaultModel),
          };
        }
      }
    } catch {
      // Offline or unreachable; fall through to unavailable snapshot.
    }

    return {
      status: "unavailable",
      hint,
      version: null,
      models: buildModelsList([], config.defaultModel),
    };
  });
});

export const checkOllamaProviderStatus = Effect.fn("checkOllamaProviderStatus")(function* (
  config: OllamaConfig,
  enabled: boolean,
): Effect.fn.Return<ServerProviderDraft> {
  const checkedAt = DateTime.formatIso(yield* DateTime.now);
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const presentation = { displayName: "Ollama (Local)" } as const;

  if (!enabled) {
    return {
      ...buildServerProvider({
        driver: OLLAMA_DRIVER_KIND,
        presentation,
        enabled: false,
        checkedAt,
        models: [],
        probe: {
          installed: false,
          version: null,
          status: "error",
          auth: { status: "unknown" },
          message: "Ollama (Local) is disabled in T3 Code settings.",
        },
      }),
      supportsTextGeneration: true,
    };
  }

  const probe = yield* probeOllamaModels(config);
  if (probe.status === "unavailable") {
    const reason = probe.hint ?? offlineHintForBaseUrl(baseUrl);
    return {
      ...buildServerProvider({
        driver: OLLAMA_DRIVER_KIND,
        presentation,
        enabled: true,
        checkedAt,
        models: probe.models,
        probe: {
          installed: false,
          version: null,
          status: "error",
          auth: { status: "unknown", endpoint: baseUrl },
          message: reason,
        },
      }),
      availability: "unavailable",
      unavailableReason: reason,
      supportsTextGeneration: true,
    };
  }

  return {
    ...buildServerProvider({
      driver: OLLAMA_DRIVER_KIND,
      presentation,
      enabled: true,
      checkedAt,
      models: probe.models,
      probe: {
        installed: true,
        version: probe.version,
        status: "ready",
        auth: {
          status: "authenticated",
          label: config.apiKey?.trim() ? "Local / API Key" : "Local",
          endpoint: baseUrl,
        },
      },
    }),
    availability: "available",
    supportsTextGeneration: true,
  };
});

function isContainedWithin(canonicalRoot: string, candidatePath: string): boolean {
  const relative = NodePath.relative(canonicalRoot, candidatePath);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${NodePath.sep}`) &&
      !NodePath.isAbsolute(relative))
  );
}

/**
 * Resolves `targetPath` within `cwd`, rejecting `..` traversal, broken symlinks,
 * and symlinks whose canonical target escapes `cwd`.
 */
export function resolveContainedPath(
  cwd: string,
  targetPath: string,
  options?: { readonly allowMissing?: boolean },
):
  | {
      readonly ok: true;
      readonly canonicalCwd: string;
      readonly resolvedPath: string;
      readonly relativePath: string;
    }
  | { readonly ok: false; readonly error: string } {
  if (!targetPath || targetPath.includes("\0")) {
    return { ok: false, error: "Path must be a non-empty string without null bytes." };
  }

  let canonicalCwd: string;
  try {
    canonicalCwd = NodeFS.realpathSync(NodePath.resolve(cwd));
  } catch (error) {
    return {
      ok: false,
      error: `Workspace directory is not accessible: ${error instanceof Error ? error.message : String(error)}`,
    };
  }

  const candidate = NodePath.resolve(canonicalCwd, targetPath);
  if (!isContainedWithin(canonicalCwd, candidate)) {
    return {
      ok: false,
      error: `Path '${targetPath}' escapes the workspace root.`,
    };
  }

  try {
    const canonicalTarget = NodeFS.realpathSync(candidate);
    if (!isContainedWithin(canonicalCwd, canonicalTarget)) {
      return {
        ok: false,
        error: `Symlink '${targetPath}' escapes the workspace root.`,
      };
    }
    return {
      ok: true,
      canonicalCwd,
      resolvedPath: canonicalTarget,
      relativePath: NodePath.relative(canonicalCwd, canonicalTarget) || ".",
    };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code !== "ENOENT" || options?.allowMissing !== true) {
      return {
        ok: false,
        error:
          code === "ENOENT"
            ? `Path '${targetPath}' does not exist.`
            : `Cannot resolve path '${targetPath}': ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  // Missing target: reject broken symlinks along the path and verify deepest existing ancestor stays inside cwd.
  let probe = candidate;
  while (true) {
    try {
      const stat = NodeFS.lstatSync(probe);
      if (stat.isSymbolicLink()) {
        try {
          const real = NodeFS.realpathSync(probe);
          if (!isContainedWithin(canonicalCwd, real)) {
            return { ok: false, error: `Symlink '${targetPath}' escapes the workspace root.` };
          }
        } catch {
          return { ok: false, error: `Broken symlink '${targetPath}' cannot be written through.` };
        }
      }
      const realAncestor = NodeFS.realpathSync(probe);
      if (!isContainedWithin(canonicalCwd, realAncestor)) {
        return { ok: false, error: `Path '${targetPath}' escapes the workspace root.` };
      }
      const remainder = NodePath.relative(probe, candidate);
      const safeResolved = NodePath.resolve(realAncestor, remainder);
      if (!isContainedWithin(canonicalCwd, safeResolved)) {
        return { ok: false, error: `Path '${targetPath}' escapes the workspace root.` };
      }
      return {
        ok: true,
        canonicalCwd,
        resolvedPath: safeResolved,
        relativePath: NodePath.relative(canonicalCwd, safeResolved) || ".",
      };
    } catch {
      const parent = NodePath.dirname(probe);
      if (parent === probe) {
        return { ok: false, error: `No accessible ancestor directory for '${targetPath}'.` };
      }
      probe = parent;
    }
  }
}

function splitCommandLineTokens(commandText: string): ReadonlyArray<string> {
  const tokens: Array<string> = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let escaping = false;

  for (let i = 0; i < commandText.length; i++) {
    const ch = commandText[i]!;
    if (escaping) {
      current += ch;
      escaping = false;
      continue;
    }
    if (ch === "\\" && quote !== "'") {
      escaping = true;
      continue;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }
    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function signalProcessTree(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
  signal: NodeJS.Signals,
): void {
  const pid = child.pid;
  if (pid !== undefined && pid > 0 && platform !== "win32") {
    try {
      process.kill(-pid, signal);
      return;
    } catch {
      // Child may not own a process group; fall back to direct signal.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // Child already exited.
  }
}

async function executeSandboxedCommand(input: {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly platform: NodeJS.Platform;
  readonly hostEnv: NodeJS.ProcessEnv;
  readonly abortSignal: AbortSignal;
}): Promise<{
  readonly exitCode: number | null;
  readonly output: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
}> {
  const canonicalCwd = NodeFS.realpathSync(NodePath.resolve(input.cwd));
  const scrubbedEnv = scrubHostEnvForAgent(input.hostEnv);
  const invocation = resolveOsSandboxInvocation({
    command: input.command,
    args: input.args,
    workspaceDir: canonicalCwd,
    sandboxMode: "workspace-write",
    platform: input.platform,
  });

  return await new Promise((resolve) => {
    let profileCleaned = false;
    const cleanupProfile = () => {
      if (profileCleaned || !invocation.cleanupProfilePath) return;
      profileCleaned = true;
      try {
        NodeFS.rmSync(invocation.cleanupProfilePath, { force: true });
      } catch {
        // Best-effort Seatbelt profile cleanup.
      }
    };

    let child: NodeChildProcess.ChildProcess;
    try {
      child = NodeChildProcess.spawn(invocation.command, [...invocation.args], {
        cwd: canonicalCwd,
        env: scrubbedEnv,
        shell: false,
        detached: input.platform !== "win32",
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (error) {
      cleanupProfile();
      resolve({
        exitCode: null,
        output: error instanceof Error ? error.message : String(error),
        timedOut: false,
        aborted: false,
      });
      return;
    }

    let settled = false;
    let timedOut = false;
    let aborted = false;
    let output = "";
    let truncated = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const append = (chunk: Buffer | string) => {
      if (output.length >= MAX_COMMAND_OUTPUT_CHARS) {
        truncated = true;
        return;
      }
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const remaining = MAX_COMMAND_OUTPUT_CHARS - output.length;
      if (text.length <= remaining) {
        output += text;
      } else {
        output += text.slice(0, remaining);
        truncated = true;
      }
    };

    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) clearTimeout(killTimer);
      input.abortSignal.removeEventListener("abort", onAbort);
      cleanupProfile();
      const finalOutput = truncated ? `${output}\n[output truncated]` : output;
      resolve({ exitCode, output: finalOutput, timedOut, aborted });
    };

    const terminate = () => {
      signalProcessTree(child, input.platform, "SIGTERM");
      killTimer = setTimeout(() => {
        signalProcessTree(child, input.platform, "SIGKILL");
      }, 2_000);
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };

    if (input.abortSignal.aborted) {
      aborted = true;
      terminate();
    } else {
      input.abortSignal.addEventListener("abort", onAbort, { once: true });
    }

    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, input.timeoutMs);

    child.stdout?.on("data", append);
    child.stderr?.on("data", append);
    child.on("error", (error) => {
      append(`\n${error.message}`);
      finish(null);
    });
    child.on("close", (code) => {
      finish(code);
    });
  });
}

interface OpenAIToolDefinition {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

const OLLAMA_TOOL_DEFINITIONS: ReadonlyArray<OpenAIToolDefinition> = [
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read the contents of a file within the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative path to the file." },
          start_line: { type: "integer", description: "Optional 1-based start line." },
          end_line: { type: "integer", description: "Optional 1-based inclusive end line." },
        },
        required: ["path"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create or overwrite a file within the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative path to the file." },
          content: { type: "string", description: "Full file content to write." },
        },
        required: ["path", "content"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description: "Replace an exact text snippet inside an existing workspace file.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Workspace-relative path to the file." },
          old_text: { type: "string", description: "Exact text to find." },
          new_text: { type: "string", description: "Replacement text." },
        },
        required: ["path", "old_text", "new_text"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List files and directories inside the workspace.",
      parameters: {
        type: "object",
        properties: {
          path: {
            type: "string",
            description: "Optional relative directory path (defaults to '.').",
          },
          max_entries: { type: "integer", description: "Optional max number of entries." },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_files",
      description: "Search file contents in the workspace for a text pattern.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Text or regex pattern to search for." },
          path: { type: "string", description: "Optional relative directory or file to search." },
          max_results: { type: "integer", description: "Optional max matching lines." },
        },
        required: ["pattern"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description:
        "Run a non-interactive executable inside the workspace sandbox without shell interpolation.",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Executable name or path." },
          args: {
            type: "array",
            items: { type: "string" },
            description: "Argument array passed directly to the executable.",
          },
          timeout_ms: {
            type: "integer",
            description: "Optional timeout in milliseconds (max 120000).",
          },
        },
        required: ["command"],
      },
    },
  },
];

interface OpenAIChatToolCall {
  readonly id: string;
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly arguments: string;
  };
}

type OpenAIChatMessage =
  | { readonly role: "system" | "user"; readonly content: string }
  | {
      readonly role: "assistant";
      readonly content: string | null;
      readonly tool_calls?: ReadonlyArray<OpenAIChatToolCall>;
    }
  | { readonly role: "tool"; readonly tool_call_id: string; readonly content: string };

interface ToolExecutionResult {
  readonly ok: boolean;
  readonly toolOutputText: string;
  readonly fileChange?: {
    readonly fileName: string;
    readonly operation: string;
    readonly additions?: number;
    readonly deletions?: number;
  };
  readonly searchResults?: ReadonlyArray<OrchestrationV2FileSearchResult>;
  readonly commandResult?: {
    readonly input: string;
    readonly output: string;
    readonly exitCode?: number;
  };
}

function listFilesContained(
  canonicalCwd: string,
  rootPath: string,
  maxEntries: number,
): ReadonlyArray<string> {
  const entries: Array<string> = [];
  const queue: Array<string> = [rootPath];

  while (queue.length > 0 && entries.length < maxEntries) {
    const dir = queue.shift()!;
    let children: ReadonlyArray<NodeFS.Dirent>;
    try {
      children = NodeFS.readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      );
    } catch {
      continue;
    }
    for (const child of children) {
      if (entries.length >= maxEntries) break;
      if (IGNORED_WALK_DIRS.has(child.name)) continue;
      const fullPath = NodePath.join(dir, child.name);
      if (child.isSymbolicLink()) {
        try {
          const real = NodeFS.realpathSync(fullPath);
          if (!isContainedWithin(canonicalCwd, real)) continue;
        } catch {
          continue;
        }
      }
      const rel = NodePath.relative(canonicalCwd, fullPath);
      if (child.isDirectory()) {
        entries.push(`${rel}/`);
        queue.push(fullPath);
      } else if (child.isFile()) {
        entries.push(rel);
      }
    }
  }
  return entries;
}

function searchFilesContained(
  canonicalCwd: string,
  rootPath: string,
  pattern: string,
  maxResults: number,
): ReadonlyArray<OrchestrationV2FileSearchResult> {
  let matcher: RegExp | null = null;
  try {
    matcher = new RegExp(pattern);
  } catch {
    matcher = null;
  }

  const results: Array<OrchestrationV2FileSearchResult> = [];
  const stack: Array<string> = [rootPath];

  while (stack.length > 0 && results.length < maxResults) {
    const current = stack.pop()!;
    let stat: NodeFS.Stats;
    try {
      stat = NodeFS.statSync(current);
    } catch {
      continue;
    }
    if (stat.isDirectory()) {
      let children: ReadonlyArray<NodeFS.Dirent>;
      try {
        children = NodeFS.readdirSync(current, { withFileTypes: true }).sort((a, b) =>
          b.name.localeCompare(a.name),
        );
      } catch {
        continue;
      }
      for (const child of children) {
        if (IGNORED_WALK_DIRS.has(child.name)) continue;
        const full = NodePath.join(current, child.name);
        if (child.isSymbolicLink()) {
          try {
            if (!isContainedWithin(canonicalCwd, NodeFS.realpathSync(full))) continue;
          } catch {
            continue;
          }
        }
        stack.push(full);
      }
      continue;
    }
    if (!stat.isFile() || stat.size > MAX_SEARCH_FILE_BYTES) continue;
    let buffer: Buffer;
    try {
      buffer = NodeFS.readFileSync(current);
    } catch {
      continue;
    }
    if (buffer.includes(0)) continue;
    const lines = buffer.toString("utf8").split(/\r?\n/);
    const fileName = NodePath.relative(canonicalCwd, current) || ".";
    for (let idx = 0; idx < lines.length && results.length < maxResults; idx++) {
      const lineText = lines[idx]!;
      const matched = matcher ? matcher.test(lineText) : lineText.includes(pattern);
      if (!matched) continue;
      results.push({
        fileName,
        line: PositiveInt.make(idx + 1),
        preview: lineText.slice(0, 240),
      });
    }
  }
  return results;
}

async function runCodingTool(input: {
  readonly name: string;
  readonly rawArguments: string;
  readonly cwd: string;
  readonly platform: NodeJS.Platform;
  readonly hostEnv: NodeJS.ProcessEnv;
  readonly abortSignal: AbortSignal;
}): Promise<ToolExecutionResult> {
  const parsedArgsOption =
    input.rawArguments.trim().length === 0
      ? Option.some({} as unknown)
      : decodeJsonUnknown(input.rawArguments);
  if (Option.isNone(parsedArgsOption)) {
    return {
      ok: false,
      toolOutputText: JSON.stringify({ error: `Invalid JSON arguments for tool '${input.name}'.` }),
    };
  }
  const rawArgs = parsedArgsOption.value;

  switch (input.name) {
    case "read_file": {
      const args = decodeReadFileArgs(rawArgs);
      if (Option.isNone(args)) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({ error: "read_file requires { path }." }),
        };
      }
      const resolved = resolveContainedPath(input.cwd, args.value.path);
      if (!resolved.ok) {
        return { ok: false, toolOutputText: JSON.stringify({ error: resolved.error }) };
      }
      try {
        const stat = NodeFS.statSync(resolved.resolvedPath);
        if (!stat.isFile()) {
          return {
            ok: false,
            toolOutputText: JSON.stringify({
              error: `'${resolved.relativePath}' is not a regular file.`,
            }),
          };
        }
        const raw = NodeFS.readFileSync(resolved.resolvedPath);
        const clipped =
          raw.length > MAX_READ_FILE_BYTES ? raw.subarray(0, MAX_READ_FILE_BYTES) : raw;
        const allLines = clipped.toString("utf8").split(/\r?\n/);
        const start = Math.max(1, Math.floor(args.value.start_line ?? 1));
        const end = Math.min(
          allLines.length,
          Math.max(start, Math.floor(args.value.end_line ?? allLines.length)),
        );
        const content = allLines.slice(start - 1, end).join("\n");
        return {
          ok: true,
          toolOutputText: JSON.stringify({
            path: resolved.relativePath,
            start_line: start,
            end_line: end,
            total_lines: allLines.length,
            truncated: raw.length > MAX_READ_FILE_BYTES,
            content,
          }),
        };
      } catch (error) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    }

    case "write_file": {
      const args = decodeWriteFileArgs(rawArgs);
      if (Option.isNone(args)) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({ error: "write_file requires { path, content }." }),
        };
      }
      const resolved = resolveContainedPath(input.cwd, args.value.path, { allowMissing: true });
      if (!resolved.ok) {
        return { ok: false, toolOutputText: JSON.stringify({ error: resolved.error }) };
      }
      try {
        const existed = NodeFS.existsSync(resolved.resolvedPath);
        NodeFS.mkdirSync(NodePath.dirname(resolved.resolvedPath), { recursive: true });
        const reverified = resolveContainedPath(input.cwd, args.value.path, { allowMissing: true });
        if (!reverified.ok) {
          return { ok: false, toolOutputText: JSON.stringify({ error: reverified.error }) };
        }
        NodeFS.writeFileSync(reverified.resolvedPath, args.value.content, "utf8");
        const lineCount = args.value.content.split(/\r?\n/).length;
        return {
          ok: true,
          toolOutputText: JSON.stringify({
            ok: true,
            path: reverified.relativePath,
            bytes: Buffer.byteLength(args.value.content, "utf8"),
          }),
          fileChange: {
            fileName: reverified.relativePath,
            operation: existed ? "update" : "create",
            additions: lineCount,
          },
        };
      } catch (error) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    }

    case "edit_file": {
      const args = decodeEditFileArgs(rawArgs);
      if (Option.isNone(args)) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({
            error: "edit_file requires { path, old_text, new_text }.",
          }),
        };
      }
      if (args.value.old_text.length === 0) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({ error: "old_text must not be empty." }),
        };
      }
      const resolved = resolveContainedPath(input.cwd, args.value.path);
      if (!resolved.ok) {
        return { ok: false, toolOutputText: JSON.stringify({ error: resolved.error }) };
      }
      try {
        const existing = NodeFS.readFileSync(resolved.resolvedPath, "utf8");
        const idx = existing.indexOf(args.value.old_text);
        if (idx === -1) {
          return {
            ok: false,
            toolOutputText: JSON.stringify({
              error: `old_text not found in '${resolved.relativePath}'.`,
            }),
          };
        }
        const updated =
          existing.slice(0, idx) +
          args.value.new_text +
          existing.slice(idx + args.value.old_text.length);
        NodeFS.writeFileSync(resolved.resolvedPath, updated, "utf8");
        return {
          ok: true,
          toolOutputText: JSON.stringify({ ok: true, path: resolved.relativePath }),
          fileChange: {
            fileName: resolved.relativePath,
            operation: "update",
            additions: args.value.new_text.split(/\r?\n/).length,
            deletions: args.value.old_text.split(/\r?\n/).length,
          },
        };
      } catch (error) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({
            error: error instanceof Error ? error.message : String(error),
          }),
        };
      }
    }

    case "list_files": {
      const args = decodeListFilesArgs(rawArgs);
      if (Option.isNone(args)) {
        return { ok: false, toolOutputText: JSON.stringify({ error: "Invalid list_files args." }) };
      }
      const resolved = resolveContainedPath(input.cwd, args.value.path?.trim() || ".");
      if (!resolved.ok) {
        return { ok: false, toolOutputText: JSON.stringify({ error: resolved.error }) };
      }
      const limit = Math.min(
        MAX_LIST_LIMIT,
        Math.max(1, Math.floor(args.value.max_entries ?? DEFAULT_LIST_LIMIT)),
      );
      const entries = listFilesContained(resolved.canonicalCwd, resolved.resolvedPath, limit);
      return {
        ok: true,
        toolOutputText: JSON.stringify({ path: resolved.relativePath, entries }),
      };
    }

    case "search_files": {
      const args = decodeSearchFilesArgs(rawArgs);
      if (Option.isNone(args) || args.value.pattern.length === 0) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({ error: "search_files requires a non-empty pattern." }),
        };
      }
      const resolved = resolveContainedPath(input.cwd, args.value.path?.trim() || ".");
      if (!resolved.ok) {
        return { ok: false, toolOutputText: JSON.stringify({ error: resolved.error }) };
      }
      const limit = Math.min(
        MAX_SEARCH_LIMIT,
        Math.max(1, Math.floor(args.value.max_results ?? DEFAULT_SEARCH_LIMIT)),
      );
      const results = searchFilesContained(
        resolved.canonicalCwd,
        resolved.resolvedPath,
        args.value.pattern,
        limit,
      );
      return {
        ok: true,
        toolOutputText: JSON.stringify({ pattern: args.value.pattern, results }),
        searchResults: results,
      };
    }

    case "run_command": {
      const args = decodeRunCommandArgs(rawArgs);
      if (Option.isNone(args) || args.value.command.trim().length === 0) {
        return {
          ok: false,
          toolOutputText: JSON.stringify({ error: "run_command requires a non-empty command." }),
        };
      }
      let executable = args.value.command.trim();
      let execArgs = [...(args.value.args ?? [])];
      if (args.value.args === undefined && /\s/.test(executable)) {
        const tokens = splitCommandLineTokens(executable);
        if (tokens.length === 0) {
          return {
            ok: false,
            toolOutputText: JSON.stringify({ error: "run_command requires a valid executable." }),
          };
        }
        executable = tokens[0]!;
        execArgs = tokens.slice(1);
      }
      const timeoutMs = Math.min(
        MAX_COMMAND_TIMEOUT_MS,
        Math.max(1_000, Math.floor(args.value.timeout_ms ?? DEFAULT_COMMAND_TIMEOUT_MS)),
      );
      const displayInput = [executable, ...execArgs].join(" ");
      const result = await executeSandboxedCommand({
        command: executable,
        args: execArgs,
        cwd: input.cwd,
        timeoutMs,
        platform: input.platform,
        hostEnv: input.hostEnv,
        abortSignal: input.abortSignal,
      });
      const ok = !result.timedOut && !result.aborted && result.exitCode === 0;
      return {
        ok,
        toolOutputText: JSON.stringify({
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          aborted: result.aborted,
          output: result.output,
        }),
        commandResult: {
          input: displayInput,
          output: result.output,
          ...(result.exitCode === null ? {} : { exitCode: result.exitCode }),
        },
      };
    }

    default:
      return {
        ok: false,
        toolOutputText: JSON.stringify({ error: `Unknown tool '${input.name}'.` }),
      };
  }
}

interface StreamedRoundResult {
  readonly content: string;
  readonly reasoning: string;
  readonly toolCalls: ReadonlyArray<OpenAIChatToolCall>;
  readonly executedModel?: string;
  readonly inputTokens?: number;
  readonly outputTokens?: number;
}

interface AccumulatedToolCall {
  id: string;
  name: string;
  arguments: string;
}

async function streamChatCompletionRound(input: {
  readonly baseUrl: string;
  readonly apiKey: string | undefined;
  readonly model: string;
  readonly messages: ReadonlyArray<OpenAIChatMessage>;
  readonly abortSignal: AbortSignal;
  readonly onTextDelta: (fullText: string) => Promise<void>;
  readonly onReasoningDelta: (fullReasoning: string) => Promise<void>;
}): Promise<StreamedRoundResult> {
  const response = await globalThis.fetch(`${input.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      ...authHeaders(input.apiKey),
    },
    body: JSON.stringify({
      model: input.model,
      stream: true,
      messages: input.messages,
      tools: OLLAMA_TOOL_DEFINITIONS,
      tool_choice: "auto",
    }),
    signal: input.abortSignal,
    redirect: "error",
  });

  if (!response.ok) {
    const bodyText = await response.text().catch(() => "");
    const snippet = bodyText.trim().slice(0, 512);
    throw new Error(
      `Ollama chat completions returned HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`,
    );
  }

  let content = "";
  let reasoning = "";
  let executedModel: string | undefined;
  let inputTokens: number | undefined;
  let outputTokens: number | undefined;
  const toolCallsByIndex = new Map<number, AccumulatedToolCall>();

  const applyChunk = async (rawPayload: unknown) => {
    const decoded = decodeOpenAIStreamChunk(rawPayload);
    if (Option.isNone(decoded)) return;
    const chunk = decoded.value;
    if (chunk.model?.trim()) {
      executedModel = chunk.model.trim();
    }
    if (chunk.usage) {
      if (typeof chunk.usage.prompt_tokens === "number") inputTokens = chunk.usage.prompt_tokens;
      if (typeof chunk.usage.completion_tokens === "number")
        outputTokens = chunk.usage.completion_tokens;
    }
    const choice = chunk.choices?.[0];
    if (!choice) return;
    const piece = choice.delta ?? choice.message;
    if (!piece) return;

    const reasoningPiece = piece.reasoning_content ?? piece.reasoning ?? undefined;
    if (typeof reasoningPiece === "string" && reasoningPiece.length > 0) {
      reasoning += reasoningPiece;
      await input.onReasoningDelta(reasoning);
    }

    if (typeof piece.content === "string" && piece.content.length > 0) {
      content += piece.content;
      await input.onTextDelta(content);
    }

    if (piece.tool_calls) {
      for (const tc of piece.tool_calls) {
        const idx = tc.index ?? 0;
        const current = toolCallsByIndex.get(idx) ?? {
          id: tc.id || `call_${idx}_${NodeCrypto.randomUUID().slice(0, 8)}`,
          name: "",
          arguments: "",
        };
        if (tc.id) current.id = tc.id;
        if (tc.function?.name) current.name += tc.function.name;
        if (tc.function?.arguments) current.arguments += tc.function.arguments;
        toolCallsByIndex.set(idx, current);
      }
    }
  };

  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  if (contentType.includes("application/json") || !response.body) {
    const rawJson: unknown = await response.json();
    await applyChunk(rawJson);
  } else {
    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    const processLines = async (lines: ReadonlyArray<string>) => {
      for (const rawLine of lines) {
        const line = rawLine.replace(/\r$/, "");
        if (!line || line.startsWith(":")) continue;
        if (!line.startsWith("data:")) continue;
        const dataStr = line.slice(5).trim();
        if (!dataStr || dataStr === "[DONE]") continue;
        const parsed = decodeJsonUnknown(dataStr);
        if (Option.isSome(parsed)) {
          await applyChunk(parsed.value);
        }
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        await processLines(lines);
      }
      buffer += decoder.decode();
      if (buffer.length > 0) {
        await processLines(buffer.split("\n"));
      }
    } finally {
      reader.releaseLock();
    }
  }

  const toolCalls: Array<OpenAIChatToolCall> = [...toolCallsByIndex.entries()]
    .sort((a, b) => a[0] - b[0])
    .filter(([, tc]) => tc.name.trim().length > 0)
    .map(([, tc]) => ({
      id: tc.id,
      type: "function",
      function: {
        name: tc.name.trim(),
        arguments: tc.arguments,
      },
    }));

  return {
    content,
    reasoning,
    toolCalls,
    ...(executedModel ? { executedModel } : {}),
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
  };
}

function buildSystemPrompt(
  turnInput: ProviderAdapter.ProviderAdapterV2TurnInput,
  cwd: string,
): string {
  const parts = [
    `You are a local coding agent running inside T3 Code. Your workspace directory is: ${cwd}`,
    "Use the provided tools (read_file, write_file, edit_file, list_files, search_files, run_command) to inspect and modify files inside the workspace.",
    "All file paths must stay within the workspace root.",
  ];
  if (turnInput.runtimePolicy.interactionMode === "plan") {
    parts.push(
      "Interaction mode is 'plan': analyze and propose a clear plan before modifying files.",
    );
  }
  if (turnInput.appContext && turnInput.appContext.length > 0) {
    for (const ctx of turnInput.appContext) {
      parts.push(`<context key="${ctx.key}">${ctx.text}</context>`);
    }
  }
  return parts.join("\n\n");
}

function makeNativeRef(nativeId: string) {
  return {
    driver: OLLAMA_DRIVER_KIND,
    nativeId,
    strength: "strong" as const,
  };
}

function makeOllamaOrchestrationAdapter(input: {
  readonly instanceId: ProviderInstance["instanceId"];
  readonly config: OllamaConfig;
  readonly host: ProviderHost.ProviderHost["Service"];
  readonly deriveIds: IdAllocator.IdAllocatorV2Derive;
  readonly platform: NodeJS.Platform;
  readonly hostEnv: NodeJS.ProcessEnv;
}): ProviderAdapter.ProviderAdapterV2["Service"] {
  const baseUrl = normalizeBaseUrl(input.config.baseUrl);
  const apiKey = input.config.apiKey;

  return {
    instanceId: input.instanceId,
    driver: OLLAMA_DRIVER_KIND,
    getCapabilities: () => Effect.succeed(OLLAMA_PROVIDER_CAPABILITIES),
    planSelectionTransition: () => Effect.succeed(turnScopedSelectionTransition()),
    openSession: Effect.fn("OllamaAdapterV2.openSession")(function* (openInput) {
      const sessionScope = yield* Effect.scope;
      const pubsub = yield* Effect.acquireRelease(
        PubSub.unbounded<ProviderAdapter.ProviderAdapterV2Event>(),
        PubSub.shutdown,
      );
      const subscribers = new Set<
        Queue.Queue<ProviderAdapter.ProviderAdapterV2Event, Cause.Done>
      >();
      const threadStates = new Map<
        string,
        {
          providerThread: OrchestrationV2ProviderThread;
          history: Array<OpenAIChatMessage>;
          snapshotMessages: Array<OrchestrationV2ConversationMessage>;
        }
      >();
      const activeTurns = new Map<string, AbortController>();
      let sessionClosed = false;

      const emitEvent = Effect.fnUntraced(function* (
        event: ProviderAdapter.ProviderAdapterV2Event,
      ) {
        yield* PubSub.publish(pubsub, event);
        for (const queue of subscribers) {
          yield* Queue.offer(queue, event).pipe(Effect.ignore);
        }
      });

      const runEmit = Effect.runPromiseWith(yield* Effect.context<never>());
      const emitFromAsync = async (
        event: ProviderAdapter.ProviderAdapterV2Event,
      ): Promise<void> => {
        await runEmit(emitEvent(event));
      };

      const createdAt = yield* DateTime.now;
      let providerSession: OrchestrationV2ProviderSession = {
        id: openInput.providerSessionId,
        driver: OLLAMA_DRIVER_KIND,
        providerInstanceId: input.instanceId,
        status: "ready",
        cwd: openInput.runtimePolicy.cwd?.trim() || input.host.paths.cwd,
        model: openInput.modelSelection.model,
        capabilities: OLLAMA_PROVIDER_CAPABILITIES,
        createdAt,
        updatedAt: createdAt,
        lastError: null,
      };

      yield* Effect.addFinalizer(() =>
        Effect.gen(function* () {
          sessionClosed = true;
          for (const controller of activeTurns.values()) {
            controller.abort(new Error("Provider session closed"));
          }
          activeTurns.clear();
          for (const queue of subscribers) {
            yield* Queue.end(queue).pipe(Effect.ignore);
          }
          subscribers.clear();
        }),
      );

      const getOrCreateThreadState = (providerThread: OrchestrationV2ProviderThread) => {
        const existing = threadStates.get(providerThread.id);
        if (existing) {
          existing.providerThread = providerThread;
          return existing;
        }
        const created = {
          providerThread,
          history: [] as Array<OpenAIChatMessage>,
          snapshotMessages: [] as Array<OrchestrationV2ConversationMessage>,
        };
        threadStates.set(providerThread.id, created);
        return created;
      };

      const subscribeEvents: Effect.Effect<ProviderAdapter.ProviderAdapterV2EventSubscription> =
        Effect.gen(function* () {
          const queue = yield* Queue.unbounded<
            ProviderAdapter.ProviderAdapterV2Event,
            Cause.Done
          >();
          subscribers.add(queue);
          const close = Effect.gen(function* () {
            subscribers.delete(queue);
            yield* Queue.end(queue).pipe(Effect.ignore);
          });
          return {
            events: Stream.fromQueue(queue).pipe(Stream.ensuring(close)),
            close,
          } satisfies ProviderAdapter.ProviderAdapterV2EventSubscription;
        });

      return {
        instanceId: input.instanceId,
        driver: OLLAMA_DRIVER_KIND,
        providerSessionId: openInput.providerSessionId,
        providerSession,
        canResumeAfterRestart: false,
        events: Stream.fromPubSub(pubsub),
        subscribeEvents,
        ensureThread: Effect.fn("OllamaAdapterV2.ensureThread")(function* (ensureInput) {
          const now = yield* DateTime.now;
          if (ensureInput.existingProviderThread && !ensureInput.forceNewNativeThread) {
            const updated: OrchestrationV2ProviderThread = {
              ...ensureInput.existingProviderThread,
              providerSessionId: openInput.providerSessionId,
              status: "idle",
              updatedAt: now,
            };
            getOrCreateThreadState(updated);
            return updated;
          }
          const nativeThreadId = `ollama:${ensureInput.threadId}:${NodeCrypto.randomUUID()}`;
          const providerThreadId = input.deriveIds.providerThread({
            driver: OLLAMA_DRIVER_KIND,
            providerInstanceId: input.instanceId,
            nativeThreadId,
          });
          const created: OrchestrationV2ProviderThread = {
            id: providerThreadId,
            driver: OLLAMA_DRIVER_KIND,
            providerInstanceId: input.instanceId,
            providerSessionId: openInput.providerSessionId,
            appThreadId: ensureInput.threadId,
            ownerNodeId: null,
            nativeThreadRef: makeNativeRef(nativeThreadId),
            nativeConversationHeadRef: null,
            status: "idle",
            firstRunOrdinal: null,
            lastRunOrdinal: null,
            handoffIds: [],
            forkedFrom: null,
            createdAt: now,
            updatedAt: now,
          };
          getOrCreateThreadState(created);
          return created;
        }),
        resumeThread: Effect.fn("OllamaAdapterV2.resumeThread")(function* (resumeInput) {
          const now = yield* DateTime.now;
          const updated: OrchestrationV2ProviderThread = {
            ...resumeInput.providerThread,
            providerSessionId: openInput.providerSessionId,
            status: "idle",
            updatedAt: now,
          };
          getOrCreateThreadState(updated);
          return updated;
        }),
        injectHistory: (historyInput) =>
          Effect.sync(() => {
            const state = getOrCreateThreadState(historyInput.providerThread);
            if (state.history.length === 0) {
              for (const msg of historyInput.messages) {
                state.history.push({ role: msg.role, content: msg.text });
              }
            }
            return true;
          }),
        startTurn: Effect.fn("OllamaAdapterV2.startTurn")(function* (turnInput) {
          if (sessionClosed) {
            return yield* new ProviderAdapter.ProviderAdapterSessionStoppedError({
              driver: OLLAMA_DRIVER_KIND,
            });
          }

          const nativeTurnId = `turn:${turnInput.runId}`;
          const providerTurnId = input.deriveIds.providerTurn({
            driver: OLLAMA_DRIVER_KIND,
            nativeTurnId,
          });

          if (activeTurns.has(providerTurnId)) {
            return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: OLLAMA_DRIVER_KIND,
              threadId: turnInput.threadId,
              providerThreadId: turnInput.providerThread.id,
              runId: turnInput.runId,
              refusedBeforePrompt: true,
            });
          }

          const startedAt = yield* DateTime.now;
          const threadState = getOrCreateThreadState(turnInput.providerThread);
          const turnCwd = turnInput.runtimePolicy.cwd?.trim() || providerSession.cwd;
          const selectedModel =
            turnInput.modelSelection.model.trim() || input.config.defaultModel?.trim() || "";

          if (!selectedModel) {
            return yield* new ProviderAdapter.ProviderAdapterTurnStartError({
              driver: OLLAMA_DRIVER_KIND,
              threadId: turnInput.threadId,
              providerThreadId: turnInput.providerThread.id,
              runId: turnInput.runId,
              refusedBeforePrompt: true,
              cause: new Error("No Ollama model selected."),
            });
          }

          const abortController = new AbortController();
          activeTurns.set(providerTurnId, abortController);

          const baseTurn: OrchestrationV2ProviderTurn = {
            id: providerTurnId,
            providerThreadId: turnInput.providerThread.id,
            nodeId: turnInput.rootNodeId,
            runAttemptId: turnInput.attemptId,
            nativeTurnRef: makeNativeRef(nativeTurnId),
            ordinal: PositiveInt.make(Math.max(1, turnInput.providerTurnOrdinal)),
            status: "running",
            startedAt,
            completedAt: null,
          };

          const runningThread: OrchestrationV2ProviderThread = {
            ...threadState.providerThread,
            providerSessionId: openInput.providerSessionId,
            status: "active",
            firstRunOrdinal:
              threadState.providerThread.firstRunOrdinal ??
              PositiveInt.make(Math.max(1, turnInput.runOrdinal)),
            lastRunOrdinal: PositiveInt.make(Math.max(1, turnInput.runOrdinal)),
            updatedAt: startedAt,
          };
          threadState.providerThread = runningThread;

          providerSession = {
            ...providerSession,
            status: "running",
            model: selectedModel,
            updatedAt: startedAt,
          };

          yield* emitEvent({
            type: "provider_session.updated",
            driver: OLLAMA_DRIVER_KIND,
            providerSession,
          });
          yield* emitEvent({
            type: "provider_thread.updated",
            driver: OLLAMA_DRIVER_KIND,
            providerThread: runningThread,
          });
          yield* emitEvent({
            type: "provider_turn.updated",
            driver: OLLAMA_DRIVER_KIND,
            threadId: turnInput.threadId,
            providerTurn: baseTurn,
          });

          const userMessageText = turnInput.message.text;
          const userNow = yield* DateTime.now;
          threadState.snapshotMessages.push({
            id: turnInput.message.messageId,
            threadId: turnInput.threadId,
            runId: turnInput.runId,
            nodeId: turnInput.rootNodeId,
            role: "user",
            text: userMessageText,
            attachments: [...turnInput.message.attachments],
            streaming: false,
            createdBy: turnInput.message.createdBy,
            creationSource: turnInput.message.creationSource,
            createdAt: userNow,
            updatedAt: userNow,
          });

          const conversation: Array<OpenAIChatMessage> = [
            { role: "system", content: buildSystemPrompt(turnInput, turnCwd) },
            ...threadState.history,
            { role: "user", content: userMessageText },
          ];
          threadState.history.push({ role: "user", content: userMessageText });

          let itemOrdinalCounter = 1;
          const nextOrdinal = () => NonNegativeInt.make(itemOrdinalCounter++);
          let totalInputTokens = 0;
          let totalOutputTokens = 0;
          let lastExecutedModel = selectedModel;

          const runTurnLoop = async (): Promise<void> => {
            try {
              let completedNormally = false;
              let hitRoundLimit = false;

              for (let round = 0; round < MAX_TOOL_LOOP_ROUNDS; round++) {
                if (abortController.signal.aborted) break;

                const roundId = `${nativeTurnId}:round:${round}`;
                const msgNativeId = `${roundId}:assistant`;
                const reasoningNativeId = `${roundId}:reasoning`;
                const roundStartedAt = DateTime.makeUnsafe(Date.now());

                const msgNodeId = input.deriveIds.nodeFromProviderItem({
                  driver: OLLAMA_DRIVER_KIND,
                  nativeItemId: msgNativeId,
                });
                const msgId = input.deriveIds.messageFromProviderItem({
                  driver: OLLAMA_DRIVER_KIND,
                  nativeItemId: msgNativeId,
                });
                const msgTurnItemId = input.deriveIds.turnItemFromProviderItem({
                  driver: OLLAMA_DRIVER_KIND,
                  nativeItemId: msgNativeId,
                });
                let msgOrdinal: typeof NonNegativeInt.Type | undefined;
                let msgNodeEmitted = false;

                const reasoningNodeId = input.deriveIds.nodeFromProviderItem({
                  driver: OLLAMA_DRIVER_KIND,
                  nativeItemId: reasoningNativeId,
                });
                const reasoningTurnItemId = input.deriveIds.turnItemFromProviderItem({
                  driver: OLLAMA_DRIVER_KIND,
                  nativeItemId: reasoningNativeId,
                });
                let reasoningOrdinal: typeof NonNegativeInt.Type | undefined;
                let reasoningNodeEmitted = false;

                const emitReasoning = async (text: string, streaming: boolean) => {
                  const now = DateTime.makeUnsafe(Date.now());
                  if (reasoningOrdinal === undefined) reasoningOrdinal = nextOrdinal();
                  if (!reasoningNodeEmitted || !streaming) {
                    reasoningNodeEmitted = true;
                    await emitFromAsync({
                      type: "node.updated",
                      driver: OLLAMA_DRIVER_KIND,
                      node: {
                        id: reasoningNodeId,
                        threadId: turnInput.threadId,
                        runId: turnInput.runId,
                        parentNodeId: turnInput.rootNodeId,
                        rootNodeId: turnInput.rootNodeId,
                        kind: "reasoning",
                        status: streaming ? "running" : "completed",
                        countsForRun: false,
                        providerThreadId: runningThread.id,
                        providerTurnId,
                        nativeItemRef: makeNativeRef(reasoningNativeId),
                        runtimeRequestId: null,
                        checkpointScopeId: null,
                        startedAt: roundStartedAt,
                        completedAt: streaming ? null : now,
                      },
                    });
                  }
                  await emitFromAsync({
                    type: "turn_item.updated",
                    driver: OLLAMA_DRIVER_KIND,
                    turnItem: {
                      id: reasoningTurnItemId,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: reasoningNodeId,
                      providerThreadId: runningThread.id,
                      providerTurnId,
                      nativeItemRef: makeNativeRef(reasoningNativeId),
                      parentItemId: null,
                      ordinal: reasoningOrdinal,
                      status: streaming ? "running" : "completed",
                      title: null,
                      startedAt: roundStartedAt,
                      completedAt: streaming ? null : now,
                      updatedAt: now,
                      type: "reasoning",
                      text,
                      streaming,
                    },
                  });
                };

                const emitAssistantMessage = async (
                  text: string,
                  streaming: boolean,
                  isFinalAnswer: boolean,
                ) => {
                  const now = DateTime.makeUnsafe(Date.now());
                  if (msgOrdinal === undefined) msgOrdinal = nextOrdinal();
                  if (!msgNodeEmitted || !streaming) {
                    msgNodeEmitted = true;
                    await emitFromAsync({
                      type: "node.updated",
                      driver: OLLAMA_DRIVER_KIND,
                      node: {
                        id: msgNodeId,
                        threadId: turnInput.threadId,
                        runId: turnInput.runId,
                        parentNodeId: turnInput.rootNodeId,
                        rootNodeId: turnInput.rootNodeId,
                        kind: "assistant_message",
                        status: streaming ? "running" : "completed",
                        countsForRun: false,
                        providerThreadId: runningThread.id,
                        providerTurnId,
                        nativeItemRef: makeNativeRef(msgNativeId),
                        runtimeRequestId: null,
                        checkpointScopeId: null,
                        startedAt: roundStartedAt,
                        completedAt: streaming ? null : now,
                      },
                    });
                  }
                  const message: OrchestrationV2ConversationMessage = {
                    createdBy: "agent",
                    creationSource: "provider",
                    id: msgId,
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: msgNodeId,
                    role: "assistant",
                    text,
                    attachments: [],
                    streaming,
                    createdAt: roundStartedAt,
                    updatedAt: now,
                  };
                  await emitFromAsync({
                    type: "message.updated",
                    driver: OLLAMA_DRIVER_KIND,
                    message,
                  });
                  await emitFromAsync({
                    type: "turn_item.updated",
                    driver: OLLAMA_DRIVER_KIND,
                    turnItem: {
                      id: msgTurnItemId,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: msgNodeId,
                      providerThreadId: runningThread.id,
                      providerTurnId,
                      nativeItemRef: makeNativeRef(msgNativeId),
                      parentItemId: null,
                      ordinal: msgOrdinal,
                      status: streaming ? "running" : "completed",
                      title: null,
                      startedAt: roundStartedAt,
                      completedAt: streaming ? null : now,
                      updatedAt: now,
                      type: "assistant_message",
                      ...(isFinalAnswer
                        ? { phase: "final_answer" as const }
                        : { phase: "commentary" as const }),
                      messageId: msgId,
                      text,
                      streaming,
                    },
                  });
                  if (!streaming) {
                    threadState.snapshotMessages.push(message);
                  }
                };

                const roundResult = await streamChatCompletionRound({
                  baseUrl,
                  apiKey,
                  model: selectedModel,
                  messages: conversation,
                  abortSignal: abortController.signal,
                  onTextDelta: (fullText) => emitAssistantMessage(fullText, true, false),
                  onReasoningDelta: (fullReasoning) => emitReasoning(fullReasoning, true),
                });

                if (roundResult.executedModel) lastExecutedModel = roundResult.executedModel;
                if (roundResult.inputTokens !== undefined)
                  totalInputTokens += roundResult.inputTokens;
                if (roundResult.outputTokens !== undefined)
                  totalOutputTokens += roundResult.outputTokens;

                if (roundResult.reasoning.length > 0) {
                  await emitReasoning(roundResult.reasoning, false);
                }

                const hasTools = roundResult.toolCalls.length > 0;
                if (roundResult.content.length > 0 || !hasTools) {
                  await emitAssistantMessage(roundResult.content, false, !hasTools);
                }

                if (!hasTools) {
                  const assistantEntry: OpenAIChatMessage = {
                    role: "assistant",
                    content: roundResult.content,
                  };
                  conversation.push(assistantEntry);
                  threadState.history.push(assistantEntry);
                  completedNormally = true;
                  break;
                }

                const assistantToolEntry: OpenAIChatMessage = {
                  role: "assistant",
                  content: roundResult.content || null,
                  tool_calls: roundResult.toolCalls,
                };
                conversation.push(assistantToolEntry);
                threadState.history.push(assistantToolEntry);

                for (const toolCall of roundResult.toolCalls) {
                  if (abortController.signal.aborted) break;
                  const toolNativeId = `${roundId}:tool:${toolCall.id}`;
                  const toolNodeId = input.deriveIds.nodeFromProviderItem({
                    driver: OLLAMA_DRIVER_KIND,
                    nativeItemId: toolNativeId,
                  });
                  const toolTurnItemId = input.deriveIds.turnItemFromProviderItem({
                    driver: OLLAMA_DRIVER_KIND,
                    nativeItemId: toolNativeId,
                  });
                  const toolOrdinal = nextOrdinal();
                  const toolStartedAt = DateTime.makeUnsafe(Date.now());
                  const parsedToolInput = Option.getOrElse(
                    decodeJsonUnknown(toolCall.function.arguments),
                    () => toolCall.function.arguments,
                  );

                  const emitToolNode = (
                    status: OrchestrationV2ExecutionNode["status"],
                    completedAt: DateTime.Utc | null,
                  ) =>
                    emitFromAsync({
                      type: "node.updated",
                      driver: OLLAMA_DRIVER_KIND,
                      node: {
                        id: toolNodeId,
                        threadId: turnInput.threadId,
                        runId: turnInput.runId,
                        parentNodeId: turnInput.rootNodeId,
                        rootNodeId: turnInput.rootNodeId,
                        kind: "tool_call",
                        status,
                        countsForRun: false,
                        providerThreadId: runningThread.id,
                        providerTurnId,
                        nativeItemRef: makeNativeRef(toolNativeId),
                        runtimeRequestId: null,
                        checkpointScopeId: null,
                        startedAt: toolStartedAt,
                        completedAt,
                      },
                    });

                  await emitToolNode("running", null);
                  await emitFromAsync({
                    type: "turn_item.updated",
                    driver: OLLAMA_DRIVER_KIND,
                    turnItem: {
                      id: toolTurnItemId,
                      threadId: turnInput.threadId,
                      runId: turnInput.runId,
                      nodeId: toolNodeId,
                      providerThreadId: runningThread.id,
                      providerTurnId,
                      nativeItemRef: makeNativeRef(toolNativeId),
                      parentItemId: null,
                      ordinal: toolOrdinal,
                      status: "running",
                      title: toolCall.function.name,
                      startedAt: toolStartedAt,
                      completedAt: null,
                      updatedAt: toolStartedAt,
                      type: "dynamic_tool",
                      toolName: toolCall.function.name,
                      input: parsedToolInput,
                    },
                  });

                  const toolResult = await runCodingTool({
                    name: toolCall.function.name,
                    rawArguments: toolCall.function.arguments,
                    cwd: turnCwd,
                    platform: input.platform,
                    hostEnv: input.hostEnv,
                    abortSignal: abortController.signal,
                  });

                  const toolCompletedAt = DateTime.makeUnsafe(Date.now());
                  const finalToolStatus = abortController.signal.aborted
                    ? ("interrupted" as const)
                    : toolResult.ok
                      ? ("completed" as const)
                      : ("failed" as const);

                  await emitToolNode(finalToolStatus, toolCompletedAt);

                  const baseItemFields = {
                    id: toolTurnItemId,
                    threadId: turnInput.threadId,
                    runId: turnInput.runId,
                    nodeId: toolNodeId,
                    providerThreadId: runningThread.id,
                    providerTurnId,
                    nativeItemRef: makeNativeRef(toolNativeId),
                    parentItemId: null,
                    ordinal: toolOrdinal,
                    status: finalToolStatus,
                    title: toolCall.function.name,
                    startedAt: toolStartedAt,
                    completedAt: toolCompletedAt,
                    updatedAt: toolCompletedAt,
                  };

                  let turnItem: OrchestrationV2TurnItem;
                  if (toolResult.fileChange) {
                    turnItem = {
                      ...baseItemFields,
                      type: "file_change",
                      fileName: toolResult.fileChange.fileName,
                      ...(toolResult.fileChange.additions !== undefined
                        ? { additions: NonNegativeInt.make(toolResult.fileChange.additions) }
                        : {}),
                      ...(toolResult.fileChange.deletions !== undefined
                        ? { deletions: NonNegativeInt.make(toolResult.fileChange.deletions) }
                        : {}),
                      changes: [
                        {
                          operation: toolResult.fileChange.operation,
                          path: toolResult.fileChange.fileName,
                        },
                      ],
                    };
                  } else if (toolResult.searchResults) {
                    turnItem = {
                      ...baseItemFields,
                      type: "file_search",
                      results: [...toolResult.searchResults],
                    };
                  } else if (toolResult.commandResult) {
                    turnItem = {
                      ...baseItemFields,
                      type: "command_execution",
                      input: toolResult.commandResult.input,
                      output: toolResult.commandResult.output,
                      ...(toolResult.commandResult.exitCode !== undefined
                        ? { exitCode: toolResult.commandResult.exitCode }
                        : {}),
                      outputIndicatesFailure: !toolResult.ok,
                    };
                  } else {
                    turnItem = {
                      ...baseItemFields,
                      type: "dynamic_tool",
                      toolName: toolCall.function.name,
                      input: parsedToolInput,
                      output: Option.getOrElse(
                        decodeJsonUnknown(toolResult.toolOutputText),
                        () => toolResult.toolOutputText,
                      ),
                    };
                  }

                  await emitFromAsync({
                    type: "turn_item.updated",
                    driver: OLLAMA_DRIVER_KIND,
                    turnItem,
                  });

                  const toolMessage: OpenAIChatMessage = {
                    role: "tool",
                    tool_call_id: toolCall.id,
                    content: toolResult.toolOutputText,
                  };
                  conversation.push(toolMessage);
                  threadState.history.push(toolMessage);
                }

                if (round === MAX_TOOL_LOOP_ROUNDS - 1 && !abortController.signal.aborted) {
                  hitRoundLimit = true;
                }
              }

              const endedAt = DateTime.makeUnsafe(Date.now());
              activeTurns.delete(providerTurnId);

              const turnTokenUsage =
                totalInputTokens > 0 || totalOutputTokens > 0
                  ? {
                      usageScope: "main_agent" as const,
                      usageStatus: "complete" as const,
                      inputTokens: NonNegativeInt.make(totalInputTokens),
                      outputTokens: NonNegativeInt.make(totalOutputTokens),
                      hasSubagents: false,
                      models: [lastExecutedModel],
                    }
                  : undefined;

              const finalStatus = abortController.signal.aborted
                ? ("interrupted" as const)
                : hitRoundLimit && !completedNormally
                  ? ("failed" as const)
                  : ("completed" as const);

              providerSession = {
                ...providerSession,
                status: sessionClosed ? "stopped" : "ready",
                updatedAt: endedAt,
              };
              await emitFromAsync({
                type: "provider_session.updated",
                driver: OLLAMA_DRIVER_KIND,
                providerSession,
              });

              const settledThread: OrchestrationV2ProviderThread = {
                ...runningThread,
                status: "idle",
                updatedAt: endedAt,
              };
              threadState.providerThread = settledThread;
              await emitFromAsync({
                type: "provider_thread.updated",
                driver: OLLAMA_DRIVER_KIND,
                providerThread: settledThread,
              });

              await emitFromAsync({
                type: "provider_turn.updated",
                driver: OLLAMA_DRIVER_KIND,
                threadId: turnInput.threadId,
                providerTurn: {
                  ...baseTurn,
                  status: finalStatus,
                  completedAt: endedAt,
                  model: lastExecutedModel,
                  ...(turnTokenUsage ? { turnTokenUsage } : {}),
                },
              });

              if (finalStatus === "failed") {
                await emitFromAsync({
                  type: "turn.terminal",
                  driver: OLLAMA_DRIVER_KIND,
                  providerThreadId: settledThread.id,
                  providerTurnId,
                  runOrdinal: PositiveInt.make(Math.max(1, turnInput.runOrdinal)),
                  failureItemOrdinal: PositiveInt.make(Math.max(1, itemOrdinalCounter)),
                  status: "failed",
                  failure: makeProviderFailure({
                    class: "provider_error",
                    message: `Reached maximum tool-call rounds (${MAX_TOOL_LOOP_ROUNDS}).`,
                  }),
                  threadDisposition: "reusable",
                });
              } else {
                await emitFromAsync({
                  type: "turn.terminal",
                  driver: OLLAMA_DRIVER_KIND,
                  providerThreadId: settledThread.id,
                  providerTurnId,
                  runOrdinal: PositiveInt.make(Math.max(1, turnInput.runOrdinal)),
                  status: finalStatus,
                  failure: null,
                  threadDisposition: "reusable",
                });
              }
            } catch (error) {
              activeTurns.delete(providerTurnId);
              const endedAt = DateTime.makeUnsafe(Date.now());
              const interrupted = abortController.signal.aborted;
              const settledStatus = interrupted ? ("interrupted" as const) : ("failed" as const);

              providerSession = {
                ...providerSession,
                status: sessionClosed ? "stopped" : "ready",
                updatedAt: endedAt,
              };
              await emitFromAsync({
                type: "provider_session.updated",
                driver: OLLAMA_DRIVER_KIND,
                providerSession,
              }).catch(() => undefined);

              const settledThread: OrchestrationV2ProviderThread = {
                ...runningThread,
                status: "idle",
                updatedAt: endedAt,
              };
              threadState.providerThread = settledThread;
              await emitFromAsync({
                type: "provider_thread.updated",
                driver: OLLAMA_DRIVER_KIND,
                providerThread: settledThread,
              }).catch(() => undefined);

              await emitFromAsync({
                type: "provider_turn.updated",
                driver: OLLAMA_DRIVER_KIND,
                threadId: turnInput.threadId,
                providerTurn: {
                  ...baseTurn,
                  status: settledStatus,
                  completedAt: endedAt,
                },
              }).catch(() => undefined);

              if (interrupted) {
                await emitFromAsync({
                  type: "turn.terminal",
                  driver: OLLAMA_DRIVER_KIND,
                  providerThreadId: settledThread.id,
                  providerTurnId,
                  runOrdinal: PositiveInt.make(Math.max(1, turnInput.runOrdinal)),
                  status: "interrupted",
                  failure: null,
                  threadDisposition: "reusable",
                }).catch(() => undefined);
              } else {
                const detail = error instanceof Error ? error.message : String(error);
                await emitFromAsync({
                  type: "turn.terminal",
                  driver: OLLAMA_DRIVER_KIND,
                  providerThreadId: settledThread.id,
                  providerTurnId,
                  runOrdinal: PositiveInt.make(Math.max(1, turnInput.runOrdinal)),
                  failureItemOrdinal: PositiveInt.make(Math.max(1, itemOrdinalCounter)),
                  status: "failed",
                  failure: makeProviderFailure({
                    class: "provider_error",
                    message: detail || "Ollama turn failed.",
                  }),
                  threadDisposition: "reusable",
                }).catch(() => undefined);
              }
            }
          };

          yield* Effect.promise(runTurnLoop).pipe(
            Effect.onInterrupt(() =>
              Effect.sync(() => {
                abortController.abort(new Error("Turn fiber interrupted"));
              }),
            ),
            Effect.ignoreCause({ log: true }),
            Effect.forkIn(sessionScope),
            Effect.asVoid,
          );
        }),
        steerTurn: (steerInput) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterSteerRunUnsupportedError({
              driver: OLLAMA_DRIVER_KIND,
              providerThreadId: steerInput.providerThread.id,
            }),
          ),
        interruptTurn: (interruptInput) =>
          Effect.sync(() => {
            const controller = activeTurns.get(interruptInput.providerTurnId);
            if (controller) {
              controller.abort(new Error("Turn interrupted"));
            }
          }),
        respondToRuntimeRequest: () => Effect.void,
        readThreadSnapshot: (readInput) =>
          Effect.sync(() => {
            const state = threadStates.get(readInput.providerThread.id);
            return {
              providerThread: state?.providerThread ?? readInput.providerThread,
              messages: state ? [...state.snapshotMessages] : [],
              runtimeRequests: [],
            };
          }),
        rollbackThread: (rollbackInput) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterRollbackThreadError({
              driver: OLLAMA_DRIVER_KIND,
              providerThreadId: rollbackInput.providerThread.id,
            }),
          ),
        forkThread: (forkInput) =>
          Effect.fail(
            new ProviderAdapter.ProviderAdapterForkThreadError({
              driver: OLLAMA_DRIVER_KIND,
              providerThreadId: forkInput.sourceProviderThread.id,
            }),
          ),
      };
    }),
  };
}

const OpenAICompletionResponse = Schema.Struct({
  choices: Schema.Array(
    Schema.Struct({
      message: Schema.Struct({
        content: Schema.optional(Schema.NullOr(Schema.String)),
      }),
    }),
  ),
});
const decodeOpenAICompletionResponse = Schema.decodeUnknownOption(OpenAICompletionResponse);

function makeOllamaTextGeneration(config: OllamaConfig) {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const headers = {
    "Content-Type": "application/json",
    ...authHeaders(config.apiKey),
  };

  return TextGenerationOperations.fromRunner(
    "OllamaTextGeneration",
    TextGenerationOperations.withoutInvestigation(
      "Ollama",
      Effect.fn("OllamaTextGeneration.run")(function* (request) {
        const model = request.modelSelection.model.trim() || config.defaultModel?.trim();
        if (!model) {
          return yield* new TextGenerationError({
            operation: request.operation,
            detail: "No Ollama model configured for text generation.",
          });
        }

        const replyText = yield* Effect.tryPromise({
          try: async () => {
            const response = await globalThis.fetch(`${baseUrl}/v1/chat/completions`, {
              method: "POST",
              headers,
              body: JSON.stringify({
                model,
                stream: false,
                messages: [{ role: "user", content: request.prompt }],
              }),
              signal: AbortSignal.timeout(TEXT_GENERATION_TIMEOUT_MS),
              redirect: "error",
            });
            if (!response.ok) {
              const snippet = (await response.text().catch(() => "")).trim().slice(0, 300);
              throw new Error(
                `Ollama returned HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`,
              );
            }
            const json: unknown = await response.json();
            const parsed = decodeOpenAICompletionResponse(json);
            if (Option.isNone(parsed)) {
              throw new Error("Ollama returned an unreadable completion response.");
            }
            const text = parsed.value.choices[0]?.message.content?.trim();
            if (!text) {
              throw new Error("Ollama returned an empty completion response.");
            }
            return text;
          },
          catch: (error) =>
            new TextGenerationError({
              operation: request.operation,
              detail: error instanceof Error ? error.message : String(error),
              cause: error,
            }),
        });

        return yield* TextGenerationOperations.decodeJsonReply(request, "Ollama", replyText);
      }),
    ),
  );
}

export type OllamaDriverEnv = ProviderHost.ProviderHost;

export const OllamaDriver: ProviderDriver<OllamaConfig, OllamaDriverEnv> = {
  driverKind: OLLAMA_DRIVER_KIND,
  metadata: {
    displayName: "Ollama (Local)",
    supportsMultipleInstances: true,
    hasDefaultInstance: false,
  },
  configSchema: OllamaConfig,
  defaultConfig: () => decodeOllamaConfig({}),
  create: Effect.fn("OllamaDriver.create")(function* ({
    instanceId,
    displayName,
    accentColor,
    enabled,
    config,
  }) {
    const host = yield* ProviderHost.ProviderHost;
    const platform = yield* HostProcess.Platform;
    const hostEnv = yield* HostProcess.Environment;
    const idAllocatorOption = yield* Effect.serviceOption(IdAllocator.IdAllocatorV2);
    const deriveIds = Option.match(idAllocatorOption, {
      onNone: () => IdAllocator.derive,
      onSome: (allocator) => allocator.derive,
    });

    const continuationIdentity = defaultProviderContinuationIdentity({
      driverKind: OLLAMA_DRIVER_KIND,
      instanceId,
    });
    const stampIdentity = withInstanceIdentity({
      instanceId,
      driverKind: OLLAMA_DRIVER_KIND,
      displayName,
      accentColor,
      continuationGroupKey: continuationIdentity.continuationKey,
    });

    const snapshotSettings = yield* makeProviderSnapshotSettingsSource(config);
    const snapshot = yield* makeManagedServerProvider<ProviderSnapshotSettings<OllamaConfig>>({
      resolveMaintenance: () =>
        Effect.succeed(
          makeManualOnlyProviderMaintenanceCapabilities({
            provider: OLLAMA_DRIVER_KIND,
            packageName: null,
          }),
        ),
      getSettings: snapshotSettings.getSettings,
      streamSettings: snapshotSettings.streamSettings,
      haveSettingsChanged: haveProviderSnapshotSettingsChanged,
      initialSnapshot: () =>
        Effect.map(DateTime.now, (now) =>
          stampIdentity({
            ...buildServerProvider({
              driver: OLLAMA_DRIVER_KIND,
              presentation: { displayName: "Ollama (Local)" },
              enabled,
              checkedAt: DateTime.formatIso(now),
              models: [],
              probe: {
                installed: false,
                version: null,
                status: enabled ? "warning" : "error",
                auth: { status: "unknown" },
                message: enabled
                  ? "Checking Ollama availability..."
                  : "Ollama (Local) is disabled in T3 Code settings.",
              },
            }),
            supportsTextGeneration: true,
          }),
        ),
      checkProvider: checkOllamaProviderStatus(config, enabled).pipe(Effect.map(stampIdentity)),
    }).pipe(Effect.orDie);

    const orchestrationAdapter = makeOllamaOrchestrationAdapter({
      instanceId,
      config,
      host,
      deriveIds,
      platform,
      hostEnv,
    });

    const textGeneration = makeOllamaTextGeneration(config);

    return {
      instanceId,
      driverKind: OLLAMA_DRIVER_KIND,
      continuationIdentity,
      displayName,
      accentColor,
      enabled,
      snapshot,
      orchestrationAdapter,
      textGeneration,
    } satisfies ProviderInstance;
  }),
};
