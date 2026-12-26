import { backgroundWorkHoldsCompletion } from "@t3tools/shared/orchestrationV2PendingBackgroundWork";
import type {
  EnvironmentId,
  EnvironmentMachineKind,
  ProjectId,
  PullRequestChecksState,
  PullRequestMergeability,
  PullRequestReviewDecision,
  PullRequestState,
  PullRequestSummary,
  RuntimeRequestId,
  ScopedThreadRef,
  VcsStatusResult,
} from "@t3tools/contracts";

import type { EnvironmentConnectionPhase } from "../connection/presentation.ts";
import { resolveThreadCurrentPullRequestLink } from "../threadPullRequests.ts";
import { threadKey } from "./entities.ts";
import {
  type EnvironmentProject,
  type EnvironmentThreadShell,
  type ThreadStructure,
  resolveThreadConnectionStatus,
  resolveThreadWorkingStartedAt,
} from "./models.ts";
import { isThreadWorking } from "./threadInbox.ts";
import { derivePendingThreadRequests } from "./threadRequests.ts";
import { isShownUnderParent, movedThreadCopyKeys } from "./threadShell.ts";
import { toSortableTimestamp } from "./threadSort.ts";

export const MISSION_CONTROL_LANES = [
  "input_needed",
  "running",
  "verifying",
  "needs_review",
  "ready_to_merge",
] as const;

export type MissionControlLane = (typeof MISSION_CONTROL_LANES)[number];
export type MissionControlGrouping = "lane" | "project" | "machine";

export type MissionControlVerificationStatus =
  | "running"
  | "passed"
  | "retryable_failed"
  | "failed"
  | "none";

export type MissionControlStatusReason =
  | "approval_needed"
  | "user_input_needed"
  | "subagent_approval"
  | "subagent_input"
  | "guest_request"
  | "plan_ready"
  | "blocked_wait"
  | "limit_reached"
  | "run_failed"
  | "offline"
  | "verifying_running"
  | "verifying_retryable_failed"
  | "verifying_failed"
  | "agent_running"
  | "changes_requested"
  | "review_required"
  | "conflicting"
  | "needs_review"
  | "checks_passed"
  | "ready_to_merge";

export interface MissionControlDiffSummary {
  readonly additions: number;
  readonly deletions: number;
  readonly changedFiles: number | null;
  readonly baseRef: string | null;
}

export interface MissionControlVerificationSummary {
  readonly status: MissionControlVerificationStatus;
  readonly checksCount: number | null;
  readonly label: string | null;
}

export interface MissionControlUsageSummary {
  readonly tokensUsed: number | null;
  readonly tokenBudget: number | null;
  readonly costAmount: number | null;
  readonly costCurrency: string | null;
}

export interface MissionControlPendingApprovalSummary {
  readonly requestId: RuntimeRequestId;
  readonly kind: string;
}

export interface MissionControlEnvironmentInfo {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly machineKind?: EnvironmentMachineKind | undefined;
  readonly connectionPhase?: EnvironmentConnectionPhase | undefined;
}

export type MissionControlProjectionSlice = Pick<
  ThreadStructure,
  "checkpoints" | "providerThreads" | "providerTurns" | "runtimeRequests" | "turnItems"
>;

export type MissionControlGitStatusSlice = Pick<VcsStatusResult, "branchChanges" | "workingTree">;

export interface MissionControlThreadInput {
  readonly thread: EnvironmentThreadShell;
  readonly project?: Pick<EnvironmentProject, "id" | "title" | "workspaceRoot"> | null | undefined;
  readonly environment?: MissionControlEnvironmentInfo | null | undefined;
  readonly projection?: MissionControlProjectionSlice | null | undefined;
  readonly gitStatus?: MissionControlGitStatusSlice | null | undefined;
  readonly pullRequest?: PullRequestSummary | null | undefined;
  readonly verificationStatus?: MissionControlVerificationStatus | null | undefined;
  readonly reviewRequested?: boolean | undefined;
  readonly nowMs?: number | undefined;
}

