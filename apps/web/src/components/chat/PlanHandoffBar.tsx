import type {
  AcceptanceCriterion,
  AcceptanceCriterionStatus,
  ModelSelection,
  ServerProvider,
  VerificationTier,
} from "@t3tools/contracts";
import type { PlanBuildModelPairConfig } from "@t3tools/contracts/settings";
import { parseAcceptanceCriteria, summarizeAcceptanceCriteria } from "@t3tools/shared/taskContract";
import { T, useGT, Var } from "gt-react";
import {
  CheckCircle2Icon,
  ChevronDownIcon,
  CircleDashedIcon,
  CompassIcon,
  GitForkIcon,
  HammerIcon,
  XCircleIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { getTriggerDisplayModelName } from "./providerIconUtils";

function formatTargetModelLabel(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider> | undefined,
): string {
  const provider = providers?.find((candidate) => candidate.instanceId === selection.instanceId);
  const catalogModel = provider?.models.find((candidate) => candidate.slug === selection.model);
  return catalogModel
    ? getTriggerDisplayModelName(catalogModel, provider?.driver)
    : selection.model;
}

function getCriterionBadgeVariant(
  status: AcceptanceCriterionStatus,
): "success" | "error" | "secondary" {
  switch (status) {
    case "passed":
      return "success";
    case "failed":
      return "error";
    case "pending":
      return "secondary";
  }
}

function renderCriterionStatusIcon(status: AcceptanceCriterionStatus) {
  switch (status) {
    case "passed":
      return <CheckCircle2Icon aria-hidden="true" />;
    case "failed":
      return <XCircleIcon aria-hidden="true" />;
    case "pending":
      return <CircleDashedIcon aria-hidden="true" />;
  }
}

function getCriterionStatusLabel(
  status: AcceptanceCriterionStatus,
  gt: ReturnType<typeof useGT>,
): string {
  switch (status) {
    case "passed":
      return gt({ context: "acceptance criterion status" })`Passed`;
    case "failed":
      return gt({ context: "acceptance criterion status" })`Failed`;
    case "pending":
      return gt({ context: "acceptance criterion status" })`Pending`;
  }
}

function getTierLabel(tier: VerificationTier, gt: ReturnType<typeof useGT>): string {
  switch (tier) {
    case "fast_lint":
      return gt`Fast lint tier`;
    case "targeted_test":
      return gt`Targeted test tier`;
    case "full_build":
      return gt`Full build tier`;
  }
}

function getTierDotClass(tier: VerificationTier): string {
  switch (tier) {
    case "fast_lint":
      return "bg-info";
    case "targeted_test":
      return "bg-warning";
    case "full_build":
      return "bg-primary";
  }
}

export function PlanHandoffBar({
  pairConfig,
  providers,
  planMarkdown = null,
  criteria,
  shortcutLabel = null,
  disabled = false,
  canBuildInWorktree = true,
  onApproveAndBuild,
  onBuildInWorktree,
  onRevise,
  className,
}: {
  readonly pairConfig: PlanBuildModelPairConfig;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly planMarkdown?: string | null | undefined;
  readonly criteria?: ReadonlyArray<AcceptanceCriterion> | undefined;
  readonly shortcutLabel?: string | null;
  readonly disabled?: boolean;
  readonly canBuildInWorktree?: boolean;
  readonly onApproveAndBuild: () => void;
  readonly onBuildInWorktree: () => void;
  readonly onRevise: () => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const [checklistOpen, setChecklistOpen] = useState(true);
  const targetBuildModel = pairConfig.enabled ? pairConfig.buildModel : null;
  const targetModelLabel = targetBuildModel
    ? formatTargetModelLabel(targetBuildModel, providers)
    : null;
  const resolvedCriteria =
    criteria !== undefined ? criteria : planMarkdown ? parseAcceptanceCriteria(planMarkdown) : [];
  const summary = summarizeAcceptanceCriteria(resolvedCriteria);

  return (
    <div
      data-slot="plan-handoff-bar"
      className={cn(
        "flex flex-col gap-2 rounded-xl border border-warning/35 bg-card/85 px-3 py-2 text-xs text-foreground shadow-xs/5 backdrop-blur-sm",
        className,
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <CompassIcon className="size-3.5 shrink-0 text-warning" aria-hidden="true" />
          <span className="font-medium text-foreground">
            <T>Plan ready</T>
          </span>
          {targetModelLabel ? (
            <SharedTooltipTrigger
              label={gt`Automatically switches to ${{ model: targetModelLabel }} for Build mode.`}
              render={
                <Badge variant="secondary" size="sm">
                  <span className="max-w-44 truncate">
                    <T>
                      Build: <Var>{targetModelLabel}</Var>
                    </T>
                  </span>
                </Badge>
              }
            />
          ) : null}
          {summary.total > 0 ? (
            <Badge
              variant={summary.allPassed ? "success" : summary.failed > 0 ? "error" : "secondary"}
              size="sm"
            >
              <T>
                <Var>{summary.passed}</Var>/<Var>{summary.total}</Var> criteria
              </T>
            </Badge>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <SharedTooltipTrigger
            label={gt`Keep Plan mode active and refine the plan`}
            render={
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={onRevise}
              />
            }
          >
            <T>Revise</T>
          </SharedTooltipTrigger>

          <SharedTooltipTrigger
            label={gt`Switch to Build mode and implement the plan in a new worktree`}
            render={
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={disabled || !canBuildInWorktree}
                onClick={onBuildInWorktree}
              />
            }
          >
            <GitForkIcon className="size-3.5" aria-hidden="true" />
            <T>Build in Worktree</T>
          </SharedTooltipTrigger>

          <SharedTooltipTrigger
            label={
              <span className="inline-flex items-center gap-1.5">
                <span>{gt`Switch to Build mode and start implementing the plan`}</span>
                {shortcutLabel ? <Kbd variant="outline">{shortcutLabel}</Kbd> : null}
              </span>
            }
            render={
              <Button
                type="button"
                size="xs"
                variant="default"
                disabled={disabled}
                onClick={onApproveAndBuild}
              />
            }
          >
            <HammerIcon className="size-3.5" aria-hidden="true" />
            <T>Approve & Build</T>
            {shortcutLabel ? <Kbd variant="outline">{shortcutLabel}</Kbd> : null}
          </SharedTooltipTrigger>
        </div>
      </div>

      {resolvedCriteria.length > 0 ? (
        <Collapsible open={checklistOpen} onOpenChange={setChecklistOpen}>
          <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-1.5">
            <CollapsibleTrigger className="flex items-center gap-1.5 text-2xs font-medium text-muted-foreground hover:text-foreground">
              <ChevronDownIcon
                className={
                  checklistOpen
                    ? "size-3 rotate-180 transition-transform"
                    : "size-3 transition-transform"
                }
                aria-hidden="true"
              />
              <T>Acceptance checklist</T>
            </CollapsibleTrigger>
            <div className="flex items-center gap-2 text-2xs text-muted-foreground">
              {summary.failed > 0 ? (
                <span className="text-destructive-foreground">
                  <T>
                    <Var>{summary.failed}</Var> failed
                  </T>
                </span>
              ) : null}
              <span>
                <T>
                  <Var>{summary.pending}</Var> pending
                </T>
              </span>
            </div>
          </div>

          <CollapsiblePanel>
            <ul
              data-slot="plan-acceptance-checklist"
              className="mt-1.5 flex flex-col gap-1 border-l border-border/60 pl-2.5"
            >
              {resolvedCriteria.map((criterion) => (
                <li
                  key={criterion.id}
                  data-slot="plan-acceptance-criterion"
                  className="flex min-w-0 items-center justify-between gap-2 text-2xs"
                >
                  <div className="flex min-w-0 items-center gap-1.5">
                    <SharedTooltipTrigger
                      label={getTierLabel(criterion.tier, gt)}
                      render={
                        <span
                          data-slot="acceptance-tier-dot"
                          data-tier={criterion.tier}
                          aria-label={getTierLabel(criterion.tier, gt)}
                          className={cn(
                            "size-2 shrink-0 rounded-full",
                            getTierDotClass(criterion.tier),
                          )}
                        />
                      }
                    />
                    <span className="min-w-0 truncate text-foreground/90">{criterion.text}</span>
                  </div>
                  <Badge variant={getCriterionBadgeVariant(criterion.status)} size="sm">
                    {renderCriterionStatusIcon(criterion.status)}
                    <span>{getCriterionStatusLabel(criterion.status, gt)}</span>
                  </Badge>
                </li>
              ))}
            </ul>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}
