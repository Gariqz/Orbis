import type {
  ContextRotRisk,
  ContextSourceBreakdown,
  ContextWindowSnapshot,
} from "@t3tools/client-runtime/state/context-window";
import { UsageDay, type UsageSummaryInput } from "@t3tools/contracts";
import { DEFAULT_COST_BUDGET, type CostBudgetConfig } from "@t3tools/contracts/settings";
import { evaluateCostBudget, type CostBudgetEvaluation } from "@t3tools/shared/costBudgets";
import { formatContextBudgetSummary, type ContextBudgetTone } from "@t3tools/shared/quotaFailover";
import { formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale, Var } from "gt-react";
import { AlertTriangleIcon } from "lucide-react";
import { useState } from "react";

import { usePrimarySettings } from "../../hooks/useSettings";
import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
import { useUsage } from "../../state/usage";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { ComposerControl } from "./ComposerControl";
import { useComposerMenuProps } from "./composerEventScope";

const RING_RADIUS = 5.5;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

const TONE_TEXT_CLASS: Record<ContextBudgetTone, string> = {
  normal: "text-muted-foreground",
  warning: "text-warning",
  critical: "text-destructive",
};

const TONE_BAR_CLASS: Record<ContextBudgetTone, string> = {
  normal: "bg-muted-foreground",
  warning: "bg-warning",
  critical: "bg-destructive",
};

const ROT_TEXT_CLASS: Record<ContextRotRisk, string> = {
  low: "text-muted-foreground",
  elevated: "text-warning",
  high: "text-destructive",
};

const SOURCE_SEGMENTS: ReadonlyArray<{
  readonly key: keyof ContextSourceBreakdown;
  readonly barClass: string;
}> = [
  { key: "instructions", barClass: "bg-primary" },
  { key: "memoryAndSkills", barClass: "bg-info" },
  { key: "handoff", barClass: "bg-success" },
  { key: "toolOutputs", barClass: "bg-warning" },
  { key: "conversation", barClass: "bg-muted-foreground/70" },
];