export interface MissionControlCard {
  readonly key: string;
  readonly threadRef: ScopedThreadRef;
  readonly thread: EnvironmentThreadShell;
  readonly title: string;
  readonly lane: MissionControlLane;
  readonly statusReason: MissionControlStatusReason;
  readonly projectId: ProjectId;
  readonly projectName: string | null;
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly machineKind: EnvironmentMachineKind;
  readonly connectionPhase: EnvironmentConnectionPhase | null;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly diff: MissionControlDiffSummary | null;
  readonly hasDiff: boolean;
  readonly verification: MissionControlVerificationSummary;
  readonly usage: MissionControlUsageSummary | null;
  readonly pendingApproval: MissionControlPendingApprovalSummary | null;
  readonly pullRequestUrl: string | null;
  readonly pullRequestNumber: number | null;
  readonly pullRequestState: PullRequestState | null;
  readonly startedAt: string | null;
  readonly updatedAt: string;
  readonly elapsedMs: number | null;
}

export interface MissionControlColumn {
  readonly id: string;
  readonly kind: MissionControlGrouping;
  readonly lane?: MissionControlLane;
  readonly title: string;
  readonly subtitle: string | null;
  readonly machineKind?: EnvironmentMachineKind;
  readonly cards: ReadonlyArray<MissionControlCard>;
}

export interface MissionControlFleetCounts {
  readonly total: number;
  readonly byLane: Readonly<Record<MissionControlLane, number>>;
  readonly machineCount: number;
  readonly activeCount: number;
}

export interface MissionControlBoardInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly projects?: ReadonlyArray<EnvironmentProject> | undefined;
  readonly environments?: ReadonlyArray<MissionControlEnvironmentInfo> | undefined;
  readonly delegatedUnderParent?: ReadonlySet<string> | undefined;
  readonly projectionsByThreadKey?: ReadonlyMap<string, MissionControlProjectionSlice> | undefined;
  readonly gitStatusByThreadKey?: ReadonlyMap<string, MissionControlGitStatusSlice> | undefined;
  readonly pullRequestsByThreadKey?: ReadonlyMap<string, PullRequestSummary> | undefined;
  readonly verificationByThreadKey?:
    | ReadonlyMap<string, MissionControlVerificationStatus>
    | undefined;
  readonly grouping?: MissionControlGrouping | undefined;
  readonly searchQuery?: string | undefined;
  readonly nowMs?: number | undefined;
}

export interface MissionControlBoardModel {
  readonly cards: ReadonlyArray<MissionControlCard>;
  readonly columns: ReadonlyArray<MissionControlColumn>;
  readonly counts: MissionControlFleetCounts;
}

const LANE_PRIORITY: Readonly<Record<MissionControlLane, number>> = {
  input_needed: 0,
  verifying: 1,
  running: 2,
  needs_review: 3,
  ready_to_merge: 4,
};

