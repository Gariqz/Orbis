import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  EnvironmentId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  SourceControlProviderKind,
  ThreadId,
  type PullRequestSummary,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyMissionControlLane,
  deriveMissionControlBoard,
  deriveMissionControlCard,
  deriveMissionControlFleetCounts,
  MISSION_CONTROL_LANES,
  type MissionControlGitStatusSlice,
  type MissionControlProjectionSlice,
} from "./missionControl.ts";
import { presentThreadShell, scopeProject, type EnvironmentThreadShell } from "./models.ts";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const PROJECT_A = ProjectId.make("project-a");
const PROJECT_B = ProjectId.make("project-b");

function makeShell(
  id: string,
  overrides: Partial<{
    environmentId: EnvironmentId;
    projectId: ProjectId;
    title: string;
    branch: string | null;
    worktreePath: string | null;
    status: "idle" | "preparing" | "starting" | "running" | "waiting" | "completed" | "failed";
    latestRunId: RunId | null;
    latestRunStartedAt: DateTime.Utc | null;
    latestRunCompletedAt: DateTime.Utc | null;
    activityRunStatus: "preparing" | "starting" | "running" | "waiting" | null;
    hasActionableProposedPlan: boolean;
    pendingRuntimeRequest: EnvironmentThreadShell["source"]["pendingRuntimeRequest"];
    pendingSubagentRequest: EnvironmentThreadShell["pendingSubagentRequest"];
    pendingGuestMessageCount: number;
    pendingBackgroundTasks: EnvironmentThreadShell["source"]["pendingBackgroundTasks"];
    blockedOnThreadWait: boolean;
    lastErrorClass: EnvironmentThreadShell["source"]["lastErrorClass"];
    goal: EnvironmentThreadShell["source"]["goal"];
    limitRecovery: EnvironmentThreadShell["source"]["limitRecovery"];
    pullRequests: EnvironmentThreadShell["source"]["pullRequests"];
    settledOverride: "settled" | "active" | null;
    settledAt: DateTime.Utc | null;
    archivedAt: DateTime.Utc | null;
    deletedAt: DateTime.Utc | null;
    updatedAt: string;
    lineage: EnvironmentThreadShell["lineage"];
    handoff: EnvironmentThreadShell["handoff"];
    connectionPhase: EnvironmentThreadShell["connectionPhase"];
    remoteWorking: boolean;
  }> = {},
): EnvironmentThreadShell {
  const threadId = ThreadId.make(id);
  const envId = overrides.environmentId ?? ENV_LOCAL;
  const updated = DateTime.makeUnsafe(overrides.updatedAt ?? "2026-12-01T10:00:00.000Z");
  const status = overrides.status ?? "completed";
  const latestRunId =
    overrides.latestRunId === undefined ? RunId.make(`run-${id}`) : overrides.latestRunId;
  const shell = presentThreadShell(
    envId,
    {
      createdBy: "user",
      creationSource: "web",
      id: threadId,
      projectId: overrides.projectId ?? PROJECT_A,
      title: overrides.title ?? `Thread ${id}`,
      providerInstanceId: ProviderInstanceId.make("codex"),
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: overrides.branch ?? null,
      worktreePath: overrides.worktreePath ?? null,
      pullRequests: overrides.pullRequests ?? [],
      lineage: overrides.lineage ?? {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: threadId,
      },
      forkedFrom: null,
      activeProviderThreadId: ProviderThreadId.make(`pt-${id}`),
      latestRunId,
      latestRunRequestedAt: updated,
      latestRunStartedAt: overrides.latestRunStartedAt ?? updated,
      latestRunCompletedAt:
        overrides.latestRunCompletedAt === undefined
          ? status === "running" ||
            status === "waiting" ||
            status === "preparing" ||
            status === "starting"
            ? null
            : updated
          : overrides.latestRunCompletedAt,
      activeRunId:
        status === "running" ||
        status === "waiting" ||
        status === "preparing" ||
        status === "starting"
          ? latestRunId
          : null,
      activityRunStatus: overrides.activityRunStatus ?? null,
      blockedOnThreadWait: overrides.blockedOnThreadWait,
      status,
      lastErrorClass: overrides.lastErrorClass ?? null,
      pendingRuntimeRequest: overrides.pendingRuntimeRequest ?? null,
      pendingGuestMessageCount: overrides.pendingGuestMessageCount,
      latestVisibleMessage: null,
      latestUserMessageAt: updated,
      hasActionableProposedPlan: overrides.hasActionableProposedPlan ?? false,
      pendingBackgroundTasks: overrides.pendingBackgroundTasks ?? [],
      goal: overrides.goal ?? null,
      itemCount: 2,
      visibleItemCount: 2,
      createdAt: updated,
      updatedAt: updated,
      archivedAt: overrides.archivedAt ?? null,
      settledOverride: overrides.settledOverride ?? null,
      settledAt: overrides.settledAt ?? null,
      deletedAt: overrides.deletedAt ?? null,
      handoff: overrides.handoff ?? undefined,
    },
    overrides.pendingSubagentRequest ?? null,
  );
  return {
    ...shell,
    ...(overrides.connectionPhase ? { connectionPhase: overrides.connectionPhase } : {}),
    ...(overrides.remoteWorking !== undefined ? { remoteWorking: overrides.remoteWorking } : {}),
  };
}

