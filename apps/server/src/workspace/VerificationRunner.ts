// @effect-diagnostics-next-line nodeBuiltinImport:off -- Spawns shell gate commands directly with bounded output and explicit SIGTERM/SIGKILL process-tree termination.
import * as NodeChildProcess from "node:child_process";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Uses native realpath/lstat ancestor canonicalization for symlink-safe workspace confinement.
import * as NodeFS from "node:fs";
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Resolves and confines visual diff PNG paths strictly inside the workspace cwd.
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  VerificationRunnerError,
  type VerificationGateCommand,
  type VerificationGateCommandResult,
  type VerificationGateCommandStatus,
  type VerificationGateRunInput,
  type VerificationGateRunResult,
  type VerificationTier,
} from "@t3tools/contracts";
import { DEFAULT_AUTONOMY_POLICY, type AutonomyPolicyConfig } from "@t3tools/contracts/settings";
import {
  classifyVerificationGateTier,
  orderVerificationGatesByTier,
} from "@t3tools/shared/taskContract";
import { getEnabledVerificationGates } from "@t3tools/shared/verificationGates";
import {
  buildVisualDiffOverlayPng,
  comparePngBuffers,
  decodePngRgba,
} from "@t3tools/shared/visualDiff";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  evaluateAutonomyCommand,
  isBlockedPrivateOrMetadataUrl,
  isCloudMetadataUrl,
  isResolvedPathInsideRoot,
} from "../../../../packages/shared/src/autonomyPolicy.ts";
import {
  resolveOsSandboxInvocation,
  scrubHostEnvForAgent,
} from "../../../../packages/shared/src/osSandbox.ts";
import * as ServerSettings from "../serverSettings.ts";

const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_CHARS = 16_000;
const MAX_INLINE_DIFF_IMAGE_BYTES = 150 * 1024;
const SIGKILL_FALLBACK_MS = 500;
const DEFAULT_VISUAL_VIEWPORT_WIDTH = 1280;
const DEFAULT_VISUAL_VIEWPORT_HEIGHT = 800;

function clampTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(timeoutMs)));
}

function killWindowsProcessTree(child: NodeChildProcess.ChildProcess): void {
  const fallbackKill = () => {
    try {
      child.kill();
    } catch {
      // Child already exited before fallback kill.
    }
  };
  try {
    const killer = NodeChildProcess.spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      stdio: "ignore",
      windowsHide: true,
    });
    killer.on("error", fallbackKill);
    killer.unref?.();
  } catch {
    fallbackKill();
  }
}