function resolveCurrentMonthUsageInput(): UsageSummaryInput {
  let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  let format: Intl.DateTimeFormat;
  try {
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    timeZone = "UTC";
    format = new Intl.DateTimeFormat("en-CA", {
      timeZone: "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  }
  const untilDay = format.format(new Date());
  const monthKey = untilDay.slice(0, 7);
  return {
    sinceDay: UsageDay.make(`${monthKey}-01`),
    untilDay: UsageDay.make(untilDay),
    timeZone,
    resolution: "day",
  };
}

export interface ComposerContextMeterProps {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly onCompact?: (() => void) | undefined;
  readonly onCleanHandoff?: (() => void) | undefined;
  readonly compactDisabled?: boolean | undefined;
  readonly monthlySpendUsd?: number | null | undefined;
  readonly costBudget?: CostBudgetConfig | null | undefined;
}

function MonthlySpendPill({
  evaluation,
  standalone = false,
}: {
  readonly evaluation: CostBudgetEvaluation;
  readonly standalone?: boolean;
}) {
  const gt = useGT();
  const locale = useLocale();
  const [budgetOpen, setBudgetOpen] = useState(false);
  const composerFloatingLayerProps = useComposerMenuProps();
  const isWarning = evaluation.status === "warning";
  const isExceeded = evaluation.status === "exceeded";
  const activeLimitUsd = evaluation.hardLimitUsd ?? evaluation.softLimitUsd;
  const spentLabel = formatUsd(evaluation.spentUsd, locale);
  const limitLabel = activeLimitUsd !== null ? formatUsd(activeLimitUsd, locale) : null;
  const cappedPercent =
    evaluation.utilizationPercent === null
      ? 0
      : Math.min(100, Math.max(0, Math.round(evaluation.utilizationPercent)));
  const pillToneClass = isExceeded
    ? "border-destructive/45 bg-destructive/10 text-destructive"
    : isWarning
      ? "border-warning/45 bg-warning/10 text-warning"
      : "border-border/60 bg-muted/60 text-muted-foreground";
  const barToneClass = isExceeded ? "bg-destructive" : isWarning ? "bg-warning" : "bg-primary";

  return (
    <Popover open={budgetOpen} onOpenChange={setBudgetOpen}>
      <PopoverTrigger
        render={
          <ComposerControl
            size="xs"
            data-composer-monthly-spend-pill
            data-budget-status={evaluation.status}
            aria-label={
              limitLabel !== null
                ? gt`Monthly spend: ${{ spent: spentLabel }} of ${{ limit: limitLabel }}`
                : gt`Monthly spend: ${{ spent: spentLabel }}`
            }
            className={cn(
              "gap-1 rounded-full border px-2 font-medium tabular-nums data-popup-open:bg-accent",
              pillToneClass,
            )}
          />
        }
      >
        {isWarning || isExceeded ? (
          <AlertTriangleIcon className="size-3 shrink-0" aria-hidden="true" />
        ) : null}
        <span data-composer-control-label className="tabular-nums">
          {limitLabel !== null ? `${spentLabel} / ${limitLabel}` : spentLabel}
        </span>
        {standalone && evaluation.utilizationPercent !== null ? (
          <span className="text-3xs opacity-80 tabular-nums">({cappedPercent}%)</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup
        side="top"
        align="end"
        width="sm"
        padding="compact"
        {...composerFloatingLayerProps}
      >
        <div className="space-y-2.5 py-1">
          <div className="flex items-center justify-between gap-2 text-xs">
            <span className="font-medium text-foreground">
              <T>Monthly spend</T>
            </span>
            <span
              className={cn(
                "font-medium tabular-nums",
                isExceeded ? "text-destructive" : isWarning ? "text-warning" : "text-foreground",
              )}
            >
              {isExceeded ? (
                <T>Hard cap reached</T>
              ) : isWarning ? (
                <T>Approaching budget cap</T>
              ) : (
                <T>Within budget</T>
              )}
            </span>
          </div>

          {evaluation.utilizationPercent !== null ? (
            <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn("h-full rounded-full", barToneClass)}
                style={{ width: `${cappedPercent}%` }}
              />
            </div>
          ) : null}

          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs">
            <dt className="text-muted-foreground">
              <T>Spent this month</T>
            </dt>
            <dd className="text-end font-medium text-foreground tabular-nums">{spentLabel}</dd>
            {evaluation.softLimitUsd !== null ? (
              <>
                <dt className="text-muted-foreground">
                  <T>Soft limit</T>
                </dt>
                <dd className="text-end font-medium text-foreground tabular-nums">
                  {formatUsd(evaluation.softLimitUsd, locale)}
                </dd>
              </>
            ) : null}
            {evaluation.hardLimitUsd !== null ? (
              <>
                <dt className="text-muted-foreground">
                  <T>Hard cap</T>
                </dt>
                <dd className="text-end font-medium text-foreground tabular-nums">
                  {formatUsd(evaluation.hardLimitUsd, locale)}
                </dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">
              <T>Warning threshold</T>
            </dt>
            <dd className="text-end font-medium text-foreground tabular-nums">
              {evaluation.warningThresholdPercent}%
            </dd>
          </dl>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function MonthlySpendBudgetObserver(props: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly onCompact?: (() => void) | undefined;
  readonly onCleanHandoff?: (() => void) | undefined;
  readonly compactDisabled?: boolean | undefined;
  readonly costBudget: CostBudgetConfig;
}) {
  const [monthWindow] = useState(resolveCurrentMonthUsageInput);
  const { merged, shown, isPending } = useUsage(monthWindow);
  const activeMerged = shown?.merged ?? merged;
  const hasAnsweredSpend = !isPending || shown !== null;
  const evaluation = hasAnsweredSpend
    ? evaluateCostBudget({
        spentUsd: activeMerged.costUsd,
        config: props.costBudget,
      })
    : null;

  return (
    <ComposerContextMeterContent
      contextWindow={props.contextWindow}
      onCompact={props.onCompact}
      onCleanHandoff={props.onCleanHandoff}
      compactDisabled={props.compactDisabled}
      budgetEvaluation={evaluation}
    />
  );
}

export function ComposerContextMeter({
  contextWindow,
  onCompact,
  onCleanHandoff,
  compactDisabled = false,
  monthlySpendUsd,
  costBudget,
}: ComposerContextMeterProps) {
  const primaryCostBudget = usePrimarySettings((settings) => settings.costBudget);
  const resolvedCostBudget = costBudget ?? primaryCostBudget ?? DEFAULT_COST_BUDGET;
  const hasActiveCostBudget =
    resolvedCostBudget.enabled &&
    (resolvedCostBudget.monthlySoftLimitUsd !== null ||
      resolvedCostBudget.monthlyHardLimitUsd !== null);

  if (monthlySpendUsd === undefined && hasActiveCostBudget) {
    return (
      <MonthlySpendBudgetObserver
        contextWindow={contextWindow}
        onCompact={onCompact}
        onCleanHandoff={onCleanHandoff}
        compactDisabled={compactDisabled}
        costBudget={resolvedCostBudget}
      />
    );
  }

  const budgetEvaluation =
    hasActiveCostBudget && monthlySpendUsd !== undefined && monthlySpendUsd !== null
      ? evaluateCostBudget({
          spentUsd: monthlySpendUsd,
          config: resolvedCostBudget,
        })
      : null;

  return (
    <ComposerContextMeterContent
      contextWindow={contextWindow}
      onCompact={onCompact}
      onCleanHandoff={onCleanHandoff}
      compactDisabled={compactDisabled}
      budgetEvaluation={budgetEvaluation}
    />
  );
}

function ComposerContextMeterContent({
  contextWindow,
  onCompact,
  onCleanHandoff,
  compactDisabled = false,
  budgetEvaluation,
}: {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly onCompact?: (() => void) | undefined;
  readonly onCleanHandoff?: (() => void) | undefined;
  readonly compactDisabled?: boolean | undefined;
  readonly budgetEvaluation: CostBudgetEvaluation | null;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const composerFloatingLayerProps = useComposerMenuProps();

  const summary = formatContextBudgetSummary({
    usedTokens: contextWindow?.usedTokens ?? null,
    maxTokens: contextWindow?.maxTokens ?? null,
  });

  const showProactiveSpendPill =
    budgetEvaluation !== null &&
    (budgetEvaluation.status === "warning" || budgetEvaluation.status === "exceeded");

  if (summary === null || contextWindow === null) {
    if (!showProactiveSpendPill || budgetEvaluation === null) {
      return null;
    }
    return (
      <div className="inline-flex items-center gap-1">
        <MonthlySpendPill evaluation={budgetEvaluation} standalone />
      </div>
    );
  }

  const remainingTokens =
    contextWindow.remainingTokens ??
    Math.max(0, Math.round(summary.maxTokens - summary.usedTokens));
  const usedLabel = formatContextWindowTokens(summary.usedTokens);
  const maxLabel = formatContextWindowTokens(summary.maxTokens);
  const remainingLabel = formatContextWindowTokens(remainingTokens);
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - summary.percentUsed / 100);
  const toneTextClass =
    summary.tone === "normal" && contextWindow.rotRisk !== "low"
      ? ROT_TEXT_CLASS[contextWindow.rotRisk]
      : TONE_TEXT_CLASS[summary.tone];
  const toneBarClass = TONE_BAR_CLASS[summary.tone];
  const handleCleanHandoff = onCleanHandoff ?? onCompact;
  const sourceBreakdown = contextWindow.sourceBreakdown;
  const sourceTotal =
    sourceBreakdown === undefined
      ? 0
      : sourceBreakdown.instructions +
        sourceBreakdown.memoryAndSkills +
        sourceBreakdown.handoff +
        sourceBreakdown.toolOutputs +
        sourceBreakdown.conversation;

  const sourceLabels: Record<keyof ContextSourceBreakdown, string> = {
    instructions: gt`Instructions`,
    memoryAndSkills: gt`Memory & skills`,
    handoff: gt`Handoff`,
    toolOutputs: gt`Tool outputs`,
    conversation: gt`Conversation`,
  };

  return (
    <div className="inline-flex items-center gap-1">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger
          render={
            <ComposerControl
              size="xs"
              data-composer-context-control
              aria-label={gt`Context budget: ${{ percent: summary.percentUsed }}% used`}
              className={cn("gap-1.5 rounded-full px-2 data-popup-open:bg-accent", toneTextClass)}
            />
          }
        >
          <svg
            aria-hidden="true"
            viewBox="0 0 16 16"
            className={cn("size-3.5 shrink-0", toneTextClass)}
          >
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              strokeWidth="2"
              className="stroke-current opacity-25"
            />
            <circle
              cx="8"
              cy="8"
              r={RING_RADIUS}
              fill="none"
              strokeWidth="2"
              strokeLinecap="round"
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={strokeDashoffset}
              transform="rotate(-90 8 8)"
              className="stroke-current"
            />
          </svg>
          <span data-composer-control-label className="font-medium tabular-nums">
            {summary.percentUsed}%
          </span>
          {contextWindow.cacheHitPercent !== null ? (
            <span
              data-composer-cache-pill
              className="rounded-full bg-muted px-1.5 py-0.5 text-3xs leading-none font-medium text-muted-foreground tabular-nums"
            >
              <T>
                Cache <Var>{contextWindow.cacheHitPercent}</Var>%
              </T>
            </span>
          ) : null}
        </PopoverTrigger>
        <PopoverPopup
          side="top"
          align="end"
          width="sm"
          padding="compact"
          {...composerFloatingLayerProps}
        >
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-foreground">
                  <T>Context budget</T>
                </span>
                <span className={cn("font-medium tabular-nums", toneTextClass)}>
                  <T>
                    <Var>{summary.percentUsed}</Var>% used
                  </T>
                </span>
              </div>
              <div
                aria-hidden="true"
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className={cn("h-full rounded-full", toneBarClass)}
                  style={{ width: `${summary.percentUsed}%` }}
                />
              </div>
            </div>

            {contextWindow.cacheHitPercent !== null || contextWindow.rotRisk !== "low" ? (
              <div className="flex flex-wrap items-center justify-between gap-2 text-2xs">
                {contextWindow.cacheHitPercent !== null ? (
                  <span className="inline-flex items-center rounded-full bg-muted px-2 py-0.5 font-medium text-muted-foreground tabular-nums">
                    <T>
                      Cache <Var>{contextWindow.cacheHitPercent}</Var>%
                    </T>
                  </span>
                ) : (
                  <span />
                )}
                {contextWindow.rotRisk !== "low" ? (
                  <span className={cn("font-medium", ROT_TEXT_CLASS[contextWindow.rotRisk])}>
                    {contextWindow.rotRisk === "high" ? (
                      <T>High context rot risk</T>
                    ) : (
                      <T>Elevated context rot risk</T>
                    )}
                  </span>
                ) : null}
              </div>
            ) : null}

            {sourceBreakdown !== undefined && sourceTotal > 0 ? (
              <div className="space-y-1.5" data-context-source-breakdown>
                <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                  <span>
                    <T>Context sources</T>
                  </span>
                  <span className="tabular-nums">~{formatContextWindowTokens(sourceTotal)}</span>
                </div>
                <div
                  aria-hidden="true"
                  className="flex h-1.5 w-full gap-px overflow-hidden rounded-full bg-muted"
                >
                  {SOURCE_SEGMENTS.map((segment) => {
                    const value = sourceBreakdown[segment.key];
                    if (value <= 0) return null;
                    const widthPercent = Math.max(2, (value / sourceTotal) * 100);
                    return (
                      <div
                        key={segment.key}
                        className={cn("h-full", segment.barClass)}
                        style={{ width: `${widthPercent}%` }}
                      />
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-2xs">
                  {SOURCE_SEGMENTS.map((segment) => {
                    const value = sourceBreakdown[segment.key];
                    if (value <= 0) return null;
                    return (
                      <div
                        key={segment.key}
                        className="flex items-center justify-between gap-1.5 text-muted-foreground"
                      >
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                          <span
                            aria-hidden="true"
                            className={cn("size-1.5 shrink-0 rounded-full", segment.barClass)}
                          />
                          <span className="truncate">{sourceLabels[segment.key]}</span>
                        </span>
                        <span className="shrink-0 font-medium text-foreground tabular-nums">
                          {formatContextWindowTokens(value)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-xs">
              <dt className="text-muted-foreground">
                <T>Used / limit</T>
              </dt>
              <dd className="text-end font-medium text-foreground tabular-nums">
                {usedLabel} / {maxLabel}
              </dd>
              <dt className="text-muted-foreground">
                <T>Remaining</T>
              </dt>
              <dd className="text-end font-medium text-foreground tabular-nums">
                <T>
                  <Var>{remainingLabel}</Var> tokens
                </T>
              </dd>
            </dl>

            {handleCleanHandoff ? (
              <Button
                type="button"
                size="xs"
                variant={
                  contextWindow.rotRisk === "high"
                    ? "destructive-outline"
                    : contextWindow.rotRisk === "elevated"
                      ? "warning-outline"
                      : "outline"
                }
                className="w-full"
                disabled={compactDisabled}
                onClick={() => {
                  setOpen(false);
                  handleCleanHandoff();
                }}
              >
                {contextWindow.rotRisk !== "low" ? <T>Clean Handoff</T> : <T>Compact context</T>}
              </Button>
            ) : null}
          </div>
        </PopoverPopup>
      </Popover>

      {budgetEvaluation !== null ? <MonthlySpendPill evaluation={budgetEvaluation} /> : null}

      {contextWindow.rotRisk !== "low" && handleCleanHandoff ? (
        <Button
          type="button"
          size="micro"
          variant={contextWindow.rotRisk === "high" ? "destructive-outline" : "warning-outline"}
          disabled={compactDisabled}
          onClick={handleCleanHandoff}
        >
          <T>Clean Handoff</T>
        </Button>
      ) : null}
    </div>
  );
}
