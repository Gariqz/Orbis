export type HarnessEvalRecord = {
  readonly id: string;
  readonly roleOrPipeline: string;
  readonly passed: boolean;
  readonly passedGates: number;
  readonly totalGates: number;
  readonly durationMs: number;
  readonly costUsd?: number | undefined;
  readonly recordedAt: string;
};

export type RoleEvalBenchmarkSummary = {
  readonly roleOrPipeline: string;
  readonly runs: number;
  readonly passedRuns: number;
  readonly passRate: number;
  readonly passedGates: number;
  readonly totalGates: number;
  readonly gatePassRate: number;
  readonly avgDurationMs: number;
  readonly avgCostUsd: number;
  readonly overallScore: number;
};

export type HarnessEvalBenchmarkReport = {
  readonly totalRuns: number;
  readonly passedRuns: number;
  readonly overallPassRate: number;
  readonly overallGatePassRate: number;
  readonly avgDurationMs: number;
  readonly avgCostUsd: number;
  readonly overallScore: number;
  readonly roles: ReadonlyArray<RoleEvalBenchmarkSummary>;
};

type RoleAccumulator = {
  runs: number;
  passedRuns: number;
  passedGates: number;
  totalGates: number;
  totalDurationMs: number;
  totalCostUsd: number;
};

function nonNegativeFinite(value: number): number {
  return Number.isFinite(value) && value > 0 ? value : 0;
}

function normalizeRoleOrPipeline(roleOrPipeline: string): string {
  const normalized = roleOrPipeline.trim().toLowerCase();
  return normalized.length > 0 ? normalized : "orchestrator";
}

function computeOverallScore(passRate: number, gatePassRate: number): number {
  return Math.round((passRate * 0.6 + gatePassRate * 0.4) * 100);
}

export function buildHarnessEvalBenchmarkReport(
  records: ReadonlyArray<HarnessEvalRecord>,
): HarnessEvalBenchmarkReport {
  if (records.length === 0) {
    return {
      totalRuns: 0,
      passedRuns: 0,
      overallPassRate: 0,
      overallGatePassRate: 0,
      avgDurationMs: 0,
      avgCostUsd: 0,
      overallScore: 0,
      roles: [],
    };
  }

  let totalPassedRuns = 0;
  let totalPassedGates = 0;
  let totalGatesSum = 0;
  let totalDurationMs = 0;
  let totalCostUsd = 0;

  const byRole = new Map<string, RoleAccumulator>();

  for (const record of records) {
    const roleKey = normalizeRoleOrPipeline(record.roleOrPipeline);
    const totalGates = nonNegativeFinite(record.totalGates);
    const passedGates = Math.min(totalGates, nonNegativeFinite(record.passedGates));
    const durationMs = nonNegativeFinite(record.durationMs);
    const costUsd = record.costUsd === undefined ? 0 : nonNegativeFinite(record.costUsd);

    if (record.passed) {
      totalPassedRuns += 1;
    }
    totalPassedGates += passedGates;
    totalGatesSum += totalGates;
    totalDurationMs += durationMs;
    totalCostUsd += costUsd;

    let acc = byRole.get(roleKey);
    if (acc === undefined) {
      acc = {
        runs: 0,
        passedRuns: 0,
        passedGates: 0,
        totalGates: 0,
        totalDurationMs: 0,
        totalCostUsd: 0,
      };
      byRole.set(roleKey, acc);
    }

    acc.runs += 1;
    if (record.passed) {
      acc.passedRuns += 1;
    }
    acc.passedGates += passedGates;
    acc.totalGates += totalGates;
    acc.totalDurationMs += durationMs;
    acc.totalCostUsd += costUsd;
  }

  const roles: RoleEvalBenchmarkSummary[] = Array.from(byRole.entries())
    .map(([roleOrPipeline, acc]) => {
      const passRate = acc.passedRuns / acc.runs;
      const gatePassRate = acc.totalGates > 0 ? acc.passedGates / acc.totalGates : passRate;
      return {
        roleOrPipeline,
        runs: acc.runs,
        passedRuns: acc.passedRuns,
        passRate,
        passedGates: acc.passedGates,
        totalGates: acc.totalGates,
        gatePassRate,
        avgDurationMs: acc.totalDurationMs / acc.runs,
        avgCostUsd: acc.totalCostUsd / acc.runs,
        overallScore: computeOverallScore(passRate, gatePassRate),
      };
    })
    .sort(
      (a, b) =>
        b.runs - a.runs ||
        b.overallScore - a.overallScore ||
        a.roleOrPipeline.localeCompare(b.roleOrPipeline),
    );

  const totalRuns = records.length;
  const overallPassRate = totalPassedRuns / totalRuns;
  const overallGatePassRate =
    totalGatesSum > 0 ? totalPassedGates / totalGatesSum : overallPassRate;

  return {
    totalRuns,
    passedRuns: totalPassedRuns,
    overallPassRate,
    overallGatePassRate,
    avgDurationMs: totalDurationMs / totalRuns,
    avgCostUsd: totalCostUsd / totalRuns,
    overallScore: computeOverallScore(overallPassRate, overallGatePassRate),
    roles,
  };
}