function makePullRequest(overrides: Partial<PullRequestSummary> = {}): PullRequestSummary {
  return {
    provider: SourceControlProviderKind.make("github"),
    projectId: PROJECT_A,
    repository: "t3tools/orbis",
    number: 42,
    title: "Spatial Mission Control",
    url: "https://github.com/t3tools/orbis/pull/42",
    state: "open",
    isDraft: false,
    headBranch: "feat/board",
    baseBranch: "main",
    updatedAt: "2026-12-01T10:00:00.000Z",
    checksState: "passing",
    reviewDecision: "approved",
    mergeability: "mergeable",
    additions: 120,
    deletions: 18,
    changedFiles: 5,
    ...overrides,
  };
}

describe("classifyMissionControlLane", () => {
  it("prioritizes input_needed when approval, user input, plan, guest, or errors block progress", () => {
    const approvalThread = makeShell("approval", {
      status: "running",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-1"),
        kind: "command",
        createdAt: DateTime.makeUnsafe("2026-12-01T10:00:00.000Z"),
      },
    });
    expect(classifyMissionControlLane({ thread: approvalThread })).toEqual({
      lane: "input_needed",
      statusReason: "approval_needed",
    });

    const userInputThread = makeShell("question", {
      status: "waiting",
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("req-2"),
        kind: "user_input",
        createdAt: DateTime.makeUnsafe("2026-12-01T10:00:00.000Z"),
      },
    });
    expect(classifyMissionControlLane({ thread: userInputThread })).toEqual({
      lane: "input_needed",
      statusReason: "user_input_needed",
    });

    const subagentApproval = makeShell("sub-app", {
      pendingSubagentRequest: "approval",
    });
    expect(classifyMissionControlLane({ thread: subagentApproval })).toEqual({
      lane: "input_needed",
      statusReason: "subagent_approval",
    });

    const guestThread = makeShell("guest", { pendingGuestMessageCount: 1 });
    expect(classifyMissionControlLane({ thread: guestThread })).toEqual({
      lane: "input_needed",
      statusReason: "guest_request",
    });

    const planThread = makeShell("plan", {
      status: "completed",
      hasActionableProposedPlan: true,
    });
    expect(classifyMissionControlLane({ thread: planThread })).toEqual({
      lane: "input_needed",
      statusReason: "plan_ready",
    });

    const failedThread = makeShell("failed", {
      status: "failed",
      lastErrorClass: "permission_error",
    });
    expect(classifyMissionControlLane({ thread: failedThread })).toEqual({
      lane: "input_needed",
      statusReason: "run_failed",
    });
  });

  it("classifies active agent turns into running", () => {
    const runningThread = makeShell("run", {
      status: "running",
      activityRunStatus: "running",
    });
    expect(classifyMissionControlLane({ thread: runningThread })).toEqual({
      lane: "running",
      statusReason: "agent_running",
    });

    const remoteThread = makeShell("remote", {
      status: "completed",
      remoteWorking: true,
    });
    expect(classifyMissionControlLane({ thread: remoteThread })).toEqual({
      lane: "running",
      statusReason: "agent_running",
    });
  });

  it("classifies running checks and retryable failures into verifying", () => {
    const checksPending = makeShell("pr-pending", { status: "completed" });
    expect(
      classifyMissionControlLane({
        thread: checksPending,
        pullRequest: makePullRequest({ checksState: "pending", reviewDecision: null }),
      }),
    ).toEqual({
      lane: "verifying",
      statusReason: "verifying_running",
    });

    const checksFailed = makeShell("pr-failing", { status: "completed" });
    expect(
      classifyMissionControlLane({
        thread: checksFailed,
        pullRequest: makePullRequest({ checksState: "failing" }),
      }),
    ).toEqual({
      lane: "verifying",
      statusReason: "verifying_retryable_failed",
    });

    const explicitVerifying = makeShell("explicit-verify", { status: "completed" });
    expect(
      classifyMissionControlLane({
        thread: explicitVerifying,
        verificationStatus: "retryable_failed",
      }),
    ).toEqual({
      lane: "verifying",
      statusReason: "verifying_retryable_failed",
    });

    const transportFailure = makeShell("transport-fail", {
      status: "failed",
      lastErrorClass: "transport_error",
    });
    expect(classifyMissionControlLane({ thread: transportFailure })).toEqual({
      lane: "verifying",
      statusReason: "verifying_retryable_failed",
    });
  });

  it("classifies unreviewed diffs and requested reviews into needs_review", () => {
    const unreviewedDiff = makeShell("diff-only", {
      status: "completed",
      branch: "feat/x",
    });
    const gitStatus: MissionControlGitStatusSlice = {
      branchChanges: { baseRef: "main", insertions: 24, deletions: 6 },
      workingTree: { files: [], insertions: 0, deletions: 0 },
    };
    expect(classifyMissionControlLane({ thread: unreviewedDiff, gitStatus })).toEqual({
      lane: "needs_review",
      statusReason: "needs_review",
    });

    const changesRequested = makeShell("changes-req", { status: "completed" });
    expect(
      classifyMissionControlLane({
        thread: changesRequested,
        pullRequest: makePullRequest({
          checksState: "passing",
          reviewDecision: "changes-requested",
        }),
      }),
    ).toEqual({
      lane: "needs_review",
      statusReason: "changes_requested",
    });

    const conflicting = makeShell("conflict", { status: "completed" });
    expect(
      classifyMissionControlLane({
        thread: conflicting,
        pullRequest: makePullRequest({
          checksState: "passing",
          reviewDecision: "approved",
          mergeability: "conflicting",
        }),
      }),
    ).toEqual({
      lane: "needs_review",
      statusReason: "conflicting",
    });
  });

  it("classifies passed verification and mergeable approved work into ready_to_merge", () => {
    const passedChecks = makeShell("ready-pr", { status: "completed" });
    expect(
      classifyMissionControlLane({
        thread: passedChecks,
        pullRequest: makePullRequest({
          checksState: "passing",
          reviewDecision: "approved",
          mergeability: "mergeable",
        }),
      }),
    ).toEqual({
      lane: "ready_to_merge",
      statusReason: "checks_passed",
    });

    const settledClean = makeShell("settled-clean", {
      status: "completed",
      settledOverride: "settled",
      settledAt: DateTime.makeUnsafe("2026-12-01T10:05:00.000Z"),
    });
    expect(classifyMissionControlLane({ thread: settledClean })).toEqual({
      lane: "ready_to_merge",
      statusReason: "ready_to_merge",
    });
  });
});

