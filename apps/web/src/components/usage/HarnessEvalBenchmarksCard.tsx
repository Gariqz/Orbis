import {
  buildHarnessEvalBenchmarkReport,
  type HarnessEvalRecord,
} from "@t3tools/shared/evalBenchmarks";
import { formatCount, formatPercent } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale, Var } from "gt-react";
import { useState } from "react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const HARNESS_EVALS_STORAGE_KEY = "t3code:harness-evals:v1";
const MAX_STORED_HARNESS_EVALS = 100;

export interface VerificationRunHistorySampleLike {
  readonly id?: string | undefined;
  readonly passed: boolean;
  readonly totalDurationMs: number;
  readonly finishedAt?: string | undefined;
  readonly timestamp?: string | undefined;
  readonly roleOrPipeline?: string | undefined;
  readonly passedGates?: number | undefined;
  readonly totalGates?: number | undefined;
  readonly passedCount?: number | undefined;
  readonly failedCount?: number | undefined;
  readonly costUsd?: number | undefined;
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

function isStoredEvalRecord(value: unknown): value is HarnessEvalRecord {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.id === "string" &&
    typeof candidate.roleOrPipeline === "string" &&
    typeof candidate.passed === "boolean" &&
    typeof candidate.passedGates === "number" &&
    Number.isFinite(candidate.passedGates) &&
    typeof candidate.totalGates === "number" &&
    Number.isFinite(candidate.totalGates) &&
    typeof candidate.durationMs === "number" &&
    Number.isFinite(candidate.durationMs) &&
    (candidate.costUsd === undefined ||
      (typeof candidate.costUsd === "number" && Number.isFinite(candidate.costUsd))) &&
    typeof candidate.recordedAt === "string"
  );
}

function readStoredEvalRecords(): ReadonlyArray<HarnessEvalRecord> {
  const storage = getStorage();
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(HARNESS_EVALS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isStoredEvalRecord).slice(-MAX_STORED_HARNESS_EVALS);
  } catch {
    return [];
  }
}

