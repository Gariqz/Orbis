import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointId,
  CheckpointRef,
  CheckpointScopeId,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_VERIFICATION_GATES,
  MessageId,
  MilestoneId,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  ProjectId,
  ProviderThreadId,
  RunId,
  type ServerSettings as ServerSettingsValue,
  ThreadId,
  TrimmedNonEmptyString,
  type VerificationGateCommand,
  type VerificationGateRunResult,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as RepoMapService from "../workspace/RepoMapService.ts";
import * as VerificationRunner from "../workspace/VerificationRunner.ts";
import {
  buildVerificationFollowUpPrompt,
  isTestFilePath,
  makeLayerForTest,
  VerificationLoopService,
  type VerificationCheckpointRefInfo,
  type VerificationLoopExhaustedEvent,
  type VerificationLoopThreadContext,
  type VerificationRegressionTestWarningEvent,
} from "./VerificationLoopService.ts";

const PROJECT_ID = ProjectId.make("project-verify-1");
const THREAD_ID = ThreadId.make("thread-verify-1");

const TEST_GATES: ReadonlyArray<VerificationGateCommand> = [
  { id: "test", label: "Unit Tests", command: "vp test run", enabled: true },
  {
    id: "visual",
    label: "Visual Home",
    command: ".orbis/actual/home.png",
    baselinePath: ".orbis/baselines/home.png",
    kind: "visual",
    enabled: true,
  },
];

function makeSettings(
  overrides?: Partial<ServerSettingsValue["verificationGates"]>,
): ServerSettingsValue {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    verificationGates: {
      ...DEFAULT_VERIFICATION_GATES,
      enabled: true,
      autoRunAfterBuild: true,
      maxAutoFixRetries: 2,
      commands: [...TEST_GATES],
      ...overrides,
    },
  };
}

function makeThreadContext(options?: {
  readonly runId?: RunId;
  readonly userMessageId?: MessageId;
  readonly interactionMode?: "default" | "plan";
  readonly parentThreadId?: ThreadId | null;
  readonly relationshipToParent?: "fork" | "subagent" | null;
  readonly sideChat?: boolean;
  readonly threadPolicy?: { readonly enabled: boolean; readonly maxAutoFixRetries?: number };
  readonly runPolicy?: { readonly enabled: boolean; readonly maxAutoFixRetries?: number };
  readonly checkpoint?: VerificationCheckpointRefInfo | null;
}): VerificationLoopThreadContext {
  const runId = options?.runId ?? RunId.make("run-1");
  const userMessageId = options?.userMessageId ?? MessageId.make("user-msg-1");
  const parentThreadId = options?.parentThreadId ?? null;
  const relationshipToParent = options?.relationshipToParent ?? null;
  return {
    thread: {
      id: THREAD_ID,
      projectId: PROJECT_ID,
      interactionMode: options?.interactionMode ?? "default",
      worktreePath: "/tmp/worktree-verify",
      archivedAt: null,
      deletedAt: null,
      lineage: {
        parentThreadId,
        relationshipToParent,
        rootThreadId: parentThreadId ?? THREAD_ID,
        ...(options?.sideChat !== undefined ? { sideChat: options.sideChat } : {}),
      },
      delegatedFrom: undefined,
      ...(options?.threadPolicy !== undefined ? { verificationPolicy: options.threadPolicy } : {}),
    },
    run: {
      id: runId,
      status: "completed",
      userMessageId,
      ...(options?.runPolicy !== undefined ? { verificationPolicy: options.runPolicy } : {}),
    },
    latestRun: {
      id: runId,
      status: "completed",
      userMessageId,
    },
    cwd: "/tmp/worktree-verify",
    ...(options?.checkpoint !== undefined ? { checkpoint: options.checkpoint } : {}),
  };
}

