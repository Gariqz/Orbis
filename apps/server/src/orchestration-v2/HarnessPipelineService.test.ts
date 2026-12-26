import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CheckpointId,
  CheckpointRef,
  ContextTransferId,
  MessageId,
  MilestoneId,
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
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as HarnessPipelineService from "./HarnessPipelineService.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadForkService from "./ThreadForkService.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";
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

  it.effect(
    "runModelRace awaits candidate completion before running verification gates and handles non-completed outcomes",
    () =>
      Effect.gen(function* () {
        const events: Array<string> = [];
        const gateStartedFor: Array<string> = [];
        const allowSettle = yield* Deferred.make<void>();

        const layer = HarnessPipelineService.makeLayerForTest({
          provisionWorktree: (input) =>
            Effect.succeed({
              branch: `race/${input.branchHint ?? "cand"}`,
              worktreePath: `/tmp/race/${input.branchHint ?? "cand"}`,
            }),
          launchThread: (input) =>
            Effect.sync(() => {
              const model = input.modelSelection?.model ?? "unknown";
              events.push(`launch:${model}`);
              return {
                threadId: ThreadId.make(`thread:${model}`),
                runId: RunId.make(`run:${model}`),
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
          awaitThreadSettled: ({ threadId }) =>
            Effect.gen(function* () {
              yield* Deferred.await(allowSettle);
              events.push(`settled:${threadId}`);
              if (threadId === ThreadId.make("thread:model-timeout")) {
                return {
                  settled: false,
                  outcome: "timed_out" as const,
                  summary: "Timed out",
                };
              }
              return {
                settled: true,
                outcome: "completed" as const,
                summary: "Done",
              };
            }),
          runVerificationGates: (input) =>
            Effect.sync(() => {
              events.push(`gates:${input.cwd}`);
              gateStartedFor.push(input.cwd);
              return {
                passed: true,
                totalDurationMs: 5,
                results: input.commands.map((cmd) => ({
                  id: cmd.id,
                  label: cmd.label,
                  command: cmd.command,
                  status: "passed" as const,
                  exitCode: 0,
                  durationMs: 5,
                  output: "ok",
                })),
              };
            }),
        });

        const summary = yield* Effect.gen(function* () {
          const service = yield* HarnessPipelineService.HarnessPipelineService;
          const fiber = yield* service
            .runModelRace({
              raceId: "race-await",
              projectId,
              prompt: "Implement feature Y",
              baseRef: "main",
              verificationGates: [
                { id: "test", label: "Test", command: "vp test run", enabled: true },
              ],
              candidates: [
                { candidateId: "c-ok", providerInstanceId: "codex", model: "model-ok" },
                {
                  candidateId: "c-timeout",
                  providerInstanceId: "claudeAgent",
                  model: "model-timeout",
                },
              ],
            })
            .pipe(Effect.forkChild);

          // Yield microtasks so launchThread runs; verification gates must NOT have started yet.
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          expect(gateStartedFor).toEqual([]);

          yield* Deferred.succeed(allowSettle, undefined);
          return yield* Fiber.join(fiber);
        }).pipe(Effect.provide(layer));

        expect(events.indexOf("settled:thread:model-ok")).toBeLessThan(
          events.indexOf("gates:/tmp/race/race-await-c-ok"),
        );
        expect(gateStartedFor).toEqual(["/tmp/race/race-await-c-ok"]);
        const timedOutCandidate = summary.candidates.find((c) => c.candidateId === "c-timeout");
        expect(timedOutCandidate?.verificationPassed).toBe(false);
        expect(timedOutCandidate?.error).toContain("timed out");
        expect(summary.recommendedWinnerThreadId).toBe(ThreadId.make("thread:model-ok"));
      }),
  );

  it.effect(
    "runCrossModelReview picks a different provider family, feeds blind diff, and parses JSON or fails closed on non-JSON",
    () =>
      Effect.gen(function* () {
        const prompts: Array<string> = [];
        const selectedModels: Array<ModelSelection | null | undefined> = [];
        let nextReviewerOutput =
          '```json\n{"verdict":"reject","findings":[{"file":"src/app.ts","line":42,"severity":"high","evidence":"Missing null check"}]}\n```';

        const layer = HarnessPipelineService.makeLayerForTest({
          getAvailableModels: () =>
            Effect.succeed([
              { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
              {
                instanceId: ProviderInstanceId.make("claudeAgent"),
                model: "claude-sonnet-4-5",
              },
            ]),
          dispatchRole: (input) =>
            Effect.sync(() => {
              prompts.push(input.prompt);
              selectedModels.push(input.role?.modelSelection);
              return {
                threadId: ThreadId.make("thread:cross-review"),
                roleId: input.roleId,
                summary: nextReviewerOutput,
                ok: true,
              };
            }),
        });

        const { structuredResult, fallbackResult } = yield* Effect.gen(function* () {
          const service = yield* HarnessPipelineService.HarnessPipelineService;
          const structuredResult = yield* service.runCrossModelReview({
            projectId,
            authorModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            diff: "diff --git a/src/app.ts b/src/app.ts\n+const x = foo.bar;",
            taskCriteria: "Ensure foo is null-checked",
          });

          nextReviewerOutput = "Looks sketchy, probably broken around foo.bar without JSON";
          const fallbackResult = yield* service.runCrossModelReview({
            projectId,
            authorModelSelection: {
              instanceId: ProviderInstanceId.make("codex"),
              model: "gpt-5.4",
            },
            diff: "diff --git a/src/app.ts b/src/app.ts\n+const x = foo.bar;",
          });
          return { structuredResult, fallbackResult };
        }).pipe(Effect.provide(layer));

        expect(structuredResult.differentFamilySelected).toBe(true);
        expect(structuredResult.authorProviderFamily).toBe("openai");
        expect(structuredResult.reviewerProviderFamily).toBe("anthropic");
        expect(structuredResult.reviewerModelSelection).toEqual({
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-sonnet-4-5",
        });
        expect(structuredResult.verdict).toBe("reject");
        expect(structuredResult.parseFallback).toBe(false);
        expect(structuredResult.findings).toEqual([
          {
            file: "src/app.ts",
            line: 42,
            severity: "high",
            evidence: "Missing null check",
          },
        ]);
        expect(prompts[0]).toContain("diff --git a/src/app.ts b/src/app.ts");
        expect(prompts[0]).toContain("Ensure foo is null-checked");
        expect(prompts[0]).toContain("No author rationale or explanation is provided");

        expect(fallbackResult.verdict).toBe("reject");
        expect(fallbackResult.parseFallback).toBe(true);
        expect(fallbackResult.findings).toHaveLength(1);
        expect(fallbackResult.findings[0]?.severity).toBe("high");
        expect(fallbackResult.findings[0]?.evidence).toContain("fail-closed");
      }),
  );

  it.effect(
    "HarnessPipelineService.layer honors role.isolation, awaits MilestoneHub thread.run_settled, and promotes winner branch with git",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

          const repoDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-harness-promote-" });
          const runGit = (cwd: string, args: ReadonlyArray<string>) =>
            spawner.string(ChildProcess.make("git", args, { cwd }));

          yield* runGit(repoDir, ["init", "-b", "main"]);
          yield* runGit(repoDir, ["config", "user.email", "test@example.com"]);
          yield* runGit(repoDir, ["config", "user.name", "Test User"]);
          yield* fs.writeFileString(path.join(repoDir, "README.md"), "base\n");
          yield* runGit(repoDir, ["add", "."]);
          yield* runGit(repoDir, ["commit", "-m", "initial"]);

          const wtDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-harness-wt-" });
          yield* fs.remove(wtDir, { recursive: true, force: true });
          yield* runGit(repoDir, ["worktree", "add", "-b", "race/winner-branch", wtDir, "main"]);
          yield* fs.writeFileString(path.join(wtDir, "feature.txt"), "winner change\n");
          yield* runGit(wtDir, ["add", "."]);
          yield* runGit(wtDir, ["commit", "-m", "winner commit"]);

          const launchedStrategies: Array<ThreadLaunchService.ThreadLaunchWorkspaceStrategy> = [];
          const dispatchedThreadId = ThreadId.make("thread:live-role-1");
          const dispatchedRunId = RunId.make("run:live-role-1");
          const now = DateTime.makeUnsafe("2026-12-20T00:00:00.000Z");

          const mockProjectStore = Layer.mock(ProjectStore.ProjectStoreV2)({
            get: () =>
              Effect.succeed(
                Option.some({
                  id: projectId,
                  name: "Harness Test",
                  workspaceRoot: repoDir,
                  createdAt: now,
                  updatedAt: now,
                } as never),
              ),
          });
          const mockProjectionStore = Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadRecords: () =>
              Effect.succeed({
                thread: { id: dispatchedThreadId } as never,
                runs: [
                  {
                    id: dispatchedRunId,
                    threadId: dispatchedThreadId,
                    ordinal: 1,
                    status: "running",
                    userMessageId: MessageId.make("msg:1"),
                  } as never,
                ],
                messages: [
                  {
                    id: MessageId.make("msg:assistant:1"),
                    threadId: dispatchedThreadId,
                    runId: dispatchedRunId,
                    turnId: null,
                    role: "assistant",
                    text: "Implemented in isolated worktree.",
                    createdAt: now,
                    updatedAt: now,
                  } as never,
                ],
                turnItems: [],
                providerTurns: [],
              }),
          });
          const mockThreadLaunch = Layer.mock(ThreadLaunchService.ThreadLaunchService)({
            launch: (input) =>
              Effect.sync(() => {
                launchedStrategies.push(input.workspaceStrategy);
                return {
                  threadId: dispatchedThreadId,
                  resumed: false,
                  projection: {
                    thread: {
                      id: dispatchedThreadId,
                      branch: input.workspaceStrategy.type === "worktree" ? "t3/role-wt" : null,
                      worktreePath: input.workspaceStrategy.type === "worktree" ? wtDir : null,
                    },
                    runs: [{ id: dispatchedRunId, status: "running" }],
                  } as never,
                };
              }),
          });
          const mockGitWorkflow = Layer.mock(GitWorkflowService.GitWorkflowService)({
            createWorktree: () =>
              Effect.succeed({
                worktree: { path: wtDir, refName: "race/winner-branch" },
              } as never),
            listLocalBranchNames: () => Effect.succeed(["main", "race/winner-branch"]),
            currentBranch: () => Effect.succeed("main"),
            switchRef: () => Effect.succeed({ branch: "main" } as never),
            invalidateStatus: () => Effect.void,
          });

          const layer = HarnessPipelineService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                MilestoneHub.layer,
                mockProjectStore,
                mockProjectionStore,
                mockThreadLaunch,
                mockGitWorkflow,
              ),
            ),
          );

          const fullLayer = Layer.merge(layer, MilestoneHub.layer);

          yield* Effect.gen(function* () {
            const service = yield* HarnessPipelineService.HarnessPipelineService;
            const hub = yield* MilestoneHub.MilestoneHub;

            // Start a single-stage pipeline where role has isolation="worktree"
            const pipelineFiber = yield* service
              .runPipeline({
                projectId,
                pipelineId: "custom",
                prompt: "Do work",
                pipelines: [
                  {
                    id: "custom",
                    name: "Custom",
                    description: "Custom",
                    stages: [{ roles: ["coder"], interactionMode: "default", summary: "Build" }],
                  },
                ],
                roles: [
                  {
                    id: "coder" as never,
                    name: "Coder",
                    description: "Coder",
                    modelSelection: null,
                    interactionMode: "default",
                    isolation: "worktree",
                    instructions: "",
                    color: "info",
                    enabled: true,
                  },
                ],
              })
              .pipe(Effect.forkChild);

            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            yield* hub.publish({
              id: MilestoneId.make("m:role:1"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:01.000Z",
              projectId,
              threadId: dispatchedThreadId,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: dispatchedRunId,
              outcome: "completed",
            });

            const pipelineResult = yield* Fiber.join(pipelineFiber);
            expect(launchedStrategies[0]).toEqual({ type: "worktree", baseRef: "HEAD" });
            expect(pipelineResult.passed).toBe(true);
            expect(pipelineResult.stages[0]?.dispatches[0]?.summary).toBe(
              "Implemented in isolated worktree.",
            );

            // Now race + promote winner with real git ff-only merge!
            const raceFiber = yield* service
              .runModelRace({
                raceId: "git-race-1",
                projectId,
                prompt: "Race",
                baseRef: "main",
                candidates: [{ candidateId: "c1", providerInstanceId: "codex", model: "gpt-5.4" }],
              })
              .pipe(Effect.forkChild);

            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            yield* hub.publish({
              id: MilestoneId.make("m:race:1"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:02.000Z",
              projectId,
              threadId: dispatchedThreadId,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: dispatchedRunId,
              outcome: "completed",
            });

            const raceSummary = yield* Fiber.join(raceFiber);
            const promoted = yield* service.promoteWinner({
              raceId: raceSummary.raceId,
              winnerThreadId: raceSummary.recommendedWinnerThreadId!,
            });
            expect(promoted.promoted).toBe(true);
            expect(yield* fs.exists(path.join(repoDir, "feature.txt"))).toBe(true);
          }).pipe(Effect.provide(fullLayer));
        }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
      ),
  );
});
