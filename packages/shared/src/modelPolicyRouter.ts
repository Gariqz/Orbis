export type ModelPolicyEffort = "low" | "medium" | "high";

export type ModelPolicyTier = "keep_warm" | "fast_cheap" | "standard" | "flagship";

export interface TurnModelPolicySignals {
  readonly isWarmThread: boolean;
  readonly interactionMode: "plan" | "build" | "chat" | string;
  readonly isVerificationFollowUp?: boolean | undefined;
  readonly verificationRetryAttempt?: number | undefined;
  readonly messageLength: number;
  readonly attachmentCount?: number | undefined;
  readonly hasStackTrace?: boolean | undefined;
  readonly impactedFileCount?: number | undefined;
  readonly budgetUsagePercent?: number | null | undefined;
  readonly warningThresholdPercent?: number | undefined;
  readonly currentEffort?: "low" | "medium" | "high" | "xhigh" | undefined;
  readonly roleId?: string | null | undefined;
  readonly isDelegatedSubtask?: boolean | undefined;
}

export interface TurnModelPolicyDecision {
  readonly effort: ModelPolicyEffort;
  readonly modelTier: ModelPolicyTier;
  readonly reason: string;
  readonly softThrottled: boolean;
}

const DEFAULT_WARNING_THRESHOLD_PERCENT = 80;
const SHORT_MESSAGE_MAX_CHARS = 160;
const LARGE_IMPACT_FILE_COUNT = 5;

const LIGHTWEIGHT_ROLE_IDS = new Set([
  "researcher",
  "research",
  "docs-writer",
  "summarizer",
  "triage",
  "lite",
  "fast",
]);

function normalizeNonNegativeInt(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.floor(value);
}

function normalizeThresholdPercent(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) {
    return DEFAULT_WARNING_THRESHOLD_PERCENT;
  }
  return Math.min(100, Math.max(0, value));
}

function capEffortForBudget(effort: ModelPolicyEffort, softThrottled: boolean): ModelPolicyEffort {
  if (softThrottled && effort === "high") {
    return "medium";
  }
  return effort;
}

/**
 * Deterministically selects effort and model tier for a turn.
 * Warm threads keep their active model (`keep_warm`) to preserve provider prompt caches
 * and adjust reasoning effort first before any model tier downgrade.
 */
export function selectTurnModelPolicy(signals: TurnModelPolicySignals): TurnModelPolicyDecision {
  const threshold = normalizeThresholdPercent(signals.warningThresholdPercent);
  const budgetUsage = signals.budgetUsagePercent;
  const softThrottled =
    budgetUsage !== null &&
    budgetUsage !== undefined &&
    Number.isFinite(budgetUsage) &&
    budgetUsage >= threshold;

  const mode = signals.interactionMode.trim().toLowerCase();
  const isPlan = mode === "plan";
  const messageLength = normalizeNonNegativeInt(signals.messageLength);
  const attachmentCount = normalizeNonNegativeInt(signals.attachmentCount);
  const impactedFileCount = normalizeNonNegativeInt(signals.impactedFileCount);
  const verificationRetryAttempt = normalizeNonNegativeInt(signals.verificationRetryAttempt);
  const hasStackTrace = signals.hasStackTrace === true;
  const isVerificationFollowUp = signals.isVerificationFollowUp === true;
  const normalizedRole = signals.roleId?.trim().toLowerCase() ?? "";
  const isLightweightRole = normalizedRole.length > 0 && LIGHTWEIGHT_ROLE_IDS.has(normalizedRole);

  const isComplex = isPlan || hasStackTrace || impactedFileCount >= LARGE_IMPACT_FILE_COUNT;
  const isFirstRetryLintOrFollowUp =
    isVerificationFollowUp &&
    verificationRetryAttempt <= 1 &&
    !hasStackTrace &&
    impactedFileCount <= 2;
  const isShortSimple =
    messageLength <= SHORT_MESSAGE_MAX_CHARS &&
    attachmentCount === 0 &&
    !hasStackTrace &&
    impactedFileCount <= 1 &&
    !isPlan;

  let rawEffort: ModelPolicyEffort = "medium";
  let complexityReason = "standard turn";
  if (isComplex) {
    rawEffort = "high";
    complexityReason = isPlan
      ? "planning mode"
      : hasStackTrace
        ? "stack trace present"
        : `multi-file scope (${impactedFileCount} files)`;
  } else if (isFirstRetryLintOrFollowUp) {
    rawEffort = "low";
    complexityReason = "first verification follow-up";
  } else if (isShortSimple) {
    rawEffort = "low";
    complexityReason = "short simple turn";
  } else if (isLightweightRole) {
    rawEffort = "low";
    complexityReason = `lightweight role (${normalizedRole})`;
  }

  const effort = capEffortForBudget(rawEffort, softThrottled);

  if (signals.isWarmThread) {
    const throttleSuffix = softThrottled
      ? `; effort capped at ${effort} due to budget threshold (${threshold}%)`
      : "";
    return {
      effort,
      modelTier: "keep_warm",
      reason: `warm thread preserves prompt cache (${complexityReason}${throttleSuffix})`,
      softThrottled,
    };
  }

  if (softThrottled) {
    return {
      effort,
      modelTier: "fast_cheap",
      reason: `budget threshold reached (>= ${threshold}%); routed to fast_cheap`,
      softThrottled: true,
    };
  }

  if (isComplex) {
    return {
      effort,
      modelTier: "flagship",
      reason: `new ${signals.isDelegatedSubtask ? "delegated subtask" : "thread"} with ${complexityReason}`,
      softThrottled: false,
    };
  }

  if (isLightweightRole || isShortSimple || isFirstRetryLintOrFollowUp) {
    return {
      effort,
      modelTier: "fast_cheap",
      reason: `new ${signals.isDelegatedSubtask ? "delegated subtask" : "thread"} (${complexityReason})`,
      softThrottled: false,
    };
  }

  return {
    effort,
    modelTier: "standard",
    reason: `new ${signals.isDelegatedSubtask ? "delegated subtask" : "thread"} (${complexityReason})`,
    softThrottled: false,
  };
}
