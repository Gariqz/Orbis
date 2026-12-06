import { describe, expect, it } from "vite-plus/test";

import { buildHarnessEvalBenchmarkReport, type HarnessEvalRecord } from "./evalBenchmarks.ts";

function makeRecord(overrides: Partial<HarnessEvalRecord> = {}): HarnessEvalRecord {
  return {
    id: "eval-1",
    roleOrPipeline: "coder",
    passed: true,
    passedGates: 2,
    totalGates: 2,
    durationMs: 1_000,
    recordedAt: "2026-12-06T10:00:00.000Z",
    ...overrides,
  };
}

describe("buildHarnessEvalBenchmarkReport", () => {
  it("returns zeroed report for empty records", () => {
    expect(buildHarnessEvalBenchmarkReport([])).toEqual({
      totalRuns: 0,
      passedRuns: 0,
      overallPassRate: 0,
      overallGatePassRate: 0,
      avgDurationMs: 0,
      avgCostUsd: 0,
      overallScore: 0,
      roles: [],
    });
  });

  it("normalizes blank roles to orchestrator and falls back gatePassRate to passRate when totalGates is 0", () => {
    const report = buildHarnessEvalBenchmarkReport([
      makeRecord({
        id: "r-1",
        roleOrPipeline: "   ",
        passed: true,
        passedGates: 0,
        totalGates: 0,
        durationMs: 1_200,
        costUsd: 0.4,
      }),
      makeRecord({
        id: "r-2",
        roleOrPipeline: "ORCHESTRATOR",
        passed: false,
        passedGates: 0,
        totalGates: 0,
        durationMs: 800,
        costUsd: 0.2,
      }),
    ]);

    expect(report.totalRuns).toBe(2);
    expect(report.passedRuns).toBe(1);
    expect(report.overallPassRate).toBe(0.5);
    expect(report.overallGatePassRate).toBe(0.5);
    expect(report.avgDurationMs).toBe(1_000);
    expect(report.avgCostUsd).toBeCloseTo(0.3, 6);
    expect(report.overallScore).toBe(50);
    expect(report.roles).toEqual([
      {
        roleOrPipeline: "orchestrator",
        runs: 2,
        passedRuns: 1,
        passRate: 0.5,
        passedGates: 0,
        totalGates: 0,
        gatePassRate: 0.5,
        avgDurationMs: 1_000,
        avgCostUsd: expect.closeTo(0.3, 6),
        overallScore: 50,
      },
    ]);
  });

  it("aggregates multiple roles and sorts by runs desc then overallScore desc", () => {
    const report = buildHarnessEvalBenchmarkReport([
      makeRecord({
        id: "1",
        roleOrPipeline: "reviewer",
        passed: true,
        passedGates: 4,
        totalGates: 4,
        durationMs: 500,
        costUsd: 0.1,
      }),
      makeRecord({
        id: "2",
        roleOrPipeline: "reviewer",
        passed: true,
        passedGates: 4,
        totalGates: 4,
        durationMs: 700,
        costUsd: 0.2,
      }),
      makeRecord({
        id: "3",
        roleOrPipeline: "coder",
        passed: true,
        passedGates: 3,
        totalGates: 4,
        durationMs: 2_000,
        costUsd: 0.5,
      }),
      makeRecord({
        id: "4",
        roleOrPipeline: "coder",
        passed: false,
        passedGates: 1,
        totalGates: 4,
        durationMs: 3_000,
        costUsd: 0.7,
      }),
      makeRecord({
        id: "5",
        roleOrPipeline: "coder",
        passed: true,
        passedGates: 4,
        totalGates: 4,
        durationMs: 1_000,
        costUsd: 0.3,
      }),
      makeRecord({
        id: "6",
        roleOrPipeline: "planner",
        passed: false,
        passedGates: 1,
        totalGates: 2,
        durationMs: 400,
      }),
      makeRecord({
        id: "7",
        roleOrPipeline: "planner",
        passed: true,
        passedGates: 2,
        totalGates: 2,
        durationMs: 600,
      }),
    ]);

    expect(report.roles.map((r) => r.roleOrPipeline)).toEqual(["coder", "reviewer", "planner"]);

    expect(report.roles[0]).toEqual({
      roleOrPipeline: "coder",
      runs: 3,
      passedRuns: 2,
      passRate: 2 / 3,
      passedGates: 8,
      totalGates: 12,
      gatePassRate: 8 / 12,
      avgDurationMs: 2_000,
      avgCostUsd: 0.5,
      overallScore: 67,
    });

    expect(report.roles[1]?.overallScore).toBe(100);
    expect(report.roles[2]?.overallScore).toBe(60);
  });

  it("guards non-finite and negative metrics cleanly", () => {
    const report = buildHarnessEvalBenchmarkReport([
      makeRecord({
        id: "bad",
        roleOrPipeline: "debugger",
        passed: true,
        passedGates: 10,
        totalGates: 4,
        durationMs: Number.NaN,
        costUsd: -5,
      }),
    ]);

    expect(report.roles[0]).toEqual({
      roleOrPipeline: "debugger",
      runs: 1,
      passedRuns: 1,
      passRate: 1,
      passedGates: 4,
      totalGates: 4,
      gatePassRate: 1,
      avgDurationMs: 0,
      avgCostUsd: 0,
      overallScore: 100,
    });
  });
});