function signalChildProcess(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
  signal: "SIGTERM" | "SIGKILL",
): void {
  const pid = child.pid;
  if (pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  if (platform === "win32") {
    killWindowsProcessTree(child);
    return;
  }
  try {
    process.kill(-pid, signal);
    return;
  } catch {
    // Process group may already have exited or not be detached; fall back to child PID.
  }
  try {
    child.kill(signal);
  } catch {
    // Child already exited before fallback signal.
  }
}

function terminateChildProcess(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
): void {
  signalChildProcess(child, platform, "SIGTERM");
}

function forceKillChildProcess(
  child: NodeChildProcess.ChildProcess,
  platform: NodeJS.Platform,
): void {
  signalChildProcess(child, platform, "SIGKILL");
}

interface SpawnOutcome {
  readonly status: VerificationGateCommandStatus;
  readonly exitCode: number | null;
  readonly output: string;
  readonly diffImagePath?: string | undefined;
  readonly diffImageDataUrl?: string | undefined;
}

export type CaptureVisualScreenshotFn = (input: {
  readonly url: string;
  readonly width: number;
  readonly height: number;
  readonly timeoutMs: number;
}) => Effect.Effect<Uint8Array, string>;

const runShellCommand = (
  command: string,
  cwd: string,
  timeoutMs: number,
  platform: NodeJS.Platform,
  hostEnv: NodeJS.ProcessEnv,
  autonomyPolicy: AutonomyPolicyConfig,
): Effect.Effect<SpawnOutcome> =>
  Effect.callback<SpawnOutcome>((resume) => {
    const scrubbedEnv = scrubHostEnvForAgent(hostEnv);
    const useOsSandbox = platform !== "win32" && autonomyPolicy.sandboxMode !== "unrestricted";
    const invocation = useOsSandbox
      ? resolveOsSandboxInvocation({
          command: "/bin/sh",
          args: ["-c", command],
          workspaceDir: cwd,
          sandboxMode: autonomyPolicy.sandboxMode ?? "workspace-write",
          platform,
          allowNetwork: !autonomyPolicy.blockPrivateNetworkHttp,
        })
      : { command, args: [] as ReadonlyArray<string>, sandboxed: false };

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
            cwd,
            env: scrubbedEnv,
            shell: false,
            detached: platform !== "win32",
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
          })
        : NodeChildProcess.spawn(command, {
            cwd,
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
          status: "failed",
          exitCode: null,
          output: (error instanceof Error ? error.message : String(error)).slice(
            0,
            MAX_OUTPUT_CHARS,
          ),
        }),
      );
      return;
    }

    let settled = false;
    let timedOut = false;
    let output = "";
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const appendOutput = (chunk: Buffer | string) => {
      if (output.length >= MAX_OUTPUT_CHARS) {
        return;
      }
      const text = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const remaining = MAX_OUTPUT_CHARS - output.length;
      output += text.length <= remaining ? text : text.slice(0, remaining);
    };

    const clearTimers = () => {
      clearTimeout(timeoutTimer);
      if (killTimer !== undefined) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
    };

    const finish = (outcome: SpawnOutcome) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimers();
      cleanupProfile();
      resume(Effect.succeed(outcome));
    };

    // @effect-diagnostics-next-line globalTimersInEffect:off -- Timeout and SIGKILL grace timers bound the child PID inside Effect.callback and are cleared on exit or interruption.
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateChildProcess(child, platform);
      // @effect-diagnostics-next-line globalTimers:off -- Escalates to SIGKILL only on the spawned child PID if SIGTERM does not exit within 500ms.
      killTimer = setTimeout(() => {
        if (!settled) {
          forceKillChildProcess(child, platform);
        }
      }, SIGKILL_FALLBACK_MS);
    }, timeoutMs);

    child.stdout?.on("data", appendOutput);
    child.stderr?.on("data", appendOutput);

    child.on("error", (error) => {
      const errorOutput = output.length > 0 ? output : error.message;
      finish({
        status: timedOut ? "timed_out" : "failed",
        exitCode: null,
        output: errorOutput.slice(0, MAX_OUTPUT_CHARS),
      });
    });

    child.on("close", (exitCode) => {
      const status: VerificationGateCommandStatus = timedOut
        ? "timed_out"
        : exitCode === 0
          ? "passed"
          : "failed";
      finish({
        status,
        exitCode,
        output,
      });
    });

    return Effect.sync(() => {
      settled = true;
      clearTimers();
      cleanupProfile();
      terminateChildProcess(child, platform);
      // @effect-diagnostics-next-line globalTimersInEffect:off -- Escalates interruption cleanup to SIGKILL only for the spawned child PID.
      const interruptKillTimer = setTimeout(() => {
        forceKillChildProcess(child, platform);
      }, SIGKILL_FALLBACK_MS);
      interruptKillTimer.unref?.();
    });
  });

function parseHttpGateUrl(rawUrl: string): URL | null {
  try {
    return new URL(rawUrl);
  } catch {
    return null;
  }
}

function formatPlaywrightCaptureError(error: unknown): string {
  const detail = error instanceof Error ? error.message : String(error);
  return `Playwright Chromium capture failed (${detail}). Install Playwright Chromium or provide a pre-captured PNG path.`;
}