describe("deriveMissionControlCard", () => {
  it("extracts diff stats from checkpoints, token/cost usage from projection, and elapsed time", () => {
    const thread = makeShell("rich", {
      status: "running",
      activityRunStatus: "running",
      branch: "feat/telemetry",
      latestRunStartedAt: DateTime.makeUnsafe("2026-12-01T09:58:00.000Z"),
      pendingRuntimeRequest: null,
    });
    const projection: MissionControlProjectionSlice = {
      checkpoints: [
        {
          id: CheckpointId.make("cp-1"),
          threadId: thread.id,
          scopeId: CheckpointScopeId.make("scope-1"),
          runId: thread.latestRun?.runId ?? null,
          nodeId: NodeId.make("node-1"),
          parentCheckpointId: null,
          ordinalWithinScope: 1,
          appRunOrdinal: 1,
          ref: CheckpointRef.make("refs/checkpoints/1"),
          status: "ready",
          files: [{ path: "src/app.ts", kind: "modified", additions: 15, deletions: 4 }],
          filesTotal: { count: 2, additions: 30, deletions: 8 },
          capturedAt: DateTime.makeUnsafe("2026-12-01T09:59:00.000Z"),
        },
      ],
      providerThreads: [
        {
          id: thread.activeProviderThreadId!,
          driver: ProviderDriverKind.make("codex"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerSessionId: null,
          appThreadId: thread.id,
          ownerNodeId: null,
          nativeThreadRef: null,
          nativeConversationHeadRef: null,
          status: "active",
          firstRunOrdinal: 1,
          lastRunOrdinal: 1,
          handoffIds: [],
          forkedFrom: null,
          pendingBackgroundTasks: [],
          contextUsage: {
            usedTokens: 12_500,
            totalProcessedTokens: 48_000,
            cost: { amount: 0.42, currency: "USD" },
          },
          nativeMetadata: null,
          goal: null,
          createdAt: DateTime.makeUnsafe("2026-12-01T09:58:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-01T09:59:00.000Z"),
        },
      ],
      providerTurns: [
        {
          id: ProviderTurnId.make("turn-1"),
          providerThreadId: thread.activeProviderThreadId!,
          nodeId: NodeId.make("node-1"),
          runAttemptId: null,
          nativeTurnRef: null,
          ordinal: 1,
          status: "running",
          startedAt: DateTime.makeUnsafe("2026-12-01T09:58:00.000Z"),
          completedAt: null,
        },
      ],
      runtimeRequests: [],
      turnItems: [],
    };

    const card = deriveMissionControlCard({
      thread,
      project: scopeProject(ENV_LOCAL, {
        id: PROJECT_A,
        title: "Orbis",
        workspaceRoot: "/work/orbis",
        repositoryIdentity: null,
        defaultModelSelection: null,
        createdAt: "2026-12-01T09:00:00.000Z",
        updatedAt: "2026-12-01T09:00:00.000Z",
        scripts: [],
      }),
      environment: {
        environmentId: ENV_LOCAL,
        label: "MacBook Pro",
        machineKind: "laptop",
        connectionPhase: "connected",
      },
      projection,
      nowMs: Date.parse("2026-12-01T10:00:00.000Z"),
    });

    expect(card.lane).toBe("running");
    expect(card.projectName).toBe("Orbis");
    expect(card.machineLabel).toBe("MacBook Pro");
    expect(card.machineKind).toBe("laptop");
    expect(card.diff).toEqual({
      additions: 30,
      deletions: 8,
      changedFiles: 2,
      baseRef: null,
    });
    expect(card.usage).toEqual({
      tokensUsed: 48_000,
      tokenBudget: null,
      costAmount: 0.42,
      costCurrency: "USD",
    });
    expect(card.elapsedMs).toBe(120_000);
  });

  it("falls back safely when optional metadata is missing", () => {
    const thread = makeShell("minimal", { status: "completed", settledOverride: "settled" });
    const card = deriveMissionControlCard({ thread });
    expect(card.diff).toBeNull();
    expect(card.usage).toBeNull();
    expect(card.verification.status).toBe("none");
    expect(card.machineLabel).toBe(ENV_LOCAL);
    expect(card.machineKind).toBe("desktop");
    expect(card.projectName).toBeNull();
    expect(card.elapsedMs).toBeNull();
  });
});

describe("deriveMissionControlBoard and grouping", () => {
  const projects = [
    scopeProject(ENV_LOCAL, {
      id: PROJECT_A,
      title: "Alpha",
      workspaceRoot: "/work/alpha",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
      scripts: [],
    }),
    scopeProject(ENV_REMOTE, {
      id: PROJECT_B,
      title: "Beta",
      workspaceRoot: "/work/beta",
      repositoryIdentity: null,
      defaultModelSelection: null,
      createdAt: "2026-12-01T09:00:00.000Z",
      updatedAt: "2026-12-01T09:00:00.000Z",
      scripts: [],
    }),
  ];
  const environments = [
    {
      environmentId: ENV_LOCAL,
      label: "Local Mac",
      machineKind: "laptop" as const,
      connectionPhase: "connected" as const,
    },
    {
      environmentId: ENV_REMOTE,
      label: "Build Server",
      machineKind: "server" as const,
      connectionPhase: "connected" as const,
    },
  ];

  const t1 = makeShell("t1", {
    environmentId: ENV_LOCAL,
    projectId: PROJECT_A,
    title: "Fix auth",
    pendingRuntimeRequest: {
      id: RuntimeRequestId.make("req-t1"),
      kind: "command",
      createdAt: DateTime.makeUnsafe("2026-12-01T10:00:00.000Z"),
    },
  });
  const t2 = makeShell("t2", {
    environmentId: ENV_REMOTE,
    projectId: PROJECT_B,
    title: "Run tests",
    status: "running",
    activityRunStatus: "running",
  });
  const t3 = makeShell("t3", {
    environmentId: ENV_LOCAL,
    projectId: PROJECT_A,
    title: "Ready PR",
    status: "completed",
    settledOverride: "settled",
  });
  const archived = makeShell("archived", {
    archivedAt: DateTime.makeUnsafe("2026-12-01T10:00:00.000Z"),
  });
  const subagent = makeShell("sub", {
    lineage: {
      parentThreadId: t1.id,
      relationshipToParent: "subagent",
      rootThreadId: t1.id,
    },
  });
  const departed = makeShell("departed", {
    environmentId: ENV_LOCAL,
    handoff: {
      state: "departed",
      handoffId: "handoff-1",
      environmentId: ENV_REMOTE,
      label: "Build Server",
      threadId: t2.id,
    },
  });

  const threads = [t1, t2, t3, archived, subagent, departed];

  it("renders all 5 lanes in lane grouping and excludes archived/subagent/departed threads", () => {
    const board = deriveMissionControlBoard({
      threads,
      projects,
      environments,
      grouping: "lane",
    });

    expect(board.columns.map((c) => c.lane)).toEqual([...MISSION_CONTROL_LANES]);
    expect(board.counts).toEqual({
      total: 3,
      byLane: {
        input_needed: 1,
        running: 1,
        verifying: 0,
        needs_review: 0,
        ready_to_merge: 1,
      },
      machineCount: 2,
      activeCount: 1,
    });
    expect(board.columns[0]?.cards.map((c) => c.title)).toEqual(["Fix auth"]);
    expect(board.columns[1]?.cards.map((c) => c.title)).toEqual(["Run tests"]);
    expect(board.columns[4]?.cards.map((c) => c.title)).toEqual(["Ready PR"]);
  });

  it("groups by project and by machine and filters by search query", () => {
    const byProject = deriveMissionControlBoard({
      threads,
      projects,
      environments,
      grouping: "project",
    });
    expect(byProject.columns.map((c) => c.title)).toEqual(["Alpha", "Beta"]);
    expect(byProject.columns[0]?.cards).toHaveLength(2);
    expect(byProject.columns[1]?.cards).toHaveLength(1);

    const byMachine = deriveMissionControlBoard({
      threads,
      projects,
      environments,
      grouping: "machine",
    });
    expect(byMachine.columns.map((c) => c.title)).toEqual(["Local Mac", "Build Server"]);
    expect(byMachine.columns[0]?.machineKind).toBe("laptop");
    expect(byMachine.columns[1]?.machineKind).toBe("server");

    const filtered = deriveMissionControlBoard({
      threads,
      projects,
      environments,
      grouping: "lane",
      searchQuery: "build server",
    });
    expect(filtered.cards.map((c) => c.title)).toEqual(["Run tests"]);
    expect(filtered.counts.total).toBe(1);
  });

  it("computes lightweight fleet counts matching the board", () => {
    expect(deriveMissionControlFleetCounts(threads)).toEqual({
      total: 3,
      byLane: {
        input_needed: 1,
        running: 1,
        verifying: 0,
        needs_review: 0,
        ready_to_merge: 1,
      },
      machineCount: 2,
      activeCount: 1,
    });
  });
});