function makeFailResult(
  output = "FAIL src/app.test.ts > expected true",
): VerificationGateRunResult {
  return {
    passed: false,
    totalDurationMs: 25,
    results: [
      {
        id: "test",
        label: "Unit Tests",
        command: "vp test run",
        status: "failed",
        exitCode: 1,
        durationMs: 15,
        output,
      },
      {
        id: "visual",
        label: "Visual Home",
        command: ".orbis/actual/home.png",
        status: "failed",
        exitCode: 1,
        durationMs: 10,
        output: "Visual diff 12.40% exceeds max 1%",
        diffImagePath: ".orbis/baselines/home.diff.png",
      },
    ],
  };
}

function makePassResult(): VerificationGateRunResult {
  return {
    passed: true,
    totalDurationMs: 10,
    results: [
      {
        id: "test",
        label: "Unit Tests",
        command: "vp test run",
        status: "passed",
        exitCode: 0,
        durationMs: 5,
        output: "ok",
      },
      {
        id: "visual",
        label: "Visual Home",
        command: ".orbis/actual/home.png",
        status: "passed",
        exitCode: 0,
        durationMs: 5,
        output: "0% diff",
      },
    ],
  };
}

describe("VerificationLoopService", () => {
  it("builds bounded follow-up prompts with failing stdout/stderr and visual diff path", () => {
    const hugeOutput = `${"A".repeat(3_000)}TAIL_MARKER`;
    const prompt = buildVerificationFollowUpPrompt({
      results: makeFailResult(hugeOutput).results,
      retryAttempt: 1,
      maxRetries: 2,
    });

    expect(prompt).toContain("auto-fix attempt 1 of 2");
    expect(prompt).toContain("Unit Tests [test]");
    expect(prompt).toContain("...[truncated]...");
    expect(prompt).toContain("TAIL_MARKER");
    expect(prompt).toContain("Visual diff image: .orbis/baselines/home.diff.png");
    expect(prompt.length).toBeLessThanOrEqual(12_000);
  });

  it.effect(
    "auto-dispatches fixes up to maxAutoFixRetries, invokes onExhausted, and resets on pass or new user prompt",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          let currentContext = makeThreadContext({
            runId: RunId.make("run-user-1"),
            userMessageId: MessageId.make("msg-user-1"),
          });
          let nextGateResult: VerificationGateRunResult = makeFailResult();
          const dispatched =
            yield* Queue.unbounded<
              Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>
            >();
          const exhaustedEvents = yield* Queue.unbounded<VerificationLoopExhaustedEvent>();
          const domainEvents = yield* Queue.unbounded<OrchestrationV2DomainEvent>();

          const layer = makeLayerForTest({
            getSettings: () => Effect.succeed(makeSettings({ maxAutoFixRetries: 2 })),
            getThreadContext: () => Effect.succeed(currentContext),
            runGates: () => Effect.succeed(nextGateResult),
            dispatch: (command) => Queue.offer(dispatched, command),
            onExhausted: (event) => Queue.offer(exhaustedEvents, event),
            domainEvents: Stream.fromQueue(domainEvents),
          }).pipe(Layer.provideMerge(MilestoneHub.layer));

          yield* Effect.gen(function* () {
            const service = yield* VerificationLoopService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* service.startMilestoneSubscriber;

            // 1. Initial user turn fails gates -> dispatches retry 1/2.
            yield* hub.publish({
              id: MilestoneId.make("m-1"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:01.000Z",
              projectId: PROJECT_ID,
              threadId: THREAD_ID,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-user-1"),
              outcome: "completed",
            });
            const fix1 = yield* Queue.take(dispatched);
            expect(fix1.text).toContain("auto-fix attempt 1 of 2");
            expect(fix1.text).toContain("Visual diff image: .orbis/baselines/home.diff.png");
            expect(fix1.createdBy).toBe("agent");
            expect(fix1.creationSource).toBe("server");

            // 2. Fix turn 1 settles and still fails -> dispatches retry 2/2.
            currentContext = makeThreadContext({
              runId: RunId.make("run-fix-1"),
              userMessageId: fix1.messageId,
            });
            yield* hub.publish({
              id: MilestoneId.make("m-2"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:02.000Z",
              projectId: PROJECT_ID,
              threadId: THREAD_ID,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-fix-1"),
              outcome: "completed",
            });
            const fix2 = yield* Queue.take(dispatched);
            expect(fix2.text).toContain("auto-fix attempt 2 of 2");

            // 3. Fix turn 2 settles and still fails -> retries exhausted -> notifies onExhausted.
            currentContext = makeThreadContext({
              runId: RunId.make("run-fix-2"),
              userMessageId: fix2.messageId,
            });
            yield* hub.publish({
              id: MilestoneId.make("m-3"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:03.000Z",
              projectId: PROJECT_ID,
              threadId: THREAD_ID,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-fix-2"),
              outcome: "completed",
            });
            const exhausted = yield* Queue.take(exhaustedEvents);
            expect(exhausted.retriesUsed).toBe(2);
            expect(exhausted.maxAutoFixRetries).toBe(2);
            expect(exhausted.failingGates).toHaveLength(2);
            expect(yield* Queue.size(dispatched)).toBe(0);

            // 4. Brand-new user prompt resets retry counter and succeeds on retry after pass.
            yield* Queue.offer(domainEvents, {
              type: "run.created",
              threadId: THREAD_ID,
              payload: {
                id: RunId.make("run-user-2"),
                userMessageId: MessageId.make("msg-user-2"),
              },
            } as never);
            currentContext = makeThreadContext({
              runId: RunId.make("run-user-2"),
              userMessageId: MessageId.make("msg-user-2"),
            });
            yield* hub.publish({
              id: MilestoneId.make("m-4"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:04.000Z",
              projectId: PROJECT_ID,
              threadId: THREAD_ID,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-user-2"),
              outcome: "completed",
            });
            const fixAfterReset = yield* Queue.take(dispatched);
            expect(fixAfterReset.text).toContain("auto-fix attempt 1 of 2");

            // 5. Passing verification resets counter so another failure gets attempt 1 of 2 again.
            nextGateResult = makePassResult();
            currentContext = makeThreadContext({
              runId: RunId.make("run-fix-pass"),
              userMessageId: fixAfterReset.messageId,
            });
            const passOutcome = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-fix-pass"),
              outcome: "completed",
            });
            expect(passOutcome.status).toBe("passed");

            nextGateResult = makeFailResult();
            currentContext = makeThreadContext({
              runId: RunId.make("run-after-pass"),
              userMessageId: MessageId.make("verification-loop:continued"),
            });
            const postPassOutcome = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-after-pass"),
              outcome: "completed",
            });
            expect(postPassOutcome).toEqual({
              status: "dispatched_fix",
              retryAttempt: 1,
              maxAutoFixRetries: 2,
            });
          }).pipe(Effect.provide(layer));
        }),
      ),
  );

  it.effect(
    "enforces per-thread in-flight guard and skips non-root, plan-mode, and disabled runs",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const gateStarted = yield* Deferred.make<void>();
          const releaseGate = yield* Deferred.make<void>();
          let gateCalls = 0;

          const layer = makeLayerForTest({
            getSettings: () => Effect.succeed(makeSettings({ autoRunAfterBuild: false })),
            getThreadContext: (_threadId, runId) => {
              if (runId === RunId.make("run-plan")) {
                return Effect.succeed(
                  makeThreadContext({
                    runId,
                    interactionMode: "plan",
                    runPolicy: { enabled: true, maxAutoFixRetries: 1 },
                  }),
                );
              }
              if (runId === RunId.make("run-side")) {
                return Effect.succeed(
                  makeThreadContext({
                    runId,
                    sideChat: true,
                    runPolicy: { enabled: true, maxAutoFixRetries: 1 },
                  }),
                );
              }
              if (runId === RunId.make("run-disabled")) {
                return Effect.succeed(makeThreadContext({ runId }));
              }
              return Effect.succeed(
                makeThreadContext({
                  runId,
                  runPolicy: { enabled: true, maxAutoFixRetries: 9 },
                }),
              );
            },
            runGates: () =>
              Effect.gen(function* () {
                gateCalls += 1;
                yield* Deferred.succeed(gateStarted, undefined);
                yield* Deferred.await(releaseGate);
                return makeFailResult();
              }),
            dispatch: () => Effect.void,
          }).pipe(Layer.provideMerge(MilestoneHub.layer));

          yield* Effect.gen(function* () {
            const service = yield* VerificationLoopService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* service.startMilestoneSubscriber;

            expect(
              (yield* service.evaluateSettledRun({
                threadId: THREAD_ID,
                runId: RunId.make("run-plan"),
                outcome: "completed",
              })).status,
            ).toBe("skipped");

            expect(
              (yield* service.evaluateSettledRun({
                threadId: THREAD_ID,
                runId: RunId.make("run-side"),
                outcome: "completed",
              })).status,
            ).toBe("skipped");

            expect(
              (yield* service.evaluateSettledRun({
                threadId: THREAD_ID,
                runId: RunId.make("run-disabled"),
                outcome: "completed",
              })).status,
            ).toBe("skipped");
            expect(gateCalls).toBe(0);

            // Publish two back-to-back events on the same thread; second must skip via in-flight guard.
            yield* hub.publish({
              id: MilestoneId.make("m-inflight-1"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:05.000Z",
              projectId: PROJECT_ID,
              threadId: THREAD_ID,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-policy-1"),
              outcome: "completed",
            });
            yield* Deferred.await(gateStarted);

            yield* hub.publish({
              id: MilestoneId.make("m-inflight-2"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:06.000Z",
              projectId: PROJECT_ID,
              threadId: THREAD_ID,
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-policy-2"),
              outcome: "completed",
            });
            expect(gateCalls).toBe(1);

            yield* Deferred.succeed(releaseGate, undefined);

            // Policy maxAutoFixRetries=9 is clamped to 5.
            const directResult = yield* service.evaluateSettledRun({
              threadId: ThreadId.make(TrimmedNonEmptyString.make("thread-verify-2")),
              runId: RunId.make("run-policy-clamp"),
              outcome: "completed",
            });
            expect(directResult).toEqual({
              status: "dispatched_fix",
              retryAttempt: 1,
              maxAutoFixRetries: 5,
            });
          }).pipe(Effect.provide(layer));
        }),
      ),
  );

  it.effect(
    "rolls back to the better checkpoint when a retry increases failing gates or introduces regressions",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const bestCheckpoint: VerificationCheckpointRefInfo = {
            checkpointId: CheckpointId.make("cp-best"),
            scopeId: CheckpointScopeId.make("scope-1"),
            providerThreadId: ProviderThreadId.make("pt-1"),
            ref: CheckpointRef.make("refs/t3/orchestration-v2/checkpoints/cp-best"),
          };
          const regressedCheckpoint: VerificationCheckpointRefInfo = {
            checkpointId: CheckpointId.make("cp-regressed"),
            scopeId: CheckpointScopeId.make("scope-1"),
            providerThreadId: ProviderThreadId.make("pt-1"),
            ref: CheckpointRef.make("refs/t3/orchestration-v2/checkpoints/cp-regressed"),
          };

          let currentCtx = makeThreadContext({
            runId: RunId.make("run-initial"),
            userMessageId: MessageId.make("user-msg-heal"),
            checkpoint: bestCheckpoint,
          });
          let nextGateResult: VerificationGateRunResult = {
            passed: false,
            totalDurationMs: 10,
            results: [
              {
                id: "test",
                label: "Unit Tests",
                command: "vp test run",
                status: "passed",
                exitCode: 0,
                durationMs: 5,
                output: "ok",
              },
              {
                id: "visual",
                label: "Visual Home",
                command: ".orbis/actual/home.png",
                status: "failed",
                exitCode: 1,
                durationMs: 5,
                output: "visual diff 5%",
              },
            ],
          };

          const rollbackCalls: Array<CheckpointId> = [];
          const exhaustedEvents: Array<VerificationLoopExhaustedEvent> = [];
          let dispatchCalls = 0;

          const layer = makeLayerForTest({
            getSettings: () => Effect.succeed(makeSettings({ maxAutoFixRetries: 3 })),
            getThreadContext: () => Effect.succeed(currentCtx),
            runGates: () => Effect.succeed(nextGateResult),
            dispatch: () =>
              Effect.sync(() => {
                dispatchCalls += 1;
              }),
            rollbackToCheckpoint: ({ checkpoint }) =>
              Effect.sync(() => {
                rollbackCalls.push(checkpoint.checkpointId);
                return true;
              }),
            onExhausted: (event) =>
              Effect.sync(() => {
                exhaustedEvents.push(event);
              }),
          }).pipe(Layer.provideMerge(MilestoneHub.layer));

          yield* Effect.gen(function* () {
            const service = yield* VerificationLoopService;

            // 1. Initial attempt fails 1 gate ("visual"), "test" passes -> dispatches retry 1.
            const first = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-initial"),
              outcome: "completed",
            });
            expect(first).toEqual({
              status: "dispatched_fix",
              retryAttempt: 1,
              maxAutoFixRetries: 3,
            });
            expect(dispatchCalls).toBe(1);

            // 2. Retry 1 regresses: now BOTH "test" and "visual" fail (2 failing gates).
            currentCtx = makeThreadContext({
              runId: RunId.make("run-retry-1"),
              userMessageId: MessageId.make("verification-loop:run-initial:retry-1"),
              checkpoint: regressedCheckpoint,
            });
            nextGateResult = makeFailResult();
            const regressed = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-retry-1"),
              outcome: "completed",
            });

            expect(regressed).toEqual({
              status: "rolled_back",
              reason: "regression",
              rolledBack: true,
              rolledBackToCheckpointId: CheckpointId.make("cp-best"),
              retriesUsed: 1,
              previousBestFailingGates: 1,
              currentFailingGates: 2,
            });
            expect(rollbackCalls).toEqual([CheckpointId.make("cp-best")]);
            expect(dispatchCalls).toBe(1);
            expect(exhaustedEvents).toHaveLength(1);
            expect(exhaustedEvents[0]?.summary).toContain("regressed verification");
            expect(exhaustedEvents[0]?.summary).toContain("cp-best");
          }).pipe(Effect.provide(layer));
        }),
      ),
  );

  it.effect(
    "checks changed files on recovered bugfix passes and warns when no test file was modified",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          expect(isTestFilePath("apps/server/src/foo.test.ts")).toBe(true);
          expect(isTestFilePath("apps/web/src/Button.spec.tsx")).toBe(true);
          expect(isTestFilePath("pkg/handler_test.go")).toBe(true);
          expect(isTestFilePath("apps/server/src/foo.ts")).toBe(false);

          let currentCtx = makeThreadContext({
            runId: RunId.make("run-bug-1"),
            userMessageId: MessageId.make("msg-bug-1"),
          });
          let nextGateResult: VerificationGateRunResult = makeFailResult();
          let changedFiles: ReadonlyArray<string> = ["apps/server/src/foo.ts"];
          const warnings: Array<VerificationRegressionTestWarningEvent> = [];

          const layer = makeLayerForTest({
            getSettings: () => Effect.succeed(makeSettings({ maxAutoFixRetries: 2 })),
            getThreadContext: () => Effect.succeed(currentCtx),
            runGates: () => Effect.succeed(nextGateResult),
            dispatch: () => Effect.void,
            readChangedFiles: () => Effect.succeed(changedFiles),
            onRegressionTestWarning: (event) =>
              Effect.sync(() => {
                warnings.push(event);
              }),
          }).pipe(Layer.provideMerge(MilestoneHub.layer));

          yield* Effect.gen(function* () {
            const service = yield* VerificationLoopService;

            // Case A: initial fails, retry passes WITHOUT any test file -> warning emitted.
            expect(
              (yield* service.evaluateSettledRun({
                threadId: THREAD_ID,
                runId: RunId.make("run-bug-1"),
                outcome: "completed",
              })).status,
            ).toBe("dispatched_fix");

            currentCtx = makeThreadContext({
              runId: RunId.make("run-bug-1-fix"),
              userMessageId: MessageId.make("verification-loop:run-bug-1:retry-1"),
            });
            nextGateResult = makePassResult();
            const recoveredNoTest = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-bug-1-fix"),
              outcome: "completed",
            });
            expect(recoveredNoTest.status).toBe("passed");
            if (recoveredNoTest.status === "passed") {
              expect(recoveredNoTest.missingRegressionTest).toBe(true);
              expect(recoveredNoTest.warning).toContain("no modified test file");
            }
            expect(warnings).toHaveLength(1);
            expect(warnings[0]?.changedFiles).toEqual(["apps/server/src/foo.ts"]);

            // Case B: initial fails, retry passes WITH a modified test file -> no warning.
            currentCtx = makeThreadContext({
              runId: RunId.make("run-bug-2"),
              userMessageId: MessageId.make("msg-bug-2"),
            });
            nextGateResult = makeFailResult();
            expect(
              (yield* service.evaluateSettledRun({
                threadId: THREAD_ID,
                runId: RunId.make("run-bug-2"),
                outcome: "completed",
              })).status,
            ).toBe("dispatched_fix");

            currentCtx = makeThreadContext({
              runId: RunId.make("run-bug-2-fix"),
              userMessageId: MessageId.make("verification-loop:run-bug-2:retry-1"),
            });
            nextGateResult = makePassResult();
            changedFiles = ["apps/server/src/foo.ts", "apps/server/src/foo.test.ts"];
            const recoveredWithTest = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-bug-2-fix"),
              outcome: "completed",
            });
            expect(recoveredWithTest).toEqual({ status: "passed" });
            expect(warnings).toHaveLength(1);
          }).pipe(Effect.provide(layer));
        }),
      ),
  );

  it.effect(
    "runs fast_lint gates before targeted_test and full_build and short-circuits on tier failure",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* fs.makeTempDirectoryScoped({
            prefix: "t3code-verification-loop-tiered-",
          });

          const tieredGates: ReadonlyArray<VerificationGateCommand> = [
            {
              id: "build",
              label: "Full Build",
              command: "node -e \"require('node:fs').writeFileSync('build-ran.txt', '1')\"",
              enabled: true,
            },
            {
              id: "test",
              label: "Targeted Test",
              command:
                "node -e \"require('node:fs').writeFileSync('test-ran.txt', '1'); process.exit(1)\"",
              enabled: true,
            },
            {
              id: "lint",
              label: "Fast Lint",
              command:
                "node -e \"if (!require('node:fs').existsSync('lint-ok.txt')) process.exit(1)\"",
              enabled: true,
            },
          ];

          const dispatched: Array<string> = [];
          const rollbackCalls: Array<CheckpointId> = [];
          let currentCtx: VerificationLoopThreadContext = {
            ...makeThreadContext({
              runId: RunId.make("run-tier-1"),
              userMessageId: MessageId.make("msg-tier-1"),
            }),
            cwd,
          };

          const runner = yield* VerificationRunner.VerificationRunner;

          const loopLayer = makeLayerForTest({
            getSettings: () =>
              Effect.succeed(makeSettings({ maxAutoFixRetries: 2, commands: tieredGates })),
            getThreadContext: () => Effect.succeed(currentCtx),
            runTieredVerification: (input) => runner.runTieredVerification(input),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command.text);
              }),
            rollbackToCheckpoint: ({ checkpoint }) =>
              Effect.sync(() => {
                rollbackCalls.push(checkpoint.checkpointId);
                return true;
              }),
          }).pipe(Layer.provideMerge(MilestoneHub.layer));

          yield* Effect.gen(function* () {
            const service = yield* VerificationLoopService;

            // 1. fast_lint fails -> targeted_test and full_build must be skipped.
            const first = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-tier-1"),
              outcome: "completed",
            });
            expect(first).toEqual({
              status: "dispatched_fix",
              retryAttempt: 1,
              maxAutoFixRetries: 2,
            });
            expect(yield* fs.exists(path.join(cwd, "test-ran.txt"))).toBe(false);
            expect(yield* fs.exists(path.join(cwd, "build-ran.txt"))).toBe(false);
            expect(dispatched[0]).toContain("Fast Lint [lint]");
            expect(dispatched[0]).not.toContain("Targeted Test [test]");

            // 2. Fix fast_lint -> targeted_test runs and fails, full_build remains skipped,
            //    and previously-skipped targeted_test must not trigger a false regression rollback.
            yield* fs.writeFileString(path.join(cwd, "lint-ok.txt"), "ok");
            currentCtx = {
              ...makeThreadContext({
                runId: RunId.make("run-tier-2"),
                userMessageId: MessageId.make("verification-loop:run-tier-1:retry-1"),
              }),
              cwd,
            };
            const second = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-tier-2"),
              outcome: "completed",
            });
            expect(second).toEqual({
              status: "dispatched_fix",
              retryAttempt: 2,
              maxAutoFixRetries: 2,
            });
            expect(rollbackCalls).toEqual([]);
            expect(yield* fs.exists(path.join(cwd, "test-ran.txt"))).toBe(true);
            expect(yield* fs.exists(path.join(cwd, "build-ran.txt"))).toBe(false);
            expect(dispatched[1]).toContain("Targeted Test [test]");
            expect(dispatched[1]).not.toContain("Fast Lint [lint]");
          }).pipe(Effect.provide(loopLayer));
        }).pipe(
          Effect.provide(VerificationRunner.layer.pipe(Layer.provideMerge(NodeServices.layer))),
        ),
      ),
  );

  it.effect(
    "enriches fix feedback and exhausted summaries with optional RepoMapService impact radius and never fails if RepoMapService errors",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const cwd = yield* fs.makeTempDirectoryScoped({
            prefix: "t3code-verification-loop-impact-",
          });

          yield* fs.makeDirectory(path.join(cwd, "src"), { recursive: true });
          yield* fs.writeFileString(
            path.join(cwd, "src/core.ts"),
            "export function computePrice(n: number): number { return n; }\n",
          );
          yield* fs.writeFileString(
            path.join(cwd, "src/checkout.ts"),
            'import { computePrice } from "./core.ts";\nexport function runCheckout() { return computePrice(10); }\n',
          );
          yield* fs.writeFileString(
            path.join(cwd, "src/checkout.test.ts"),
            'import { runCheckout } from "./checkout.ts";\nexport const ok = runCheckout();\n',
          );

          const dispatched: Array<string> = [];
          const exhaustedEvents: Array<VerificationLoopExhaustedEvent> = [];
          let currentCtx: VerificationLoopThreadContext = {
            ...makeThreadContext({
              runId: RunId.make("run-impact-1"),
              userMessageId: MessageId.make("msg-impact-1"),
            }),
            cwd,
          };

          const repoMapLayer = RepoMapService.layer.pipe(Layer.provideMerge(NodeServices.layer));
          const loopLayer = makeLayerForTest({
            getSettings: () => Effect.succeed(makeSettings({ maxAutoFixRetries: 1 })),
            getThreadContext: () => Effect.succeed(currentCtx),
            runTieredVerification: () => Effect.succeed(makeFailResult()),
            dispatch: (command) =>
              Effect.sync(() => {
                dispatched.push(command.text);
              }),
            readChangedFiles: () => Effect.succeed(["src/core.ts"]),
            onExhausted: (event) =>
              Effect.sync(() => {
                exhaustedEvents.push(event);
              }),
          }).pipe(Layer.provideMerge(MilestoneHub.layer), Layer.provideMerge(repoMapLayer));

          yield* Effect.gen(function* () {
            const service = yield* VerificationLoopService;

            const first = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-impact-1"),
              outcome: "completed",
            });
            expect(first.status).toBe("dispatched_fix");
            if (first.status === "dispatched_fix") {
              expect(first.impactSummary).toContain("src/checkout.ts");
              expect(first.impactSummary).toContain("computePrice");
            }
            expect(dispatched[0]).toContain("Impact radius for changed files");
            expect(dispatched[0]).toContain("src/checkout.ts");
            expect(dispatched[0]).toContain("computePrice");
            expect(dispatched[0]).toContain("Suggested related tests: src/checkout.test.ts");

            currentCtx = {
              ...makeThreadContext({
                runId: RunId.make("run-impact-2"),
                userMessageId: MessageId.make("verification-loop:run-impact-1:retry-1"),
              }),
              cwd,
            };
            const exhausted = yield* service.evaluateSettledRun({
              threadId: THREAD_ID,
              runId: RunId.make("run-impact-2"),
              outcome: "completed",
            });
            expect(exhausted.status).toBe("exhausted");
            expect(exhaustedEvents).toHaveLength(1);
            expect(exhaustedEvents[0]?.summary).toContain("Impact radius:");
            expect(exhaustedEvents[0]?.summary).toContain("src/checkout.ts");
            expect(exhaustedEvents[0]?.summary).toContain("computePrice");
            expect(exhaustedEvents[0]?.summary).toContain("suggested tests: src/checkout.test.ts");
          }).pipe(Effect.provide(loopLayer));

          // Best-effort guarantee: failing or synchronously throwing RepoMapService must never block verification.
          const brokenRepoMapLayer = Layer.succeed(RepoMapService.RepoMapService, {
            getRepoMap: () => Effect.die("unused"),
            querySubgraph: () => Effect.die("unused"),
            computeImpactRadius: () => {
              throw new Error("boom");
            },
            invalidate: () => Effect.void,
          });
          const resilientDispatched: Array<string> = [];
          const resilientLayer = makeLayerForTest({
            getSettings: () => Effect.succeed(makeSettings({ maxAutoFixRetries: 1 })),
            getThreadContext: () => Effect.succeed(currentCtx),
            runTieredVerification: () => Effect.succeed(makeFailResult()),
            dispatch: (command) =>
              Effect.sync(() => {
                resilientDispatched.push(command.text);
              }),
            readChangedFiles: () => Effect.succeed(["src/core.ts"]),
          }).pipe(Layer.provideMerge(MilestoneHub.layer), Layer.provideMerge(brokenRepoMapLayer));

          currentCtx = {
            ...makeThreadContext({
              runId: RunId.make("run-impact-broken"),
              userMessageId: MessageId.make("msg-impact-broken"),
            }),
            cwd,
          };
          yield* Effect.gen(function* () {
            const service = yield* VerificationLoopService;
            const outcome = yield* service.evaluateSettledRun({
              threadId: ThreadId.make(TrimmedNonEmptyString.make("thread-verify-resilient")),
              runId: RunId.make("run-impact-broken"),
              outcome: "completed",
            });
            expect(outcome).toEqual({
              status: "dispatched_fix",
              retryAttempt: 1,
              maxAutoFixRetries: 1,
            });
            expect(resilientDispatched).toHaveLength(1);
            expect(resilientDispatched[0]).not.toContain("Impact radius");
          }).pipe(Effect.provide(resilientLayer));
        }).pipe(Effect.provide(NodeServices.layer)),
      ),
  );
});