const defaultCaptureVisualScreenshot: CaptureVisualScreenshotFn = Effect.fn(
  "VerificationRunner.captureVisualScreenshot",
)(function* (input) {
  const parsedUrl = parseHttpGateUrl(input.url.trim());
  if (parsedUrl === null || (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:")) {
    return yield* Effect.fail(
      `Invalid visual capture URL "${input.url}": expected an http: or https: URL.`,
    );
  }

  const targetUrl = parsedUrl.toString();
  return yield* Effect.acquireUseRelease(
    Effect.tryPromise({
      try: async () => {
        const { chromium } = await import("playwright-core");
        return await chromium.launch({ headless: true });
      },
      catch: formatPlaywrightCaptureError,
    }),
    (browser) =>
      Effect.tryPromise({
        try: async () => {
          const page = await browser.newPage({
            viewport: { width: input.width, height: input.height },
          });
          try {
            await page.goto(targetUrl, { waitUntil: "load", timeout: input.timeoutMs });
            const png = await page.screenshot({ type: "png", timeout: input.timeoutMs });
            return new Uint8Array(png);
          } finally {
            await page.close();
          }
        },
        catch: formatPlaywrightCaptureError,
      }),
    (browser) => Effect.promise(() => browser.close().catch(() => undefined)),
  );
});

function isUrlBlockedByAutonomyPolicy(
  rawUrl: string,
  autonomyPolicy: AutonomyPolicyConfig,
): boolean {
  if (!autonomyPolicy.enabled) {
    return false;
  }
  if (autonomyPolicy.blockPrivateNetworkHttp) {
    return isBlockedPrivateOrMetadataUrl(rawUrl, true);
  }
  return isCloudMetadataUrl(rawUrl);
}

const runHttpAssertion = Effect.fn("VerificationRunner.runHttpAssertion")(function* (
  httpClient: HttpClient.HttpClient,
  gate: VerificationGateCommand,
  timeoutMs: number,
  autonomyPolicy: AutonomyPolicyConfig,
): Effect.fn.Return<SpawnOutcome> {
  const rawUrl = gate.command.trim();
  const parsedUrl = parseHttpGateUrl(rawUrl);
  if (parsedUrl === null) {
    return {
      status: "failed",
      exitCode: null,
      output: `Invalid HTTP gate URL: ${rawUrl}`,
    };
  }

  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    return {
      status: "failed",
      exitCode: null,
      output: `Unsupported URL protocol "${parsedUrl.protocol}" for HTTP gate; expected http: or https:.`,
    };
  }

  const url = parsedUrl.toString();
  if (isUrlBlockedByAutonomyPolicy(url, autonomyPolicy)) {
    return {
      status: "failed",
      exitCode: null,
      output: `Blocked HTTP gate URL by autonomy policy (private network or metadata endpoint): ${url}`,
    };
  }
  const responseOutcome = yield* Effect.gen(function* () {
    const response = yield* httpClient.execute(HttpClientRequest.get(url));
    const text = yield* response.text;
    return { status: response.status, text };
  }).pipe(
    Effect.timeoutOption(timeoutMs),
    Effect.map((result) => ({ ok: true as const, result })),
    Effect.catch((error) =>
      Effect.succeed({
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      }),
    ),
  );

  if (!responseOutcome.ok) {
    return {
      status: "failed",
      exitCode: null,
      output: `HTTP request failed for ${url}: ${responseOutcome.message}`.slice(
        0,
        MAX_OUTPUT_CHARS,
      ),
    };
  }

  if (Option.isNone(responseOutcome.result)) {
    return {
      status: "timed_out",
      exitCode: null,
      output: `HTTP assertion timed out after ${timeoutMs}ms: ${url}`,
    };
  }

  const { status, text } = responseOutcome.result.value;
  const preview = text.slice(0, MAX_OUTPUT_CHARS);
  const statusPassed =
    gate.expectedStatus !== undefined
      ? status === gate.expectedStatus
      : status >= 200 && status < 300;

  if (!statusPassed) {
    const expectedDesc =
      gate.expectedStatus !== undefined ? `HTTP ${gate.expectedStatus}` : "HTTP 2xx";
    const detail = `Expected ${expectedDesc}, received HTTP ${status} for ${url}`;
    return {
      status: "failed",
      exitCode: status,
      output: (preview.length > 0 ? `${detail}\n${preview}` : detail).slice(0, MAX_OUTPUT_CHARS),
    };
  }

  const forbidden = gate.forbidText?.trim();
  if (forbidden !== undefined && forbidden.length > 0) {
    if (preview.toLowerCase().includes(forbidden.toLowerCase())) {
      const detail = `Response from ${url} matched forbidden text "${forbidden}"`;
      return {
        status: "failed",
        exitCode: status,
        output: (preview.length > 0 ? `${detail}\n${preview}` : detail).slice(0, MAX_OUTPUT_CHARS),
      };
    }
  }

  return {
    status: "passed",
    exitCode: status,
    output: `HTTP ${status} ${url} (${text.length} chars)`,
  };
});

