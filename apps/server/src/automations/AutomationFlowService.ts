// @effect-diagnostics nodeBuiltinImport:off -- Bounded shell_cmd execution uses OS sandbox wrappers with explicit timeout/cleanup, screenshot persistence writes bounded artifacts, and Sentry webhook intake uses node:crypto HMAC timingSafeEqual.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  type AutomationFlow,
  type AutomationFlowBrowserAction,
  AutomationFlowDraft,
  AutomationFlowError,
  type AutomationFlowGitEventKind,
  type AutomationFlowMessagingChannel,
  type AutomationFlowRun,
  type AutomationFlowsApproveStepInput,
  type AutomationFlowsApproveStepResult,
  type AutomationFlowsDeleteInput,
  type AutomationFlowsDeleteResult,
  type AutomationFlowsGenerateFromPromptInput,
  type AutomationFlowsGenerateFromPromptResult,
  type AutomationFlowsListResult,
  type AutomationFlowsRunNowInput,
  type AutomationFlowsRunNowResult,
  type AutomationFlowsRunsListInput,
  type AutomationFlowsRunsListResult,
  type AutomationFlowsSetEnabledInput,
  type AutomationFlowsSetEnabledResult,
  AutomationFlowStatus,
  AutomationFlowStep,
  AutomationFlowStepKind,
  type AutomationFlowStepRun,
  AutomationFlowStepRunStatus,
  type AutomationFlowsUpsertInput,
  type AutomationFlowsUpsertResult,
  AutomationFlowTrigger,
  CommandId,
  DEFAULT_RUNTIME_MODE,
  MessageId,
  type MilestoneEvent,
  type ModelSelection,
  ProjectId,
} from "@t3tools/contracts";
import {
  compileNaturalLanguageFlowFallback,
  evaluateFlowCondition,
  interpolateFlowTemplate,
  validateAutomationHttpUrl,
  validateFolderWatchPath,
} from "@t3tools/shared/automationFlows";
import { nextCronOccurrence, validateCronExpression } from "@t3tools/shared/cron";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  type OsSandboxMode,
  resolveOsSandboxInvocation,
  scrubHostEnvForAgent,
} from "@t3tools/shared/osSandbox";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import {
  type NormalizedSentryPayload,
  buildSentryAutopilotPrompt,
  isCodingWorktreeAiStep,
  parseSentryWebhookPayload,
} from "@t3tools/shared/sentryAutopilot";
import * as CalendarService from "../calendar/CalendarService.ts";
import * as ServerConfig from "../config.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ChannelGatewayService from "../workspace/ChannelGatewayService.ts";
import * as SelfImprovingMemoryService from "../workspace/SelfImprovingMemoryService.ts";
import * as FolderWatchTriggerService from "./FolderWatchTriggerService.ts";

const DEFAULT_HTTP_TIMEOUT_MS = 15_000;
const DEFAULT_SHELL_TIMEOUT_MS = 30_000;
const DEFAULT_BROWSER_TIMEOUT_MS = 20_000;
const DEFAULT_CALENDAR_POLL_MS = 60_000;
const MAX_TIMER_SLEEP_MS = 2_147_483_647;
const MAX_STEP_OUTPUT_CHARS = 32_000;
const MAX_FIRED_MEETING_KEYS = 1_000;
const OBSIDIAN_RAG_TIMEOUT_MS = 800;
const LLM_STEP_TIMEOUT_MS = 30_000;
const LLM_DRAFT_TIMEOUT_MS = 15_000;
const SIGKILL_FALLBACK_MS = 500;
const MAX_VAULT_SEARCH_FILES = 500;
const MAX_VAULT_SEARCH_HITS = 10;
const MAX_SCREENSHOT_ARTIFACT_BYTES = 10 * 1024 * 1024;

const AutomationFlowDbRow = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  enabled: Schema.Number,
  trigger_json: Schema.String,
  steps_json: Schema.String,
  created_at: Schema.String,
  updated_at: Schema.String,
  last_run_at: Schema.NullOr(Schema.String),
  last_status: Schema.NullOr(Schema.String),
});

const AutomationFlowRunDbRow = Schema.Struct({
  id: Schema.String,
  flow_id: Schema.String,
  status: Schema.String,
  dry_run: Schema.Number,
  trigger_payload_json: Schema.String,
  error_message: Schema.NullOr(Schema.String),
  started_at: Schema.String,
  finished_at: Schema.NullOr(Schema.String),
});

const AutomationFlowStepRunDbRow = Schema.Struct({
  id: Schema.String,
  run_id: Schema.String,
  step_id: Schema.String,
  step_kind: Schema.String,
  status: Schema.String,
  input_json: Schema.String,
  output_text: Schema.String,
  duration_ms: Schema.Number,
  started_at: Schema.String,
  finished_at: Schema.NullOr(Schema.String),
});

const PayloadRecordJsonSchema = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));
const UnknownJsonSchema = Schema.fromJsonString(Schema.Unknown);
const TriggerJsonSchema = Schema.fromJsonString(AutomationFlowTrigger);
const StepsJsonSchema = Schema.fromJsonString(Schema.Array(AutomationFlowStep));
const DraftJsonSchema = Schema.fromJsonString(AutomationFlowDraft);

const decodeFlowRows = Schema.decodeUnknownEffect(Schema.Array(AutomationFlowDbRow));
const decodeRunRows = Schema.decodeUnknownEffect(Schema.Array(AutomationFlowRunDbRow));
const decodeStepRunRows = Schema.decodeUnknownEffect(Schema.Array(AutomationFlowStepRunDbRow));

const decodeTriggerJson = Schema.decodeUnknownEffect(TriggerJsonSchema);
const encodeTriggerJson = Schema.encodeUnknownEffect(TriggerJsonSchema);
const decodeStepsJson = Schema.decodeUnknownEffect(StepsJsonSchema);
const encodeStepsJson = Schema.encodeUnknownEffect(StepsJsonSchema);
const decodePayloadJson = Schema.decodeUnknownEffect(PayloadRecordJsonSchema);
const encodePayloadJson = Schema.encodeUnknownEffect(PayloadRecordJsonSchema);
const encodeUnknownJson = Schema.encodeUnknownEffect(UnknownJsonSchema);
const decodeDraftJson = Schema.decodeUnknownEffect(DraftJsonSchema);

const decodeFlowStatus = Schema.decodeUnknownEffect(AutomationFlowStatus);
const decodeStepKind = Schema.decodeUnknownEffect(AutomationFlowStepKind);
const decodeStepRunStatus = Schema.decodeUnknownEffect(AutomationFlowStepRunStatus);

const isAutomationFlowError = Schema.is(AutomationFlowError);

function toAutomationFlowError(fallback: string, cause: unknown): AutomationFlowError {
  if (isAutomationFlowError(cause)) return cause;
  const detail = cause instanceof Error ? cause.message : typeof cause === "string" ? cause : "";
  return new AutomationFlowError({
    message: detail.length > 0 ? `${fallback} (${detail})` : fallback,
    cause,
  });
}

