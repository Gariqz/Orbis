import { DEFAULT_COST_BUDGET, type CostBudgetConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  COST_BUDGET_EXCEEDED_CODE,
  evaluateCostBudget,
  formatCostBudgetBlockMessage,
  isCostBudgetBlockedError,
  stripCostBudgetErrorCode,
} from "./costBudgets.ts";

function makeConfig(overrides: Partial<CostBudgetConfig> = {}): CostBudgetConfig {
  return {
    ...DEFAULT_COST_BUDGET,
    ...overrides,
  };
}

describe("evaluateCostBudget", () => {
  it("returns disabled status when budget enforcement is off", () => {
    const result = evaluateCostBudget({
      spentUsd: 250,
      config: makeConfig({
        enabled: false,
        monthlySoftLimitUsd: 50,
        monthlyHardLimitUsd: 100,
      }),
    });

    expect(result).toEqual({
      status: "disabled",
      spentUsd: 250,
      softLimitUsd: 50,
      hardLimitUsd: 100,
      warningThresholdPercent: 80,
      utilizationPercent: 250,
      remainingSoftUsd: 0,
      remainingHardUsd: 0,
    });
  });

  it("returns ok with null utilization when enabled with null limits", () => {
    const result = evaluateCostBudget({
      spentUsd: 42.5,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: null,
        monthlyHardLimitUsd: null,
      }),
    });

    expect(result).toEqual({
      status: "ok",
      spentUsd: 42.5,
      softLimitUsd: null,
      hardLimitUsd: null,
      warningThresholdPercent: 80,
      utilizationPercent: null,
      remainingSoftUsd: null,
      remainingHardUsd: null,
    });
  });

  it("returns warning when utilization meets warningThresholdPercent or soft limit is reached", () => {
    const thresholdWarning = evaluateCostBudget({
      spentUsd: 80,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: 90,
        monthlyHardLimitUsd: 100,
        warningThresholdPercent: 80,
      }),
    });
    expect(thresholdWarning.status).toBe("warning");
    expect(thresholdWarning.utilizationPercent).toBe(80);
    expect(thresholdWarning.remainingSoftUsd).toBe(10);
    expect(thresholdWarning.remainingHardUsd).toBe(20);

    const softExceeded = evaluateCostBudget({
      spentUsd: 50,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: 50,
        monthlyHardLimitUsd: 100,
        warningThresholdPercent: 80,
      }),
    });
    expect(softExceeded.status).toBe("warning");
    expect(softExceeded.utilizationPercent).toBe(50);
    expect(softExceeded.remainingSoftUsd).toBe(0);
    expect(softExceeded.remainingHardUsd).toBe(50);
  });

  it("uses softLimitUsd for utilization when hardLimitUsd is null", () => {
    const belowThreshold = evaluateCostBudget({
      spentUsd: 39,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: 50,
        monthlyHardLimitUsd: null,
        warningThresholdPercent: 80,
      }),
    });
    expect(belowThreshold.status).toBe("ok");
    expect(belowThreshold.utilizationPercent).toBe(78);
    expect(belowThreshold.remainingSoftUsd).toBe(11);
    expect(belowThreshold.remainingHardUsd).toBeNull();

    const atThreshold = evaluateCostBudget({
      spentUsd: 40,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: 50,
        monthlyHardLimitUsd: null,
        warningThresholdPercent: 80,
      }),
    });
    expect(atThreshold.status).toBe("warning");
    expect(atThreshold.utilizationPercent).toBe(80);
  });

  it("returns exceeded when spent meets or exceeds hardLimitUsd", () => {
    const atHardCap = evaluateCostBudget({
      spentUsd: 100,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: 75,
        monthlyHardLimitUsd: 100,
      }),
    });
    expect(atHardCap.status).toBe("exceeded");
    expect(atHardCap.utilizationPercent).toBe(100);
    expect(atHardCap.remainingSoftUsd).toBe(0);
    expect(atHardCap.remainingHardUsd).toBe(0);

    const overHardCap = evaluateCostBudget({
      spentUsd: 135,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: 75,
        monthlyHardLimitUsd: 100,
      }),
    });
    expect(overHardCap.status).toBe("exceeded");
    expect(overHardCap.utilizationPercent).toBe(135);
    expect(overHardCap.remainingHardUsd).toBe(0);
  });

  it("handles zero limits and non-finite or negative numbers safely", () => {
    const zeroHardWithZeroSpend = evaluateCostBudget({
      spentUsd: 0,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: null,
        monthlyHardLimitUsd: 0,
      }),
    });
    expect(zeroHardWithZeroSpend.status).toBe("ok");
    expect(zeroHardWithZeroSpend.utilizationPercent).toBe(0);

    const zeroHardWithSpend = evaluateCostBudget({
      spentUsd: 0.5,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: null,
        monthlyHardLimitUsd: 0,
      }),
    });
    expect(zeroHardWithSpend.status).toBe("exceeded");
    expect(zeroHardWithSpend.utilizationPercent).toBe(100);

    const nonFiniteInputs = evaluateCostBudget({
      spentUsd: Number.NaN,
      config: makeConfig({
        enabled: true,
        monthlySoftLimitUsd: -10,
        monthlyHardLimitUsd: Number.POSITIVE_INFINITY,
        warningThresholdPercent: Number.NaN,
      }),
    });
    expect(nonFiniteInputs).toEqual({
      status: "ok",
      spentUsd: 0,
      softLimitUsd: 0,
      hardLimitUsd: 0,
      warningThresholdPercent: 80,
      utilizationPercent: 0,
      remainingSoftUsd: 0,
      remainingHardUsd: 0,
    });
  });
});