async function canonicalizePathWithAncestors(targetPath: string): Promise<string | null> {
  let candidate = NodePath.resolve(targetPath);
  const missingSuffix: Array<string> = [];

  while (true) {
    try {
      const real = await NodeFS.promises.realpath(candidate);
      return NodePath.resolve(real, ...missingSuffix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return null;
      }
    }

    // A dangling symlink reports ENOENT from realpath while lstat still succeeds; fail closed.
    try {
      await NodeFS.promises.lstat(candidate);
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        return null;
      }
    }

    const parent = NodePath.dirname(candidate);
    if (parent === candidate) {
      return null;
    }
    missingSuffix.unshift(NodePath.basename(candidate));
    candidate = parent;
  }
}

async function resolvePathInsideCwdReal(
  cwd: string,
  targetPath: string,
): Promise<{ readonly canonicalPath: string; readonly relativePath: string } | null> {
  const trimmed = targetPath.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let canonicalRoot: string;
  try {
    canonicalRoot = await NodeFS.promises.realpath(NodePath.resolve(cwd));
  } catch {
    return null;
  }
  const lexicalTarget = NodePath.resolve(NodePath.resolve(cwd), trimmed);
  const canonicalTarget = await canonicalizePathWithAncestors(lexicalTarget);
  if (
    canonicalTarget === null ||
    !isResolvedPathInsideRoot(canonicalTarget, canonicalRoot, { allowEqual: false })
  ) {
    return null;
  }
  return {
    canonicalPath: canonicalTarget,
    relativePath: NodePath.relative(canonicalRoot, canonicalTarget).replaceAll("\\", "/"),
  };
}

