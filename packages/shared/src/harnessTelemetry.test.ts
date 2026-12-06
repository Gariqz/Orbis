import { UsageDay, type UsageBucket } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  computeHarnessTelemetrySummary,
  type VerificationRunTelemetrySample,
} from "./harnessTelemetry.ts";

function makeBucket(overrides: Partial<UsageBucket> = {}): UsageBucket {
  return {
    day: UsageDay.make("2026-12-06"),
    provider: "codex",
    model: "gpt-5",
    totals: {
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
    },
    costUsd: 0,
    cacheSavingsUsd: 0,
    costSource: "modelPriced",
    records: 1,
    unpricedRecords: 0,
    sessions: 1,
    ...overrides,
  };
}

describe("computeHarnessTelemetrySummary", () => {
  it("returns finite zeroes for empty inputs without NaN or Infinity", () => {
    const summary = computeHarnessTelemetrySummary({
      buckets: [],
      totalSessions: 0,
      verificationRuns: [],
    });

    expect(summary).toEqual({
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      totalInputTokens: 0,
      totalTokens: 0,
      cacheHitRate: 0,
      reasoningShare: 0,
      totalCostUsd: 0,
      totalCacheSavingsUsd: 0,
      totalSessions: 0,
      avgCostPerSessionUsd: 0,
      avgTokensPerSession: 0,
      providerEfficiency: [],
      verificationSummary: {
        totalRuns: 0,
        passedRuns: 0,
        passRate: 0,
        avgDurationMs: 0,
        lastRunPassed: null,
      },
    });
  });

  it("guards session averages when totalSessions is zero or non-finite", () => {
    const bucket = makeBucket({
      totals: {
        uncachedInputTokens: 500,
        cachedInputTokens: 500,
        cacheCreationTokens: 0,
        outputTokens: 200,
        reasoningTokens: 50,
      },
      costUsd: 1.5,
      cacheSavingsUsd: 0.25,
    });

    const zeroSessions = computeHarnessTelemetrySummary({
      buckets: [bucket],
      totalSessions: 0,
    });
    expect(zeroSessions.avgCostPerSessionUsd).toBe(0);
    expect(zeroSessions.avgTokensPerSession).toBe(0);

    const nanSessions = computeHarnessTelemetrySummary({
      buckets: [bucket],
      totalSessions: Number.NaN,
    });
    expect(nanSessions.totalSessions).toBe(0);
    expect(nanSessions.avgCostPerSessionUsd).toBe(0);
    expect(nanSessions.avgTokensPerSession).toBe(0);
  });

  it("computes token totals, cache-hit rate, reasoning share, and session averages", () => {
    const summary = computeHarnessTelemetrySummary({
      buckets: [
        makeBucket({
          provider: "claude",
          model: "claude-sonnet-4-5",
          totals: {
            uncachedInputTokens: 1_000,
            cachedInputTokens: 6_000,
            cacheCreationTokens: 1_000,
            outputTokens: 2_000,
            reasoningTokens: 500,
          },
          costUsd: 2.0,
          cacheSavingsUsd: 1.2,
          sessions: 2,
        }),
        makeBucket({
          provider: "claude",
          model: "claude-opus-4-5",
          totals: {
            uncachedInputTokens: 1_000,
            cachedInputTokens: 1_000,
            cacheCreationTokens: 0,
            outputTokens: 2_000,
            reasoningTokens: 1_500,
          },
          costUsd: 4.0,
          cacheSavingsUsd: 0.3,
          sessions: 1,
        }),
      ],
      totalSessions: 3,
    });

    expect(summary.uncachedInputTokens).toBe(2_000);
    expect(summary.cachedInputTokens).toBe(7_000);
    expect(summary.cacheCreationTokens).toBe(1_000);
    expect(summary.totalInputTokens).toBe(10_000);
    expect(summary.outputTokens).toBe(4_000);
    expect(summary.reasoningTokens).toBe(2_000);
    expect(summary.totalTokens).toBe(14_000);
    expect(summary.cacheHitRate).toBeCloseTo(0.7, 10);
    expect(summary.reasoningShare).toBeCloseTo(0.5, 10);
    expect(summary.totalCostUsd).toBeCloseTo(6.0, 10);
    expect(summary.totalCacheSavingsUsd).toBeCloseTo(1.5, 10);
    expect(summary.avgCostPerSessionUsd).toBeCloseTo(2.0, 10);
    expect(summary.avgTokensPerSession).toBeCloseTo(14_000 / 3, 10);
  });

  it("aggregates multiple providers and sorts descending by totalTokens", () => {
    const summary = computeHarnessTelemetrySummary({
      buckets: [
        makeBucket({
          provider: "codex",
          model: "gpt-5",
          totals: {
            uncachedInputTokens: 200_000,
            cachedInputTokens: 200_000,
            cacheCreationTokens: 0,
            outputTokens: 100_000,
            reasoningTokens: 20_000,
          },
          costUsd: 2.5,
          cacheSavingsUsd: 0.5,
          sessions: 2,
        }),
        makeBucket({
          provider: "claude",
          model: "claude-sonnet-4-5",
          totals: {
            uncachedInputTokens: 300_000,
            cachedInputTokens: 900_000,
            cacheCreationTokens: 300_000,
            outputTokens: 500_000,
            reasoningTokens: 100_000,
          },
          costUsd: 5.0,
          cacheSavingsUsd: 1.5,
          sessions: 3,
        }),
        makeBucket({
          provider: "claude",
          model: "claude-haiku-4-5",
          totals: {
            uncachedInputTokens: 250_000,
            cachedInputTokens: 250_000,
            cacheCreationTokens: 0,
            outputTokens: 500_000,
            reasoningTokens: 0,
          },
          costUsd: 1.0,
          cacheSavingsUsd: 0.25,
          sessions: 1,
        }),
        makeBucket({
          provider: "opencode",
          model: "zero-tokens",
          totals: {
            uncachedInputTokens: 0,
            cachedInputTokens: 0,
            cacheCreationTokens: 0,
            outputTokens: 0,
            reasoningTokens: 0,
          },
          costUsd: 0,
          cacheSavingsUsd: 0,
          sessions: 1,
        }),
      ],
      totalSessions: 7,
    });

    expect(summary.providerEfficiency.map((entry) => entry.provider)).toEqual([
      "claude",
      "codex",
      "opencode",
    ]);

    const [claude, codex, opencode] = summary.providerEfficiency;
    expect(claude).toMatchObject({
      provider: "claude",
      totalInputTokens: 2_000_000,
      totalTokens: 3_000_000,
      costUsd: 6.0,
      cacheSavingsUsd: 1.75,
      sessions: 4,
    });
    expect(claude?.cacheHitRate).toBeCloseTo(1_150_000 / 2_000_000, 10);
    expect(claude?.effectiveCostPerMillionTokens).toBeCloseTo(2.0, 10);

    expect(codex).toMatchObject({
      provider: "codex",
      totalInputTokens: 400_000,
      totalTokens: 500_000,
      costUsd: 2.5,
      cacheSavingsUsd: 0.5,
      sessions: 2,
    });
    expect(codex?.cacheHitRate).toBeCloseTo(0.5, 10);
    expect(codex?.effectiveCostPerMillionTokens).toBeCloseTo(5.0, 10);

    expect(opencode).toEqual({
      provider: "opencode",
      costUsd: 0,
      cacheSavingsUsd: 0,
      sessions: 1,
      uncachedInputTokens: 0,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
      outputTokens: 0,
      totalInputTokens: 0,
      totalTokens: 0,
      cacheHitRate: 0,
      effectiveCostPerMillionTokens: 0,
    });
  });

  it("computes verification pass rate, average duration, and latest run status", () => {
    const runs: ReadonlyArray<VerificationRunTelemetrySample> = [
      {
        timestamp: "2026-12-06T08:00:00.000Z",
        passed: false,
        totalDurationMs: 1_200,
        passedCount: 2,
        failedCount: 1,
      },
      {
        timestamp: "2026-12-06T08:15:00.000Z",
        passed: true,
        totalDurationMs: 2_400,
        passedCount: 3,
        failedCount: 0,
      },
      {
        timestamp: "2026-12-06T08:05:00.000Z",
        passed: true,
        totalDurationMs: 900,
        passedCount: 3,
        failedCount: 0,
      },
    ];

    const summary = computeHarnessTelemetrySummary({
      buckets: [],
      totalSessions: 0,
      verificationRuns: runs,
    });

    expect(summary.verificationSummary.totalRuns).toBe(3);
    expect(summary.verificationSummary.passedRuns).toBe(2);
    expect(summary.verificationSummary.passRate).toBeCloseTo(2 / 3, 10);
    expect(summary.verificationSummary.avgDurationMs).toBeCloseTo(1_500, 10);
    expect(summary.verificationSummary.lastRunPassed).toBe(true);
  });
});
