import type { UsageBucket, UsageProviderKind } from "@t3tools/contracts";

export type VerificationRunTelemetrySample = {
  readonly timestamp: string;
  readonly passed: boolean;
  readonly totalDurationMs: number;
  readonly passedCount: number;
  readonly failedCount: number;
};

export type ProviderEfficiencyMetric = {
  readonly provider: UsageProviderKind;
  readonly costUsd: number;
  readonly cacheSavingsUsd: number;
  readonly sessions: number;
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly totalInputTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRate: number;
  readonly effectiveCostPerMillionTokens: number;
};

export type VerificationTelemetrySummary = {
  readonly totalRuns: number;
  readonly passedRuns: number;
  readonly passRate: number;
  readonly avgDurationMs: number;
  readonly lastRunPassed: boolean | null;
};

export type HarnessTelemetrySummary = {
  readonly uncachedInputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheCreationTokens: number;
  readonly outputTokens: number;
  readonly reasoningTokens: number;
  readonly totalInputTokens: number;
  readonly totalTokens: number;
  readonly cacheHitRate: number;
  readonly reasoningShare: number;
  readonly totalCostUsd: number;
  readonly totalCacheSavingsUsd: number;
  readonly totalSessions: number;
  readonly avgCostPerSessionUsd: number;
  readonly avgTokensPerSession: number;
  readonly providerEfficiency: ReadonlyArray<ProviderEfficiencyMetric>;
  readonly verificationSummary: VerificationTelemetrySummary;
};

type ProviderAccumulator = {
  costUsd: number;
  cacheSavingsUsd: number;
  sessions: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
};

function nonNegativeFinite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function summarizeVerificationRuns(
  runs: ReadonlyArray<VerificationRunTelemetrySample> | undefined,
): VerificationTelemetrySummary {
  if (runs === undefined || runs.length === 0) {
    return {
      totalRuns: 0,
      passedRuns: 0,
      passRate: 0,
      avgDurationMs: 0,
      lastRunPassed: null,
    };
  }

  let passedRuns = 0;
  let totalDurationMs = 0;
  let latestTimestampMs: number | null = null;
  let latestRun: VerificationRunTelemetrySample = runs[runs.length - 1]!;
  let allTimestampsParseable = true;

  for (const run of runs) {
    if (run.passed) {
      passedRuns += 1;
    }
    totalDurationMs += nonNegativeFinite(run.totalDurationMs);

    if (allTimestampsParseable) {
      const parsedMs = Date.parse(run.timestamp);
      if (Number.isNaN(parsedMs)) {
        allTimestampsParseable = false;
      } else if (latestTimestampMs === null || parsedMs >= latestTimestampMs) {
        latestTimestampMs = parsedMs;
        latestRun = run;
      }
    }
  }

  const totalRuns = runs.length;
  const lastRunPassed = allTimestampsParseable ? latestRun.passed : runs[runs.length - 1]!.passed;

  return {
    totalRuns,
    passedRuns,
    passRate: passedRuns / totalRuns,
    avgDurationMs: totalDurationMs / totalRuns,
    lastRunPassed,
  };
}

