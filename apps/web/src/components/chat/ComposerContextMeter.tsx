import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { formatContextBudgetSummary, type ContextBudgetTone } from "@t3tools/shared/quotaFailover";
import { T, useGT, Var } from "gt-react";
import { useState } from "react";

import { formatContextWindowTokens } from "../../lib/contextWindow";
import { cn } from "../../lib/utils";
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

export interface ComposerContextMeterProps {
  readonly contextWindow: ContextWindowSnapshot | null;
  readonly onCompact?: (() => void) | undefined;
  readonly compactDisabled?: boolean | undefined;
}

export function ComposerContextMeter({
  contextWindow,
  onCompact,
  compactDisabled = false,
}: ComposerContextMeterProps) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const composerFloatingLayerProps = useComposerMenuProps();

  const summary = formatContextBudgetSummary({
    usedTokens: contextWindow?.usedTokens ?? null,
    maxTokens: contextWindow?.maxTokens ?? null,
  });

  if (summary === null || contextWindow === null) {
    return null;
  }

  const remainingTokens =
    contextWindow.remainingTokens ??
    Math.max(0, Math.round(summary.maxTokens - summary.usedTokens));
  const usedLabel = formatContextWindowTokens(summary.usedTokens);
  const maxLabel = formatContextWindowTokens(summary.maxTokens);
  const remainingLabel = formatContextWindowTokens(remainingTokens);
  const strokeDashoffset = RING_CIRCUMFERENCE * (1 - summary.percentUsed / 100);
  const toneTextClass = TONE_TEXT_CLASS[summary.tone];
  const toneBarClass = TONE_BAR_CLASS[summary.tone];

  return (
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
            <div aria-hidden="true" className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className={cn("h-full rounded-full", toneBarClass)}
                style={{ width: `${summary.percentUsed}%` }}
              />
            </div>
          </div>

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

          {onCompact ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="w-full"
              disabled={compactDisabled}
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
            >
              <T>Compact context</T>
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