function isFiniteNonNegative(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function projectDisplayNameFromPath(workspaceRoot: string | null | undefined): string | null {
  if (!workspaceRoot) return null;
  const normalized = workspaceRoot.replaceAll("\\", "/").replace(/\/+$/u, "");
  const slashIndex = normalized.lastIndexOf("/");
  const name = slashIndex === -1 ? normalized : normalized.slice(slashIndex + 1);
  return name.length > 0 ? name : null;
}

function resolvePullRequestSignal(
  thread: EnvironmentThreadShell,
  pullRequest: PullRequestSummary | null | undefined,
): {
  readonly url: string | null;
  readonly number: number | null;
  readonly state: PullRequestState | null;
  readonly additions: number | undefined;
  readonly deletions: number | undefined;
  readonly changedFiles: number | undefined;
  readonly baseBranch: string | null;
  readonly checksState: PullRequestChecksState | null;
  readonly reviewDecision: PullRequestReviewDecision | null;
  readonly mergeability: PullRequestMergeability | undefined;
  readonly rebaseRequired: boolean | undefined;
} {
  const link = resolveThreadCurrentPullRequestLink(thread.pullRequests);
  const snapshot = link?.snapshot;
  const fallbackRef = thread.linkedPullRequest ?? thread.branchPullRequest ?? null;
  if (pullRequest) {
    return {
      url: pullRequest.url,
      number: pullRequest.number,
      state: pullRequest.state,
      additions: pullRequest.additions ?? snapshot?.additions,
      deletions: pullRequest.deletions ?? snapshot?.deletions,
      changedFiles: pullRequest.changedFiles ?? snapshot?.changedFiles,
      baseBranch: pullRequest.baseBranch ?? snapshot?.baseBranch ?? null,
      checksState: pullRequest.checksState ?? snapshot?.checksState ?? null,
      reviewDecision: pullRequest.reviewDecision ?? snapshot?.reviewDecision ?? null,
      mergeability: pullRequest.mergeability ?? snapshot?.mergeability,
      rebaseRequired: pullRequest.rebaseRequired ?? snapshot?.rebaseRequired,
    };
  }
  if (link) {
    return {
      url: link.url,
      number: link.number,
      state: snapshot?.state ?? null,
      additions: snapshot?.additions,
      deletions: snapshot?.deletions,
      changedFiles: snapshot?.changedFiles,
      baseBranch: snapshot?.baseBranch ?? null,
      checksState: snapshot?.checksState ?? null,
      reviewDecision: snapshot?.reviewDecision ?? null,
      mergeability: snapshot?.mergeability,
      rebaseRequired: snapshot?.rebaseRequired,
    };
  }
  return {
    url: fallbackRef?.url ?? null,
    number: fallbackRef?.number ?? null,
    state: null,
    additions: undefined,
    deletions: undefined,
    changedFiles: undefined,
    baseBranch: null,
    checksState: null,
    reviewDecision: null,
    mergeability: undefined,
    rebaseRequired: undefined,
  };
}

function deriveDiffSummary(
  gitStatus: MissionControlGitStatusSlice | null | undefined,
  prSignal: ReturnType<typeof resolvePullRequestSignal>,
  projection: MissionControlProjectionSlice | null | undefined,
): MissionControlDiffSummary | null {
  if (gitStatus) {
    const branch = gitStatus.branchChanges;
    const tree = gitStatus.workingTree;
    const selected =
      branch && (branch.insertions > 0 || branch.deletions > 0)
        ? branch
        : tree.insertions > 0 || tree.deletions > 0
          ? tree
          : (branch ?? tree);
    const changedFiles = selected === tree ? tree.files.length : null;
    if (selected.insertions > 0 || selected.deletions > 0 || (changedFiles ?? 0) > 0) {
      return {
        additions: selected.insertions,
        deletions: selected.deletions,
        changedFiles,
        baseRef: selected === branch && branch ? branch.baseRef : null,
      };
    }
  }

  if (
    prSignal.additions !== undefined ||
    prSignal.deletions !== undefined ||
    prSignal.changedFiles !== undefined
  ) {
    const additions = prSignal.additions ?? 0;
    const deletions = prSignal.deletions ?? 0;
    const changedFiles = prSignal.changedFiles ?? null;
    if (additions > 0 || deletions > 0 || (changedFiles ?? 0) > 0) {
      return {
        additions,
        deletions,
        changedFiles,
        baseRef: prSignal.baseBranch,
      };
    }
  }

  if (projection && projection.checkpoints.length > 0) {
    const latestReady = projection.checkpoints.findLast(
      (checkpoint) => checkpoint.status === "ready",
    );
    if (latestReady) {
      if (latestReady.filesTotal) {
        if (
          latestReady.filesTotal.additions > 0 ||
          latestReady.filesTotal.deletions > 0 ||
          latestReady.filesTotal.count > 0
        ) {
          return {
            additions: latestReady.filesTotal.additions,
            deletions: latestReady.filesTotal.deletions,
            changedFiles: latestReady.filesTotal.count,
            baseRef: null,
          };
        }
      } else if (latestReady.files.length > 0) {
        let additions = 0;
        let deletions = 0;
        for (const file of latestReady.files) {
          additions += file.additions;
          deletions += file.deletions;
        }
        if (additions > 0 || deletions > 0 || latestReady.files.length > 0) {
          return {
            additions,
            deletions,
            changedFiles: latestReady.files.length,
            baseRef: null,
          };
        }
      }
    }
  }

  return null;
}

function deriveVerificationSummary(
  thread: EnvironmentThreadShell,
  prSignal: ReturnType<typeof resolvePullRequestSignal>,
  explicitStatus: MissionControlVerificationStatus | null | undefined,
): MissionControlVerificationSummary {
  const checksCount =
    typeof thread.goal?.checks === "number" && Number.isFinite(thread.goal.checks)
      ? thread.goal.checks
      : null;
  const label = thread.goal?.lastCheck?.trim() ? thread.goal.lastCheck.trim() : null;

  if (explicitStatus && explicitStatus !== "none") {
    return { status: explicitStatus, checksCount, label };
  }

  if (prSignal.checksState === "pending") {
    return { status: "running", checksCount, label };
  }
  if (prSignal.checksState === "failing") {
    return { status: "retryable_failed", checksCount, label };
  }
  if (prSignal.checksState === "passing") {
    return { status: "passed", checksCount, label };
  }

  if (thread.goal) {
    if (
      thread.goal.status === "active" &&
      !isThreadWorking(thread) &&
      (thread.goal.checks ?? 0) > 0
    ) {
      return { status: "running", checksCount, label };
    }
    if (label) {
      if (/\b(?:fail(?:ed|ing)?|error|timed[_ ]?out|retry)\b/iu.test(label)) {
        return { status: "retryable_failed", checksCount, label };
      }
      if (/\b(?:pass(?:ed|ing)?|clean|ok|success(?:ful)?)\b/iu.test(label)) {
        return { status: "passed", checksCount, label };
      }
    }
    if (thread.goal.status === "complete" && (thread.goal.checks ?? 0) > 0) {
      return { status: "passed", checksCount, label };
    }
  }

  if (
    thread.latestRun?.status === "failed" &&
    thread.runtime?.lastErrorClass === "transport_error"
  ) {
    return { status: "retryable_failed", checksCount, label };
  }

  return { status: "none", checksCount, label };
}

function deriveUsageSummary(
  thread: EnvironmentThreadShell,
  projection: MissionControlProjectionSlice | null | undefined,
): MissionControlUsageSummary | null {
  let tokensUsed: number | null =
    typeof thread.goal?.tokensUsed === "number" &&
    Number.isFinite(thread.goal.tokensUsed) &&
    thread.goal.tokensUsed > 0
      ? thread.goal.tokensUsed
      : null;
  const tokenBudget: number | null =
    typeof thread.goal?.tokenBudget === "number" &&
    Number.isFinite(thread.goal.tokenBudget) &&
    thread.goal.tokenBudget > 0
      ? thread.goal.tokenBudget
      : null;

  let costAmount: number | null = null;
  let costCurrency: string | null = null;

  if (projection) {
    const activeProviderThread =
      (thread.activeProviderThreadId !== null
        ? projection.providerThreads.find((entry) => entry.id === thread.activeProviderThreadId)
        : undefined) ?? projection.providerThreads.findLast((entry) => entry.contextUsage != null);
    const contextUsage = activeProviderThread?.contextUsage;
    if (contextUsage) {
      const processed = contextUsage.totalProcessedTokens ?? contextUsage.usedTokens;
      if (tokensUsed === null && isFiniteNonNegative(processed) && processed > 0) {
        tokensUsed = processed;
      }
      if (
        contextUsage.cost &&
        Number.isFinite(contextUsage.cost.amount) &&
        contextUsage.cost.amount >= 0
      ) {
        costAmount = contextUsage.cost.amount;
        costCurrency = contextUsage.cost.currency;
      }
    }

    if (tokensUsed === null && projection.providerTurns.length > 0) {
      let totalFromTurns = 0;
      for (const turn of projection.providerTurns) {
        if (turn.turnTokenUsage) {
          totalFromTurns +=
            (turn.turnTokenUsage.inputTokens ?? 0) + (turn.turnTokenUsage.outputTokens ?? 0);
        } else if (turn.tokenUsage) {
          totalFromTurns += turn.tokenUsage.usedTokens;
        }
      }
      if (totalFromTurns > 0) {
        tokensUsed = totalFromTurns;
      }
    }
  }

  if (tokensUsed === null && tokenBudget === null && costAmount === null) {
    return null;
  }

  return {
    tokensUsed,
    tokenBudget,
    costAmount,
    costCurrency,
  };
}

function derivePendingApproval(
  thread: EnvironmentThreadShell,
  projection: MissionControlProjectionSlice | null | undefined,
): MissionControlPendingApprovalSummary | null {
  if (projection) {
    const approval = derivePendingThreadRequests(projection).approvals[0];
    if (approval) {
      return {
        requestId: approval.requestId,
        kind: approval.requestKind,
      };
    }
  }

  const summary = thread.source.pendingRuntimeRequest;
  if (summary && summary.kind !== "user_input" && summary.kind !== "auth_refresh") {
    return {
      requestId: summary.id,
      kind: summary.kind,
    };
  }

  return null;
}

export function classifyMissionControlLane(input: MissionControlThreadInput): {
  readonly lane: MissionControlLane;
  readonly statusReason: MissionControlStatusReason;
} {
  const { thread, projection, gitStatus, pullRequest, verificationStatus, reviewRequested } = input;
  const pendingApproval = derivePendingApproval(thread, projection);
  const prSignal = resolvePullRequestSignal(thread, pullRequest);
  const diff = deriveDiffSummary(gitStatus, prSignal, projection);
  const verification = deriveVerificationSummary(thread, prSignal, verificationStatus);
  const working = isThreadWorking(thread);
  const connectionIssue = resolveThreadConnectionStatus(thread);

  if (thread.hasPendingApprovals || pendingApproval !== null) {
    return { lane: "input_needed", statusReason: "approval_needed" };
  }
  if (thread.hasPendingUserInput) {
    return { lane: "input_needed", statusReason: "user_input_needed" };
  }
  if (thread.pendingSubagentRequest === "approval") {
    return { lane: "input_needed", statusReason: "subagent_approval" };
  }
  if (thread.pendingSubagentRequest === "user_input") {
    return { lane: "input_needed", statusReason: "subagent_input" };
  }
  if ((thread.pendingGuestMessageCount ?? 0) > 0) {
    return { lane: "input_needed", statusReason: "guest_request" };
  }
  if (thread.blockedOnThreadWait === true) {
    return { lane: "input_needed", statusReason: "blocked_wait" };
  }
  if (
    thread.limitRecovery != null ||
    thread.goal?.status === "usage_limited" ||
    thread.goal?.status === "budget_limited"
  ) {
    return { lane: "input_needed", statusReason: "limit_reached" };
  }
  if (thread.goal?.status === "blocked") {
    return { lane: "input_needed", statusReason: "user_input_needed" };
  }
  if (thread.hasActionableProposedPlan && !working) {
    return { lane: "input_needed", statusReason: "plan_ready" };
  }
  if (connectionIssue !== null) {
    return { lane: "input_needed", statusReason: "offline" };
  }
  if (
    (thread.runtime?.status === "failed" || thread.latestRun?.status === "failed") &&
    verification.status !== "retryable_failed"
  ) {
    return { lane: "input_needed", statusReason: "run_failed" };
  }

  if (verification.status === "running") {
    return { lane: "verifying", statusReason: "verifying_running" };
  }
  if (verification.status === "retryable_failed") {
    return { lane: "verifying", statusReason: "verifying_retryable_failed" };
  }
  if (verification.status === "failed") {
    return { lane: "verifying", statusReason: "verifying_failed" };
  }

  if (working || backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks)) {
    return { lane: "running", statusReason: "agent_running" };
  }

  if (prSignal.reviewDecision === "changes-requested") {
    return { lane: "needs_review", statusReason: "changes_requested" };
  }
  if (prSignal.reviewDecision === "review-required") {
    return { lane: "needs_review", statusReason: "review_required" };
  }
  if (prSignal.mergeability === "conflicting" || prSignal.rebaseRequired === true) {
    return { lane: "needs_review", statusReason: "conflicting" };
  }
  if (reviewRequested === true) {
    return { lane: "needs_review", statusReason: "needs_review" };
  }

  const isSettled = thread.settledOverride === "settled" || thread.settledAt !== null;
  const hasDiff =
    diff !== null && (diff.additions > 0 || diff.deletions > 0 || (diff.changedFiles ?? 0) > 0);
  const prApproved = prSignal.reviewDecision === "approved";

  if (verification.status === "passed" || (prApproved && prSignal.mergeability === "mergeable")) {
    return {
      lane: "ready_to_merge",
      statusReason: verification.status === "passed" ? "checks_passed" : "ready_to_merge",
    };
  }

  if (hasDiff && !isSettled && !prApproved) {
    return { lane: "needs_review", statusReason: "needs_review" };
  }

  if (prSignal.state === "open" && !prApproved) {
    return { lane: "needs_review", statusReason: "review_required" };
  }

  if (thread.latestRun?.status === "completed" && !isSettled && !prApproved) {
    return { lane: "needs_review", statusReason: "needs_review" };
  }

  return { lane: "ready_to_merge", statusReason: "ready_to_merge" };
}

