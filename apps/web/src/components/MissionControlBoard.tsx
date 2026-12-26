import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deriveMissionControlBoard,
  deriveMissionControlCard,
  type MissionControlCard,
  type MissionControlColumn,
  type MissionControlGrouping,
  type MissionControlLane,
  type MissionControlStatusReason,
  type MissionControlVerificationStatus,
} from "@t3tools/client-runtime/state/mission-control";
import {
  formatWorkingDurationLabel,
  type EnvironmentProject,
} from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  resolveEnvironmentMachineKind,
  type EnvironmentId,
  type RuntimeRequestId,
} from "@t3tools/contracts";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { useNavigate } from "@tanstack/react-router";
import { part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import {
  CheckIcon,
  Columns3Icon,
  ExternalLinkIcon,
  FileDiffIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitCommitIcon,
  KanbanIcon,
  SearchIcon,
} from "lucide-react";
import { useState } from "react";

import { useOpenLink } from "../browser/useOpenLink";
import { isElectron } from "../env";
import { useNowMinute } from "../hooks/useNowMinute";
import { cn, randomUUID } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useRightPanelStore } from "../rightPanelStore";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadProjection,
  useVisibleThreadShells,
} from "../state/entities";
import { useEnvironmentMachines, useEnvironments } from "../state/environments";
import { useLinkedThreadPullRequestSummary } from "../state/pullRequests";
import { useEnvironmentQuery } from "../state/query";
import { useEnvironmentScope } from "../state/session";
import { useGitStackedAction } from "../state/sourceControlActions";
import { threadEnvironment } from "../state/threads";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { vcsEnvironment } from "../state/vcs";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { SidebarInset } from "./ui/sidebar";
import { Spinner } from "./ui/spinner";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "./WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

const LANE_DOT_CLASS: Readonly<Record<MissionControlLane, string>> = {
  input_needed: "bg-warning",
  running: "bg-info",
  verifying: "bg-primary",
  needs_review: "bg-warning/75",
  ready_to_merge: "bg-success",
};

function laneTitle(lane: MissionControlLane, gt: ReturnType<typeof useGT>): string {
  switch (lane) {
    case "input_needed":
      return gt`Input needed`;
    case "running":
      return gt`Running`;
    case "verifying":
      return gt`Verifying`;
    case "needs_review":
      return gt`Needs review`;
    case "ready_to_merge":
      return gt`Ready to merge`;
  }
}

function laneDescription(lane: MissionControlLane, gt: ReturnType<typeof useGT>): string {
  switch (lane) {
    case "input_needed":
      return gt`Approvals, questions, and blocked runs`;
    case "running":
      return gt`Active agent turns in progress`;
    case "verifying":
      return gt`Checks running or retryable failures`;
    case "needs_review":
      return gt`Completed diffs awaiting review`;
    case "ready_to_merge":
      return gt`Passed checks and settled work`;
  }
}

function statusReasonLabel(
  reason: MissionControlStatusReason,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "approval_needed":
      return gt`Approval needed`;
    case "user_input_needed":
      return gt`Awaiting input`;
    case "subagent_approval":
      return gt`Child approval`;
    case "subagent_input":
      return gt`Child input`;
    case "guest_request":
      return gt`Guest request`;
    case "plan_ready":
      return gt`Plan ready`;
    case "blocked_wait":
      return gt`Blocked`;
    case "limit_reached":
      return gt`Limit reached`;
    case "run_failed":
      return gt`Run failed`;
    case "offline":
      return gt`Offline`;
    case "verifying_running":
      return gt`Checks running`;
    case "verifying_retryable_failed":
      return gt`Check failed (retry)`;
    case "verifying_failed":
      return gt`Check failed`;
    case "agent_running":
      return gt`Working`;
    case "changes_requested":
      return gt`Changes requested`;
    case "review_required":
      return gt`Review requested`;
    case "conflicting":
      return gt`Merge conflict`;
    case "needs_review":
      return gt`Unreviewed diff`;
    case "checks_passed":
      return gt`Checks passed`;
    case "ready_to_merge":
      return gt`Ready`;
  }
}

