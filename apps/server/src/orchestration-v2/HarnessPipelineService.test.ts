import {
  CheckpointId,
  CheckpointRef,
  ContextTransferId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type HarnessRaceCandidateScore,
  type ModelSelection,
  type OrchestrationV2AppThread,
  type OrchestrationV2Checkpoint,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import * as HarnessPipelineService from "./HarnessPipelineService.ts";
import * as ThreadForkService from "./ThreadForkService.ts";
import {
  antigravityPermissionDisposition,
  evaluateAntigravityAutonomyPolicy,
} from "../provider/acp/AntigravityAcpSupport.ts";

const projectId = ProjectId.make("project:harness-pipeline-test");
const parentThreadId = ThreadId.make("thread:parent");

describe("HarnessPipelineService", () => {
  it.effect(
    "runs pipeline stages sequentially, fans out stage roles in parallel, runs verification between build and review, and passes summaries forward",
    () =>
      Effect.gen(function* () {
        const events: Array<string> = [];
        const receivedPrompts: Array<{ stageIndex: number; roleId: string; prompt: string }> = [];
        let gateRunCwds: Array<string> = [];

        const layer = HarnessPipelineService.makeLayerForTest({
          dispatchRole: (input) =>
            Effect.sync(() => {
              events.push(`stage:${input.stageIndex}:role:${input.roleId}`);
              receivedPrompts.push({
                stageIndex: input.stageIndex,
                roleId: input.roleId,
                prompt: input.prompt,
              });
              return {
                threadId: ThreadId.make(`thread:s${input.stageIndex}:${input.roleId}`),
                roleId: input.roleId,
                summary: `${input.roleId}-output-s${input.stageIndex}`,
                ok: true,
              };
            }),
          runVerificationGates: (input) =>
            Effect.sync(() => {
              gateRunCwds.push(input.cwd);
              events.push("verify:between-build-and-review");
              return {
                passed: true,
                totalDurationMs: 12,
                results: input.commands.map((command) => ({
                  id: command.id,
                  label: command.label,
                  command: command.command,
                  status: "passed" as const,
                  exitCode: 0,
                  durationMs: 12,
                  output: "all tests passed",
                })),
              };
            }),
        });

        const result = yield* Effect.gen(function* () {
          const service = yield* HarnessPipelineService.HarnessPipelineService;
          return yield* service.runPipeline({
            projectId,
            pipelineId: "feature",
            prompt: "Add export button",
            parentThreadId,
            cwd: "/tmp/repo",
            verificationGates: [
              { id: "test", label: "Test", command: "vp test run", enabled: true },
            ],
          });
        }).pipe(Effect.provide(layer));

        expect(result.kind).toBe("pipeline");
        expect(result.passed).toBe(true);
        expect(result.stages).toHaveLength(3);
        expect(gateRunCwds).toEqual(["/tmp/repo"]);

        expect(events).toEqual([
          "stage:0:role:architect",
          "stage:1:role:coder",
          "stage:1:role:ui-ux",
          "verify:between-build-and-review",
          "stage:2:role:reviewer",
          "stage:2:role:tester",
        ]);

        const stage1Coder = receivedPrompts.find((entry) => entry.roleId === "coder");
        expect(stage1Coder?.prompt).toContain("architect-output-s0");

        const stage2Reviewer = receivedPrompts.find((entry) => entry.roleId === "reviewer");
        expect(stage2Reviewer?.prompt).toContain("coder-output-s1");
        expect(stage2Reviewer?.prompt).toContain("ui-ux-output-s1");
        expect(stage2Reviewer?.prompt).toContain("Verification gates after Stage 2: PASSED (1/1)");
      }),
  );

  it.effect(
    "launchGoalWithWorktree provisions an isolated worktree based on worktreeRequested boolean rather than prompt prose",
    () =>
      Effect.gen(function* () {
        let provisionedCalls = 0;
        const launchedStrategies: Array<string> = [];

        const layer = HarnessPipelineService.makeLayerForTest({
          provisionWorktree: (input) =>
            Effect.sync(() => {
              provisionedCalls += 1;
              return {
                branch: `t3/goal-${provisionedCalls}`,
                worktreePath: `/tmp/wt/${input.projectId}/${provisionedCalls}`,
              };
            }),
          launchThread: (input) =>
            Effect.sync(() => {
              launchedStrategies.push(input.workspaceStrategy.type);
              return {
                threadId: ThreadId.make(`thread:goal:${launchedStrategies.length}`),
                branch:
                  input.workspaceStrategy.type === "worktree"
                    ? (input.workspaceStrategy.branch ?? null)
                    : null,
                worktreePath:
                  input.workspaceStrategy.type === "worktree"
                    ? (input.workspaceStrategy.worktreePath ?? null)
                    : null,
              };
            }),
        });

        const { isolated, shared } = yield* Effect.gen(function* () {
          const service = yield* HarnessPipelineService.HarnessPipelineService;
          const isolated = yield* service.launchGoalWithWorktree({
            projectId,
            prompt: "Plain prose without any slash or flag",
            worktreeRequested: true,
            baseRef: "main",
          });
          const shared = yield* service.launchGoalWithWorktree({
            projectId,
            prompt: "Please use --worktree in prose only",
            worktreeRequested: false,
          });
          return { isolated, shared };
        }).pipe(Effect.provide(layer));

        expect(provisionedCalls).toBe(1);
        expect(launchedStrategies).toEqual(["worktree", "root"]);
        expect(isolated.worktreeIsolated).toBe(true);
        expect(isolated.worktreePath).toBe(`/tmp/wt/${projectId}/1`);
        expect(isolated.branch).toBe("t3/goal-1");
        expect(shared.worktreeIsolated).toBe(false);
        expect(shared.worktreePath).toBeNull();
        expect(shared.branch).toBeNull();
      }),
  );

  it.effect(
    "runModelRace runs candidates in isolated worktrees, scores gates + diff + duration, picks winner, and promotes winner",
    () =>
      Effect.gen(function* () {
        const promoted: Array<{ raceId: string; winnerThreadId: ThreadId }> = [];

        const layer = HarnessPipelineService.makeLayerForTest({
          provisionWorktree: (input) =>
            Effect.succeed({
              branch: `race/${input.branchHint ?? "cand"}`,
              worktreePath: `/tmp/race/${input.branchHint ?? "cand"}`,
            }),
          launchThread: (input) =>
            Effect.succeed({
              threadId: ThreadId.make(`thread:${input.modelSelection?.model ?? "unknown"}`),
              branch:
                input.workspaceStrategy.type === "worktree"
                  ? (input.workspaceStrategy.branch ?? null)
                  : null,
              worktreePath:
                input.workspaceStrategy.type === "worktree"
                  ? (input.workspaceStrategy.worktreePath ?? null)
                  : null,
            }),
          runVerificationGates: (input) =>
            Effect.sync(() => {
              const failing = input.cwd.includes("c-fail");
              return {
                passed: !failing,
                totalDurationMs: 10,
                results: [
                  {
                    id: "test",
                    label: "Test",
                    command: "vp test run",
                    status: failing ? ("failed" as const) : ("passed" as const),
                    exitCode: failing ? 1 : 0,
                    durationMs: 10,
                    output: failing ? "failed" : "passed",
                  },
                ],
              };
            }),
          readDiffStats: (input) =>
            Effect.sync(() => {
              if (input.worktreePath.includes("c-small")) {
                return { filesChanged: 1, insertions: 8, deletions: 2 };
              }
              if (input.worktreePath.includes("c-large")) {
                return { filesChanged: 6, insertions: 120, deletions: 40 };
              }
              return { filesChanged: 1, insertions: 2, deletions: 1 };
            }),
          promoteBranch: (input) =>
            Effect.sync(() => {
              promoted.push({ raceId: input.raceId, winnerThreadId: input.winner.threadId });
            }),
        });

        const { summary, promotion } = yield* Effect.gen(function* () {
          const service = yield* HarnessPipelineService.HarnessPipelineService;
          const summary = yield* service.runModelRace({
            raceId: "race-1",
            projectId,
            prompt: "Implement feature X",
            baseRef: "origin/main",
            verificationGates: [
              { id: "test", label: "Test", command: "vp test run", enabled: true },
            ],
            candidates: [
              { candidateId: "c-fail", providerInstanceId: "codex", model: "model-fail" },
              { candidateId: "c-large", providerInstanceId: "claudeAgent", model: "model-large" },
              { candidateId: "c-small", providerInstanceId: "antigravity", model: "model-small" },
            ],
          });
          const promotion = yield* service.promoteWinner({
            raceId: summary.raceId,
            winnerThreadId: summary.recommendedWinnerThreadId!,
          });
          return { summary, promotion };
        }).pipe(Effect.provide(layer));

        expect(summary.candidates).toHaveLength(3);
        expect(summary.recommendedWinnerThreadId).toBe(ThreadId.make("thread:model-small"));
        expect(promotion).toEqual({
          raceId: "race-1",
          winnerThreadId: ThreadId.make("thread:model-small"),
          branch: "race/race-1-c-small",
          worktreePath: "/tmp/race/race-1-c-small",
          promoted: true,
        });
        expect(promoted).toEqual([
          { raceId: "race-1", winnerThreadId: ThreadId.make("thread:model-small") },
        ]);
      }),
  );

  it("pickRecommendedRaceWinner prefers passing gates, then smaller diff, then faster duration", () => {
    const base: Omit<
      HarnessRaceCandidateScore,
      | "candidateId"
      | "threadId"
      | "verificationPassed"
      | "passedGates"
      | "insertions"
      | "deletions"
      | "durationMs"
    > = {
      providerInstanceId: "codex",
      model: "test",
      branch: "b",
      worktreePath: "/tmp/wt",
      totalGates: 2,
      filesChanged: 1,
      error: null,
    };

    const winner = HarnessPipelineService.pickRecommendedRaceWinner([
      {
        ...base,
        candidateId: "1",
        threadId: ThreadId.make("t1"),
        verificationPassed: false,
        passedGates: 2,
        insertions: 1,
        deletions: 0,
        durationMs: 10,
      },
      {
        ...base,
        candidateId: "2",
        threadId: ThreadId.make("t2"),
        verificationPassed: true,
        passedGates: 2,
        insertions: 20,
        deletions: 5,
        durationMs: 100,
      },
      {
        ...base,
        candidateId: "3",
        threadId: ThreadId.make("t3"),
        verificationPassed: true,
        passedGates: 2,
        insertions: 10,
        deletions: 5,
        durationMs: 500,
      },
      {
        ...base,
        candidateId: "4",
        threadId: ThreadId.make("t4"),
        verificationPassed: true,
        passedGates: 2,
        insertions: 10,
        deletions: 5,
        durationMs: 120,
      },
    ]);

    expect(winner).toBe(ThreadId.make("t4"));
  });

  it("parseGitNumstat sums files, insertions, and deletions safely", () => {
    expect(
      HarnessPipelineService.parseGitNumstat(
        "12\t3\tsrc/a.ts\n-\t-\tassets/logo.png\n5\t0\tsrc/b.ts\n",
      ),
    ).toEqual({
      filesChanged: 3,
      insertions: 17,
      deletions: 3,
    });
  });

  it.effect("ThreadForkService.plan supports isolateWorktree anchored at checkpoint ref", () =>
    Effect.gen(function* () {
      const now = DateTime.makeUnsafe("2026-12-20T00:00:00.000Z");
      const sourceThreadId = ThreadId.make("thread:fork-iso-source");
      const targetThreadId = ThreadId.make("thread:fork-iso-target");
      const sourceRunId = RunId.make("run:fork-iso-1");
      const checkpointId = CheckpointId.make("cp:fork-iso-1");
      const checkpointRef = CheckpointRef.make(
        "refs/t3/orchestration-v2/checkpoints/abc/ordinal/1",
      );
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      };

      const sourceThread: OrchestrationV2AppThread = {
        createdBy: "user",
        creationSource: "web",
        id: sourceThreadId,
        projectId,
        title: "Parent",
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection,
        runtimeMode: "full-access",
        interactionMode: "default",
        branch: "feature/parent",
        worktreePath: "/tmp/parent-worktree",
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: null,
          relationshipToParent: null,
          rootThreadId: sourceThreadId,
        },
        forkedFrom: null,
        createdAt: now,
        updatedAt: now,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        lastVisitedAt: null,
        deletedAt: null,
      };

      const sourceRun: OrchestrationV2Run = {
        id: sourceRunId,
        threadId: sourceThreadId,
        ordinal: 1,
        providerInstanceId: ProviderInstanceId.make("codex"),
        modelSelection,
        providerThreadId: null,
        userMessageId: "message:1" as OrchestrationV2Run["userMessageId"],
        rootNodeId: null,
        activeAttemptId: null,
        status: "completed",
        queuePosition: null,
        requestedAt: now,
        startedAt: now,
        completedAt: now,
        checkpointId,
        contextHandoffId: null,
      };

      const checkpoint: Pick<OrchestrationV2Checkpoint, "id" | "runId" | "ref" | "status"> = {
        id: checkpointId,
        runId: sourceRunId,
        ref: checkpointRef,
        status: "ready",
      };

      const forkService = yield* ThreadForkService.ThreadForkServiceV2;
      const isolatedPlan = yield* forkService.plan({
        sourceProjection: {
          thread: sourceThread,
          checkpoints: [checkpoint as OrchestrationV2Checkpoint],
        },
        sourceRun,
        sourceProviderThread: undefined,
        canonicalSourcePoint: {
          threadId: sourceThreadId,
          runId: sourceRunId,
          checkpointId,
        },
        transferId: ContextTransferId.make("transfer:iso"),
        targetThreadId,
        isolateWorktree: true,
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
      });

      expect(isolatedPlan.targetThread.worktreePath).toBeNull();
      expect(isolatedPlan.targetThread.branch).toBeNull();
      expect(isolatedPlan.isolatedWorktree).toEqual({
        strategy: "worktree",
        sourceWorktreePath: "/tmp/parent-worktree",
        sourceBranch: "feature/parent",
        baseRef: checkpointRef,
        checkpointId,
      });

      const defaultPlan = yield* forkService.plan({
        sourceProjection: { thread: sourceThread },
        sourceRun,
        sourceProviderThread: undefined,
        canonicalSourcePoint: { threadId: sourceThreadId, runId: sourceRunId },
        transferId: ContextTransferId.make("transfer:default"),
        targetThreadId: ThreadId.make("thread:fork-default-target"),
        createdBy: "user",
        creationSource: "web",
        createdAt: now,
      });

      expect(defaultPlan.targetThread.worktreePath).toBe("/tmp/parent-worktree");
      expect(defaultPlan.targetThread.branch).toBe("feature/parent");
      expect(defaultPlan.isolatedWorktree).toBeUndefined();
    }).pipe(Effect.provide(ThreadForkService.layer)),
  );

  it("evaluateAntigravityAutonomyPolicy enforces deny and ask rules on execute permission requests", () => {
    const policy = {
      enabled: true,
      denyCommandPatterns: ["rm\\s+-rf"],
      askCommandPatterns: ["git\\s+push"],
      restrictWritesToWorkspace: false,
      blockPrivateNetworkHttp: false,
    };

    expect(evaluateAntigravityAutonomyPolicy("rm -rf /tmp/x", policy)).toEqual({
      decision: "deny",
      matchedPattern: "rm\\s+-rf",
    });
    expect(evaluateAntigravityAutonomyPolicy("git push origin main", policy)).toEqual({
      decision: "ask",
      matchedPattern: "git\\s+push",
    });

    const makeExecRequest = (commandLine: string) =>
      ({
        sessionId: "s1",
        toolCall: {
          toolCallId: "tc1",
          kind: "execute",
          title: "Run command",
          rawInput: { CommandLine: commandLine },
        },
        options: [],
      }) as Parameters<typeof antigravityPermissionDisposition>[1];

    expect(
      antigravityPermissionDisposition(
        { runtimeMode: "full-access", cwd: "/tmp/repo" },
        makeExecRequest("rm -rf /tmp/x"),
        policy,
      ),
    ).toBe("deny");

    expect(
      antigravityPermissionDisposition(
        { runtimeMode: "full-access", cwd: "/tmp/repo" },
        makeExecRequest("git push origin main"),
        policy,
      ),
    ).toBe("ask");

    expect(
      antigravityPermissionDisposition(
        { runtimeMode: "full-access", cwd: "/tmp/repo" },
        makeExecRequest("pnpm test"),
        policy,
      ),
    ).toBe("allow");
  });
});
