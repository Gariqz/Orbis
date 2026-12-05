import type { ModelSelection, ServerProvider } from "@t3tools/contracts";
import type { PlanBuildModelPairConfig } from "@t3tools/contracts/settings";
import { T, useGT, Var } from "gt-react";
import { CompassIcon, GitForkIcon, HammerIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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

export function PlanHandoffBar({
  pairConfig,
  providers,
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
  readonly shortcutLabel?: string | null;
  readonly disabled?: boolean;
  readonly canBuildInWorktree?: boolean;
  readonly onApproveAndBuild: () => void;
  readonly onBuildInWorktree: () => void;
  readonly onRevise: () => void;
  readonly className?: string;
}) {
  const gt = useGT();
  const targetBuildModel = pairConfig.enabled ? pairConfig.buildModel : null;
  const targetModelLabel = targetBuildModel
    ? formatTargetModelLabel(targetBuildModel, providers)
    : null;

  return (
    <div
      data-slot="plan-handoff-bar"
      className={cn(
        "flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/35 bg-card/85 px-3 py-2 text-xs text-foreground shadow-xs/5 backdrop-blur-sm",
        className,
      )}
    >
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
  );
}
