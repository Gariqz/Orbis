import { type VerificationGateRunResult } from "@t3tools/contracts";

const VERIFICATION_RUN_HISTORY_STORAGE_KEY = "t3code:verification-runs:v1";
const MAX_VERIFICATION_RUN_HISTORY_ENTRIES = 50;

export interface VerificationRunHistoryEntry {
  readonly timestamp: string;
  readonly passed: boolean;
  readonly totalDurationMs: number;
  readonly passedCount: number;
  readonly failedCount: number;
  readonly roleOrPipeline?: string | undefined;
  readonly passedGates?: number | undefined;
  readonly totalGates?: number | undefined;
}

function getStorage(): Storage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage ?? null;
  } catch {
    return null;
  }
}

function isVerificationRunHistoryEntry(value: unknown): value is VerificationRunHistoryEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.timestamp === "string" &&
    typeof candidate.passed === "boolean" &&
    typeof candidate.totalDurationMs === "number" &&
    Number.isFinite(candidate.totalDurationMs) &&
    typeof candidate.passedCount === "number" &&
    Number.isFinite(candidate.passedCount) &&
    typeof candidate.failedCount === "number" &&
    Number.isFinite(candidate.failedCount) &&
    (candidate.roleOrPipeline === undefined || typeof candidate.roleOrPipeline === "string") &&
    (candidate.passedGates === undefined ||
      (typeof candidate.passedGates === "number" && Number.isFinite(candidate.passedGates))) &&
    (candidate.totalGates === undefined ||
      (typeof candidate.totalGates === "number" && Number.isFinite(candidate.totalGates)))
  );
}

export function readVerificationRunHistory(): ReadonlyArray<VerificationRunHistoryEntry> {
  const storage = getStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(VERIFICATION_RUN_HISTORY_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .filter(isVerificationRunHistoryEntry)
      .slice(-MAX_VERIFICATION_RUN_HISTORY_ENTRIES);
  } catch {
    return [];
  }
}

export function recordVerificationRun(
  result: VerificationGateRunResult,
  options?: { readonly roleOrPipeline?: string | undefined } | string,
): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }

  let passedCount = 0;
  let failedCount = 0;
  for (const gateResult of result.results) {
    if (gateResult.status === "passed") {
      passedCount += 1;
    } else if (gateResult.status === "failed" || gateResult.status === "timed_out") {
      failedCount += 1;
    }
  }

  const rawRoleOrPipeline = typeof options === "string" ? options : options?.roleOrPipeline;
  const trimmedRoleOrPipeline = rawRoleOrPipeline?.trim();
  const passedGates = result.results.filter((r) => r.status === "passed").length;
  const totalGates = result.results.filter((r) => r.status !== "skipped").length;

  const nextEntry: VerificationRunHistoryEntry = {
    timestamp: new Date().toISOString(),
    passed: result.passed,
    totalDurationMs: result.totalDurationMs,
    passedCount,
    failedCount,
    ...(trimmedRoleOrPipeline && trimmedRoleOrPipeline.length > 0
      ? { roleOrPipeline: trimmedRoleOrPipeline }
      : {}),
    passedGates,
    totalGates,
  };

  const nextHistory = [...readVerificationRunHistory(), nextEntry].slice(
    -MAX_VERIFICATION_RUN_HISTORY_ENTRIES,
  );

  try {
    storage.setItem(VERIFICATION_RUN_HISTORY_STORAGE_KEY, JSON.stringify(nextHistory));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}