function writeStoredEvalRecords(records: ReadonlyArray<HarnessEvalRecord>): void {
  const storage = getStorage();
  if (!storage) {
    return;
  }
  try {
    if (records.length === 0) {
      storage.removeItem(HARNESS_EVALS_STORAGE_KEY);
      return;
    }
    storage.setItem(
      HARNESS_EVALS_STORAGE_KEY,
      JSON.stringify(records.slice(-MAX_STORED_HARNESS_EVALS)),
    );
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

function formatDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return "0ms";
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1_000;
  return seconds >= 10 ? `${Math.round(seconds)}s` : `${seconds.toFixed(1)}s`;
}

function scoreBadgeVariant(score: number) {
  if (score >= 80) return "success";
  if (score >= 50) return "warning";
  return "error";
}

function toEvalRecord(run: VerificationRunHistorySampleLike, index: number): HarnessEvalRecord {
  const recordedAt = run.finishedAt ?? run.timestamp ?? "";
  const totalGates =
    run.totalGates !== undefined
      ? run.totalGates
      : run.passedCount !== undefined || run.failedCount !== undefined
        ? (run.passedCount ?? 0) + (run.failedCount ?? 0)
        : 1;
  const passedGates =
    run.passedGates !== undefined
      ? run.passedGates
      : run.passedCount !== undefined
        ? run.passedCount
        : run.passed
          ? 1
          : 0;

  return {
    id: run.id ?? `verification-${index}-${recordedAt}`,
    roleOrPipeline: run.roleOrPipeline ?? "orchestrator",
    passed: run.passed,
    passedGates,
    totalGates,
    durationMs: run.totalDurationMs,
    costUsd: run.costUsd,
    recordedAt,
  };
}

export function HarnessEvalBenchmarksCard({
  verificationRuns,
}: {
  readonly verificationRuns?: ReadonlyArray<VerificationRunHistorySampleLike>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [storedRecords, setStoredRecords] = useState<ReadonlyArray<HarnessEvalRecord>>(() =>
    readStoredEvalRecords(),
  );

  const runRecords = (verificationRuns ?? []).map(toEvalRecord);
  const report = buildHarnessEvalBenchmarkReport([...runRecords, ...storedRecords]);
  const hasRuns = report.totalRuns > 0;

  const handleRecordBaseline = () => {
    const nowIso = new Date().toISOString();
    const baselineRecord: HarnessEvalRecord =
      runRecords.length > 0
        ? {
            id: `baseline-${nowIso}-${storedRecords.length}`,
            roleOrPipeline: "baseline",
            passed: report.overallPassRate >= 0.5,
            passedGates: report.roles.reduce((sum, role) => sum + role.passedGates, 0),
            totalGates: report.roles.reduce((sum, role) => sum + role.totalGates, 0),
            durationMs: report.avgDurationMs,
            costUsd: report.avgCostUsd > 0 ? report.avgCostUsd : undefined,
            recordedAt: nowIso,
          }
        : {
            id: `baseline-${nowIso}-${storedRecords.length}`,
            roleOrPipeline: "baseline",
            passed: true,
            passedGates: 1,
            totalGates: 1,
            durationMs: 0,
            recordedAt: nowIso,
          };

    const next = [...storedRecords, baselineRecord].slice(-MAX_STORED_HARNESS_EVALS);
    writeStoredEvalRecords(next);
    setStoredRecords(next);
  };

  const handleClearStored = () => {
    writeStoredEvalRecords([]);
    setStoredRecords([]);
  };

  return (
    <section className="flex flex-col gap-4 rounded-lg border border-border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">
          <T>Harness eval benchmarks</T>
        </h3>
        <div className="flex items-center gap-2">
          <Button size="xs" variant="outline" onClick={handleRecordBaseline}>
            <T>Record baseline</T>
          </Button>
          {storedRecords.length > 0 ? (
            <Button size="xs" variant="ghost-muted" onClick={handleClearStored}>
              <T>Clear</T>
            </Button>
          ) : null}
        </div>
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border/70 bg-card/40 px-3 py-2.5">
          <dt className="text-xs text-muted-foreground">
            <T>Total eval runs</T>
          </dt>
          <dd className="text-base font-medium text-foreground tabular-nums">
            {formatCount(report.totalRuns, locale)}
          </dd>
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border/70 bg-card/40 px-3 py-2.5">
          <dt className="text-xs text-muted-foreground">
            <T>Pass rate</T>
          </dt>
          <dd className="text-base font-medium text-foreground tabular-nums">
            {hasRuns ? formatPercent(report.overallPassRate) : "-"}
          </dd>
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border/70 bg-card/40 px-3 py-2.5">
          <dt className="text-xs text-muted-foreground">
            <T>Gate pass rate</T>
          </dt>
          <dd className="text-base font-medium text-foreground tabular-nums">
            {hasRuns ? formatPercent(report.overallGatePassRate) : "-"}
          </dd>
        </div>

        <div className="flex min-w-0 flex-col gap-1 rounded-md border border-border/70 bg-card/40 px-3 py-2.5">
          <dt className="text-xs text-muted-foreground">
            <T>Overall score</T>
          </dt>
          <dd className="text-base font-medium text-foreground tabular-nums">
            {hasRuns ? (
              <T>
                <Var>{report.overallScore}</Var>/100
              </T>
            ) : (
              "-"
            )}
          </dd>
        </div>
      </dl>

      <div
        className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        role="region"
        aria-label={gt`Harness eval benchmarks`}
        tabIndex={0}
      >
        <table className="w-full text-sm whitespace-nowrap">
          <thead>
            <tr className="border-b border-border text-right text-xs text-muted-foreground">
              <th className="py-2 pr-4 pl-2 text-left font-normal">
                <T>Role / Pipeline</T>
              </th>
              <th className="py-2 pl-4 font-normal">
                <T>Runs</T>
              </th>
              <th className="py-2 pl-4 font-normal">
                <T>Pass Rate</T>
              </th>
              <th className="py-2 pl-4 font-normal">
                <T>Gate Ratio</T>
              </th>
              <th className="py-2 pl-4 font-normal">
                <T>Avg Duration</T>
              </th>
              <th className="py-2 pr-2 pl-4 font-normal">
                <T>Score</T>
              </th>
            </tr>
          </thead>
          <tbody>
            {report.roles.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-6 text-center text-muted-foreground">
                  <T>No eval benchmarks recorded yet.</T>
                </td>
              </tr>
            ) : (
              report.roles.map((row) => (
                <tr
                  key={row.roleOrPipeline}
                  className="border-b border-border/50 text-right text-muted-foreground tabular-nums transition-colors hover:bg-muted/50"
                >
                  <td className="py-2.5 pr-4 pl-2 text-left font-medium text-foreground">
                    {row.roleOrPipeline}
                  </td>
                  <td className="py-2.5 pl-4">{formatCount(row.runs, locale)}</td>
                  <td className="py-2.5 pl-4">{formatPercent(row.passRate)}</td>
                  <td className="py-2.5 pl-4">
                    {row.totalGates > 0
                      ? `${formatCount(row.passedGates, locale)}/${formatCount(row.totalGates, locale)} (${formatPercent(row.gatePassRate)})`
                      : formatPercent(row.gatePassRate)}
                  </td>
                  <td className="py-2.5 pl-4">{formatDurationMs(row.avgDurationMs)}</td>
                  <td className="py-2.5 pr-2 pl-4">
                    <Badge size="sm" variant={scoreBadgeVariant(row.overallScore)}>
                      {row.overallScore}
                    </Badge>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
