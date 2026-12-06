import type { PrAutopilotMode } from "@t3tools/shared/prAutopilot";
import { BotIcon, MessageSquareIcon, ShieldCheckIcon, WrenchIcon } from "lucide-react";
import { T, part, plural, useGT } from "gt-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function PullRequestAutopilotMenu({
  failingChecksCount,
  pendingChecksCount = 0,
  unresolvedThreadsCount,
  recommendedMode,
  disabled = false,
  onSelectMode,
}: {
  readonly failingChecksCount: number;
  readonly pendingChecksCount?: number;
  readonly unresolvedThreadsCount: number;
  readonly recommendedMode: PrAutopilotMode;
  readonly disabled?: boolean;
  readonly onSelectMode: (mode: PrAutopilotMode) => void;
}) {
  const gt = useGT();
  const safeFailingCount = Math.max(0, failingChecksCount);
  const safePendingCount = Math.max(0, pendingChecksCount);
  const safeUnresolvedCount = Math.max(0, unresolvedThreadsCount);
  const issueCount = safeFailingCount + safeUnresolvedCount;

  return (
    <Menu>
      <SharedTooltipTrigger
        render={
          <MenuTrigger
            disabled={disabled}
            render={
              <Button size="xs" variant="outline" disabled={disabled} aria-label={gt`Autopilot`}>
                <BotIcon aria-hidden className="size-3.5" />
                <span>
                  <T>Autopilot</T>
                </span>
                {issueCount > 0 ? (
                  <Badge size="sm" variant={safeFailingCount > 0 ? "error" : "warning"}>
                    {issueCount}
                  </Badge>
                ) : null}
              </Button>
            }
          />
        }
        label={
          <>
            <T>Run PR autopilot</T>
          </>
        }
      />
      <MenuPopup align="end" side="bottom">
        <MenuItem onClick={() => onSelectMode("fix-ci")}>
          <WrenchIcon aria-hidden className="mt-1 size-3.5 shrink-0 self-start" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center justify-between gap-2">
              <span>
                <T>Diagnose &amp; Fix CI</T>
              </span>
              {recommendedMode === "fix-ci" ? (
                <Badge size="sm" variant="info">
                  <T>Recommended</T>
                </Badge>
              ) : null}
            </span>
            <span className="text-xs text-muted-foreground">
              {gt`${plural(
                { count: safeFailingCount },
                {
                  one: part`${{ count: safeFailingCount }} failing check`,
                  other: part`${{ count: safeFailingCount }} failing checks`,
                },
              )}`}
            </span>
          </span>
        </MenuItem>
        <MenuItem onClick={() => onSelectMode("triage-reviews")}>
          <MessageSquareIcon aria-hidden className="mt-1 size-3.5 shrink-0 self-start" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center justify-between gap-2">
              <span>
                <T>Triage Review Comments</T>
              </span>
              {recommendedMode === "triage-reviews" ? (
                <Badge size="sm" variant="info">
                  <T>Recommended</T>
                </Badge>
              ) : null}
            </span>
            <span className="text-xs text-muted-foreground">
              {gt`${plural(
                { count: safeUnresolvedCount },
                {
                  one: part`${{ count: safeUnresolvedCount }} unresolved comment`,
                  other: part`${{ count: safeUnresolvedCount }} unresolved comments`,
                },
              )}`}
            </span>
          </span>
        </MenuItem>
        <MenuItem onClick={() => onSelectMode("merge-readiness")}>
          <ShieldCheckIcon aria-hidden className="mt-1 size-3.5 shrink-0 self-start" />
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center justify-between gap-2">
              <span>
                <T>Merge Readiness Audit</T>
              </span>
              {recommendedMode === "merge-readiness" ? (
                <Badge size="sm" variant="info">
                  <T>Recommended</T>
                </Badge>
              ) : null}
            </span>
            <span className="text-xs text-muted-foreground">
              {safePendingCount > 0 ? (
                gt`Full pre-merge audit (${plural(
                  { count: safePendingCount },
                  {
                    one: part`${{ count: safePendingCount }} pending check`,
                    other: part`${{ count: safePendingCount }} pending checks`,
                  },
                )})`
              ) : (
                <T>Full pre-merge audit across checks, reviews, and conflicts.</T>
              )}
            </span>
          </span>
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