describe("formatCostBudgetBlockMessage", () => {
  it("formats spent and hard cap USD with the exceeded code", () => {
    const evaluation = evaluateCostBudget({
      spentUsd: 125,
      config: makeConfig({
        enabled: true,
        monthlyHardLimitUsd: 100,
        enforceHardLimit: true,
      }),
    });

    const message = formatCostBudgetBlockMessage(evaluation);
    expect(message).toContain(`[${COST_BUDGET_EXCEEDED_CODE}]`);
    expect(message).toContain("$125.00 / $100.00");
    expect(isCostBudgetBlockedError(message)).toBe(true);
  });

  it("handles null hardLimitUsd safely", () => {
    const evaluation = evaluateCostBudget({
      spentUsd: 12.5,
      config: makeConfig({
        enabled: true,
        monthlyHardLimitUsd: null,
      }),
    });

    const message = formatCostBudgetBlockMessage(evaluation);
    expect(message).toContain("$12.50");
    expect(message).toContain(`[${COST_BUDGET_EXCEEDED_CODE}]`);
  });
});

describe("isCostBudgetBlockedError", () => {
  it("detects the cost budget exceeded code only when present", () => {
    expect(isCostBudgetBlockedError(`[${COST_BUDGET_EXCEEDED_CODE}] blocked`)).toBe(true);
    expect(isCostBudgetBlockedError("Plain error message")).toBe(false);
    expect(isCostBudgetBlockedError(null)).toBe(false);
    expect(isCostBudgetBlockedError(undefined)).toBe(false);
  });
});

describe("stripCostBudgetErrorCode", () => {
  it("strips trailing and inline cost budget markers and collapses whitespace", () => {
    const formatted = formatCostBudgetBlockMessage(
      evaluateCostBudget({
        spentUsd: 125,
        config: makeConfig({
          enabled: true,
          monthlyHardLimitUsd: 100,
          enforceHardLimit: true,
        }),
      }),
    );

    expect(stripCostBudgetErrorCode(formatted)).toBe(
      "Monthly hard cost budget exceeded ($125.00 / $100.00). Raise or disable the cap in Usage -> Cost budget, or retry with override.",
    );
    expect(stripCostBudgetErrorCode(`Budget   [${COST_BUDGET_EXCEEDED_CODE}]   reached.`)).toBe(
      "Budget reached.",
    );
    expect(stripCostBudgetErrorCode(`[${COST_BUDGET_EXCEEDED_CODE}]`)).toBe("");
    expect(stripCostBudgetErrorCode("  Plain   error message  ")).toBe("Plain error message");
  });
});