export function deriveMissionControlCard(input: MissionControlThreadInput): MissionControlCard {
  const { thread, project, environment, projection, gitStatus, pullRequest, verificationStatus } =
    input;
  const ref: ScopedThreadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const prSignal = resolvePullRequestSignal(thread, pullRequest);
  const diff = deriveDiffSummary(gitStatus, prSignal, projection);
  const verification = deriveVerificationSummary(thread, prSignal, verificationStatus);
  const usage = deriveUsageSummary(thread, projection);
  const pendingApproval = derivePendingApproval(thread, projection);
  const classification = classifyMissionControlLane(input);

  const startedAt = resolveThreadWorkingStartedAt({
    latestRun: thread.latestRun,
    runtime: thread.runtime,
  });
  const nowMs = input.nowMs;
  const startedMs = startedAt !== null ? toSortableTimestamp(startedAt) : null;
  const elapsedMs =
    classification.lane === "running" &&
    nowMs !== undefined &&
    startedMs !== null &&
    nowMs >= startedMs
      ? nowMs - startedMs
      : null;

  return {
    key: threadKey(ref),
    threadRef: ref,
    thread,
    title: thread.title,
    lane: classification.lane,
    statusReason: classification.statusReason,
    projectId: thread.projectId,
    projectName: project?.title ?? projectDisplayNameFromPath(project?.workspaceRoot),
    environmentId: thread.environmentId,
    machineLabel: environment?.label ?? thread.environmentId,
    machineKind: environment?.machineKind ?? "desktop",
    connectionPhase: environment?.connectionPhase ?? thread.connectionPhase ?? null,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    diff,
    hasDiff:
      diff !== null && (diff.additions > 0 || diff.deletions > 0 || (diff.changedFiles ?? 0) > 0),
    verification,
    usage,
    pendingApproval,
    pullRequestUrl: prSignal.url,
    pullRequestNumber: prSignal.number,
    pullRequestState: prSignal.state,
    startedAt,
    updatedAt: thread.updatedAt,
    elapsedMs,
  };
}