function verificationBadgeProps(
  status: MissionControlVerificationStatus,
  checksCount: number | null,
  gt: ReturnType<typeof useGT>,
): {
  readonly variant: "secondary" | "warning" | "error" | "success" | "info";
  readonly text: string;
} | null {
  switch (status) {
    case "running":
      return {
        variant: "info",
        text:
          checksCount !== null && checksCount > 0
            ? gt`Checks (${{ count: checksCount }})`
            : gt`Verifying`,
      };
    case "retryable_failed":
      return { variant: "warning", text: gt`Retry check` };
    case "failed":
      return { variant: "error", text: gt`Checks failed` };
    case "passed":
      return {
        variant: "success",
        text:
          checksCount !== null && checksCount > 0
            ? gt`Passed (${{ count: checksCount }})`
            : gt`Checks passed`,
      };
    case "none":
      return null;
  }
}

function statusBadgeVariant(
  lane: MissionControlLane,
): "warning" | "info" | "secondary" | "success" | "outline" {
  switch (lane) {
    case "input_needed":
      return "warning";
    case "running":
      return "info";
    case "verifying":
      return "secondary";
    case "needs_review":
      return "outline";
    case "ready_to_merge":
      return "success";
  }
}

function formatUsageLabel(
  usage: MissionControlCard["usage"],
  locale: string | undefined,
): string | null {
  if (!usage) return null;
  const parts: string[] = [];
  if (usage.tokensUsed !== null) {
    parts.push(
      usage.tokenBudget !== null
        ? `${formatTokens(usage.tokensUsed)} / ${formatTokens(usage.tokenBudget)}`
        : formatTokens(usage.tokensUsed),
    );
  }
  if (usage.costAmount !== null) {
    parts.push(formatUsd(usage.costAmount, locale));
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function MissionControlBoard() {
  const gt = useGT();
  const [grouping, setGrouping] = useState<MissionControlGrouping>("lane");
  const [searchQuery, setSearchQuery] = useState("");
  const [mountNowMs] = useState(() => Date.now());
  const nowMinute = useNowMinute();
  const parsedNowMs = Date.parse(`${nowMinute}:00Z`);
  const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : mountNowMs;

  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const delegatedUnderParent = useDelegatedUnderParent();
  const { environments } = useEnvironments();
  const machines = useEnvironmentMachines();

  const environmentInfos = environments.map((env) => {
    const machineKind =
      machines.get(env.environmentId) ?? resolveEnvironmentMachineKind(env.serverConfig ?? null);
    return {
      environmentId: env.environmentId,
      label: env.label,
      machineKind,
      connectionPhase: env.connection.phase ?? undefined,
    };
  });

  const projectByKey = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectByKey.set(`${project.environmentId}:${project.id}`, project);
  }

  const environmentById = new Map(environmentInfos.map((env) => [env.environmentId, env]));

  const board = deriveMissionControlBoard({
    threads,
    projects,
    environments: environmentInfos,
    delegatedUnderParent,
    grouping,
    searchQuery,
    nowMs: Number.isFinite(nowMs) ? nowMs : undefined,
  });

  const mainArea = workspaceAreaProps("main", 0, gt`Mission Control Board`);

  return (
    <SidebarInset className="h-dvh min-w-0 overflow-hidden" {...mainArea}>
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/60"
      >
        <div className="flex min-w-0 items-center gap-2.5 [-webkit-app-region:no-drag]">
          <WorkspaceBreadcrumb ariaLabel={gt`Navigation`}>
            <WorkspaceBreadcrumbItem current>
              <WorkspaceBreadcrumbText>
                <span className="inline-flex items-center gap-2">
                  <KanbanIcon className="size-4 text-muted-foreground" aria-hidden />
                  <span>
                    <T>Mission Control</T>
                  </span>
                </span>
              </WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="hidden items-center gap-1.5 sm:flex">
            <Badge variant="secondary" size="sm">
              {gt`${plural(
                { count: board.counts.total },
                {
                  one: part`${{ count: board.counts.total }} thread`,
                  other: part`${{ count: board.counts.total }} threads`,
                },
              )}`}
            </Badge>
            {board.counts.byLane.input_needed > 0 ? (
              <Badge variant="warning" size="sm">
                {gt`${{ count: board.counts.byLane.input_needed }} awaiting input`}
              </Badge>
            ) : null}
            {board.counts.activeCount > 0 ? (
              <Badge variant="info" size="sm">
                {gt`${{ count: board.counts.activeCount }} active`}
              </Badge>
            ) : null}
            {board.counts.machineCount > 1 ? (
              <Badge variant="outline" size="sm">
                {gt`${plural(
                  { count: board.counts.machineCount },
                  {
                    one: part`${{ count: board.counts.machineCount }} machine`,
                    other: part`${{ count: board.counts.machineCount }} machines`,
                  },
                )}`}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <div className="relative w-44 sm:w-56">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <div className="[&_input]:ps-7">
              <Input
                type="search"
                size="compact"
                aria-label={gt`Filter threads`}
                placeholder={gt`Filter threads, projects, machines...`}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
          </div>
          <ToggleGroup
            aria-label={gt`Group board by`}
            variant="segmented"
            value={[grouping]}
            onValueChange={(next) => {
              const selected = next[0];
              if (selected === "lane" || selected === "project" || selected === "machine") {
                setGrouping(selected);
              }
            }}
          >
            <ToggleGroupItem value="lane" size="compact">
              <T>Lane</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="project" size="compact">
              <T>Project</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="machine" size="compact">
              <T>Machine</T>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </WorkspacePageHeader>

      {board.columns.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Columns3Icon />
              </EmptyMedia>
              <EmptyTitle>
                {searchQuery.trim() ? <T>No matching threads</T> : <T>No active threads</T>}
              </EmptyTitle>
              <EmptyDescription>
                {searchQuery.trim() ? (
                  <T>Try clearing your filter or switching grouping mode.</T>
                ) : (
                  <T>
                    Start a thread from the sidebar or command palette to monitor runs across your
                    fleet.
                  </T>
                )}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div
            className={cn(
              "flex min-h-full items-start gap-3.5 px-5 pt-4 pb-6",
              grouping === "lane" ? "min-w-max" : "flex-wrap sm:flex-nowrap",
            )}
          >
            {board.columns.map((column) => (
              <MissionControlColumnView
                key={column.id}
                column={column}
                grouping={grouping}
                nowMs={nowMs}
                projectByKey={projectByKey}
                environmentById={environmentById}
              />
            ))}
          </div>
        </ScrollArea>
      )}
    </SidebarInset>
  );
}

function MissionControlColumnView({
  column,
  grouping,
  nowMs,
  projectByKey,
  environmentById,
}: {
  readonly column: MissionControlColumn;
  readonly grouping: MissionControlGrouping;
  readonly nowMs: number;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly environmentById: ReadonlyMap<
    EnvironmentId,
    {
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly machineKind: ReturnType<typeof resolveEnvironmentMachineKind>;
      readonly connectionPhase: EnvironmentId extends never
        ? never
        : MissionControlCard["connectionPhase"];
    }
  >;
}) {
  const gt = useGT();
  const title = column.kind === "lane" && column.lane ? laneTitle(column.lane, gt) : column.title;
  const subtitle =
    column.kind === "lane" && column.lane ? laneDescription(column.lane, gt) : column.subtitle;

  return (
    <section
      aria-label={title}
      className="flex w-[18.75rem] shrink-0 flex-col rounded-xl border border-border/70 bg-muted/25 p-2.5"
    >
      <header className="mb-2.5 flex items-start justify-between gap-2 px-1 pt-0.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {column.kind === "lane" && column.lane ? (
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-full", LANE_DOT_CLASS[column.lane])}
              />
            ) : column.kind === "machine" && column.machineKind ? (
              <EnvironmentMachineIcon
                kind={column.machineKind}
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            ) : (
              <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <h2 className="truncate text-xs font-semibold tracking-tight text-foreground">
              {title}
            </h2>
          </div>
          {subtitle ? (
            <p className="mt-0.5 truncate text-2xs text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
        <Badge variant="secondary" size="sm">
          {column.cards.length}
        </Badge>
      </header>

      {column.cards.length === 0 ? (
        <div className="flex min-h-24 items-center justify-center rounded-lg border border-dashed border-border/60 px-3 py-6 text-center text-xs text-muted-foreground/75">
          {grouping === "lane" ? <T>No threads in this lane</T> : <T>No threads</T>}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {column.cards.map((card) => (
            <MissionControlCardItem
              key={card.key}
              baseCard={card}
              nowMs={nowMs}
              project={projectByKey.get(`${card.environmentId}:${card.projectId}`)}
              environment={environmentById.get(card.environmentId)}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function MissionControlCardItem({
  baseCard,
  nowMs,
  project,
  environment,
}: {
  readonly baseCard: MissionControlCard;
  readonly nowMs: number;
  readonly project: EnvironmentProject | undefined;
  readonly environment:
    | {
        readonly environmentId: EnvironmentId;
        readonly label: string;
        readonly machineKind: ReturnType<typeof resolveEnvironmentMachineKind>;
        readonly connectionPhase: MissionControlCard["connectionPhase"];
      }
    | undefined;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const navigate = useNavigate();
  const [respondingRequestId, setRespondingRequestId] = useState<RuntimeRequestId | null>(null);
  const [pendingPrAction, setPendingPrAction] = useState<"commit_push_pr" | "create_pr" | null>(
    null,
  );

  const canOperate = useEnvironmentScope(baseCard.environmentId, AuthOrchestrationOperateScope);
  const canReadOrchestration = useEnvironmentScope(
    baseCard.environmentId,
    AuthOrchestrationReadScope,
  );
  const canWriteSourceControl = useAtomValue(
    vcsEnvironment.pull.permissionAtom(baseCard.environmentId),
  );
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const openLink = useOpenLink(baseCard.threadRef);

  const currentPrLink = resolveThreadCurrentPullRequestLink(baseCard.thread.pullRequests);
  const pullRequestSummary = useLinkedThreadPullRequestSummary(
    baseCard.environmentId,
    baseCard.projectId,
    currentPrLink,
  );

  const gitCwd = baseCard.worktreePath ?? project?.workspaceRoot ?? null;
  const gitStackedAction = useGitStackedAction({
    environmentId: baseCard.environmentId,
    cwd: gitCwd,
  });
  const gitStatusQuery = useEnvironmentQuery(
    gitCwd !== null && (baseCard.branch !== null || baseCard.worktreePath !== null)
      ? vcsEnvironment.status({
          environmentId: baseCard.environmentId,
          input: { cwd: gitCwd, includeRemote: false },
        })
      : null,
  );

  const shouldSubscribeProjection =
    baseCard.thread.hasPendingApprovals || isThreadWorking(baseCard.thread);
  const quietThread = useQuietThreadProjection(
    shouldSubscribeProjection ? baseCard.threadRef : null,
  );

  const card = deriveMissionControlCard({
    thread: baseCard.thread,
    project,
    environment: environment
      ? {
          ...environment,
          connectionPhase: environment.connectionPhase ?? undefined,
        }
      : {
          environmentId: baseCard.environmentId,
          label: baseCard.machineLabel,
          machineKind: baseCard.machineKind,
          connectionPhase: baseCard.connectionPhase ?? undefined,
        },
    projection: quietThread?.projection ?? null,
    gitStatus: gitStatusQuery.data ?? null,
    pullRequest: pullRequestSummary ?? null,
    nowMs,
  });

  const liveApproval = quietThread?.projection
    ? derivePendingThreadRequests(quietThread.projection).approvals[0]
    : undefined;
  const approvalRequestId = liveApproval?.requestId ?? card.pendingApproval?.requestId ?? null;
  const canApproveLive = liveApproval ? liveApproval.responseCapability === "live" : true;
  const isApproving = approvalRequestId !== null && respondingRequestId === approvalRequestId;

  const openThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(card.threadRef),
    });
  };

  const openReview = () => {
    useRightPanelStore.getState().open(card.threadRef, "diff");
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(card.threadRef),
    });
  };

  const gitStatus = gitStatusQuery.data ?? null;
  const canRunPrStackedAction =
    canWriteSourceControl && canReadOrchestration && gitStackedAction.isAllowed;
  const isPrActionPending = pendingPrAction !== null || gitStackedAction.isPending;

  const handleRunPrAction = async (action: "commit_push_pr" | "create_pr") => {
    if (!canRunPrStackedAction || isPrActionPending || !gitStatus) return;
    setPendingPrAction(action);
    const result = await gitStackedAction.run({
      actionId: randomUUID(),
      action,
      ...(action === "commit_push_pr" && gitStatus.isDefaultRef ? { featureBranch: true } : {}),
      ...(gitStatus.refName ? { expectedBranch: gitStatus.refName } : {}),
      threadId: card.threadRef.threadId,
      projectId: card.projectId,
    });
    setPendingPrAction(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title:
              action === "commit_push_pr"
                ? gt`Could not commit and open PR`
                : gt`Could not open PR`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`Failed to complete source control action.`,
            data: { threadRef: card.threadRef },
          }),
        );
      }
      return;
    }
    if (result.value.branch.status === "created" && result.value.branch.name && canOperate) {
      void updateThreadMetadata({
        environmentId: card.environmentId,
        input: {
          threadId: card.threadRef.threadId,
          branch: result.value.branch.name,
          ...(gitStatus.refName !== null ? { expectedBranch: gitStatus.refName } : {}),
        },
      });
    }
    void gitStatusQuery.refresh();
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title:
          result.value.pr.status === "created" ? gt`Pull request opened` : result.value.toast.title,
        description: result.value.pr.url ?? result.value.toast.description ?? undefined,
        data: { threadRef: card.threadRef },
      }),
    );
  };

  const handleOpenExistingPr = async (url: string) => {
    try {
      await openLink(url);
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not open pull request`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`Failed to open pull request link.`,
          data: { threadRef: card.threadRef },
        }),
      );
    }
  };

  const handleApprove = async () => {
    if (approvalRequestId === null || !canOperate || !canApproveLive || isApproving) return;
    setRespondingRequestId(approvalRequestId);
    const result = await respondToApproval({
      environmentId: card.environmentId,
      input: {
        threadId: card.threadRef.threadId,
        requestId: approvalRequestId,
        decision: "accept",
      },
    });
    setRespondingRequestId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not approve request`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Failed to submit approval decision.`,
      });
    }
  };

  const verificationBadge = verificationBadgeProps(
    card.verification.status,
    card.verification.checksCount,
    gt,
  );
  const usageLabel = formatUsageLabel(card.usage, locale);
  const timeLabel =
    card.elapsedMs !== null
      ? formatWorkingDurationLabel(card.elapsedMs, messages)
      : formatRelativeTimeLabel(card.updatedAt, nowMs, messages);
  const isActionableReviewOrMergeLane =
    card.lane === "ready_to_merge" || card.lane === "needs_review";
  const existingPrUrl = gitStatus?.pr?.url ?? card.pullRequestUrl;
  const hasOpenPr =
    gitStatus?.pr?.state === "open" ||
    (card.pullRequestUrl !== null &&
      card.pullRequestState !== "closed" &&
      card.pullRequestState !== "merged");
  const canCommitAndOpenPr =
    isActionableReviewOrMergeLane &&
    gitStatus !== null &&
    gitStatus.isRepo &&
    gitStatus.hasWorkingTreeChanges &&
    !hasOpenPr &&
    gitStatus.refName !== null &&
    gitStatus.hasPrimaryRemote &&
    gitStatus.behindCount === 0;
  const canCreatePr =
    isActionableReviewOrMergeLane &&
    gitStatus !== null &&
    gitStatus.isRepo &&
    !gitStatus.hasWorkingTreeChanges &&
    !hasOpenPr &&
    gitStatus.refName !== null &&
    !gitStatus.isDefaultRef &&
    gitStatus.hasPrimaryRemote &&
    gitStatus.behindCount === 0 &&
    (gitStatus.aheadOfDefaultCount ?? gitStatus.aheadCount) > 0;
  const showOpenPrButton =
    isActionableReviewOrMergeLane && !canCommitAndOpenPr && (canCreatePr || existingPrUrl !== null);
  const showReviewDiff =
    card.lane === "needs_review" ||
    (card.lane === "ready_to_merge" && (card.hasDiff || existingPrUrl !== null));
  const showOpenReviewFallback =
    !isActionableReviewOrMergeLane && (card.hasDiff || card.pullRequestUrl !== null);
  const hasPrimaryLaneAction =
    approvalRequestId !== null ||
    canCommitAndOpenPr ||
    showOpenPrButton ||
    showReviewDiff ||
    showOpenReviewFallback;

  return (
    <article
      className={cn(
        "flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-xs/5 transition-colors hover:border-border",
        card.lane === "input_needed" ? "border-warning/45" : "border-border/80",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={openThread}
          className="min-w-0 flex-1 cursor-pointer rounded-xs text-left text-sm leading-snug font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="line-clamp-2">{card.title || gt`Untitled thread`}</span>
        </button>
        {timeLabel ? (
          <span className="shrink-0 pt-0.5 text-2xs text-muted-foreground tabular-nums">
            {timeLabel}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1">
          <FolderGit2Icon className="size-3 shrink-0 opacity-75" aria-hidden />
          <span className="max-w-28 truncate">{card.projectName ?? gt`Project`}</span>
        </span>
        <span className="inline-flex min-w-0 items-center gap-1">
          <EnvironmentMachineIcon
            kind={card.machineKind}
            className="size-3 shrink-0 opacity-75"
            aria-hidden
          />
          <span className="max-w-24 truncate">{card.machineLabel}</span>
        </span>
        {card.branch ? (
          <span className="inline-flex min-w-0 items-center gap-1 font-mono text-3xs">
            <GitBranchIcon className="size-3 shrink-0 opacity-75" aria-hidden />
            <span className="max-w-28 truncate">{card.branch}</span>
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={statusBadgeVariant(card.lane)} size="sm">
          {statusReasonLabel(card.statusReason, gt)}
        </Badge>
        {card.diff ? (
          <Badge variant="outline" size="sm">
            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
              <span className="text-diff-addition-foreground">+{card.diff.additions}</span>
              <span className="text-diff-deletion-foreground">-{card.diff.deletions}</span>
            </span>
          </Badge>
        ) : null}
        {verificationBadge ? (
          <Badge variant={verificationBadge.variant} size="sm">
            {verificationBadge.text}
          </Badge>
        ) : null}
        {usageLabel ? (
          <Badge variant="secondary" size="sm">
            <span className="tabular-nums">{usageLabel}</span>
          </Badge>
        ) : null}
        {card.pullRequestNumber !== null ? (
          <Badge variant="outline" size="sm">
            <PullRequestGlyph.pullRequest aria-hidden />
            <span className="tabular-nums">#{card.pullRequestNumber}</span>
          </Badge>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {approvalRequestId !== null ? (
          <Button
            size="xs"
            variant="default"
            disabled={!canOperate || !canApproveLive || isApproving}
            onClick={() => void handleApprove()}
          >
            <CheckIcon aria-hidden />
            <span>{isApproving ? gt`Approving…` : gt`Approve`}</span>
          </Button>
        ) : null}
        {canCommitAndOpenPr ? (
          <Button
            size="xs"
            variant="default"
            disabled={!canRunPrStackedAction || isPrActionPending}
            onClick={() => void handleRunPrAction("commit_push_pr")}
          >
            {pendingPrAction === "commit_push_pr" ? (
              <Spinner size="sm" aria-hidden />
            ) : (
              <GitCommitIcon aria-hidden />
            )}
            <span>
              {pendingPrAction === "commit_push_pr" ? (
                <T>Committing &amp; opening PR…</T>
              ) : (
                <T>Commit &amp; Open PR</T>
              )}
            </span>
          </Button>
        ) : null}
        {showOpenPrButton ? (
          <Button
            size="xs"
            variant={card.lane === "ready_to_merge" || canCreatePr ? "default" : "outline"}
            disabled={canCreatePr && (!canRunPrStackedAction || isPrActionPending)}
            onClick={() => {
              if (existingPrUrl !== null) {
                void handleOpenExistingPr(existingPrUrl);
              } else {
                void handleRunPrAction("create_pr");
              }
            }}
          >
            {pendingPrAction === "create_pr" ? (
              <Spinner size="sm" aria-hidden />
            ) : existingPrUrl !== null ? (
              <ExternalLinkIcon aria-hidden />
            ) : (
              <PullRequestGlyph.pullRequest aria-hidden />
            )}
            <span>{pendingPrAction === "create_pr" ? <T>Opening PR…</T> : <T>Open PR</T>}</span>
          </Button>
        ) : null}
        {showReviewDiff ? (
          <Button
            size="xs"
            variant={
              card.lane === "needs_review" && !canCommitAndOpenPr && !canCreatePr
                ? "default"
                : "outline"
            }
            onClick={openReview}
          >
            <FileDiffIcon aria-hidden />
            <span>
              <T>Review Diff</T>
            </span>
          </Button>
        ) : null}
        {showOpenReviewFallback ? (
          <Button size="xs" variant="outline" onClick={openReview}>
            <FileDiffIcon aria-hidden />
            <span>
              <T>Open Review</T>
            </span>
          </Button>
        ) : null}
        <Button size="xs" variant={hasPrimaryLaneAction ? "ghost" : "outline"} onClick={openThread}>
          <span>
            <T>Open Thread</T>
          </span>
        </Button>
      </div>
    </article>
  );
}
