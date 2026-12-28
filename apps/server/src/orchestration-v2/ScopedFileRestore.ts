// @effect-diagnostics nodeBuiltinImport:off
import * as NodeChildProcess from "node:child_process";

import {
  CheckpointRestoreRpcError,
  type CheckpointRestoreScopedFilesInput,
  type CheckpointRestoreScopedFilesResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { canRestoreScopedFiles } from "./CheckpointRestoreSafety.ts";

const SAFE_COMMIT_SHA_PATTERN = /^(?:[0-9a-fA-F]{7,40}|HEAD(?:~\d+)?)$/;

function normalizeRelativeCandidate(rawPath: string): string {
  let normalized = rawPath.trim().replaceAll("\\", "/");
  while (normalized.startsWith("./")) {
    normalized = normalized.slice(2);
  }
  return normalized;
}

function isSafeScopedPath(rawPath: string): boolean {
  const trimmed = rawPath.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) return false;
  if (trimmed.startsWith("-")) return false;
  const normalized = normalizeRelativeCandidate(trimmed);
  if (normalized.length === 0 || normalized.startsWith("-")) return false;
  return canRestoreScopedFiles([normalized], []).allowed;
}

function execGitCheckout(
  cwd: string,
  targetCommitSha: string,
  paths: ReadonlyArray<string>,
): Effect.Effect<void, CheckpointRestoreRpcError> {
  return Effect.callback<void, CheckpointRestoreRpcError>((resume) => {
    const child = NodeChildProcess.execFile(
      "git",
      ["checkout", targetCommitSha, "--", ...paths],
      { cwd },
      (error, _stdout, stderr) => {
        if (error !== null) {
          const detail = stderr.trim();
          resume(
            Effect.fail(
              new CheckpointRestoreRpcError({
                message:
                  detail.length > 0
                    ? `Failed to restore scoped files: ${detail}`
                    : `Failed to restore scoped files: ${error.message}`,
              }),
            ),
          );
          return;
        }
        resume(Effect.void);
      },
    );
    return Effect.sync(() => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
      }
    });
  });
}

export const restoreScopedCheckpointFiles = Effect.fn(
  "ScopedFileRestore.restoreScopedCheckpointFiles",
)(function* (
  input: CheckpointRestoreScopedFilesInput,
): Effect.fn.Return<CheckpointRestoreScopedFilesResult, CheckpointRestoreRpcError> {
  const cwd = input.cwd.trim();
  if (cwd.length === 0) {
    return yield* new CheckpointRestoreRpcError({
      message: "Scoped file restore requires a non-empty workspace directory.",
    });
  }

  const targetCommitSha = input.targetCommitSha.trim();
  if (!SAFE_COMMIT_SHA_PATTERN.test(targetCommitSha)) {
    return yield* new CheckpointRestoreRpcError({
      message: `Invalid target commit SHA for scoped restore: ${input.targetCommitSha}`,
    });
  }

  const validPaths: Array<string> = [];
  const seenValid = new Set<string>();
  const skippedPaths: Array<string> = [];

  for (const rawPath of input.paths) {
    if (!isSafeScopedPath(rawPath)) {
      skippedPaths.push(rawPath);
      continue;
    }
    const normalized = normalizeRelativeCandidate(rawPath);
    if (!seenValid.has(normalized)) {
      seenValid.add(normalized);
      validPaths.push(normalized);
    }
  }

  if (validPaths.length === 0) {
    return yield* new CheckpointRestoreRpcError({
      message: "No valid scoped file paths to restore.",
    });
  }

  const safety = canRestoreScopedFiles(validPaths, []);
  if (!safety.allowed) {
    return yield* new CheckpointRestoreRpcError({
      message: safety.reason,
    });
  }

  yield* execGitCheckout(cwd, targetCommitSha, validPaths);

  return {
    restoredPaths: validPaths,
    skippedPaths,
  } satisfies CheckpointRestoreScopedFilesResult;
});