function compareMissionControlCards(left: MissionControlCard, right: MissionControlCard): number {
  const laneDiff = LANE_PRIORITY[left.lane] - LANE_PRIORITY[right.lane];
  if (laneDiff !== 0) return laneDiff;
  const leftUpdated = toSortableTimestamp(left.updatedAt) ?? 0;
  const rightUpdated = toSortableTimestamp(right.updatedAt) ?? 0;
  if (rightUpdated !== leftUpdated) return rightUpdated - leftUpdated;
  return left.title.localeCompare(right.title) || left.key.localeCompare(right.key);
}

function matchesSearchQuery(card: MissionControlCard, normalizedQuery: string): boolean {
  if (!normalizedQuery) return true;
  const fields = [
    card.title,
    card.projectName,
    card.machineLabel,
    card.branch,
    card.pullRequestNumber !== null ? `#${card.pullRequestNumber}` : null,
  ];
  return fields.some((field) => field != null && field.toLowerCase().includes(normalizedQuery));
}

function buildFleetCounts(cards: ReadonlyArray<MissionControlCard>): MissionControlFleetCounts {
  const byLane: Record<MissionControlLane, number> = {
    input_needed: 0,
    running: 0,
    verifying: 0,
    needs_review: 0,
    ready_to_merge: 0,
  };
  const machines = new Set<EnvironmentId>();
  for (const card of cards) {
    byLane[card.lane] += 1;
    machines.add(card.environmentId);
  }
  return {
    total: cards.length,
    byLane,
    machineCount: machines.size,
    activeCount: byLane.running + byLane.verifying,
  };
}

