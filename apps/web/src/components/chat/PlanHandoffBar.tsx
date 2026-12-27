import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type AcceptanceCriterion,
  type AcceptanceCriterionStatus,
  type EnvironmentId,
  type ModelSelection,
  type ServerProvider,
  type ThreadId,
  type VerificationTier,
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
  PlusIcon,
  XCircleIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { cn } from "~/lib/utils";
import { useAtomCommand } from "~/state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { getTriggerDisplayModelName } from "./providerIconUtils";

const taskContractGetCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:task-contract:get",
  tag: WS_METHODS.taskContractGet,
});

const taskContractUpdateCriterionCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:task-contract:update-criterion",
  tag: WS_METHODS.taskContractUpdateCriterion,
});

function nextCriterionStatus(status: AcceptanceCriterionStatus): AcceptanceCriterionStatus {
  switch (status) {
    case "pending":
      return "passed";
    case "passed":
      return "failed";
    case "failed":
      return "pending";
  }
}

function buildCustomCriterionId(existing: ReadonlyArray<AcceptanceCriterion>): string {
  const used = new Set(existing.map((criterion) => criterion.id));
  let index = existing.length + 1;
  while (used.has(`ac-custom-${index}`)) {
    index += 1;
  }
  return `ac-custom-${index}`;
}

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
  environmentId = null,
  threadId = null,
  threadTitle = null,
  planMarkdown = null,
  criteria,
  shortcutLabel = null,
  disabled = false,
  canBuildInWorktree = true,
  onApproveAndBuild,
  onBuildInWorktree,
  onRevise,
  onCriteriaChange,
  className,
}: {
  readonly pairConfig: PlanBuildModelPairConfig;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly threadId?: ThreadId | null | undefined;
  readonly threadTitle?: string | null | undefined;
  readonly planMarkdown?: string | null | undefined;
  readonly criteria?: ReadonlyArray<AcceptanceCriterion> | undefined;
  readonly shortcutLabel?: string | null;
  readonly disabled?: boolean;
  readonly canBuildInWorktree?: boolean;
  readonly onApproveAndBuild: () => void;
  readonly onBuildInWorktree: () => void;
  readonly onRevise: () => void;
  readonly onCriteriaChange?: ((criteria: ReadonlyArray<AcceptanceCriterion>) => void) | undefined;
  readonly className?: string;
}) {
  const gt = useGT();
  const [checklistOpen, setChecklistOpen] = useState(true);
  const [addingCriterion, setAddingCriterion] = useState(false);
  const [newCriterionText, setNewCriterionText] = useState("");
  const runTaskContractGet = useAtomCommand(taskContractGetCommand, { reportFailure: false });
  const runTaskContractUpdateCriterion = useAtomCommand(taskContractUpdateCriterionCommand, {
    reportFailure: false,
  });

  const targetBuildModel = pairConfig.enabled ? pairConfig.buildModel : null;
  const targetModelLabel = targetBuildModel
    ? formatTargetModelLabel(targetBuildModel, providers)
    : null;
  const seedCriteria =
    criteria !== undefined ? criteria : planMarkdown ? parseAcceptanceCriteria(planMarkdown) : [];
  const seedKey = `${environmentId ?? ""}:${threadId ?? ""}:${planMarkdown ?? ""}:${
    criteria ? criteria.map((c) => `${c.id}:${c.status}:${c.text}`).join("|") : ""
  }`;
  const [contractState, setContractState] = useState<{
    readonly key: string;
    readonly criteria: ReadonlyArray<AcceptanceCriterion>;
    readonly localMutationGeneration: number;
  }>(() => ({ key: seedKey, criteria: seedCriteria, localMutationGeneration: 0 }));

  if (contractState.key !== seedKey) {
    setContractState({ key: seedKey, criteria: seedCriteria, localMutationGeneration: 0 });
    if (addingCriterion) {
      setAddingCriterion(false);
      setNewCriterionText("");
    }
  }

  const runGetContract = useEffectEvent(
    (
      targetEnvId: EnvironmentId,
      targetThreadId: ThreadId,
      targetPlanMarkdown: string | null | undefined,
      targetTitle: string | null | undefined,
    ) =>
      runTaskContractGet({
        environmentId: targetEnvId,
        input: {
          threadId: targetThreadId,
          ...(targetPlanMarkdown ? { planMarkdown: targetPlanMarkdown } : {}),
          ...(targetTitle ? { title: targetTitle } : {}),
        },
      }),
  );

  const notifyCriteriaChange = useEffectEvent((next: ReadonlyArray<AcceptanceCriterion>) => {
    onCriteriaChange?.(next);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads persisted task contract criteria for the active thread from the server
  useEffect(() => {
    if (!environmentId || !threadId || criteria !== undefined) {
      return;
    }
    let cancelled = false;
    void runGetContract(environmentId, threadId, planMarkdown, threadTitle).then((result) => {
      if (cancelled || isAtomCommandInterrupted(result) || result._tag !== "Success") {
        return;
      }
      const serverCriteria = result.value.contract?.criteria;
      if (!serverCriteria || serverCriteria.length === 0) {
        return;
      }
      let applied = false;
      setContractState((current) => {
        if (current.key !== seedKey || current.localMutationGeneration !== 0) {
          return current;
        }
        applied = true;
        return {
          key: seedKey,
          criteria: serverCriteria,
          localMutationGeneration: current.localMutationGeneration,
        };
      });
      if (applied) {
        notifyCriteriaChange(serverCriteria);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [criteria, environmentId, planMarkdown, seedKey, threadId, threadTitle]);

  const resolvedCriteria = contractState.criteria;
  const summary = summarizeAcceptanceCriteria(resolvedCriteria);

  const syncCriterionToServer = (
    criterion: AcceptanceCriterion,
    nextStatus: AcceptanceCriterionStatus,
    requestGeneration: number,
  ) => {
    if (!environmentId || !threadId) {
      return;
    }
    void runTaskContractUpdateCriterion({
      environmentId,
      input: {
        threadId,
        criterionId: criterion.id,
        status: nextStatus,
        text: criterion.text,
        tier: criterion.tier,
      },
    }).then((result) => {
      if (isAtomCommandInterrupted(result) || result._tag !== "Success") {
        return;
      }
      const serverCriteria = result.value.contract.criteria;
      let applied = false;
      setContractState((current) => {
        if (current.key !== seedKey || current.localMutationGeneration !== requestGeneration) {
          return current;
        }
        applied = true;
        return {
          key: seedKey,
          criteria: serverCriteria,
          localMutationGeneration: current.localMutationGeneration,
        };
      });
      if (applied) {
        onCriteriaChange?.(serverCriteria);
      }
    });
  };

  const handleToggleCriterion = (criterion: AcceptanceCriterion) => {
    const nextStatus = nextCriterionStatus(criterion.status);
    const nextGeneration = contractState.localMutationGeneration + 1;
    const nextCriteria = resolvedCriteria.map((entry) =>
      entry.id === criterion.id ? { ...entry, status: nextStatus } : entry,
    );
    setContractState({
      key: seedKey,
      criteria: nextCriteria,
      localMutationGeneration: nextGeneration,
    });
    onCriteriaChange?.(nextCriteria);
    syncCriterionToServer(criterion, nextStatus, nextGeneration);
  };

  const handleAddCriterion = () => {
    const trimmed = newCriterionText.trim();
    if (trimmed.length === 0) {
      return;
    }
    const created: AcceptanceCriterion = {
      id: buildCustomCriterionId(resolvedCriteria),
      text: trimmed,
      status: "pending",
      tier: "targeted_test",
    };
    const nextGeneration = contractState.localMutationGeneration + 1;
    const nextCriteria = [...resolvedCriteria, created];
    setContractState({
      key: seedKey,
      criteria: nextCriteria,
      localMutationGeneration: nextGeneration,
    });
    onCriteriaChange?.(nextCriteria);
    setNewCriterionText("");
    setAddingCriterion(false);
    setChecklistOpen(true);
    syncCriterionToServer(created, "pending", nextGeneration);
  };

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
          {resolvedCriteria.length === 0 && !addingCriterion ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled}
              onClick={() => {
                setAddingCriterion(true);
                setChecklistOpen(true);
              }}
            >
              <PlusIcon className="size-3" aria-hidden="true" />
              <T>Add criterion</T>
            </Button>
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

      {resolvedCriteria.length > 0 || addingCriterion ? (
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
              {!addingCriterion ? (
                <Button
                  type="button"
                  size="micro"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => {
                    setAddingCriterion(true);
                    setChecklistOpen(true);
                  }}
                >
                  <PlusIcon className="size-3" aria-hidden="true" />
                  <T>Add criterion</T>
                </Button>
              ) : null}
            </div>
          </div>

          <CollapsiblePanel>
            <ul
              data-slot="plan-acceptance-checklist"
              className="mt-1.5 flex flex-col gap-1 border-l border-border/60 pl-2.5"
            >
              {resolvedCriteria.map((criterion) => {
                const statusLabel = getCriterionStatusLabel(criterion.status, gt);
                return (
                  <li
                    key={criterion.id}
                    data-slot="plan-acceptance-criterion"
                    className="flex min-w-0 items-center justify-between gap-2 text-2xs"
                  >
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleToggleCriterion(criterion)}
                      aria-label={gt`Toggle criterion "${{ text: criterion.text }}" (${{ status: statusLabel }})`}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-xs text-left outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-64"
                    >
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
                      <span
                        className={cn(
                          "min-w-0 truncate",
                          criterion.status === "passed"
                            ? "text-muted-foreground line-through"
                            : "text-foreground/90",
                        )}
                      >
                        {criterion.text}
                      </span>
                    </button>
                    <button
                      type="button"
                      disabled={disabled}
                      onClick={() => handleToggleCriterion(criterion)}
                      aria-label={gt`Cycle status for "${{ text: criterion.text }}"`}
                      className="shrink-0 cursor-pointer rounded-full outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-64"
                    >
                      <Badge variant={getCriterionBadgeVariant(criterion.status)} size="sm">
                        {renderCriterionStatusIcon(criterion.status)}
                        <span>{statusLabel}</span>
                      </Badge>
                    </button>
                  </li>
                );
              })}
            </ul>
            {addingCriterion ? (
              <form
                className="mt-2 flex items-center gap-1.5 pl-2.5"
                onSubmit={(event) => {
                  event.preventDefault();
                  handleAddCriterion();
                }}
              >
                <Input
                  size="compact"
                  autoFocus
                  aria-label={gt`New acceptance criterion`}
                  placeholder={gt`Describe acceptance criterion…`}
                  value={newCriterionText}
                  onChange={(event) => setNewCriterionText(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      setAddingCriterion(false);
                      setNewCriterionText("");
                    }
                  }}
                />
                <Button
                  type="submit"
                  size="xs"
                  variant="default"
                  disabled={disabled || newCriterionText.trim().length === 0}
                >
                  <T>Add</T>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => {
                    setAddingCriterion(false);
                    setNewCriterionText("");
                  }}
                >
                  <T>Cancel</T>
                </Button>
              </form>
            ) : null}
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}