function truncateText(text: string, maxChars = MAX_STEP_OUTPUT_CHARS): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 3)}...`;
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

function trackBoundedSet(set: Set<string>, key: string, maxSize: number): void {
  if (set.has(key)) return;
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(key);
}

function terminateChildProcess(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (platform !== "win32") {
    try {
      process.kill(-pid, "SIGTERM");
      return;
    } catch {
      // Fall back to signaling child directly when process group signal fails.
    }
  }
  try {
    child.kill("SIGTERM");
  } catch {
    // Process already exited.
  }
}

function forceKillChildProcess(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (platform !== "win32") {
    try {
      process.kill(-pid, "SIGKILL");
      return;
    } catch {
      // Fall back to direct SIGKILL.
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Process already exited.
  }
}

export interface ShellExecutionOutcome {
  readonly exitCode: number | null;
  readonly output: string;
  readonly timedOut: boolean;
}

export interface BrowserTaskScreenshotOutcome {
  readonly screenshotPath: string;
  readonly bytes: number;
}

export type BrowserTaskOutcome = string | BrowserTaskScreenshotOutcome;

function sanitizeArtifactSegment(raw: string | undefined, fallback: string): string {
  const cleaned = (raw ?? "")
    .replace(/[^a-zA-Z0-9_-]/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned.length > 0 ? cleaned : fallback;
}

const defaultRunShellCommand = (input: {
  readonly command: string;
  readonly cwd: string;
  readonly timeoutMs: number;
  readonly platform: NodeJS.Platform;
  readonly hostEnv: NodeJS.ProcessEnv;
  readonly sandboxMode?: OsSandboxMode | undefined;
}): Effect.Effect<ShellExecutionOutcome> =>
  Effect.callback<ShellExecutionOutcome>((resume) => {
    const platform = input.platform;
    const scrubbedEnv = scrubHostEnvForAgent(input.hostEnv);
    const sandboxMode = input.sandboxMode ?? "workspace-write";
    const invocation =
      platform !== "win32" && sandboxMode !== "unrestricted"
        ? resolveOsSandboxInvocation({
            command: "/bin/sh",
            args: ["-c", input.command],
            workspaceDir: input.cwd,
            sandboxMode,
            platform,
          })
        : { command: input.command, args: [] as ReadonlyArray<string>, sandboxed: false };

    let profileCleaned = false;
    const cleanupProfile = () => {
      if (profileCleaned || !invocation.cleanupProfilePath) {
        return;
      }
      profileCleaned = true;
      try {
        NodeFS.rmSync(invocation.cleanupProfilePath, { force: true });
      } catch {
        // Best-effort temp Seatbelt profile cleanup.
      }
    };

    let child: NodeChildProcess.ChildProcess;
    try {
      child = invocation.sandboxed
        ? NodeChildProcess.spawn(invocation.command, [...invocation.args], {
            cwd: input.cwd,
            env: scrubbedEnv,
            shell: false,
            detached: platform !== "win32",
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
          })
        : NodeChildProcess.spawn(input.command, {
            cwd: input.cwd,
            env: scrubbedEnv,
            shell: true,
            detached: platform !== "win32",
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
          });
    } catch (error) {
      cleanupProfile();
      resume(
        Effect.succeed({
          exitCode: null,
          output: truncateText(error instanceof Error ? error.message : String(error)),
          timedOut: false,
        }),
      );
      return;
    }

    let settled = false;
    let timedOut = false;
    let output = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const appendOutput = (chunk: Buffer | string) => {
      if (output.length >= MAX_STEP_OUTPUT_CHARS) return;
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const remaining = MAX_STEP_OUTPUT_CHARS - output.length;
      output += text.length <= remaining ? text : text.slice(0, remaining);
    };

    const clearTimers = () => {
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const finish = (outcome: ShellExecutionOutcome) => {
      if (settled) return;
      settled = true;
      clearTimers();
      cleanupProfile();
      resume(Effect.succeed(outcome));
    };

    // @effect-diagnostics-next-line globalTimersInEffect:off -- Timeout and SIGKILL grace timers bound spawned shell child inside Effect.callback.
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateChildProcess(child, platform);
      // @effect-diagnostics-next-line globalTimers:off -- Escalates to SIGKILL only on the spawned child PID if SIGTERM does not exit within 500ms.
      killTimer = setTimeout(() => {
        if (!settled) {
          forceKillChildProcess(child, platform);
        }
      }, SIGKILL_FALLBACK_MS);
    }, input.timeoutMs);

    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);

    child.on("error", (error) => {
      finish({
        exitCode: null,
        output: truncateText(output.length > 0 ? output : error.message),
        timedOut,
      });
    });

    child.on("close", (exitCode) => {
      finish({
        exitCode,
        output: truncateText(output),
        timedOut,
      });
    });

    return Effect.sync(() => {
      settled = true;
      clearTimers();
      terminateChildProcess(child, platform);
      // @effect-diagnostics-next-line globalTimersInEffect:off -- Escalates interruption cleanup to SIGKILL only for the spawned child PID.
      const interruptKillTimer = setTimeout(() => {
        forceKillChildProcess(child, platform);
        cleanupProfile();
      }, SIGKILL_FALLBACK_MS);
      interruptKillTimer.unref?.();
    });
  });

const defaultRunBrowserTask = (input: {
  readonly url: string;
  readonly action: AutomationFlowBrowserAction;
  readonly selector?: string | undefined;
  readonly runId?: string | undefined;
  readonly stepId?: string | undefined;
  readonly artifactsDir?: string | undefined;
}): Effect.Effect<BrowserTaskOutcome, string> =>
  Effect.acquireUseRelease(
    Effect.tryPromise({
      try: async () => {
        const { chromium } = await import("playwright-core");
        return await chromium.launch({ headless: true });
      },
      catch: (error) =>
        `Playwright browser launch failed: ${error instanceof Error ? error.message : String(error)}`,
    }),
    (browser) =>
      Effect.tryPromise({
        try: async () => {
          const page = await browser.newPage();
          try {
            await page.goto(input.url, {
              waitUntil: "domcontentloaded",
              timeout: DEFAULT_BROWSER_TIMEOUT_MS,
            });
            const selector = input.selector?.trim();
            switch (input.action) {
              case "extract_text": {
                const locator = selector ? page.locator(selector).first() : page.locator("body");
                const text = await locator.innerText({ timeout: DEFAULT_BROWSER_TIMEOUT_MS });
                return truncateText(text.trim());
              }
              case "screenshot": {
                const buffer = await page.screenshot({
                  type: "png",
                  timeout: DEFAULT_BROWSER_TIMEOUT_MS,
                });
                if (buffer.byteLength > MAX_SCREENSHOT_ARTIFACT_BYTES) {
                  throw new Error(
                    `Screenshot exceeds ${MAX_SCREENSHOT_ARTIFACT_BYTES} byte limit (${buffer.byteLength} bytes)`,
                  );
                }
                const safeRunId = sanitizeArtifactSegment(input.runId, "run");
                const safeStepId = sanitizeArtifactSegment(input.stepId, "step");
                const artifactsDir = NodePath.resolve(
                  input.artifactsDir ?? NodePath.join(NodeOS.tmpdir(), "automation-artifacts"),
                );
                const fileName = `${safeRunId}-${safeStepId}.png`;
                const screenshotPath = NodePath.resolve(artifactsDir, fileName);
                if (!screenshotPath.startsWith(`${artifactsDir}${NodePath.sep}`)) {
                  throw new Error("Resolved screenshot artifact path escapes artifacts directory.");
                }
                await NodeFSP.mkdir(artifactsDir, { recursive: true });
                await NodeFSP.writeFile(screenshotPath, buffer);
                return { screenshotPath, bytes: buffer.byteLength };
              }
              case "check_selector": {
                if (!selector) {
                  return "No selector specified";
                }
                const count = await page.locator(selector).count();
                return count > 0
                  ? `Selector '${selector}' found (${count} match${count === 1 ? "" : "es"})`
                  : `Selector '${selector}' not found`;
              }
            }
          } finally {
            await page.close().catch(() => undefined);
          }
        },
        catch: (error) =>
          `Browser task failed: ${error instanceof Error ? error.message : String(error)}`,
      }),
    (browser) => Effect.promise(() => browser.close().catch(() => undefined)),
  );

function resolveInsideVault(
  path: Path.Path,
  vaultRoot: string,
  relativePath: string,
  allowRootForSearch: boolean,
): Effect.Effect<string, AutomationFlowError> {
  const normalizedInput = relativePath.trim().replace(/\\/g, "/");
  if (
    relativePath.includes("\0") ||
    /^[a-zA-Z]:/.test(normalizedInput) ||
    normalizedInput.startsWith("/")
  ) {
    return Effect.fail(
      new AutomationFlowError({
        message: `Obsidian note path "${relativePath}" is outside the vault.`,
      }),
    );
  }
  const resolvedRoot = path.resolve(vaultRoot);
  if (allowRootForSearch && (normalizedInput === "" || normalizedInput === ".")) {
    return Effect.succeed(resolvedRoot);
  }
  if (normalizedInput.length === 0) {
    return Effect.fail(
      new AutomationFlowError({
        message: "Obsidian note path cannot be empty.",
      }),
    );
  }
  const maybeTarget = path.resolveWithin(resolvedRoot, normalizedInput);
  if (Option.isNone(maybeTarget) || (!allowRootForSearch && maybeTarget.value === resolvedRoot)) {
    return Effect.fail(
      new AutomationFlowError({
        message: `Obsidian note path "${relativePath}" escapes the vault.`,
      }),
    );
  }
  return Effect.succeed(maybeTarget.value);
}

const assertNoSymlinkSegments = Effect.fn("AutomationFlowService.assertNoSymlinkSegments")(
  function* (fs: FileSystem.FileSystem, path: Path.Path, vaultRoot: string, targetPath: string) {
    const resolvedRoot = path.resolve(vaultRoot);
    const relative = path.relative(resolvedRoot, targetPath);
    const segments = relative.split(path.sep).filter((segment) => segment.length > 0);
    let cursor = resolvedRoot;
    for (const segment of segments) {
      cursor = path.join(cursor, segment);
      const info = yield* fs.lstat(cursor).pipe(Effect.orElseSucceed(() => null));
      if (info !== null && info.type === "SymbolicLink") {
        return yield* new AutomationFlowError({
          message: `Refusing to access symbolic link inside Obsidian vault: ${cursor}`,
        });
      }
    }
  },
);

function mapMilestoneToGitEventKind(event: MilestoneEvent): AutomationFlowGitEventKind | null {
  if (event.type !== "pr.watch_wake") {
    return null;
  }
  if (
    event.outcome === "failed" ||
    /\b(?:ci|check|checks)\s+failed\b|\bfailed\s+check/i.test(event.summary)
  ) {
    return "pr_failed";
  }
  if (/\bmerged\b/i.test(event.summary)) {
    return "pr_merged";
  }
  if (/\bopened\b/i.test(event.summary)) {
    return "pr_opened";
  }
  return null;
}

function verifySentryHmacSignature(input: {
  readonly body: Uint8Array;
  readonly signature: string;
  readonly secret: string;
}): boolean {
  const trimmedSig = input.signature.trim();
  if (trimmedSig.length === 0 || input.secret.trim().length === 0) {
    return false;
  }
  const hexCandidate = trimmedSig
    .replace(/^sha256=/i, "")
    .trim()
    .toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(hexCandidate)) {
    return false;
  }
  const expected = NodeCrypto.createHmac("sha256", input.secret).update(input.body).digest();
  const provided = Buffer.from(hexCandidate, "hex");
  if (expected.length !== provided.length) {
    return false;
  }
  return NodeCrypto.timingSafeEqual(expected, provided);
}

export interface DispatchMessagingEventInput {
  readonly channel: AutomationFlowMessagingChannel;
  readonly sender: string;
  readonly text: string;
  readonly senderName?: string | undefined;
  readonly isGroup?: boolean | undefined;
}

export interface DispatchGitEventInput {
  readonly eventKind: AutomationFlowGitEventKind;
  readonly projectId?: ProjectId | null | undefined;
  readonly payload?: Record<string, unknown> | undefined;
}

export interface WorktreeCodingStepInput {
  readonly flowId: string;
  readonly runId: string;
  readonly stepId: string;
  readonly title: string;
  readonly prompt: string;
  readonly projectId: ProjectId | null;
  readonly model?: string | undefined;
  readonly triggerPayload: Record<string, unknown>;
}

export interface WorktreeCodingStepOutcome {
  readonly threadId: string;
  readonly projectId?: ProjectId | undefined;
  readonly branch?: string | undefined;
  readonly worktreePath?: string | undefined;
  readonly summary?: string | undefined;
}

export interface IngestSentryWebhookInput {
  readonly payload: unknown;
  readonly rawBody?: string | Uint8Array | undefined;
  readonly signature?: string | null | undefined;
  readonly secret?: string | null | undefined;
  readonly hookId?: string | undefined;
  readonly resourceHeader?: string | null | undefined;
  readonly dryRun?: boolean | undefined;
}

export interface IngestSentryWebhookResult {
  readonly accepted: boolean;
  readonly signatureVerified: boolean;
  readonly reason?: string | undefined;
  readonly normalized: NormalizedSentryPayload;
  readonly matchedFlowCount: number;
  readonly runs: ReadonlyArray<AutomationFlowsRunNowResult>;
  readonly redactedCategories: ReadonlyArray<string>;
}

export interface AutomationFlowServiceTestOptions {
  readonly fetch?: typeof fetch | undefined;
  readonly runShellCommand?:
    | ((input: {
        readonly command: string;
        readonly cwd: string;
        readonly timeoutMs: number;
      }) => Effect.Effect<ShellExecutionOutcome>)
    | undefined;
  readonly runBrowserTask?:
    | ((input: {
        readonly url: string;
        readonly action: AutomationFlowBrowserAction;
        readonly selector?: string | undefined;
        readonly runId?: string | undefined;
        readonly stepId?: string | undefined;
        readonly artifactsDir?: string | undefined;
      }) => Effect.Effect<BrowserTaskOutcome, string>)
    | undefined;
  readonly runWorktreeCodingStep?:
    | ((input: WorktreeCodingStepInput) => Effect.Effect<WorktreeCodingStepOutcome, string>)
    | undefined;
  readonly threadLaunch?: ThreadLaunchService.ThreadLaunchService["Service"] | undefined;
  readonly projectStore?: ProjectStore.ProjectStoreV2["Service"] | undefined;
  readonly textGeneration?: TextGeneration.TextGeneration["Service"] | undefined;
  readonly selfImprovingMemory?:
    | SelfImprovingMemoryService.SelfImprovingMemoryService["Service"]
    | undefined;
  readonly channelGateway?: ChannelGatewayService.ChannelGatewayService["Service"] | undefined;
  readonly calendarService?: CalendarService.CalendarService["Service"] | undefined;
  readonly milestoneHub?: MilestoneHub.MilestoneHub["Service"] | undefined;
  readonly folderWatch?: FolderWatchTriggerService.FolderWatchTriggerService["Service"] | undefined;
  readonly calendarPollIntervalMs?: number | undefined;
}

export class AutomationFlowService extends Context.Service<
  AutomationFlowService,
  {
    readonly listFlows: () => Effect.Effect<AutomationFlowsListResult, AutomationFlowError>;
    readonly upsertFlow: (
      input: AutomationFlowsUpsertInput,
    ) => Effect.Effect<AutomationFlowsUpsertResult, AutomationFlowError>;
    readonly deleteFlow: (
      input: AutomationFlowsDeleteInput,
    ) => Effect.Effect<AutomationFlowsDeleteResult, AutomationFlowError>;
    readonly setFlowEnabled: (
      input: AutomationFlowsSetEnabledInput,
    ) => Effect.Effect<AutomationFlowsSetEnabledResult, AutomationFlowError>;
    readonly runNow: (
      input: AutomationFlowsRunNowInput,
    ) => Effect.Effect<AutomationFlowsRunNowResult, AutomationFlowError>;
    readonly generateFromPrompt: (
      input: AutomationFlowsGenerateFromPromptInput,
    ) => Effect.Effect<AutomationFlowsGenerateFromPromptResult, AutomationFlowError>;
    readonly listRuns: (
      input: AutomationFlowsRunsListInput,
    ) => Effect.Effect<AutomationFlowsRunsListResult, AutomationFlowError>;
    readonly approveStep: (
      input: AutomationFlowsApproveStepInput,
    ) => Effect.Effect<AutomationFlowsApproveStepResult, AutomationFlowError>;
    readonly runByName: (
      query: string,
    ) => Effect.Effect<
      { readonly matchedName: string; readonly status: AutomationFlowStatus } | null,
      AutomationFlowError
    >;
    readonly dispatchWebhook: (
      hookId: string,
      payload?: Record<string, unknown>,
    ) => Effect.Effect<ReadonlyArray<AutomationFlowsRunNowResult>, AutomationFlowError>;
    readonly ingestSentryWebhook: (
      input: IngestSentryWebhookInput,
    ) => Effect.Effect<IngestSentryWebhookResult, AutomationFlowError>;
    readonly dispatchMessagingEvent: (
      input: DispatchMessagingEventInput,
    ) => Effect.Effect<ReadonlyArray<AutomationFlowsRunNowResult>, AutomationFlowError>;
    readonly dispatchGitEvent: (
      input: DispatchGitEventInput,
    ) => Effect.Effect<ReadonlyArray<AutomationFlowsRunNowResult>, AutomationFlowError>;
  }
>()("t3/automations/AutomationFlowService") {}

const makeWithOptions = Effect.fn("AutomationFlowService.make")(function* (
  options: AutomationFlowServiceTestOptions = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const secureRandom = yield* SecureRandom.SecureRandom;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const platform = yield* HostProcess.Platform;
  const hostEnv = yield* HostProcess.Environment;
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);
  const automationArtifactsDir = path.join(
    Option.isSome(serverConfigOpt) ? serverConfigOpt.value.stateDir : NodeOS.tmpdir(),
    "automation-artifacts",
  );

  const folderWatchOpt = yield* Effect.serviceOption(
    FolderWatchTriggerService.FolderWatchTriggerService,
  );
  const threadLaunchOpt = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
  const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
  const gitWorkflowOpt = yield* Effect.serviceOption(GitWorkflowService.GitWorkflowService);
  const textGenOpt = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const memoryOpt = yield* Effect.serviceOption(
    SelfImprovingMemoryService.SelfImprovingMemoryService,
  );
  const channelGatewayOpt = yield* Effect.serviceOption(
    ChannelGatewayService.ChannelGatewayService,
  );
  const calendarOpt = yield* Effect.serviceOption(CalendarService.CalendarService);
  const milestoneHubOpt = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);

  const serviceScope = yield* Scope.make();
  const scheduleFibers = new Map<string, Fiber.Fiber<void, never>>();
  let calendarPollFiber: Fiber.Fiber<void, never> | null = null;
  const firedMeetingKeys = new Set<string>();
  let disposed = false;

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      disposed = true;
    }).pipe(Effect.andThen(Scope.close(serviceScope, Exit.void))),
  );

  const resolveFolderWatch = () => options.folderWatch ?? Option.getOrUndefined(folderWatchOpt);
  const resolveThreadLaunch = () => options.threadLaunch ?? Option.getOrUndefined(threadLaunchOpt);
  const resolveProjectStore = () => options.projectStore ?? Option.getOrUndefined(projectStoreOpt);
  const resolveGitWorkflow = () => Option.getOrUndefined(gitWorkflowOpt);
  const resolveTextGeneration = () => options.textGeneration ?? Option.getOrUndefined(textGenOpt);
  const resolveMemory = () => options.selfImprovingMemory ?? Option.getOrUndefined(memoryOpt);
  const resolveChannelGateway = () =>
    options.channelGateway ?? Option.getOrUndefined(channelGatewayOpt);
  const resolveCalendar = () => options.calendarService ?? Option.getOrUndefined(calendarOpt);
  const resolveMilestoneHub = () => options.milestoneHub ?? Option.getOrUndefined(milestoneHubOpt);

  const makeId = Effect.fn("AutomationFlowService.makeId")(function* (prefix: string) {
    const uuid = yield* secureRandom
      .uuidV4()
      .pipe(
        Effect.mapError((cause) =>
          toAutomationFlowError("Failed to generate automation flow id.", cause),
        ),
      );
    return `${prefix}_${uuid.replace(/-/g, "").slice(0, 12)}`;
  });

  const nowIso = Effect.fn("AutomationFlowService.nowIso")(function* () {
    return DateTime.formatIso(DateTime.toUtc(yield* DateTime.now));
  });

  const decodeFlowRow = Effect.fn("AutomationFlowService.decodeFlowRow")(function* (
    row: typeof AutomationFlowDbRow.Type,
  ): Effect.fn.Return<AutomationFlow, AutomationFlowError> {
    const [trigger, steps, lastStatus] = yield* Effect.all([
      decodeTriggerJson(row.trigger_json),
      decodeStepsJson(row.steps_json),
      row.last_status !== null ? decodeFlowStatus(row.last_status) : Effect.succeed(null),
    ]).pipe(
      Effect.mapError((cause) =>
        toAutomationFlowError(`Failed to decode automation flow '${row.id}'.`, cause),
      ),
    );
    return {
      id: row.id as AutomationFlow["id"],
      name: row.name as AutomationFlow["name"],
      description: row.description,
      enabled: row.enabled !== 0,
      trigger,
      steps,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      lastRunAt: row.last_run_at,
      lastStatus,
    };
  });

  const decodeRunRow = Effect.fn("AutomationFlowService.decodeRunRow")(function* (
    row: typeof AutomationFlowRunDbRow.Type,
  ): Effect.fn.Return<AutomationFlowRun, AutomationFlowError> {
    const status = yield* decodeFlowStatus(row.status).pipe(
      Effect.mapError((cause) =>
        toAutomationFlowError(`Failed to decode automation run '${row.id}'.`, cause),
      ),
    );
    return {
      id: row.id as AutomationFlowRun["id"],
      flowId: row.flow_id as AutomationFlowRun["flowId"],
      status,
      dryRun: row.dry_run !== 0,
      triggerPayloadJson: row.trigger_payload_json,
      errorMessage: row.error_message,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  });

  const decodeStepRunRow = Effect.fn("AutomationFlowService.decodeStepRunRow")(function* (
    row: typeof AutomationFlowStepRunDbRow.Type,
  ): Effect.fn.Return<AutomationFlowStepRun, AutomationFlowError> {
    const [stepKind, status] = yield* Effect.all([
      decodeStepKind(row.step_kind),
      decodeStepRunStatus(row.status),
    ]).pipe(
      Effect.mapError((cause) =>
        toAutomationFlowError(`Failed to decode automation step run '${row.id}'.`, cause),
      ),
    );
    return {
      id: row.id as AutomationFlowStepRun["id"],
      runId: row.run_id as AutomationFlowStepRun["runId"],
      stepId: row.step_id as AutomationFlowStepRun["stepId"],
      stepKind,
      status,
      inputJson: row.input_json,
      outputText: row.output_text,
      durationMs: Math.max(0, Math.round(row.duration_ms)) as AutomationFlowStepRun["durationMs"],
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  });

  const readFlowById = Effect.fn("AutomationFlowService.readFlowById")(function* (flowId: string) {
    const rawRows = yield* sql`
      SELECT
        id,
        name,
        description,
        enabled,
        trigger_json,
        steps_json,
        created_at,
        updated_at,
        last_run_at,
        last_status
      FROM automation_flows
      WHERE id = ${flowId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toAutomationFlowError("Failed to query automation flow.", cause)),
    );
    const rows = yield* decodeFlowRows(rawRows).pipe(
      Effect.mapError((cause) =>
        toAutomationFlowError("Failed to decode automation flow row.", cause),
      ),
    );
    const row = rows[0];
    return row === undefined ? null : yield* decodeFlowRow(row);
  });

  const readAllFlows = Effect.fn("AutomationFlowService.readAllFlows")(function* () {
    const rawRows = yield* sql`
      SELECT
        id,
        name,
        description,
        enabled,
        trigger_json,
        steps_json,
        created_at,
        updated_at,
        last_run_at,
        last_status
      FROM automation_flows
      ORDER BY created_at DESC, name ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toAutomationFlowError("Failed to list automation flows.", cause)),
    );
    const rows = yield* decodeFlowRows(rawRows).pipe(
      Effect.mapError((cause) =>
        toAutomationFlowError("Failed to decode automation flow rows.", cause),
      ),
    );
    return yield* Effect.forEach(rows, decodeFlowRow);
  });

  const readRunById = Effect.fn("AutomationFlowService.readRunById")(function* (runId: string) {
    const rawRows = yield* sql`
      SELECT
        id,
        flow_id,
        status,
        dry_run,
        trigger_payload_json,
        error_message,
        started_at,
        finished_at
      FROM automation_flow_runs
      WHERE id = ${runId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toAutomationFlowError("Failed to query automation run.", cause)),
    );
    const rows = yield* decodeRunRows(rawRows).pipe(
      Effect.mapError((cause) =>
        toAutomationFlowError("Failed to decode automation run row.", cause),
      ),
    );
    const row = rows[0];
    return row === undefined ? null : yield* decodeRunRow(row);
  });

  const readStepRunsForRun = Effect.fn("AutomationFlowService.readStepRunsForRun")(function* (
    runId: string,
  ) {
    const rawRows = yield* sql`
      SELECT
        id,
        run_id,
        step_id,
        step_kind,
        status,
        input_json,
        output_text,
        duration_ms,
        started_at,
        finished_at
      FROM automation_flow_step_runs
      WHERE run_id = ${runId}
      ORDER BY started_at ASC, rowid ASC
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) =>
        toAutomationFlowError("Failed to query automation step runs.", cause),
      ),
    );
    const rows = yield* decodeStepRunRows(rawRows).pipe(
      Effect.mapError((cause) =>
        toAutomationFlowError("Failed to decode automation step run rows.", cause),
      ),
    );
    return yield* Effect.forEach(rows, decodeStepRunRow);
  });

  const updateRunAndFlowStatus = Effect.fn("AutomationFlowService.updateRunAndFlowStatus")(
    function* (input: {
      readonly runId: string;
      readonly flowId: string;
      readonly status: AutomationFlowStatus;
      readonly errorMessage: string | null;
      readonly finishedAt: string | null;
      readonly updatedAt: string;
    }) {
      yield* sql`
        UPDATE automation_flow_runs
        SET
          status = ${input.status},
          error_message = ${input.errorMessage},
          finished_at = ${input.finishedAt}
        WHERE id = ${input.runId}
      `.pipe(
        Effect.mapError((cause) =>
          toAutomationFlowError("Failed to update automation run.", cause),
        ),
      );
      yield* sql`
        UPDATE automation_flows
        SET
          last_run_at = ${input.updatedAt},
          last_status = ${input.status}
        WHERE id = ${input.flowId}
      `.pipe(
        Effect.mapError((cause) =>
          toAutomationFlowError("Failed to update automation flow status.", cause),
        ),
      );
    },
  );

  const insertStepRunRecord = Effect.fn("AutomationFlowService.insertStepRunRecord")(
    function* (entry: {
      readonly runId: string;
      readonly stepId: string;
      readonly stepKind: AutomationFlowStep["kind"];
      readonly status: AutomationFlowStepRunStatus;
      readonly inputPayload: Record<string, unknown>;
      readonly outputText: string;
      readonly durationMs: number;
      readonly startedAt: string;
      readonly finishedAt: string | null;
    }) {
      const id = yield* makeId("afr_step");
      const inputJson = yield* encodePayloadJson(entry.inputPayload).pipe(
        Effect.orElseSucceed(() => "{}"),
      );
      const boundedOutput = truncateText(entry.outputText);
      const boundedDuration = Math.max(0, Math.round(entry.durationMs));
      yield* sql`
      INSERT INTO automation_flow_step_runs (
        id,
        run_id,
        step_id,
        step_kind,
        status,
        input_json,
        output_text,
        duration_ms,
        started_at,
        finished_at
      )
      VALUES (
        ${id},
        ${entry.runId},
        ${entry.stepId},
        ${entry.stepKind},
        ${entry.status},
        ${inputJson},
        ${boundedOutput},
        ${boundedDuration},
        ${entry.startedAt},
        ${entry.finishedAt}
      )
    `.pipe(Effect.mapError((cause) => toAutomationFlowError("Failed to insert step run.", cause)));
      return id;
    },
  );

  const executeObsidianNoteStep = Effect.fn("AutomationFlowService.executeObsidianNoteStep")(
    function* (
      step: Extract<AutomationFlowStep, { readonly kind: "obsidian_note" }>,
      notePath: string,
      content: string,
      dryRun: boolean,
    ): Effect.fn.Return<
      | { readonly ok: true; readonly output: string }
      | { readonly ok: false; readonly error: string }
    > {
      if (dryRun) {
        const checkSyntax = yield* resolveInsideVault(
          path,
          "/vault",
          notePath,
          step.mode === "search",
        ).pipe(Effect.result);
        if (Result.isFailure(checkSyntax)) {
          return { ok: false, error: checkSyntax.failure.message };
        }
        return {
          ok: true,
          output: `[dry_run] Would ${step.mode} Obsidian note '${notePath}'`,
        };
      }

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const rawVaultPath = settings?.projectMemory.obsidianVaultPath.trim() ?? "";
      if (rawVaultPath.length === 0) {
        return { ok: false, error: "Obsidian vault path is not configured." };
      }

      const vaultRoot = path.resolve(rawVaultPath);
      const vaultInfo = yield* fs.lstat(vaultRoot).pipe(Effect.orElseSucceed(() => null));
      if (vaultInfo === null || vaultInfo.type !== "Directory") {
        return { ok: false, error: `Obsidian vault directory '${vaultRoot}' does not exist.` };
      }

      const resolvedTarget = yield* resolveInsideVault(
        path,
        vaultRoot,
        notePath,
        step.mode === "search",
      ).pipe(Effect.result);
      if (Result.isFailure(resolvedTarget)) {
        return { ok: false, error: resolvedTarget.failure.message };
      }
      const targetPath = resolvedTarget.success;
      const symlinkCheck = yield* assertNoSymlinkSegments(fs, path, vaultRoot, targetPath).pipe(
        Effect.result,
      );
      if (Result.isFailure(symlinkCheck)) {
        return { ok: false, error: symlinkCheck.failure.message };
      }

      if (step.mode === "create") {
        const parentDir = path.dirname(targetPath);
        const writeRes = yield* fs
          .makeDirectory(parentDir, { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(targetPath, content)), Effect.result);
        if (Result.isFailure(writeRes)) {
          return {
            ok: false,
            error: toAutomationFlowError("Failed to create Obsidian note.", writeRes.failure)
              .message,
          };
        }
        return { ok: true, output: `Created note '${notePath}' (${content.length} chars)` };
      }

      if (step.mode === "append") {
        const parentDir = path.dirname(targetPath);
        const existing = yield* fs
          .readFileString(targetPath)
          .pipe(Effect.orElseSucceed(() => null));
        const nextText =
          existing === null || existing.length === 0
            ? `${content}\n`
            : existing.endsWith("\n")
              ? `${existing}${content}\n`
              : `${existing}\n${content}\n`;
        const writeRes = yield* fs
          .makeDirectory(parentDir, { recursive: true })
          .pipe(Effect.andThen(fs.writeFileString(targetPath, nextText)), Effect.result);
        if (Result.isFailure(writeRes)) {
          return {
            ok: false,
            error: toAutomationFlowError("Failed to append Obsidian note.", writeRes.failure)
              .message,
          };
        }
        return { ok: true, output: `Appended to '${notePath}' (${content.length} chars)` };
      }

      // search mode
      const targetStat = yield* fs.lstat(targetPath).pipe(Effect.orElseSucceed(() => null));
      if (targetStat === null) {
        return { ok: true, output: `No notes found under '${notePath}'.` };
      }

      const queryTokens = content
        .toLowerCase()
        .split(/\s+/)
        .map((token) => token.trim())
        .filter((token) => token.length >= 2);
      const matches: Array<string> = [];

      if (targetStat.type === "File") {
        const fileText = yield* fs.readFileString(targetPath).pipe(Effect.orElseSucceed(() => ""));
        const lower = fileText.toLowerCase();
        if (queryTokens.length === 0 || queryTokens.some((tok) => lower.includes(tok))) {
          matches.push(`[${notePath}] ${truncateText(fileText.trim(), 600)}`);
        }
      } else if (targetStat.type === "Directory") {
        const queue: Array<string> = [targetPath];
        let scanned = 0;
        while (
          queue.length > 0 &&
          scanned < MAX_VAULT_SEARCH_FILES &&
          matches.length < MAX_VAULT_SEARCH_HITS
        ) {
          const dir = queue.shift()!;
          const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []));
          for (const entry of entries) {
            if (entry.startsWith(".")) continue;
            const child = path.join(dir, entry);
            const info = yield* fs.lstat(child).pipe(Effect.orElseSucceed(() => null));
            if (info === null || info.type === "SymbolicLink") continue;
            if (info.type === "Directory") {
              queue.push(child);
            } else if (info.type === "File" && entry.toLowerCase().endsWith(".md")) {
              scanned += 1;
              const body = yield* fs.readFileString(child).pipe(Effect.orElseSucceed(() => ""));
              const lower = body.toLowerCase();
              if (queryTokens.length === 0 || queryTokens.some((tok) => lower.includes(tok))) {
                const rel = path.relative(vaultRoot, child);
                matches.push(`[${rel}] ${truncateText(body.trim(), 400)}`);
                if (matches.length >= MAX_VAULT_SEARCH_HITS) break;
              }
            }
          }
        }
      }

      return {
        ok: true,
        output: matches.length > 0 ? matches.join("\n\n") : "No matching Obsidian notes found.",
      };
    },
  );

  const executeSingleStep = Effect.fn("AutomationFlowService.executeSingleStep")(function* (input: {
    readonly runId: string;
    readonly flow: AutomationFlow;
    readonly step: AutomationFlowStep;
    readonly context: {
      readonly trigger: Record<string, unknown>;
      readonly steps: Record<string, unknown>;
    };
    readonly dryRun: boolean;
  }): Effect.fn.Return<
    | { readonly outcome: "continue"; readonly stepRunId: string; readonly outputText: string }
    | { readonly outcome: "stop"; readonly stepRunId: string; readonly outputText: string }
    | { readonly outcome: "pause"; readonly stepRunId: string; readonly outputText: string }
    | { readonly outcome: "error"; readonly stepRunId: string; readonly errorMessage: string },
    AutomationFlowError
  > {
    const startMs = yield* Clock.currentTimeMillis;
    const startedAt = yield* nowIso();
    const { step, context, dryRun, runId } = input;

    const recordCompleted = Effect.fn("AutomationFlowService.recordCompleted")(function* (params: {
      readonly status: AutomationFlowStepRunStatus;
      readonly inputPayload: Record<string, unknown>;
      readonly outputText: string;
    }) {
      const endMs = yield* Clock.currentTimeMillis;
      const finishedAt = yield* nowIso();
      return yield* insertStepRunRecord({
        runId,
        stepId: step.id,
        stepKind: step.kind,
        status: params.status,
        inputPayload: params.inputPayload,
        outputText: params.outputText,
        durationMs: Math.max(0, endMs - startMs),
        startedAt,
        finishedAt,
      });
    });

    switch (step.kind) {
      case "condition": {
        const passed = evaluateFlowCondition(step, context);
        const outputText = passed
          ? `Condition matched (${step.field} ${step.operator} ${step.value})`
          : `Condition failed (${step.field} ${step.operator} ${step.value})`;
        const stepRunId = yield* recordCompleted({
          status: dryRun ? "dry_run" : "ok",
          inputPayload: { field: step.field, operator: step.operator, value: step.value, passed },
          outputText,
        });
        context.steps[step.id] = { output: outputText, passed };
        return passed
          ? { outcome: "continue", stepRunId, outputText }
          : { outcome: "stop", stepRunId, outputText };
      }

      case "ai_agent": {
        const renderedPrompt = interpolateFlowTemplate(step.promptTemplate, context);
        const wantsWorktreeCoding = isCodingWorktreeAiStep({
          stepId: step.id,
          label: step.label,
          renderedPrompt,
          triggerPayload: context.trigger,
        });
        if (dryRun) {
          const outputText = wantsWorktreeCoding
            ? `[dry_run] Isolated worktree coding step ready: ${renderedPrompt}`
            : `[dry_run] AI agent prompt ready: ${renderedPrompt}`;
          const stepRunId = yield* recordCompleted({
            status: "dry_run",
            inputPayload: {
              prompt: renderedPrompt,
              useObsidianMemory: step.useObsidianMemory !== false,
              ...(wantsWorktreeCoding ? { worktree: true } : {}),
            },
            outputText,
          });
          context.steps[step.id] = { output: outputText };
          return { outcome: "continue", stepRunId, outputText };
        }

        let memoryContextBlock = "";
        if (step.useObsidianMemory !== false) {
          const memory = resolveMemory();
          if (memory !== undefined) {
            const retrievedOpt = yield* memory
              .retrieveContext({
                projectName: "",
                query: renderedPrompt.slice(0, 500),
                maxChars: 2000,
              })
              .pipe(
                Effect.timeoutOption(Duration.millis(OBSIDIAN_RAG_TIMEOUT_MS)),
                Effect.orElseSucceed(() => Option.none()),
              );
            if (Option.isSome(retrievedOpt) && retrievedOpt.value.snippets.length > 0) {
              const snippetText = retrievedOpt.value.snippets
                .slice(0, 3)
                .map((s) => `- [${s.relativePath}] ${s.excerpt}`)
                .join("\n");
              memoryContextBlock = `<obsidian_memory>\n${snippetText}\n</obsidian_memory>\n\n`;
            }
          }
        }

        const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));

        if (wantsWorktreeCoding) {
          const fullPrompt = `${memoryContextBlock}${renderedPrompt}`;
          const explicitProjectId =
            step.projectId ??
            (typeof context.trigger.projectId === "string" &&
            context.trigger.projectId.trim().length > 0
              ? ProjectId.make(context.trigger.projectId.trim())
              : null);

          if (options.runWorktreeCodingStep !== undefined) {
            const runnerRes = yield* options
              .runWorktreeCodingStep({
                flowId: input.flow.id,
                runId,
                stepId: step.id,
                title: step.label?.trim() || `${input.flow.name} (${step.id})`,
                prompt: fullPrompt,
                projectId: explicitProjectId,
                ...(step.model?.trim() ? { model: step.model.trim() } : {}),
                triggerPayload: context.trigger,
              })
              .pipe(Effect.result);

            if (Result.isFailure(runnerRes)) {
              const stepRunId = yield* recordCompleted({
                status: "error",
                inputPayload: {
                  prompt: renderedPrompt,
                  worktree: true,
                  projectId: explicitProjectId,
                },
                outputText: runnerRes.failure,
              });
              return { outcome: "error", stepRunId, errorMessage: runnerRes.failure };
            }

            const outcome = runnerRes.success;
            const outputText =
              outcome.summary?.trim() ||
              `Dispatched worktree coding run (thread ${outcome.threadId}${outcome.branch ? `, branch ${outcome.branch}` : ""}${outcome.worktreePath ? `, worktree ${outcome.worktreePath}` : ""})`;
            const stepRunId = yield* recordCompleted({
              status: "ok",
              inputPayload: {
                prompt: renderedPrompt,
                worktree: true,
                threadId: outcome.threadId,
                ...((outcome.projectId ?? explicitProjectId)
                  ? { projectId: outcome.projectId ?? explicitProjectId }
                  : {}),
                ...(outcome.branch ? { branch: outcome.branch } : {}),
                ...(outcome.worktreePath ? { worktreePath: outcome.worktreePath } : {}),
              },
              outputText,
            });
            context.steps[step.id] = {
              output: outputText,
              threadId: outcome.threadId,
              ...(outcome.branch ? { branch: outcome.branch } : {}),
              ...(outcome.worktreePath ? { worktreePath: outcome.worktreePath } : {}),
            };
            return { outcome: "continue", stepRunId, outputText };
          }

          const threadLaunch = resolveThreadLaunch();
          if (threadLaunch !== undefined) {
            const projectStore = resolveProjectStore();
            let targetProjectId: ProjectId | null =
              explicitProjectId ?? settings?.messagingGateways.defaultProjectId ?? null;
            if (targetProjectId === null && projectStore !== undefined) {
              const projects = yield* projectStore.list().pipe(Effect.orElseSucceed(() => []));
              const activeProject = projects.find(
                (row) => row.archivedAt === null && row.deletedAt === null,
              );
              targetProjectId = activeProject?.projectId ?? null;
            }

            if (targetProjectId !== null) {
              const projectRowOpt =
                projectStore !== undefined
                  ? yield* projectStore
                      .get(targetProjectId)
                      .pipe(Effect.orElseSucceed(() => Option.none()))
                  : Option.none();
              const resolved =
                settings !== null
                  ? resolveProjectSettings(
                      settings,
                      targetProjectId,
                      Option.getOrUndefined(projectRowOpt),
                    )
                  : null;
              const baseLaunchSelection =
                resolved?.settings.defaultModelSelection ??
                resolved?.settings.fallbackModelSelection ??
                resolved?.settings.textGenerationModelSelection ??
                (settings !== null
                  ? resolveSpeechPostProcessingModelSelection(settings)
                  : ({
                      instanceId: "default",
                      model: "default",
                    } as unknown as ModelSelection));
              const launchModelSelection: ModelSelection = step.model?.trim()
                ? { ...baseLaunchSelection, model: step.model.trim() }
                : baseLaunchSelection;

              const isNonGit = yield* threadLaunch
                .isNonGitProject(targetProjectId)
                .pipe(Effect.orElseSucceed(() => false));
              let workspaceStrategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy = {
                type: "root",
              };
              if (!isNonGit) {
                let baseRef = "main";
                const gitWorkflow = resolveGitWorkflow();
                if (gitWorkflow !== undefined && Option.isSome(projectRowOpt)) {
                  const cwd = projectRowOpt.value.workspaceRoot;
                  const conventional = ["main", "master"];
                  const remoteName = yield* gitWorkflow
                    .resolvePrimaryRemoteName(cwd)
                    .pipe(Effect.orElseSucceed(() => null));
                  let foundRef: string | null = null;
                  if (remoteName !== null) {
                    const remoteDefault = yield* gitWorkflow
                      .resolveDefaultBranchName(cwd, remoteName)
                      .pipe(Effect.orElseSucceed(() => null));
                    for (const branch of remoteDefault === null
                      ? conventional
                      : [remoteDefault, ...conventional]) {
                      if (
                        yield* gitWorkflow
                          .hasRefNamed({ cwd, refName: `refs/remotes/${remoteName}/${branch}` })
                          .pipe(Effect.orElseSucceed(() => false))
                      ) {
                        foundRef = `${remoteName}/${branch}`;
                        break;
                      }
                    }
                  }
                  if (foundRef === null) {
                    for (const branch of conventional) {
                      if (
                        yield* gitWorkflow
                          .hasRefNamed({ cwd, refName: `refs/heads/${branch}` })
                          .pipe(Effect.orElseSucceed(() => false))
                      ) {
                        foundRef = branch;
                        break;
                      }
                    }
                  }
                  if (foundRef === null) {
                    const current = yield* gitWorkflow
                      .currentBranch(cwd)
                      .pipe(Effect.orElseSucceed(() => null));
                    if (current !== null && current.trim().length > 0) {
                      foundRef = current;
                    }
                  }
                  if (foundRef !== null) {
                    baseRef = foundRef;
                  }
                }
                workspaceStrategy = {
                  type: "worktree",
                  baseRef,
                  startFromOrigin: true,
                };
              }

              const token = yield* secureRandom
                .uuidV4()
                .pipe(
                  Effect.mapError((cause) =>
                    toAutomationFlowError("Failed to allocate worktree launch token.", cause),
                  ),
                );
              const launchResult = yield* threadLaunch
                .launch({
                  commandId: CommandId.make(`flow-worktree:${token}`),
                  projectId: targetProjectId,
                  title: step.label?.trim() || `${input.flow.name} (${step.id})`,
                  titleRenamed: true,
                  modelSelection: launchModelSelection,
                  runtimeMode: resolved?.settings.defaultRuntimeMode ?? DEFAULT_RUNTIME_MODE,
                  interactionMode: "default",
                  workspaceStrategy,
                  initialMessage: {
                    messageId: MessageId.make(`flow-msg:${token}`),
                    text: fullPrompt,
                    attachments: [],
                  },
                  createdBy: "system",
                  creationSource: "server",
                })
                .pipe(Effect.result);

              if (Result.isFailure(launchResult)) {
                const errorMessage = `Worktree coding dispatch failed: ${launchResult.failure.message}`;
                const stepRunId = yield* recordCompleted({
                  status: "error",
                  inputPayload: {
                    prompt: renderedPrompt,
                    worktree: true,
                    projectId: targetProjectId,
                  },
                  outputText: errorMessage,
                });
                return { outcome: "error", stepRunId, errorMessage };
              }

              const launched = launchResult.success;
              const threadMeta = (
                launched.projection as
                  | {
                      readonly thread?: {
                        readonly branch?: string | null | undefined;
                        readonly worktreePath?: string | null | undefined;
                      };
                    }
                  | undefined
              )?.thread;
              const branch = threadMeta?.branch ?? undefined;
              const worktreePath = threadMeta?.worktreePath ?? undefined;
              const outputText = `Dispatched worktree coding run (thread ${launched.threadId}${branch ? `, branch ${branch}` : ""}${worktreePath ? `, worktree ${worktreePath}` : ""})`;
              const stepRunId = yield* recordCompleted({
                status: "ok",
                inputPayload: {
                  prompt: renderedPrompt,
                  worktree: true,
                  projectId: targetProjectId,
                  threadId: launched.threadId,
                  ...(branch ? { branch } : {}),
                  ...(worktreePath ? { worktreePath } : {}),
                },
                outputText,
              });
              context.steps[step.id] = {
                output: outputText,
                threadId: launched.threadId,
                projectId: targetProjectId,
                ...(branch ? { branch } : {}),
                ...(worktreePath ? { worktreePath } : {}),
              };
              return { outcome: "continue", stepRunId, outputText };
            }
          }
        }

        const textGen = resolveTextGeneration();
        if (textGen === undefined) {
          const fallbackOutput = `AI generation unavailable (no TextGeneration provider configured). Prompt: ${renderedPrompt}`;
          const stepRunId = yield* recordCompleted({
            status: "ok",
            inputPayload: { prompt: renderedPrompt, fallback: true },
            outputText: fallbackOutput,
          });
          context.steps[step.id] = { output: fallbackOutput };
          return { outcome: "continue", stepRunId, outputText: fallbackOutput };
        }

        const baseSelection =
          settings !== null
            ? resolveSpeechPostProcessingModelSelection(settings)
            : ({
                instanceId: "default",
                model: "default",
              } as unknown as ModelSelection);
        const modelSelection: ModelSelection = step.model?.trim()
          ? { ...baseSelection, model: step.model.trim() }
          : baseSelection;

        const aiResult = yield* Effect.scoped(
          Effect.gen(function* () {
            const cwd = yield* fs
              .makeTempDirectoryScoped({ prefix: "t3-orbis-flow-" })
              .pipe(Effect.orElseSucceed(() => "."));
            return yield* textGen.generateTranscriptionPostProcessing({
              cwd,
              modelSelection,
              prompt: `${memoryContextBlock}${renderedPrompt}`,
            });
          }),
        ).pipe(Effect.timeoutOption(Duration.millis(LLM_STEP_TIMEOUT_MS)), Effect.result);

        const aiText =
          Result.isSuccess(aiResult) && Option.isSome(aiResult.success)
            ? aiResult.success.value.transcription.trim()
            : "";

        const finalOutput =
          aiText.length > 0
            ? aiText
            : `AI generation returned no output; fallback summary for prompt: ${renderedPrompt}`;
        const stepRunId = yield* recordCompleted({
          status: "ok",
          inputPayload: { prompt: renderedPrompt, model: modelSelection.model },
          outputText: finalOutput,
        });
        context.steps[step.id] = { output: finalOutput };
        return { outcome: "continue", stepRunId, outputText: finalOutput };
      }

      case "send_message": {
        const target = interpolateFlowTemplate(step.target, context).trim();
        const message = interpolateFlowTemplate(step.messageTemplate, context);
        if (dryRun) {
          const outputText = `[dry_run] Would send ${step.channel} message to '${target || "default"}': ${message}`;
          const stepRunId = yield* recordCompleted({
            status: "dry_run",
            inputPayload: { channel: step.channel, target, message },
            outputText,
          });
          context.steps[step.id] = { output: outputText };
          return { outcome: "continue", stepRunId, outputText };
        }

        const gateway = resolveChannelGateway();
        if (gateway === undefined) {
          const errorMessage = `Channel gateway service is unavailable for ${step.channel}.`;
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { channel: step.channel, target, message },
            outputText: errorMessage,
          });
          return { outcome: "error", stepRunId, errorMessage };
        }

        const delivery =
          step.channel === "whatsapp" && target.length > 0 && target.toLowerCase() !== "me"
            ? yield* gateway.sendWhatsAppReply(target, message).pipe(
                Effect.map((res) => ({
                  delivered: res.delivered,
                  queued: false,
                  error: res.error,
                })),
                Effect.orElseSucceed(() => ({
                  delivered: false,
                  queued: false,
                  error: "Failed to send WhatsApp reply.",
                })),
              )
            : yield* gateway
                .deliverMessage({
                  channel: step.channel,
                  ...(target.length > 0 && target.toLowerCase() !== "me"
                    ? { conversationId: target }
                    : {}),
                  text: message,
                })
                .pipe(
                  Effect.orElseSucceed(() => ({
                    delivered: false,
                    queued: false,
                    error: `Failed to deliver ${step.channel} message.`,
                  })),
                );

        if (!delivery.delivered && delivery.queued !== true) {
          const errorMessage = delivery.error ?? `Failed to deliver message to ${step.channel}.`;
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { channel: step.channel, target, message },
            outputText: errorMessage,
          });
          return { outcome: "error", stepRunId, errorMessage };
        }

        const outputText =
          delivery.queued === true
            ? `Queued ${step.channel} message for '${target || "default"}'`
            : `Sent ${step.channel} message to '${target || "default"}'`;
        const stepRunId = yield* recordCompleted({
          status: "ok",
          inputPayload: { channel: step.channel, target, message },
          outputText,
        });
        context.steps[step.id] = { output: outputText };
        return { outcome: "continue", stepRunId, outputText };
      }

      case "obsidian_note": {
        const notePath = interpolateFlowTemplate(step.notePath, context);
        const content = interpolateFlowTemplate(step.contentTemplate, context);
        const result = yield* executeObsidianNoteStep(step, notePath, content, dryRun);
        if (!result.ok) {
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { mode: step.mode, notePath, content },
            outputText: result.error,
          });
          return { outcome: "error", stepRunId, errorMessage: result.error };
        }
        const stepRunId = yield* recordCompleted({
          status: dryRun ? "dry_run" : "ok",
          inputPayload: { mode: step.mode, notePath, content },
          outputText: result.output,
        });
        context.steps[step.id] = { output: result.output };
        return { outcome: "continue", stepRunId, outputText: result.output };
      }

      case "http_request": {
        const renderedUrl = interpolateFlowTemplate(step.urlTemplate, context);
        const urlCheck = validateAutomationHttpUrl(renderedUrl, {
          allowLocalhost: step.allowLocalhost === true,
        });
        if (!urlCheck.ok) {
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { method: step.method, url: renderedUrl },
            outputText: urlCheck.reason,
          });
          return { outcome: "error", stepRunId, errorMessage: urlCheck.reason };
        }

        const renderedBody =
          step.bodyTemplate !== undefined
            ? interpolateFlowTemplate(step.bodyTemplate, context)
            : undefined;
        const renderedHeaders: Record<string, string> = {};
        if (step.headers !== undefined) {
          for (const [k, v] of Object.entries(step.headers)) {
            renderedHeaders[k] = interpolateFlowTemplate(v, context);
          }
        }

        if (dryRun) {
          const outputText = `[dry_run] Validated HTTP ${step.method} ${urlCheck.url.toString()}`;
          const stepRunId = yield* recordCompleted({
            status: "dry_run",
            inputPayload: {
              method: step.method,
              url: urlCheck.url.toString(),
              headers: renderedHeaders,
              body: renderedBody,
            },
            outputText,
          });
          context.steps[step.id] = { output: outputText };
          return { outcome: "continue", stepRunId, outputText };
        }

        const timeoutMs = step.timeoutMs ?? DEFAULT_HTTP_TIMEOUT_MS;
        const fetchFn = options.fetch ?? globalThis.fetch;
        const fetchResult = yield* Effect.tryPromise({
          try: async () => {
            const response = await fetchFn(urlCheck.url.toString(), {
              method: step.method,
              headers: renderedHeaders,
              ...(renderedBody !== undefined && step.method !== "GET"
                ? { body: renderedBody }
                : {}),
              signal: AbortSignal.timeout(timeoutMs),
            });
            const rawText = await response.text();
            return {
              ok: response.ok,
              status: response.status,
              body: truncateText(rawText),
            };
          },
          catch: (error) =>
            `HTTP request failed: ${error instanceof Error ? error.message : String(error)}`,
        }).pipe(Effect.result);

        if (Result.isFailure(fetchResult)) {
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { method: step.method, url: urlCheck.url.toString() },
            outputText: fetchResult.failure,
          });
          return { outcome: "error", stepRunId, errorMessage: fetchResult.failure };
        }

        const res = fetchResult.success;
        if (!res.ok) {
          const errorMessage = `HTTP ${res.status}: ${res.body}`;
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { method: step.method, url: urlCheck.url.toString() },
            outputText: errorMessage,
          });
          return { outcome: "error", stepRunId, errorMessage };
        }

        const stepRunId = yield* recordCompleted({
          status: "ok",
          inputPayload: { method: step.method, url: urlCheck.url.toString(), status: res.status },
          outputText: res.body,
        });
        context.steps[step.id] = { output: res.body, status: res.status };
        return { outcome: "continue", stepRunId, outputText: res.body };
      }

      case "shell_cmd": {
        const command = interpolateFlowTemplate(step.commandTemplate, context);
        const cwd = step.cwd ? interpolateFlowTemplate(step.cwd, context) : process.cwd();
        if (dryRun) {
          const outputText = `[dry_run] Would run shell command in '${cwd}': ${command}`;
          const stepRunId = yield* recordCompleted({
            status: "dry_run",
            inputPayload: { command, cwd, requireApproval: step.requireApproval !== false },
            outputText,
          });
          context.steps[step.id] = { output: outputText };
          return { outcome: "continue", stepRunId, outputText };
        }

        if (step.requireApproval !== false) {
          const waitingText = `Approval required before running shell command: ${command}`;
          const stepRunId = yield* insertStepRunRecord({
            runId,
            stepId: step.id,
            stepKind: step.kind,
            status: "waiting_approval",
            inputPayload: { command, cwd, timeoutMs: step.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS },
            outputText: waitingText,
            durationMs: 0,
            startedAt,
            finishedAt: null,
          });
          return { outcome: "pause", stepRunId, outputText: waitingText };
        }

        const stepSandboxMode = (step as { readonly sandboxMode?: OsSandboxMode | undefined })
          .sandboxMode;
        const shellRunner =
          options.runShellCommand ??
          ((shellInput) =>
            defaultRunShellCommand({
              ...shellInput,
              platform,
              hostEnv,
              ...(stepSandboxMode !== undefined ? { sandboxMode: stepSandboxMode } : {}),
            }));
        const execOutcome = yield* shellRunner({
          command,
          cwd,
          timeoutMs: step.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS,
        });
        const outputText = execOutcome.timedOut
          ? `Command timed out:\n${execOutcome.output}`
          : execOutcome.output;

        if (execOutcome.timedOut || execOutcome.exitCode !== 0) {
          const errorMessage =
            outputText.trim().length > 0
              ? outputText
              : `Command exited with code ${String(execOutcome.exitCode)}`;
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { command, cwd, exitCode: execOutcome.exitCode },
            outputText: errorMessage,
          });
          return { outcome: "error", stepRunId, errorMessage };
        }

        const stepRunId = yield* recordCompleted({
          status: "ok",
          inputPayload: { command, cwd, exitCode: execOutcome.exitCode },
          outputText,
        });
        context.steps[step.id] = { output: outputText, exitCode: execOutcome.exitCode };
        return { outcome: "continue", stepRunId, outputText };
      }

      case "browser_task": {
        const renderedUrl = interpolateFlowTemplate(step.urlTemplate, context);
        const urlCheck = validateAutomationHttpUrl(renderedUrl, { allowLocalhost: false });
        if (!urlCheck.ok) {
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: { action: step.action, url: renderedUrl, selector: step.selector },
            outputText: urlCheck.reason,
          });
          return { outcome: "error", stepRunId, errorMessage: urlCheck.reason };
        }

        if (dryRun) {
          const outputText = `[dry_run] Would run browser_task (${step.action}) on ${urlCheck.url.toString()}`;
          const stepRunId = yield* recordCompleted({
            status: "dry_run",
            inputPayload: {
              action: step.action,
              url: urlCheck.url.toString(),
              selector: step.selector,
            },
            outputText,
          });
          context.steps[step.id] = { output: outputText };
          return { outcome: "continue", stepRunId, outputText };
        }

        const browserRunner = options.runBrowserTask ?? defaultRunBrowserTask;
        const browserResult = yield* browserRunner({
          url: urlCheck.url.toString(),
          action: step.action,
          ...(step.selector !== undefined ? { selector: step.selector } : {}),
          runId,
          stepId: step.id,
          artifactsDir: automationArtifactsDir,
        }).pipe(Effect.result);

        if (Result.isFailure(browserResult)) {
          const stepRunId = yield* recordCompleted({
            status: "error",
            inputPayload: {
              action: step.action,
              url: urlCheck.url.toString(),
              selector: step.selector,
            },
            outputText: browserResult.failure,
          });
          return { outcome: "error", stepRunId, errorMessage: browserResult.failure };
        }

        const outcome = browserResult.success;
        const rawOutputText =
          typeof outcome === "string"
            ? outcome
            : yield* encodeUnknownJson(outcome).pipe(
                Effect.orElseSucceed(
                  () =>
                    `Captured PNG screenshot (${outcome.bytes} bytes) at ${outcome.screenshotPath}`,
                ),
              );
        const outputText = truncateText(rawOutputText);
        const stepRunId = yield* recordCompleted({
          status: "ok",
          inputPayload: {
            action: step.action,
            url: urlCheck.url.toString(),
            selector: step.selector,
            ...(typeof outcome === "string"
              ? {}
              : { screenshotPath: outcome.screenshotPath, bytes: outcome.bytes }),
          },
          outputText,
        });
        context.steps[step.id] =
          typeof outcome === "string"
            ? { output: outputText }
            : { output: outputText, screenshotPath: outcome.screenshotPath, bytes: outcome.bytes };
        return { outcome: "continue", stepRunId, outputText };
      }

      case "approval_gate": {
        const prompt = interpolateFlowTemplate(step.promptTemplate, context);
        if (dryRun) {
          const outputText = `[dry_run] Approval gate prompt: ${prompt}`;
          const stepRunId = yield* recordCompleted({
            status: "dry_run",
            inputPayload: {
              prompt,
              timeoutMinutes: step.timeoutMinutes,
              notifyChannel: step.notifyChannel ?? null,
            },
            outputText,
          });
          context.steps[step.id] = { output: outputText };
          return { outcome: "continue", stepRunId, outputText };
        }

        if (step.notifyChannel) {
          const gateway = resolveChannelGateway();
          if (gateway !== undefined) {
            yield* gateway
              .deliverMessage({
                channel: step.notifyChannel,
                text: `[Orbis Approval Required] ${input.flow.name}: ${prompt}`,
              })
              .pipe(Effect.ignoreCause);
          }
        }

        const stepRunId = yield* insertStepRunRecord({
          runId,
          stepId: step.id,
          stepKind: step.kind,
          status: "waiting_approval",
          inputPayload: {
            prompt,
            timeoutMinutes: step.timeoutMinutes,
            notifyChannel: step.notifyChannel ?? null,
          },
          outputText: prompt,
          durationMs: 0,
          startedAt,
          finishedAt: null,
        });
        return { outcome: "pause", stepRunId, outputText: prompt };
      }
    }
  });

  const executeRemainingSteps = Effect.fn("AutomationFlowService.executeRemainingSteps")(
    function* (input: {
      readonly runId: string;
      readonly flow: AutomationFlow;
      readonly startIndex: number;
      readonly context: {
        readonly trigger: Record<string, unknown>;
        readonly steps: Record<string, unknown>;
      };
      readonly dryRun: boolean;
    }) {
      let finalStatus: AutomationFlowStatus = input.dryRun ? "dry_run" : "ok";
      let errorMessage: string | null = null;
      let paused = false;

      for (let i = input.startIndex; i < input.flow.steps.length; i += 1) {
        const step = input.flow.steps[i]!;
        const stepOutcome = yield* executeSingleStep({
          runId: input.runId,
          flow: input.flow,
          step,
          context: input.context,
          dryRun: input.dryRun,
        });

        if (stepOutcome.outcome === "pause") {
          finalStatus = "waiting_approval";
          paused = true;
          break;
        }
        if (stepOutcome.outcome === "stop") {
          finalStatus = input.dryRun ? "dry_run" : "stopped";
          break;
        }
        if (stepOutcome.outcome === "error") {
          finalStatus = "error";
          errorMessage = stepOutcome.errorMessage;
          break;
        }
      }

      const doneAt = yield* nowIso();
      yield* updateRunAndFlowStatus({
        runId: input.runId,
        flowId: input.flow.id,
        status: finalStatus,
        errorMessage,
        finishedAt: paused ? null : doneAt,
        updatedAt: doneAt,
      });

      return finalStatus;
    },
  );

  const runNow: AutomationFlowService["Service"]["runNow"] = Effect.fn(
    "AutomationFlowService.runNow",
  )(function* (input) {
    const flow = yield* readFlowById(input.flowId);
    if (flow === null) {
      return yield* new AutomationFlowError({
        message: `Automation flow '${input.flowId}' was not found.`,
      });
    }

    const dryRun = input.dryRun === true;
    const startedAt = yield* nowIso();
    const datePrefix = startedAt.slice(0, 10);
    const triggerPayload: Record<string, unknown> = {
      date: datePrefix,
      ...input.mockTriggerPayload,
    };
    const triggerPayloadJson = yield* encodePayloadJson(triggerPayload).pipe(
      Effect.orElseSucceed(() => "{}"),
    );

    const runId = yield* makeId("afr");
    yield* sql`
      INSERT INTO automation_flow_runs (
        id,
        flow_id,
        status,
        dry_run,
        trigger_payload_json,
        error_message,
        started_at,
        finished_at
      )
      VALUES (
        ${runId},
        ${flow.id},
        ${dryRun ? "dry_run" : "running"},
        ${dryRun ? 1 : 0},
        ${triggerPayloadJson},
        ${null},
        ${startedAt},
        ${null}
      )
    `.pipe(
      Effect.mapError((cause) => toAutomationFlowError("Failed to create automation run.", cause)),
    );

    const context = {
      trigger: triggerPayload,
      steps: {} as Record<string, unknown>,
    };

    yield* executeRemainingSteps({
      runId,
      flow,
      startIndex: 0,
      context,
      dryRun,
    });

    const [run, stepRuns] = yield* Effect.all([readRunById(runId), readStepRunsForRun(runId)]);
    if (run === null) {
      return yield* new AutomationFlowError({
        message: `Automation run '${runId}' disappeared after execution.`,
      });
    }

    return {
      run,
      stepRuns,
    } satisfies AutomationFlowsRunNowResult;
  });

  const interruptScheduleFiber = Effect.fn("AutomationFlowService.interruptScheduleFiber")(
    function* (flowId: string) {
      const existing = scheduleFibers.get(flowId);
      if (existing !== undefined) {
        scheduleFibers.delete(flowId);
        yield* Fiber.interrupt(existing).pipe(Effect.ignore);
      }
    },
  );

  const startScheduleFiberForFlow = Effect.fn("AutomationFlowService.startScheduleFiber")(
    function* (flow: AutomationFlow) {
      if (disposed || !flow.enabled || flow.trigger.kind !== "schedule") {
        return;
      }
      const trigger = flow.trigger;
      const fiber = yield* Effect.gen(function* () {
        while (true) {
          if (disposed) return;
          const nowMs = yield* Clock.currentTimeMillis;
          const nextMs = nextCronOccurrence(trigger.cronExpression, nowMs, trigger.timeZone);
          if (nextMs === null) {
            return;
          }
          let remainingMs = Math.max(0, nextMs - nowMs);
          while (remainingMs > 0) {
            if (disposed) return;
            const chunkMs = Math.min(remainingMs, MAX_TIMER_SLEEP_MS);
            yield* Effect.sleep(Duration.millis(chunkMs));
            remainingMs -= chunkMs;
          }
          if (disposed) return;
          const scheduledIso = DateTime.formatIso(DateTime.toUtc(DateTime.makeUnsafe(nextMs)));
          yield* runNow({
            flowId: flow.id,
            dryRun: false,
            mockTriggerPayload: {
              source: "schedule",
              cronExpression: trigger.cronExpression,
              scheduledAt: scheduledIso,
            },
          }).pipe(Effect.ignoreCause);
        }
      }).pipe(Effect.ignoreCause, Effect.forkIn(serviceScope));
      scheduleFibers.set(flow.id, fiber);
    },
  );

  const checkCalendarPreMeetingFlows = Effect.fn(
    "AutomationFlowService.checkCalendarPreMeetingFlows",
  )(function* () {
    const calendar = resolveCalendar();
    if (calendar === undefined) return;
    const flows = yield* readAllFlows().pipe(
      Effect.orElseSucceed(() => [] as ReadonlyArray<AutomationFlow>),
    );
    const preMeetingFlows = flows.filter(
      (flow) => flow.enabled && flow.trigger.kind === "calendar_pre_meeting",
    );
    if (preMeetingFlows.length === 0) return;

    const upcoming = yield* calendar
      .getUpcoming({ hoursAhead: 4, refresh: false })
      .pipe(Effect.orElseSucceed(() => null));
    if (upcoming === null || upcoming.events.length === 0) return;

    const nowMs = yield* Clock.currentTimeMillis;
    for (const flow of preMeetingFlows) {
      if (flow.trigger.kind !== "calendar_pre_meeting") continue;
      const windowMs = flow.trigger.minutesBefore * 60_000;
      const titleFilter = flow.trigger.titleContains?.trim().toLowerCase() ?? "";

      for (const event of upcoming.events) {
        if (event.allDay) continue;
        const startMs = Date.parse(event.startAt);
        if (!Number.isFinite(startMs)) continue;
        const diffMs = startMs - nowMs;
        if (diffMs < 0 || diffMs > windowMs) continue;
        if (titleFilter.length > 0 && !event.title.toLowerCase().includes(titleFilter)) continue;

        const dedupeKey = `${flow.id}:${event.id}:${event.startAt}`;
        if (firedMeetingKeys.has(dedupeKey)) continue;
        trackBoundedSet(firedMeetingKeys, dedupeKey, MAX_FIRED_MEETING_KEYS);

        yield* runNow({
          flowId: flow.id,
          dryRun: false,
          mockTriggerPayload: {
            source: "calendar_pre_meeting",
            meetingId: event.id,
            title: event.title,
            startAt: event.startAt,
            endAt: event.endAt,
            location: event.location,
            description: event.description,
            attendees: event.matchedProject ?? "",
            matchedProject: event.matchedProject ?? "",
          },
        }).pipe(Effect.ignoreCause);
      }
    }
  });

  const syncActiveTriggers = Effect.fn("AutomationFlowService.syncActiveTriggers")(function* () {
    const flows = yield* readAllFlows().pipe(
      Effect.orElseSucceed(() => [] as ReadonlyArray<AutomationFlow>),
    );

    // 1. Schedule timers
    for (const flowId of Array.from(scheduleFibers.keys())) {
      yield* interruptScheduleFiber(flowId);
    }
    for (const flow of flows) {
      if (flow.enabled && flow.trigger.kind === "schedule") {
        yield* startScheduleFiberForFlow(flow);
      }
    }

    // 2. Folder watches
    const folderWatch = resolveFolderWatch();
    if (folderWatch !== undefined) {
      const watchEntries: Array<FolderWatchTriggerService.FolderWatchEntry> = [];
      for (const flow of flows) {
        if (flow.enabled && flow.trigger.kind === "folder_watch") {
          const trigger = flow.trigger;
          watchEntries.push({
            flowId: flow.id,
            folderPath: trigger.folderPath,
            fileExtensions: trigger.fileExtensions,
            debounceMs: trigger.debounceMs,
            ignoreMissingDir: true,
            onFileEvent: (event) =>
              runNow({
                flowId: flow.id,
                dryRun: false,
                mockTriggerPayload: {
                  source: "folder_watch",
                  folderPath: event.folderPath,
                  filePath: event.filePath,
                  fileName: event.fileName,
                  eventType: event.eventType,
                },
              }).pipe(Effect.asVoid, Effect.ignoreCause),
          });
        }
      }
      yield* folderWatch.syncWatches(watchEntries).pipe(Effect.ignoreCause);
    }

    // 3. Calendar pre-meeting watcher (only active when at least one enabled flow exists)
    const hasCalendarFlows = flows.some(
      (flow) => flow.enabled && flow.trigger.kind === "calendar_pre_meeting",
    );
    if (calendarPollFiber !== null) {
      const prev = calendarPollFiber;
      calendarPollFiber = null;
      yield* Fiber.interrupt(prev).pipe(Effect.ignore);
    }
    if (hasCalendarFlows && resolveCalendar() !== undefined && !disposed) {
      const intervalMs = Math.max(100, options.calendarPollIntervalMs ?? DEFAULT_CALENDAR_POLL_MS);
      calendarPollFiber = yield* Effect.gen(function* () {
        while (true) {
          if (disposed) return;
          yield* checkCalendarPreMeetingFlows();
          yield* Effect.sleep(Duration.millis(intervalMs));
        }
      }).pipe(Effect.ignoreCause, Effect.forkIn(serviceScope));
    }
  });

  // Start optional MilestoneHub git_event listener and initial trigger sync.
  const milestoneHub = resolveMilestoneHub();
  if (milestoneHub !== undefined) {
    yield* milestoneHub.subscribe({ types: ["pr.watch_wake"] }).pipe(
      Effect.flatMap((stream) =>
        Stream.runForEach(stream, (event) =>
          Effect.gen(function* () {
            if (event.type !== "pr.watch_wake") return;
            const eventKind = mapMilestoneToGitEventKind(event);
            if (eventKind === null) return;
            yield* dispatchGitEvent({
              eventKind,
              projectId: event.projectId,
              payload: {
                source: "git_event",
                milestoneId: event.id,
                summary: event.summary,
                prTitle: event.summary,
                branch: "",
                pullRequests: event.pullRequests,
              },
            }).pipe(Effect.ignoreCause);
          }),
        ),
      ),
      Effect.ignoreCause,
      Effect.forkIn(serviceScope),
    );
  }

  yield* syncActiveTriggers();

  const listFlows: AutomationFlowService["Service"]["listFlows"] = Effect.fn(
    "AutomationFlowService.listFlows",
  )(function* () {
    const flows = yield* readAllFlows();
    return { flows } satisfies AutomationFlowsListResult;
  });

  const upsertFlow: AutomationFlowService["Service"]["upsertFlow"] = Effect.fn(
    "AutomationFlowService.upsertFlow",
  )(function* (input) {
    if (input.trigger.kind === "folder_watch") {
      const pathCheck = validateFolderWatchPath(input.trigger.folderPath);
      if (!pathCheck.ok) {
        return yield* new AutomationFlowError({ message: pathCheck.reason });
      }
    } else if (input.trigger.kind === "schedule") {
      const cronError = validateCronExpression(input.trigger.cronExpression);
      if (cronError !== null) {
        return yield* new AutomationFlowError({ message: cronError });
      }
    }

    const now = yield* nowIso();
    const existing = input.id !== undefined ? yield* readFlowById(input.id) : null;
    const flowId = input.id ?? (yield* makeId("flow"));
    const enabled = input.enabled ?? existing?.enabled ?? true;

    const [triggerJson, stepsJson] = yield* Effect.all([
      encodeTriggerJson(input.trigger),
      encodeStepsJson(input.steps),
    ]).pipe(
      Effect.mapError((cause) => toAutomationFlowError("Failed to encode automation flow.", cause)),
    );

    if (existing !== null) {
      yield* sql`
        UPDATE automation_flows
        SET
          name = ${input.name},
          description = ${input.description},
          enabled = ${enabled ? 1 : 0},
          trigger_json = ${triggerJson},
          steps_json = ${stepsJson},
          updated_at = ${now}
        WHERE id = ${flowId}
      `.pipe(
        Effect.mapError((cause) =>
          toAutomationFlowError("Failed to update automation flow.", cause),
        ),
      );
    } else {
      yield* sql`
        INSERT INTO automation_flows (
          id,
          name,
          description,
          enabled,
          trigger_json,
          steps_json,
          created_at,
          updated_at,
          last_run_at,
          last_status
        )
        VALUES (
          ${flowId},
          ${input.name},
          ${input.description},
          ${enabled ? 1 : 0},
          ${triggerJson},
          ${stepsJson},
          ${now},
          ${now},
          ${null},
          ${null}
        )
      `.pipe(
        Effect.mapError((cause) =>
          toAutomationFlowError("Failed to insert automation flow.", cause),
        ),
      );
    }

    const saved = yield* readFlowById(flowId);
    if (saved === null) {
      return yield* new AutomationFlowError({
        message: `Automation flow '${flowId}' could not be loaded after save.`,
      });
    }

    yield* syncActiveTriggers();

    return { flow: saved } satisfies AutomationFlowsUpsertResult;
  });

  const deleteFlow: AutomationFlowService["Service"]["deleteFlow"] = Effect.fn(
    "AutomationFlowService.deleteFlow",
  )(function* (input) {
    const existing = yield* readFlowById(input.id);
    if (existing === null) {
      return { deleted: false } satisfies AutomationFlowsDeleteResult;
    }

    yield* sql`
      DELETE FROM automation_flow_step_runs
      WHERE run_id IN (SELECT id FROM automation_flow_runs WHERE flow_id = ${input.id})
    `.pipe(
      Effect.mapError((cause) => toAutomationFlowError("Failed to delete flow step runs.", cause)),
    );
    yield* sql`
      DELETE FROM automation_flow_runs WHERE flow_id = ${input.id}
    `.pipe(Effect.mapError((cause) => toAutomationFlowError("Failed to delete flow runs.", cause)));
    yield* sql`
      DELETE FROM automation_flows WHERE id = ${input.id}
    `.pipe(
      Effect.mapError((cause) => toAutomationFlowError("Failed to delete automation flow.", cause)),
    );

    yield* syncActiveTriggers();

    return { deleted: true } satisfies AutomationFlowsDeleteResult;
  });

  const setFlowEnabled: AutomationFlowService["Service"]["setFlowEnabled"] = Effect.fn(
    "AutomationFlowService.setFlowEnabled",
  )(function* (input) {
    const existing = yield* readFlowById(input.id);
    if (existing === null) {
      return yield* new AutomationFlowError({
        message: `Automation flow '${input.id}' was not found.`,
      });
    }

    const now = yield* nowIso();
    yield* sql`
      UPDATE automation_flows
      SET
        enabled = ${input.enabled ? 1 : 0},
        updated_at = ${now}
      WHERE id = ${input.id}
    `.pipe(
      Effect.mapError((cause) => toAutomationFlowError("Failed to update flow state.", cause)),
    );

    const updated = yield* readFlowById(input.id);
    if (updated === null) {
      return yield* new AutomationFlowError({
        message: `Automation flow '${input.id}' disappeared after toggle.`,
      });
    }

    yield* syncActiveTriggers();

    return { flow: updated } satisfies AutomationFlowsSetEnabledResult;
  });

  const generateFromPrompt: AutomationFlowService["Service"]["generateFromPrompt"] = Effect.fn(
    "AutomationFlowService.generateFromPrompt",
  )(function* (input) {
    const textGen = resolveTextGeneration();
    if (textGen !== undefined) {
      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      const modelSelection =
        settings !== null
          ? resolveSpeechPostProcessingModelSelection(settings)
          : ({
              instanceId: "default",
              model: "default",
            } as unknown as ModelSelection);

      const compilationPrompt = [
        "Compile the following Orbis automation request into a single valid JSON object matching AutomationFlowDraft.",
        "Return ONLY raw JSON (no markdown fences, no commentary) with fields: name, description, trigger, steps.",
        "Valid trigger kinds: schedule, webhook, messaging, folder_watch, calendar_pre_meeting, git_event.",
        "Valid step kinds: condition, ai_agent, send_message, obsidian_note, http_request, shell_cmd, browser_task, approval_gate.",
        `User request: ${input.prompt}`,
      ].join("\n");

      const aiResult = yield* Effect.scoped(
        Effect.gen(function* () {
          const cwd = yield* fs
            .makeTempDirectoryScoped({ prefix: "t3-orbis-flowgen-" })
            .pipe(Effect.orElseSucceed(() => "."));
          return yield* textGen.generateTranscriptionPostProcessing({
            cwd,
            modelSelection,
            prompt: compilationPrompt,
          });
        }),
      ).pipe(Effect.timeoutOption(Duration.millis(LLM_DRAFT_TIMEOUT_MS)), Effect.result);

      if (Result.isSuccess(aiResult) && Option.isSome(aiResult.success)) {
        const cleaned = stripJsonCodeFences(aiResult.success.value.transcription);
        const decoded = yield* decodeDraftJson(cleaned).pipe(Effect.result);
        if (Result.isSuccess(decoded)) {
          return {
            draft: decoded.success,
            usedFallback: false,
          } satisfies AutomationFlowsGenerateFromPromptResult;
        }
      }
    }

    const fallbackDraft = compileNaturalLanguageFlowFallback(input.prompt);
    return {
      draft: fallbackDraft,
      usedFallback: true,
    } satisfies AutomationFlowsGenerateFromPromptResult;
  });

  const listRuns: AutomationFlowService["Service"]["listRuns"] = Effect.fn(
    "AutomationFlowService.listRuns",
  )(function* (input) {
    const limit = Math.max(1, Math.min(200, input.limit ?? 50));
    const flowId = input.flowId?.trim() ?? "";

    const rawRuns = yield* (
      flowId.length > 0
        ? sql`
            SELECT
              id,
              flow_id,
              status,
              dry_run,
              trigger_payload_json,
              error_message,
              started_at,
              finished_at
            FROM automation_flow_runs
            WHERE flow_id = ${flowId}
            ORDER BY started_at DESC, rowid DESC
            LIMIT ${limit}
          `
        : sql`
            SELECT
              id,
              flow_id,
              status,
              dry_run,
              trigger_payload_json,
              error_message,
              started_at,
              finished_at
            FROM automation_flow_runs
            ORDER BY started_at DESC, rowid DESC
            LIMIT ${limit}
          `
    ).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toAutomationFlowError("Failed to list automation runs.", cause)),
    );

    const runRows = yield* decodeRunRows(rawRuns).pipe(
      Effect.mapError((cause) => toAutomationFlowError("Failed to decode automation runs.", cause)),
    );
    const runs = yield* Effect.forEach(runRows, decodeRunRow);

    const stepRunsByRunId: Record<string, Array<AutomationFlowStepRun>> = {};
    if (runs.length > 0) {
      const runIds = runs.map((run) => run.id);
      const rawSteps = yield* sql`
        SELECT
          id,
          run_id,
          step_id,
          step_kind,
          status,
          input_json,
          output_text,
          duration_ms,
          started_at,
          finished_at
        FROM automation_flow_step_runs
        WHERE run_id IN ${sql.in(runIds)}
        ORDER BY started_at ASC, rowid ASC
      `.pipe(
        NodeSqliteClient.readOnly,
        Effect.mapError((cause) => toAutomationFlowError("Failed to list step runs.", cause)),
      );
      const stepRows = yield* decodeStepRunRows(rawSteps).pipe(
        Effect.mapError((cause) => toAutomationFlowError("Failed to decode step runs.", cause)),
      );
      const decodedSteps = yield* Effect.forEach(stepRows, decodeStepRunRow);
      for (const stepRun of decodedSteps) {
        const bucket = stepRunsByRunId[stepRun.runId] ?? [];
        bucket.push(stepRun);
        stepRunsByRunId[stepRun.runId] = bucket;
      }
    }

    return {
      runs,
      stepRunsByRunId,
    } satisfies AutomationFlowsRunsListResult;
  });

  const approveStep: AutomationFlowService["Service"]["approveStep"] = Effect.fn(
    "AutomationFlowService.approveStep",
  )(function* (input) {
    const existingRun = yield* readRunById(input.runId);
    if (existingRun === null) {
      return yield* new AutomationFlowError({
        message: `Automation run '${input.runId}' was not found.`,
      });
    }
    if (existingRun.status !== "waiting_approval") {
      return yield* new AutomationFlowError({
        message: `Automation run '${input.runId}' is not waiting for approval (status: ${existingRun.status}).`,
      });
    }

    const flow = yield* readFlowById(existingRun.flowId);
    if (flow === null) {
      return yield* new AutomationFlowError({
        message: `Automation flow '${existingRun.flowId}' was not found.`,
      });
    }

    const existingSteps = yield* readStepRunsForRun(input.runId);
    const waitingStepRun = existingSteps.find(
      (sr) => sr.stepId === input.stepId && sr.status === "waiting_approval",
    );
    if (waitingStepRun === undefined) {
      return yield* new AutomationFlowError({
        message: `Step '${input.stepId}' is not waiting for approval in run '${input.runId}'.`,
      });
    }

    const stepIndex = flow.steps.findIndex((s) => s.id === input.stepId);
    if (stepIndex === -1) {
      return yield* new AutomationFlowError({
        message: `Step '${input.stepId}' no longer exists on flow '${flow.id}'.`,
      });
    }

    const targetStep = flow.steps[stepIndex]!;
    const resolvedAt = yield* nowIso();
    const noteText = input.note?.trim() ?? "";

    if (!input.approved) {
      const rejectedText = noteText.length > 0 ? `Rejected: ${noteText}` : "Rejected by user.";
      yield* sql`
        UPDATE automation_flow_step_runs
        SET
          status = 'skipped',
          output_text = ${rejectedText},
          finished_at = ${resolvedAt}
        WHERE id = ${waitingStepRun.id}
      `.pipe(
        Effect.mapError((cause) => toAutomationFlowError("Failed to update rejected step.", cause)),
      );
      yield* updateRunAndFlowStatus({
        runId: existingRun.id,
        flowId: flow.id,
        status: "stopped",
        errorMessage: noteText.length > 0 ? noteText : null,
        finishedAt: resolvedAt,
        updatedAt: resolvedAt,
      });
      const updatedRun = yield* readRunById(existingRun.id);
      if (updatedRun === null) {
        return yield* new AutomationFlowError({
          message: `Automation run '${existingRun.id}' disappeared after rejection.`,
        });
      }
      return {
        run: updatedRun,
        resumed: false,
      } satisfies AutomationFlowsApproveStepResult;
    }

    // Reconstruct context from trigger payload and previously completed steps.
    const triggerPayload = yield* decodePayloadJson(existingRun.triggerPayloadJson).pipe(
      Effect.orElseSucceed(() => ({})),
    );
    const stepsContext: Record<string, unknown> = {};
    for (const priorStepRun of existingSteps) {
      if (priorStepRun.id === waitingStepRun.id) continue;
      stepsContext[priorStepRun.stepId] = {
        output: priorStepRun.outputText,
        status: priorStepRun.status,
      };
    }
    const context = { trigger: triggerPayload, steps: stepsContext };

    if (targetStep.kind === "shell_cmd") {
      const startMs = yield* Clock.currentTimeMillis;
      const command = interpolateFlowTemplate(targetStep.commandTemplate, context);
      const cwd = targetStep.cwd ? interpolateFlowTemplate(targetStep.cwd, context) : process.cwd();
      const targetSandboxMode = (targetStep as { readonly sandboxMode?: OsSandboxMode | undefined })
        .sandboxMode;
      const shellRunner =
        options.runShellCommand ??
        ((shellInput) =>
          defaultRunShellCommand({
            ...shellInput,
            platform,
            hostEnv,
            ...(targetSandboxMode !== undefined ? { sandboxMode: targetSandboxMode } : {}),
          }));
      const execOutcome = yield* shellRunner({
        command,
        cwd,
        timeoutMs: targetStep.timeoutMs ?? DEFAULT_SHELL_TIMEOUT_MS,
      });
      const endMs = yield* Clock.currentTimeMillis;
      const finishedAt = yield* nowIso();
      const durationMs = Math.max(0, endMs - startMs);
      const outputText = execOutcome.timedOut
        ? `Command timed out:\n${execOutcome.output}`
        : execOutcome.output;
      const succeeded = !execOutcome.timedOut && execOutcome.exitCode === 0;

      yield* sql`
        UPDATE automation_flow_step_runs
        SET
          status = ${succeeded ? "ok" : "error"},
          output_text = ${truncateText(outputText)},
          duration_ms = ${durationMs},
          finished_at = ${finishedAt}
        WHERE id = ${waitingStepRun.id}
      `.pipe(
        Effect.mapError((cause) =>
          toAutomationFlowError("Failed to update approved shell step.", cause),
        ),
      );

      if (!succeeded) {
        const errorMessage =
          outputText.trim().length > 0
            ? outputText
            : `Command exited with code ${String(execOutcome.exitCode)}`;
        yield* updateRunAndFlowStatus({
          runId: existingRun.id,
          flowId: flow.id,
          status: "error",
          errorMessage,
          finishedAt,
          updatedAt: finishedAt,
        });
        const erroredRun = yield* readRunById(existingRun.id);
        if (erroredRun === null) {
          return yield* new AutomationFlowError({
            message: `Automation run '${existingRun.id}' disappeared after shell error.`,
          });
        }
        return {
          run: erroredRun,
          resumed: true,
        } satisfies AutomationFlowsApproveStepResult;
      }

      context.steps[targetStep.id] = {
        output: outputText,
        exitCode: execOutcome.exitCode,
      };
    } else {
      const approvedText = noteText.length > 0 ? `Approved: ${noteText}` : "Approved";
      yield* sql`
        UPDATE automation_flow_step_runs
        SET
          status = 'ok',
          output_text = ${approvedText},
          finished_at = ${resolvedAt}
        WHERE id = ${waitingStepRun.id}
      `.pipe(
        Effect.mapError((cause) => toAutomationFlowError("Failed to update approved step.", cause)),
      );
      context.steps[targetStep.id] = {
        output: approvedText,
        approved: true,
        note: noteText,
      };
    }

    yield* executeRemainingSteps({
      runId: existingRun.id,
      flow,
      startIndex: stepIndex + 1,
      context,
      dryRun: false,
    });

    const resumedRun = yield* readRunById(existingRun.id);
    if (resumedRun === null) {
      return yield* new AutomationFlowError({
        message: `Automation run '${existingRun.id}' disappeared after resume.`,
      });
    }

    return {
      run: resumedRun,
      resumed: true,
    } satisfies AutomationFlowsApproveStepResult;
  });

  const runByName: AutomationFlowService["Service"]["runByName"] = Effect.fn(
    "AutomationFlowService.runByName",
  )(function* (query) {
    const normalized = query.trim().toLowerCase();
    if (normalized.length === 0) {
      return null;
    }

    const flows = yield* readAllFlows();
    const enabledFlows = flows.filter((flow) => flow.enabled);
    const exact = enabledFlows.find((flow) => flow.name.trim().toLowerCase() === normalized);
    const matched =
      exact ?? enabledFlows.find((flow) => flow.name.toLowerCase().includes(normalized));

    if (matched === undefined) {
      return null;
    }

    const result = yield* runNow({
      flowId: matched.id,
      dryRun: false,
      mockTriggerPayload: {
        source: "voice",
        query,
      },
    });

    return {
      matchedName: matched.name,
      status: result.run.status,
    };
  });

  const dispatchWebhook: AutomationFlowService["Service"]["dispatchWebhook"] = Effect.fn(
    "AutomationFlowService.dispatchWebhook",
  )(function* (hookId, payload = {}) {
    const flows = yield* readAllFlows();
    const matching = flows.filter((flow) => {
      if (!flow.enabled || flow.trigger.kind !== "webhook") return false;
      if (flow.trigger.hookId !== hookId) return false;
      if (
        flow.trigger.pathFilter &&
        flow.trigger.pathFilter.trim().length > 0 &&
        typeof payload.path === "string" &&
        !payload.path.includes(flow.trigger.pathFilter.trim())
      ) {
        return false;
      }
      if (
        flow.trigger.secretToken &&
        flow.trigger.secretToken.trim().length > 0 &&
        ("token" in payload || "secretToken" in payload)
      ) {
        const providedToken = payload.secretToken ?? payload.token;
        if (providedToken !== flow.trigger.secretToken) {
          return false;
        }
      }
      return true;
    });

    return yield* Effect.forEach(matching, (flow) =>
      runNow({
        flowId: flow.id,
        dryRun: false,
        mockTriggerPayload: {
          source: "webhook",
          hookId,
          ...payload,
        },
      }),
    );
  });

  const ingestSentryWebhook: AutomationFlowService["Service"]["ingestSentryWebhook"] = Effect.fn(
    "AutomationFlowService.ingestSentryWebhook",
  )(function* (input) {
    const normalized = parseSentryWebhookPayload(input.payload, {
      resourceHeader: input.resourceHeader,
    });
    const autopilotPrompt = buildSentryAutopilotPrompt(normalized);

    const fallbackBodyText =
      input.rawBody !== undefined
        ? null
        : typeof input.payload === "string"
          ? input.payload
          : yield* encodeUnknownJson(input.payload ?? {}).pipe(Effect.orElseSucceed(() => "{}"));
    const bodyBytes =
      input.rawBody !== undefined
        ? typeof input.rawBody === "string"
          ? Buffer.from(input.rawBody, "utf8")
          : Buffer.from(input.rawBody)
        : Buffer.from(fallbackBodyText ?? "{}", "utf8");

    const topSecret = input.secret?.trim() ?? "";
    let signatureVerified = false;
    if (topSecret.length > 0) {
      const sig = input.signature?.trim() ?? "";
      if (!verifySentryHmacSignature({ body: bodyBytes, signature: sig, secret: topSecret })) {
        return {
          accepted: false,
          signatureVerified: false,
          reason: "Invalid or missing Sentry webhook HMAC signature.",
          normalized,
          matchedFlowCount: 0,
          runs: [],
          redactedCategories: normalized.redactedCategories,
        } satisfies IngestSentryWebhookResult;
      }
      signatureVerified = true;
    }

    const flows = yield* readAllFlows();
    const targetHookId = input.hookId?.trim() ?? "";
    const candidates = flows.filter((flow) => {
      if (!flow.enabled || flow.trigger.kind !== "webhook") return false;
      if (targetHookId.length > 0) {
        return flow.trigger.hookId === targetHookId;
      }
      const lowerHook = flow.trigger.hookId.toLowerCase();
      return lowerHook === "sentry" || lowerHook.includes("sentry");
    });

    const matching: Array<AutomationFlow> = [];
    let rejectedByFlowSecret = false;
    for (const flow of candidates) {
      if (flow.trigger.kind !== "webhook") continue;
      if (
        flow.trigger.pathFilter &&
        flow.trigger.pathFilter.trim().length > 0 &&
        !(normalized.url ?? normalized.projectSlug ?? normalized.culprit).includes(
          flow.trigger.pathFilter.trim(),
        )
      ) {
        continue;
      }
      const flowSecret = flow.trigger.secretToken?.trim() ?? "";
      if (flowSecret.length > 0 && topSecret.length === 0) {
        const sig = input.signature?.trim() ?? "";
        if (!verifySentryHmacSignature({ body: bodyBytes, signature: sig, secret: flowSecret })) {
          rejectedByFlowSecret = true;
          continue;
        }
        signatureVerified = true;
      }
      matching.push(flow);
    }

    if (matching.length === 0 && rejectedByFlowSecret) {
      return {
        accepted: false,
        signatureVerified: false,
        reason: "Invalid or missing Sentry webhook HMAC signature for matching flow.",
        normalized,
        matchedFlowCount: 0,
        runs: [],
        redactedCategories: normalized.redactedCategories,
      } satisfies IngestSentryWebhookResult;
    }

    const redactedTriggerPayload: Record<string, unknown> = {
      source: "sentry_webhook",
      resource: normalized.resource,
      action: normalized.action,
      issueId: normalized.issueId,
      shortId: normalized.shortId,
      title: normalized.title,
      culprit: normalized.culprit,
      level: normalized.level,
      projectSlug: normalized.projectSlug,
      environment: normalized.environment,
      release: normalized.release,
      url: normalized.url ?? "",
      message: normalized.message,
      stackFrameCount: normalized.stackFrames.length,
      breadcrumbCount: normalized.breadcrumbs.length,
      hadRedactions: normalized.hadRedactions,
      redactedCategories: normalized.redactedCategories,
      autopilotPrompt,
    };

    const runs = yield* Effect.forEach(matching, (flow) =>
      runNow({
        flowId: flow.id,
        dryRun: input.dryRun === true,
        mockTriggerPayload: {
          hookId: flow.trigger.kind === "webhook" ? flow.trigger.hookId : "sentry",
          ...redactedTriggerPayload,
        },
      }),
    );

    return {
      accepted: true,
      signatureVerified,
      normalized,
      matchedFlowCount: matching.length,
      runs,
      redactedCategories: normalized.redactedCategories,
    } satisfies IngestSentryWebhookResult;
  });

  const dispatchMessagingEvent: AutomationFlowService["Service"]["dispatchMessagingEvent"] =
    Effect.fn("AutomationFlowService.dispatchMessagingEvent")(function* (event) {
      const flows = yield* readAllFlows();
      const lowerText = event.text.toLowerCase();
      const lowerSender = event.sender.toLowerCase();
      const lowerSenderName = (event.senderName ?? "").toLowerCase();

      const matching = flows.filter((flow) => {
        if (!flow.enabled || flow.trigger.kind !== "messaging") return false;
        if (flow.trigger.channel !== "any" && flow.trigger.channel !== event.channel) {
          return false;
        }
        const keyword = flow.trigger.keywordContains?.trim().toLowerCase() ?? "";
        if (keyword.length > 0 && !lowerText.includes(keyword)) {
          return false;
        }
        const senderMatch = flow.trigger.senderMatch?.trim().toLowerCase() ?? "";
        if (
          senderMatch.length > 0 &&
          !lowerSender.includes(senderMatch) &&
          !lowerSenderName.includes(senderMatch)
        ) {
          return false;
        }
        return true;
      });

      return yield* Effect.forEach(matching, (flow) =>
        runNow({
          flowId: flow.id,
          dryRun: false,
          mockTriggerPayload: {
            source: "messaging",
            channel: event.channel,
            sender: event.sender,
            senderName: event.senderName ?? event.sender,
            text: event.text,
            isGroup: event.isGroup ?? false,
          },
        }),
      );
    });

  const dispatchGitEvent: AutomationFlowService["Service"]["dispatchGitEvent"] = Effect.fn(
    "AutomationFlowService.dispatchGitEvent",
  )(function* (event) {
    const flows = yield* readAllFlows();
    const matching = flows.filter((flow) => {
      if (!flow.enabled || flow.trigger.kind !== "git_event") return false;
      if (flow.trigger.eventKind !== event.eventKind) return false;
      if (
        flow.trigger.projectId !== undefined &&
        flow.trigger.projectId !== null &&
        event.projectId !== flow.trigger.projectId
      ) {
        return false;
      }
      return true;
    });

    return yield* Effect.forEach(matching, (flow) =>
      runNow({
        flowId: flow.id,
        dryRun: false,
        mockTriggerPayload: {
          source: "git_event",
          eventKind: event.eventKind,
          projectId: event.projectId ?? null,
          ...event.payload,
        },
      }),
    );
  });

  return AutomationFlowService.of({
    listFlows,
    upsertFlow,
    deleteFlow,
    setFlowEnabled,
    runNow,
    generateFromPrompt,
    listRuns,
    approveStep,
    runByName,
    dispatchWebhook,
    ingestSentryWebhook,
    dispatchMessagingEvent,
    dispatchGitEvent,
  });
});

export const layer = Layer.effect(AutomationFlowService, makeWithOptions());

export const makeLayerForTest = (options: AutomationFlowServiceTestOptions = {}) =>
  Layer.effect(AutomationFlowService, makeWithOptions(options));
