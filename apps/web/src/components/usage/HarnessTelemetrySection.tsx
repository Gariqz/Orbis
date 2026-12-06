import type { UsageBucket } from "@t3tools/contracts";
import {
  computeHarnessTelemetrySummary,
  type VerificationRunTelemetrySample,
} from "@t3tools/shared/harnessTelemetry";
import { formatCount, formatPercent, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale, Var } from "gt-react";

import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { PROVIDER_PRESENTATION } from "./usageProviders";

function formatDurationMs(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return "0ms";
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;
  const seconds = durationMs / 1_000;
  return seconds >= 10 ? `${Math.round(seconds)}s` : `${seconds.toFixed(1)}s`;
}

export function HarnessTelemetrySection({
  buckets,
  totalSessions,
  verificationRuns,
}: {
  readonly buckets: ReadonlyArray<UsageBucket>;
  readonly totalSessions: number;
  readonly verificationRuns?: ReadonlyArray<VerificationRunTelemetrySample>;
}) {
  const gt = useGT();
  const locale = useLocale();
  const summary = computeHarnessTelemetrySummary({
    buckets,
    totalSessions,
    verificationRuns,
  });
  const { verificationSummary } = summary;
  const hasRuns = verificationSummary.totalRuns > 0;
  const durationLabel = formatDurationMs(verificationSummary.avgDurationMs);

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-sm font-medium text-foreground">
          <T>Harness telemetry</T>
        </h2>
        <span className="text-xs text-muted-foreground tabular-nums">
          <T>
            <Var>{formatCount(summary.totalSessions, locale)}</Var> sessions
          </T>
        </span>
      </div>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="flex min-w-0 flex-col justify-between gap-1.5 rounded-lg border border-border/70 bg-card/40 px-3.5 py-3">
          <dt className="text-xs text-muted-foreground">
            <T>Cache hit rate</T>
          </dt>
          <dd className="text-lg font-medium text-foreground tabular-nums">
            {formatPercent(summary.cacheHitRate)}
          </dd>
          <p className="text-xs text-muted-foreground tabular-nums">
            <T>
              Saved <Var>{formatUsd(summary.totalCacheSavingsUsd, locale)}</Var>
            </T>
          </p>
        </div>

        <div className="flex min-w-0 flex-col justify-between gap-1.5 rounded-lg border border-border/70 bg-card/40 px-3.5 py-3">
          <dt className="text-xs text-muted-foreground">
            <T>Reasoning share</T>
          </dt>
          <dd className="text-lg font-medium text-foreground tabular-nums">
            {formatPercent(summary.reasoningShare)}
          </dd>
          <p className="text-xs text-muted-foreground tabular-nums">
            <T>
              <Var>{formatTokens(summary.reasoningTokens)}</Var> of{" "}
              <Var>{formatTokens(summary.outputTokens)}</Var> output
            </T>
          </p>
        </div>

        <div className="flex min-w-0 flex-col justify-between gap-1.5 rounded-lg border border-border/70 bg-card/40 px-3.5 py-3">
          <dt className="text-xs text-muted-foreground">
            <T>Avg cost per session</T>
          </dt>
          <dd className="text-lg font-medium text-foreground tabular-nums">
            {formatUsd(summary.avgCostPerSessionUsd, locale)}
          </dd>
          <p className="text-xs text-muted-foreground tabular-nums">
            <T>
              <Var>{formatTokens(summary.avgTokensPerSession)}</Var> tokens/session
            </T>
          </p>
        </div>

        <div className="flex min-w-0 flex-col justify-between gap-1.5 rounded-lg border border-border/70 bg-card/40 px-3.5 py-3">
          <div className="flex items-center justify-between gap-2">
            <dt className="text-xs text-muted-foreground">
              <T>Verification pass rate</T>
            </dt>
            {hasRuns && verificationSummary.lastRunPassed !== null ? (
              <Badge size="sm" variant={verificationSummary.lastRunPassed ? "success" : "error"}>
                {verificationSummary.lastRunPassed ? gt`Passed` : gt`Failed`}
              </Badge>
            ) : null}
          </div>
          <dd className="text-lg font-medium text-foreground tabular-nums">
            {hasRuns ? formatPercent(verificationSummary.passRate) : gt`No runs yet`}
          </dd>
          <p className="text-xs text-muted-foreground tabular-nums">
            {hasRuns ? (
              <T>
                <Var>{formatCount(verificationSummary.totalRuns, locale)}</Var> runs, avg{" "}
                <Var>{durationLabel}</Var>
              </T>
            ) : (
              <T>No verification runs recorded</T>
            )}
          </p>
        </div>
      </dl>

      <div className="flex flex-col gap-2">
        <h3 className="text-xs font-medium text-muted-foreground">
          <T>Provider efficiency</T>
        </h3>
        <div
          className="overflow-x-auto outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          role="region"
          aria-label={gt`Provider efficiency`}
          tabIndex={0}
        >
          <table className="w-full text-sm whitespace-nowrap">
            <thead>
              <tr className="border-b border-border text-right text-xs text-muted-foreground">
                <th className="py-2 pr-4 pl-2 text-left font-normal">
                  <T>Provider</T>
                </th>
                <th className="py-2 pl-4 font-normal">
                  <T>Tokens</T>
                </th>
                <th className="py-2 pl-4 font-normal">
                  <T>Cache Hit %</T>
                </th>
                <th className="py-2 pl-4 font-normal">
                  <T>Total Cost</T>
                </th>
                <th className="py-2 pr-2 pl-4 font-normal">
                  <T>Effective $/1M Tokens</T>
                </th>
              </tr>
            </thead>
            <tbody>
              {summary.providerEfficiency.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-muted-foreground">
                    <T>No provider usage in this window.</T>
                  </td>
                </tr>
              ) : (
                summary.providerEfficiency.map((row) => {
                  const presentation = PROVIDER_PRESENTATION[row.provider];
                  return (
                    <tr
                      key={row.provider}
                      className="border-b border-border/50 text-right text-muted-foreground tabular-nums transition-colors hover:bg-muted/50"
                    >
                      <td className="py-2.5 pr-4 pl-2 text-left text-foreground">
                        <span className="inline-flex items-center gap-2">
                          <ProviderInstanceIcon
                            driverKind={presentation.driverKind}
                            displayName={presentation.label}
                            iconClassName="size-3.5"
                          />
                          <span>{presentation.label}</span>
                        </span>
                      </td>
                      <td className="py-2.5 pl-4">{formatTokens(row.totalTokens)}</td>
                      <td className="py-2.5 pl-4">{formatPercent(row.cacheHitRate)}</td>
                      <td className="py-2.5 pl-4 text-foreground">
                        {formatUsd(row.costUsd, locale)}
                      </td>
                      <td className="py-2.5 pr-2 pl-4">
                        {formatUsd(row.effectiveCostPerMillionTokens, locale)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