function filterActiveMissionControlThreads(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  delegatedUnderParent: ReadonlySet<string>,
): ReadonlyArray<EnvironmentThreadShell> {
  const active = threads.filter((thread) => {
    if (thread.archivedAt !== null || thread.deletedAt !== null) return false;
    return !isShownUnderParent(
      { environmentId: thread.environmentId, threadId: thread.id },
      thread.lineage,
      delegatedUnderParent,
    );
  });
  const movedCopies = movedThreadCopyKeys(active);
  if (movedCopies.size === 0) return active;
  return active.filter(
    (thread) =>
      !movedCopies.has(threadKey({ environmentId: thread.environmentId, threadId: thread.id })),
  );
}

export function deriveMissionControlFleetCounts(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  options: {
    readonly delegatedUnderParent?: ReadonlySet<string> | undefined;
  } = {},
): MissionControlFleetCounts {
  const active = filterActiveMissionControlThreads(
    threads,
    options.delegatedUnderParent ?? new Set<string>(),
  );
  const byLane: Record<MissionControlLane, number> = {
    input_needed: 0,
    running: 0,
    verifying: 0,
    needs_review: 0,
    ready_to_merge: 0,
  };
  const machines = new Set<EnvironmentId>();
  for (const thread of active) {
    const { lane } = classifyMissionControlLane({ thread });
    byLane[lane] += 1;
    machines.add(thread.environmentId);
  }
  return {
    total: active.length,
    byLane,
    machineCount: machines.size,
    activeCount: byLane.running + byLane.verifying,
  };
}