function tryVisualOp<A>(
  fn: () => A,
): { readonly ok: true; readonly value: A } | { readonly ok: false; readonly message: string } {
  try {
    return { ok: true, value: fn() };
  } catch (error) {
    return {
      ok: false,
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

function readFileOutcome(fileSystem: FileSystem.FileSystem, filePath: string) {
  return fileSystem.readFile(filePath).pipe(
    Effect.map((bytes) => ({ ok: true as const, bytes })),
    Effect.catch((error) =>
      Effect.succeed({
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      }),
    ),
  );
}

function deriveDiffImageRelativePath(baselinePath: string): string {
  const parsed = NodePath.parse(baselinePath);
  return NodePath.join(parsed.dir, `${parsed.name}.diff.png`);
}

const runVisualDiffGate = Effect.fn("VerificationRunner.runVisualDiffGate")(function* (
  fileSystem: FileSystem.FileSystem,
  captureVisualScreenshot: CaptureVisualScreenshotFn,
  gate: VerificationGateCommand,
  cwd: string,
  timeoutMs: number,
  autonomyPolicy: AutonomyPolicyConfig,
): Effect.fn.Return<SpawnOutcome> {
  const actualPath = gate.command.trim();
  const baselinePath = gate.baselinePath?.trim() ?? "";
  if (baselinePath.length === 0) {
    return {
      status: "failed",
      exitCode: null,
      output: "Visual diff gate requires a non-empty baselinePath.",
    };
  }

  const resolvedActualEntry = yield* Effect.promise(() =>
    resolvePathInsideCwdReal(cwd, actualPath),
  );
  if (resolvedActualEntry === null) {
    return {
      status: "failed",
      exitCode: null,
      output: `Visual actual path must stay inside workspace cwd: ${actualPath}`,
    };
  }
  const resolvedActual = resolvedActualEntry.canonicalPath;

  const resolvedBaselineEntry = yield* Effect.promise(() =>
    resolvePathInsideCwdReal(cwd, baselinePath),
  );
  if (resolvedBaselineEntry === null) {
    return {
      status: "failed",
      exitCode: null,
      output: `Visual baseline path must stay inside workspace cwd: ${baselinePath}`,
    };
  }
  const resolvedBaseline = resolvedBaselineEntry.canonicalPath;

  const rawCaptureUrl = gate.captureUrl?.trim();
  if (rawCaptureUrl !== undefined && rawCaptureUrl.length > 0) {
    const parsedCaptureUrl = parseHttpGateUrl(rawCaptureUrl);
    if (parsedCaptureUrl === null) {
      return {
        status: "failed",
        exitCode: null,
        output: `Invalid visual capture URL: ${rawCaptureUrl}`,
      };
    }
    if (parsedCaptureUrl.protocol !== "http:" && parsedCaptureUrl.protocol !== "https:") {
      return {
        status: "failed",
        exitCode: null,
        output: `Unsupported URL protocol "${parsedCaptureUrl.protocol}" for visual capture URL; expected http: or https:.`,
      };
    }
    const captureUrl = parsedCaptureUrl.toString();
    if (isUrlBlockedByAutonomyPolicy(captureUrl, autonomyPolicy)) {
      return {
        status: "failed",
        exitCode: null,
        output: `Blocked visual capture URL by autonomy policy (private network or metadata endpoint): ${captureUrl}`,
      };
    }

    const captureOutcome = yield* captureVisualScreenshot({
      url: captureUrl,
      width: gate.viewportWidth ?? DEFAULT_VISUAL_VIEWPORT_WIDTH,
      height: gate.viewportHeight ?? DEFAULT_VISUAL_VIEWPORT_HEIGHT,
      timeoutMs,
    }).pipe(
      Effect.map((bytes) => ({ ok: true as const, bytes })),
      Effect.catch((message) => Effect.succeed({ ok: false as const, message })),
    );
    if (!captureOutcome.ok) {
      return {
        status: "failed",
        exitCode: null,
        output: captureOutcome.message.slice(0, MAX_OUTPUT_CHARS),
      };
    }

    const writeActualOutcome = yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(NodePath.dirname(resolvedActual), { recursive: true });
      yield* fileSystem.writeFile(resolvedActual, captureOutcome.bytes);
    }).pipe(
      Effect.as({ ok: true as const }),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    if (!writeActualOutcome.ok) {
      return {
        status: "failed",
        exitCode: null,
        output:
          `Failed to write captured PNG to ${actualPath}: ${writeActualOutcome.message}`.slice(
            0,
            MAX_OUTPUT_CHARS,
          ),
      };
    }
  }

  const actualRead = yield* readFileOutcome(fileSystem, resolvedActual);
  if (!actualRead.ok) {
    return {
      status: "failed",
      exitCode: null,
      output: `Failed to read actual PNG at ${actualPath}: ${actualRead.message}`.slice(
        0,
        MAX_OUTPUT_CHARS,
      ),
    };
  }

  const actualDecoded = tryVisualOp(() => decodePngRgba(actualRead.bytes));
  if (!actualDecoded.ok) {
    return {
      status: "failed",
      exitCode: null,
      output: `Invalid actual PNG at ${actualPath}: ${actualDecoded.message}`.slice(
        0,
        MAX_OUTPUT_CHARS,
      ),
    };
  }

  const baselineExists = yield* fileSystem.exists(resolvedBaseline).pipe(
    Effect.map((exists) => ({ ok: true as const, exists })),
    Effect.catch((error) =>
      Effect.succeed({
        ok: false as const,
        message: error instanceof Error ? error.message : String(error),
      }),
    ),
  );
  if (!baselineExists.ok) {
    return {
      status: "failed",
      exitCode: null,
      output: `Failed to check visual baseline at ${baselinePath}: ${baselineExists.message}`.slice(
        0,
        MAX_OUTPUT_CHARS,
      ),
    };
  }

  if (!baselineExists.exists) {
    if (gate.updateBaseline === false) {
      return {
        status: "failed",
        exitCode: null,
        output: `Visual baseline not found at ${baselinePath}`,
      };
    }

    const createResult = yield* Effect.gen(function* () {
      yield* fileSystem.makeDirectory(NodePath.dirname(resolvedBaseline), { recursive: true });
      yield* fileSystem.writeFile(resolvedBaseline, actualRead.bytes);
    }).pipe(
      Effect.as({ ok: true as const }),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    if (!createResult.ok) {
      return {
        status: "failed",
        exitCode: null,
        output:
          `Failed to create visual baseline at ${baselinePath}: ${createResult.message}`.slice(
            0,
            MAX_OUTPUT_CHARS,
          ),
      };
    }

    return {
      status: "passed",
      exitCode: 0,
      output: `Created visual baseline ${baselinePath} (${actualDecoded.value.width}x${actualDecoded.value.height})`,
    };
  }

  const baselineRead = yield* readFileOutcome(fileSystem, resolvedBaseline);
  if (!baselineRead.ok) {
    return {
      status: "failed",
      exitCode: null,
      output: `Failed to read visual baseline at ${baselinePath}: ${baselineRead.message}`.slice(
        0,
        MAX_OUTPUT_CHARS,
      ),
    };
  }

  const diffResult = tryVisualOp(() =>
    comparePngBuffers({
      baseline: baselineRead.bytes,
      actual: actualRead.bytes,
      maxDiffPercent: gate.maxDiffPercent ?? 1,
    }),
  );
  if (!diffResult.ok) {
    return {
      status: "failed",
      exitCode: null,
      output:
        `Failed to compare PNGs ${actualPath} vs ${baselinePath}: ${diffResult.message}`.slice(
          0,
          MAX_OUTPUT_CHARS,
        ),
    };
  }

  const diff = diffResult.value;
  if (gate.updateBaseline === true && !diff.passed) {
    const writeResult = yield* fileSystem.writeFile(resolvedBaseline, actualRead.bytes).pipe(
      Effect.as({ ok: true as const }),
      Effect.catch((error) =>
        Effect.succeed({
          ok: false as const,
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
    if (!writeResult.ok) {
      return {
        status: "failed",
        exitCode: null,
        output: `Failed to update visual baseline at ${baselinePath}: ${writeResult.message}`.slice(
          0,
          MAX_OUTPUT_CHARS,
        ),
      };
    }

    return {
      status: "passed",
      exitCode: 0,
      output: `Updated visual baseline ${baselinePath} (previous diff ${diff.diffPercent.toFixed(2)}%)`,
    };
  }

  const dimensionNote = diff.dimensionMismatch
    ? ` dimension mismatch (baseline ${diff.baselineWidth}x${diff.baselineHeight})`
    : "";

  let diffImagePath: string | undefined;
  let diffImageDataUrl: string | undefined;
  if (!diff.passed && !diff.dimensionMismatch) {
    const overlayResult = tryVisualOp(() =>
      buildVisualDiffOverlayPng({
        baseline: baselineRead.bytes,
        actual: actualRead.bytes,
      }),
    );
    if (overlayResult.ok && overlayResult.value !== null) {
      const overlayBytes = overlayResult.value;
      const diffRelCandidate = deriveDiffImageRelativePath(baselinePath);
      const resolvedDiffEntry = yield* Effect.promise(() =>
        resolvePathInsideCwdReal(cwd, diffRelCandidate),
      );
      if (resolvedDiffEntry !== null) {
        const writeOverlayOutcome = yield* Effect.gen(function* () {
          yield* fileSystem.makeDirectory(NodePath.dirname(resolvedDiffEntry.canonicalPath), {
            recursive: true,
          });
          yield* fileSystem.writeFile(resolvedDiffEntry.canonicalPath, overlayBytes);
        }).pipe(
          Effect.as({ ok: true as const }),
          Effect.orElseSucceed(() => ({ ok: false as const })),
        );
        if (writeOverlayOutcome.ok) {
          diffImagePath = resolvedDiffEntry.relativePath;
        }
      }
      if (overlayBytes.byteLength <= MAX_INLINE_DIFF_IMAGE_BYTES) {
        diffImageDataUrl = `data:image/png;base64,${Buffer.from(overlayBytes).toString("base64")}`;
      }
    }
  }

  return {
    status: diff.passed ? "passed" : "failed",
    exitCode: diff.passed ? 0 : 1,
    output: `Visual diff ${actualPath} vs ${baselinePath}${dimensionNote} (${diff.diffPixels}/${diff.totalPixels} pixels, ${diff.diffPercent.toFixed(2)}%, max ${diff.maxDiffPercent}%, ${diff.width}x${diff.height})`,
    ...(diffImagePath !== undefined ? { diffImagePath } : {}),
    ...(diffImageDataUrl !== undefined ? { diffImageDataUrl } : {}),
  };
});

export interface TieredVerificationRunInput extends VerificationGateRunInput {
  readonly tiers?: ReadonlyArray<VerificationTier> | undefined;
  readonly stopOnTierFailure?: boolean | undefined;
}

export class VerificationRunner extends Context.Service<
  VerificationRunner,
  {
    readonly runGates: (
      input: VerificationGateRunInput,
    ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
    readonly runTieredVerification: (
      input: TieredVerificationRunInput,
    ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  }
>()("t3/workspace/VerificationRunner") {}

function createVerificationRunner(
  fileSystem: FileSystem.FileSystem,
  httpClient: HttpClient.HttpClient,
  captureVisualScreenshot: CaptureVisualScreenshotFn,
  serverSettingsOpt: Option.Option<ServerSettings.ServerSettingsService["Service"]> = Option.none(),
): VerificationRunner["Service"] {
  const resolveAutonomyPolicy = Effect.fnUntraced(function* () {
    const runtimeSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const activeSettingsOpt = Option.isSome(runtimeSettingsOpt)
      ? runtimeSettingsOpt
      : serverSettingsOpt;
    if (Option.isNone(activeSettingsOpt)) {
      return DEFAULT_AUTONOMY_POLICY;
    }
    return yield* activeSettingsOpt.value.getSettings.pipe(
      Effect.map((settings) => settings.autonomyPolicy),
      Effect.orElseSucceed(() => DEFAULT_AUTONOMY_POLICY),
    );
  });

  const executeGates = Effect.fnUntraced(function* (
    rawCwd: string,
    commands: ReadonlyArray<VerificationGateCommand>,
    rawTimeoutMs: number | undefined,
    stopOnTierFailure: boolean,
  ) {
    const cwd = rawCwd.trim();
    if (cwd.length === 0) {
      return yield* new VerificationRunnerError({
        message: "Verification working directory must not be empty.",
      });
    }

    const cwdStat = yield* fileSystem.stat(cwd).pipe(
      Effect.mapError(
        () =>
          new VerificationRunnerError({
            message: `Verification working directory does not exist: ${cwd}`,
          }),
      ),
    );
    if (cwdStat.type !== "Directory") {
      return yield* new VerificationRunnerError({
        message: `Verification working directory is not a directory: ${cwd}`,
      });
    }

    const platform = yield* HostProcess.Platform;
    const hostEnv = yield* HostProcess.Environment;
    const autonomyPolicy = yield* resolveAutonomyPolicy();
    const timeoutMs = clampTimeoutMs(rawTimeoutMs);
    const enabledGates = new Set(getEnabledVerificationGates(commands));
    const totalStartedAt = yield* Clock.currentTimeMillis;
    const results: Array<VerificationGateCommandResult> = [];
    let failedTier: VerificationTier | null = null;

    for (const gate of commands) {
      const gateTier = classifyVerificationGateTier(gate);
      if (stopOnTierFailure && failedTier !== null && gateTier !== failedTier) {
        results.push({
          id: gate.id,
          label: gate.label,
          command: gate.command,
          status: "skipped",
          exitCode: null,
          durationMs: 0,
          output: `Skipped after earlier ${failedTier} tier failure.`,
        });
        continue;
      }

      if (!enabledGates.has(gate)) {
        results.push({
          id: gate.id,
          label: gate.label,
          command: gate.command,
          status: "skipped",
          exitCode: null,
          durationMs: 0,
          output: "",
        });
        continue;
      }

      const commandStartedAt = yield* Clock.currentTimeMillis;
      let outcome: SpawnOutcome;
      if (gate.kind === "http") {
        outcome = yield* runHttpAssertion(httpClient, gate, timeoutMs, autonomyPolicy);
      } else if (gate.kind === "visual") {
        outcome = yield* runVisualDiffGate(
          fileSystem,
          captureVisualScreenshot,
          gate,
          cwd,
          timeoutMs,
          autonomyPolicy,
        );
      } else {
        const trimmedCommand = gate.command.trim();
        const evaluation = evaluateAutonomyCommand(trimmedCommand, autonomyPolicy);
        outcome =
          evaluation.decision !== "allow"
            ? {
                status: "failed",
                exitCode: null,
                output: `Shell verification gate blocked by autonomy policy (${evaluation.decision}: ${evaluation.matchedPattern ?? "policy"})`,
              }
            : yield* runShellCommand(
                trimmedCommand,
                cwd,
                timeoutMs,
                platform,
                hostEnv,
                autonomyPolicy,
              );
      }
      const commandFinishedAt = yield* Clock.currentTimeMillis;
      results.push({
        id: gate.id,
        label: gate.label,
        command: gate.command,
        status: outcome.status,
        exitCode: outcome.exitCode,
        durationMs: Math.max(0, Math.round(commandFinishedAt - commandStartedAt)),
        output: outcome.output,
        ...(outcome.diffImagePath !== undefined ? { diffImagePath: outcome.diffImagePath } : {}),
        ...(outcome.diffImageDataUrl !== undefined
          ? { diffImageDataUrl: outcome.diffImageDataUrl }
          : {}),
      });

      if (stopOnTierFailure && (outcome.status === "failed" || outcome.status === "timed_out")) {
        failedTier ??= gateTier;
      }
    }

    const totalFinishedAt = yield* Clock.currentTimeMillis;
    const passed = results.every(
      (result) => result.status === "passed" || result.status === "skipped",
    );

    return {
      passed,
      totalDurationMs: Math.max(0, Math.round(totalFinishedAt - totalStartedAt)),
      results,
    };
  });

  const runGates: VerificationRunner["Service"]["runGates"] = Effect.fn(
    "VerificationRunner.runGates",
  )(function* (input: VerificationGateRunInput) {
    return yield* executeGates(input.cwd, input.commands, input.timeoutMs, false);
  });

  const runTieredVerification: VerificationRunner["Service"]["runTieredVerification"] = Effect.fn(
    "VerificationRunner.runTieredVerification",
  )(function* (input: TieredVerificationRunInput) {
    const orderedCommands = orderVerificationGatesByTier(input.commands, input.tiers);
    return yield* executeGates(
      input.cwd,
      orderedCommands,
      input.timeoutMs,
      input.stopOnTierFailure ?? false,
    );
  });

  return VerificationRunner.of({ runGates, runTieredVerification });
}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const httpClient = yield* HttpClient.HttpClient;
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
  return createVerificationRunner(
    fileSystem,
    httpClient,
    defaultCaptureVisualScreenshot,
    serverSettingsOpt,
  );
});

export const layerWithoutHttpClient = Layer.effect(VerificationRunner, make);

export const layer = layerWithoutHttpClient.pipe(Layer.provide(FetchHttpClient.layer));

export const makeLayerWithVisualCapturer = (captureFn: CaptureVisualScreenshotFn) =>
  Layer.effect(
    VerificationRunner,
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const httpClient = yield* HttpClient.HttpClient;
      const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
      return createVerificationRunner(fileSystem, httpClient, captureFn, serverSettingsOpt);
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
