// @effect-diagnostics-next-line nodeBuiltinImport:off -- Spawns shell gate commands directly with bounded output and explicit SIGTERM/SIGKILL PID termination.
import * as NodeChildProcess from "node:child_process";

import {
  VerificationRunnerError,
  type VerificationGateCommandResult,
  type VerificationGateCommandStatus,
  type VerificationGateRunInput,
  type VerificationGateRunResult,
} from "@t3tools/contracts";
import { getEnabledVerificationGates } from "@t3tools/shared/verificationGates";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

const DEFAULT_TIMEOUT_MS = 120_000;
const MIN_TIMEOUT_MS = 1_000;
const MAX_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_CHARS = 16_000;
const SIGKILL_FALLBACK_MS = 500;

function clampTimeoutMs(timeoutMs: number | undefined): number {
  if (timeoutMs === undefined || !Number.isFinite(timeoutMs)) {
    return DEFAULT_TIMEOUT_MS;
  }
  return Math.max(MIN_TIMEOUT_MS, Math.min(MAX_TIMEOUT_MS, Math.floor(timeoutMs)));
}

function terminateChildProcess(child: NodeChildProcess.ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    child.kill("SIGTERM");
  } catch {
    return;
  }
}

function forceKillChildProcess(child: NodeChildProcess.ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    child.kill("SIGKILL");
  } catch {
    // Child already exited before the SIGKILL grace timer fired.
  }
}

interface SpawnOutcome {
  readonly status: VerificationGateCommandStatus;
  readonly exitCode: number | null;
  readonly output: string;
}

const runShellCommand = (
  command: string,
  cwd: string,
  timeoutMs: number,
): Effect.Effect<SpawnOutcome> =>
  Effect.callback<SpawnOutcome>((resume) => {
    const child = NodeChildProcess.spawn(command, {
      cwd,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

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
      resume(Effect.succeed(outcome));
    };

    // @effect-diagnostics-next-line globalTimersInEffect:off -- Timeout and SIGKILL grace timers bound the child PID inside Effect.callback and are cleared on exit or interruption.
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateChildProcess(child);
      // @effect-diagnostics-next-line globalTimers:off -- Escalates to SIGKILL only on the spawned child PID if SIGTERM does not exit within 500ms.
      killTimer = setTimeout(() => {
        if (!settled) {
          forceKillChildProcess(child);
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
      terminateChildProcess(child);
      // @effect-diagnostics-next-line globalTimersInEffect:off -- Escalates interruption cleanup to SIGKILL only for the spawned child PID.
      const interruptKillTimer = setTimeout(() => {
        forceKillChildProcess(child);
      }, SIGKILL_FALLBACK_MS);
      interruptKillTimer.unref?.();
    });
  });

export class VerificationRunner extends Context.Service<
  VerificationRunner,
  {
    readonly runGates: (
      input: VerificationGateRunInput,
    ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  }
>()("t3/workspace/VerificationRunner") {}

const make = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;

  const runGates: VerificationRunner["Service"]["runGates"] = Effect.fn(
    "VerificationRunner.runGates",
  )(function* (input: VerificationGateRunInput) {
    const cwd = input.cwd.trim();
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

    const timeoutMs = clampTimeoutMs(input.timeoutMs);
    const enabledGates = new Set(getEnabledVerificationGates(input.commands));
    const totalStartedAt = yield* Clock.currentTimeMillis;
    const results: Array<VerificationGateCommandResult> = [];

    for (const gate of input.commands) {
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
      const outcome = yield* runShellCommand(gate.command.trim(), cwd, timeoutMs);
      const commandFinishedAt = yield* Clock.currentTimeMillis;
      results.push({
        id: gate.id,
        label: gate.label,
        command: gate.command,
        status: outcome.status,
        exitCode: outcome.exitCode,
        durationMs: Math.max(0, Math.round(commandFinishedAt - commandStartedAt)),
        output: outcome.output,
      });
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

  return VerificationRunner.of({ runGates });
});

export const layer = Layer.effect(VerificationRunner, make);
