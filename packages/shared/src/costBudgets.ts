import type { CostBudgetConfig } from "@t3tools/contracts/settings";

import { formatUsd } from "./usageFormat.ts";

export const COST_BUDGET_EXCEEDED_CODE = "COST_BUDGET_EXCEEDED" as const;

export type CostBudgetStatus = "disabled" | "ok" | "warning" | "exceeded";

export type CostBudgetEvaluation = {
  readonly status: CostBudgetStatus;
  readonly spentUsd: number;
  readonly softLimitUsd: number | null;
  readonly hardLimitUsd: number | null;
  readonly warningThresholdPercent: number;
  readonly utilizationPercent: number | null;
  readonly remainingSoftUsd: number | null;
  readonly remainingHardUsd: number | null;
};

function clampNonNegativeFinite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function clampThresholdPercent(value: number): number {
  if (!Number.isFinite(value)) return 80;
  return Math.min(100, Math.max(0, value));
}

function isLimitReached(spentUsd: number, limitUsd: number | null): boolean {
  if (limitUsd === null) return false;
  return limitUsd > 0 ? spentUsd >= limitUsd : spentUsd > 0;
}

export function evaluateCostBudget(input: {
  readonly spentUsd: number;
  readonly config: CostBudgetConfig;
}): CostBudgetEvaluation {
  const spentUsd = clampNonNegativeFinite(input.spentUsd);
  const softLimitUsd =
    input.config.monthlySoftLimitUsd === null
      ? null
      : clampNonNegativeFinite(input.config.monthlySoftLimitUsd);
  const hardLimitUsd =
    input.config.monthlyHardLimitUsd === null
      ? null
      : clampNonNegativeFinite(input.config.monthlyHardLimitUsd);
  const warningThresholdPercent = clampThresholdPercent(input.config.warningThresholdPercent);

  const activeLimitUsd = hardLimitUsd ?? softLimitUsd;
  let utilizationPercent: number | null = null;
  if (activeLimitUsd !== null) {
    if (activeLimitUsd === 0) {
      utilizationPercent = spentUsd > 0 ? 100 : 0;
    } else {
      utilizationPercent = Math.max(0, (spentUsd / activeLimitUsd) * 100);
    }
  }

  const remainingSoftUsd = softLimitUsd === null ? null : Math.max(0, softLimitUsd - spentUsd);
  const remainingHardUsd = hardLimitUsd === null ? null : Math.max(0, hardLimitUsd - spentUsd);

  let status: CostBudgetStatus = "ok";
  if (!input.config.enabled) {
    status = "disabled";
  } else if (isLimitReached(spentUsd, hardLimitUsd)) {
    status = "exceeded";
  } else if (
    isLimitReached(spentUsd, softLimitUsd) ||
    (utilizationPercent !== null && utilizationPercent >= warningThresholdPercent)
  ) {
    status = "warning";
  }

  return {
    status,
    spentUsd,
    softLimitUsd,
    hardLimitUsd,
    warningThresholdPercent,
    utilizationPercent,
    remainingSoftUsd,
    remainingHardUsd,
  };
}

export function formatCostBudgetBlockMessage(evaluation: CostBudgetEvaluation): string {
  const spent = formatUsd(clampNonNegativeFinite(evaluation.spentUsd));
  const limit =
    evaluation.hardLimitUsd === null
      ? null
      : formatUsd(clampNonNegativeFinite(evaluation.hardLimitUsd));
  const amounts = limit === null ? spent : `${spent} / ${limit}`;
  return `Monthly hard cost budget exceeded (${amounts}). Raise or disable the cap in Usage -> Cost budget, or retry with override. [${COST_BUDGET_EXCEEDED_CODE}]`;
}

export function isCostBudgetBlockedError(message: string | null | undefined): boolean {
  return typeof message === "string" && message.includes(COST_BUDGET_EXCEEDED_CODE);
}

export function stripCostBudgetErrorCode(message: string): string {
  return message.replaceAll(`[${COST_BUDGET_EXCEEDED_CODE}]`, "").replace(/\s+/g, " ").trim();
}