export function deriveMissionControlBoard(
  input: MissionControlBoardInput,
): MissionControlBoardModel {
  const grouping = input.grouping ?? "lane";
  const delegatedUnderParent = input.delegatedUnderParent ?? new Set<string>();
  const projectByKey = new Map<string, EnvironmentProject>();
  for (const project of input.projects ?? []) {
    projectByKey.set(`${project.environmentId}:${project.id}`, project);
  }
  const environmentById = new Map<EnvironmentId, MissionControlEnvironmentInfo>();
  for (const env of input.environments ?? []) {
    environmentById.set(env.environmentId, env);
  }

  const activeThreads = filterActiveMissionControlThreads(input.threads, delegatedUnderParent);
  const allCards = activeThreads.map((thread) => {
    const key = threadKey({ environmentId: thread.environmentId, threadId: thread.id });
    return deriveMissionControlCard({
      thread,
      project: projectByKey.get(`${thread.environmentId}:${thread.projectId}`),
      environment: environmentById.get(thread.environmentId),
      projection: input.projectionsByThreadKey?.get(key),
      gitStatus: input.gitStatusByThreadKey?.get(key),
      pullRequest: input.pullRequestsByThreadKey?.get(key),
      verificationStatus: input.verificationByThreadKey?.get(key),
      nowMs: input.nowMs,
    });
  });

  const normalizedQuery = input.searchQuery?.trim().toLowerCase() ?? "";
  const cards = allCards
    .filter((card) => matchesSearchQuery(card, normalizedQuery))
    .sort(compareMissionControlCards);

  const counts = buildFleetCounts(cards);

  if (grouping === "lane") {
    const cardsByLane = new Map<MissionControlLane, MissionControlCard[]>();
    for (const lane of MISSION_CONTROL_LANES) {
      cardsByLane.set(lane, []);
    }
    for (const card of cards) {
      cardsByLane.get(card.lane)?.push(card);
    }
    return {
      cards,
      counts,
      columns: MISSION_CONTROL_LANES.map((lane) => ({
        id: `lane:${lane}`,
        kind: "lane" as const,
        lane,
        title: lane,
        subtitle: null,
        cards: cardsByLane.get(lane) ?? [],
      })),
    };
  }

  if (grouping === "project") {
    const cardsByProject = new Map<
      string,
      {
        readonly id: string;
        readonly title: string;
        readonly cards: MissionControlCard[];
      }
    >();
    for (const card of cards) {
      const displayName = card.projectName ?? card.projectId;
      const groupKey = `${displayName.toLowerCase()}::${card.projectId}`;
      const existing = cardsByProject.get(groupKey);
      if (existing) {
        existing.cards.push(card);
      } else {
        cardsByProject.set(groupKey, {
          id: `project:${card.projectId}`,
          title: displayName,
          cards: [card],
        });
      }
    }
    const columns = [...cardsByProject.values()]
      .sort(
        (left, right) =>
          compareMissionControlCards(left.cards[0]!, right.cards[0]!) ||
          left.title.localeCompare(right.title),
      )
      .map((group) => ({
        id: group.id,
        kind: "project" as const,
        title: group.title,
        subtitle: null,
        cards: group.cards,
      }));
    return { cards, counts, columns };
  }

  const cardsByMachine = new Map<EnvironmentId, MissionControlCard[]>();
  for (const card of cards) {
    const list = cardsByMachine.get(card.environmentId);
    if (list) list.push(card);
    else cardsByMachine.set(card.environmentId, [card]);
  }
  const columns = [...cardsByMachine.entries()]
    .sort(([, leftCards], [, rightCards]) =>
      compareMissionControlCards(leftCards[0]!, rightCards[0]!),
    )
    .map(([environmentId, machineCards]) => {
      const env = environmentById.get(environmentId);
      const first = machineCards[0]!;
      return {
        id: `machine:${environmentId}`,
        kind: "machine" as const,
        title: env?.label ?? first.machineLabel,
        subtitle: env?.connectionPhase ?? first.connectionPhase ?? null,
        machineKind: env?.machineKind ?? first.machineKind,
        cards: machineCards,
      };
    });

  return { cards, counts, columns };
}