export function computeHarnessTelemetrySummary(input: {
  readonly buckets: ReadonlyArray<UsageBucket>;
  readonly totalSessions: number;
  readonly verificationRuns?: ReadonlyArray<VerificationRunTelemetrySample> | undefined;
}): HarnessTelemetrySummary {
  let uncachedInputTokens = 0;
  let cachedInputTokens = 0;
  let cacheCreationTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let totalCostUsd = 0;
  let totalCacheSavingsUsd = 0;

  const byProvider = new Map<UsageProviderKind, ProviderAccumulator>();

  for (const bucket of input.buckets) {
    const bucketUncached = nonNegativeFinite(bucket.totals.uncachedInputTokens);
    const bucketCached = nonNegativeFinite(bucket.totals.cachedInputTokens);
    const bucketCacheCreation = nonNegativeFinite(bucket.totals.cacheCreationTokens);
    const bucketOutput = nonNegativeFinite(bucket.totals.outputTokens);
    const bucketReasoning = nonNegativeFinite(bucket.totals.reasoningTokens);
    const bucketCostUsd = nonNegativeFinite(bucket.costUsd);
    const bucketCacheSavingsUsd = nonNegativeFinite(bucket.cacheSavingsUsd);
    const bucketSessions = nonNegativeFinite(bucket.sessions);

    uncachedInputTokens += bucketUncached;
    cachedInputTokens += bucketCached;
    cacheCreationTokens += bucketCacheCreation;
    outputTokens += bucketOutput;
    reasoningTokens += bucketReasoning;
    totalCostUsd += bucketCostUsd;
    totalCacheSavingsUsd += bucketCacheSavingsUsd;

    let acc = byProvider.get(bucket.provider);
    if (acc === undefined) {
      acc = {
        costUsd: 0,
        cacheSavingsUsd: 0,
        sessions: 0,
        uncachedInputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
      };
      byProvider.set(bucket.provider, acc);
    }

    acc.costUsd += bucketCostUsd;
    acc.cacheSavingsUsd += bucketCacheSavingsUsd;
    acc.sessions += bucketSessions;
    acc.uncachedInputTokens += bucketUncached;
    acc.cachedInputTokens += bucketCached;
    acc.cacheCreationTokens += bucketCacheCreation;
    acc.outputTokens += bucketOutput;
  }

  const totalInputTokens = uncachedInputTokens + cachedInputTokens + cacheCreationTokens;
  const totalTokens = totalInputTokens + outputTokens;
  const cacheHitRate = totalInputTokens > 0 ? cachedInputTokens / totalInputTokens : 0;
  const reasoningShare = outputTokens > 0 ? reasoningTokens / outputTokens : 0;

  const totalSessions = nonNegativeFinite(input.totalSessions);
  const avgCostPerSessionUsd = totalSessions > 0 ? totalCostUsd / totalSessions : 0;
  const avgTokensPerSession = totalSessions > 0 ? totalTokens / totalSessions : 0;

  const providerEfficiency: ProviderEfficiencyMetric[] = [];
  for (const [provider, acc] of byProvider) {
    const providerInputTokens =
      acc.uncachedInputTokens + acc.cachedInputTokens + acc.cacheCreationTokens;
    const providerTotalTokens = providerInputTokens + acc.outputTokens;
    providerEfficiency.push({
      provider,
      costUsd: acc.costUsd,
      cacheSavingsUsd: acc.cacheSavingsUsd,
      sessions: acc.sessions,
      uncachedInputTokens: acc.uncachedInputTokens,
      cachedInputTokens: acc.cachedInputTokens,
      cacheCreationTokens: acc.cacheCreationTokens,
      outputTokens: acc.outputTokens,
      totalInputTokens: providerInputTokens,
      totalTokens: providerTotalTokens,
      cacheHitRate: providerInputTokens > 0 ? acc.cachedInputTokens / providerInputTokens : 0,
      effectiveCostPerMillionTokens:
        providerTotalTokens > 0 ? (acc.costUsd / providerTotalTokens) * 1_000_000 : 0,
    });
  }

  providerEfficiency.sort(
    (left, right) =>
      right.totalTokens - left.totalTokens ||
      right.costUsd - left.costUsd ||
      left.provider.localeCompare(right.provider),
  );

  return {
    uncachedInputTokens,
    cachedInputTokens,
    cacheCreationTokens,
    outputTokens,
    reasoningTokens,
    totalInputTokens,
    totalTokens,
    cacheHitRate,
    reasoningShare,
    totalCostUsd,
    totalCacheSavingsUsd,
    totalSessions,
    avgCostPerSessionUsd,
    avgTokensPerSession,
    providerEfficiency,
    verificationSummary: summarizeVerificationRuns(input.verificationRuns),
  };
}
