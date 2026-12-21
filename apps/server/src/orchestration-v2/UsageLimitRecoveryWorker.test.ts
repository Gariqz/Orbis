import { assert, describe, expect, it } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TrimmedNonEmptyString,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type ServerProvider,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import { limitRecoveryCommand } from "./UsageLimitRecoveryWorker.ts";

it.effect("idle sweeps skip SQL until the next wake time or a relevant event", () =>
  Effect.gen(function* () {
    yield* TestClock.setTime(Date.parse("2026-07-01T09:00:00.000Z"));
    const startMs = Date.parse("2026-07-01T09:00:00.000Z");
    const queries = yield* Queue.unbounded<number>();
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const layer = UsageLimitRecoveryWorker.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Scheduler.layer,
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getLimitRecoveryCandidates: () =>
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((nowMs) => Queue.offer(queries, nowMs - startMs)),
                Effect.as([]),
              ),
            // One armed thread resets at 60s.
            getLimitRecoveryWakeAt: (now) =>
              Effect.succeed(
                DateTime.toEpochMillis(now) < startMs + 60_000 ? startMs + 60_000 : null,
              ),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({}),
          Layer.mock(Orchestrator.OrchestratorV2)({
            streamDomainEvents: Stream.fromQueue(events),
          }),
          Layer.mock(ServerSettings.ServerSettingsService)({
            getSettings: Effect.succeed({
              autoResumeLimitedThreads: true,
              snoozeLimitedThreads: false,
            } as never),
            streamChanges: Stream.never,
          }),
        ),
      ),
    );
    yield* Effect.gen(function* () {
      assert.equal(yield* Queue.take(queries), 0);
      // Eleven idle ticks before the recorded wake time, then the wake tick itself.
      yield* TestClock.adjust("60 seconds");
      assert.equal(yield* Queue.take(queries), 60_000);
      yield* Queue.offer(events, {
        type: "turn-item.updated",
        payload: { type: "assistant_message" },
      } as never);
      yield* TestClock.adjust("30 seconds");
      yield* Queue.offer(events, { type: "run.updated", payload: { status: "failed" } } as never);
      yield* TestClock.adjust("5 seconds");
      // A streaming item at 90s does not wake it; the failed run does on the 95s tick.
      assert.equal(yield* Queue.take(queries), 95_000);
    }).pipe(Effect.provide(layer));
  }),
);

const HOUR_MS = 60 * 60 * 1000;
const nowMs = Date.parse("2026-10-19T12:00:00.000Z");

const failedThread = (failedAgoMs: number, resetAgoMs: number) => {
  const failedAt = DateTime.makeUnsafe(nowMs - failedAgoMs);
  const candidate: ProjectionStore.ProjectionLimitRecoveryCandidate = {
    id: ThreadId.make("thread:limited"),
    status: "failed",
    lastErrorClass: "usage_limit",
    usageLimitResetAt: DateTime.formatIso(DateTime.makeUnsafe(nowMs - resetAgoMs)),
    latestRunId: RunId.make("run:limited"),
    latestRunCompletedAt: failedAt,
    updatedAt: failedAt,
    archivedAt: null,
    settledOverride: null,
    pendingRuntimeRequest: null,
    limitRecovery: null,
    snoozedUntil: null,
  };
  return candidate;
};

describe("limitRecoveryCommand arming", () => {
  it("does not freshly arm a failure whose reset passed days ago", () => {
    const thread = failedThread(5 * 24 * HOUR_MS, 4 * 24 * HOUR_MS);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
    assert.isNull(limitRecoveryCommand(thread, true, nowMs, true));
  });

  it("still arms a failure whose reset only just passed", () => {
    const thread = failedThread(6 * HOUR_MS, HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("arms a reset that is exactly 24 hours overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS);
    const arm = limitRecoveryCommand(thread, true, nowMs);
    assert.equal(arm?.type, "thread.metadata.update");
  });

  it("does not arm a reset that is 24 hours and 1ms overdue", () => {
    const thread = failedThread(30 * HOUR_MS, 24 * HOUR_MS + 1);
    assert.isNull(limitRecoveryCommand(thread, true, nowMs));
  });
});

const CODEX_ID = ProviderInstanceId.make("codex");
const CLAUDE_ID = ProviderInstanceId.make("claudeAgent");

function makeProvider(
  instanceId: ProviderInstanceId,
  driver: string,
  models: ReadonlyArray<string>,
): ServerProvider {
  return {
    instanceId,
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-10-19T12:00:00.000Z",
    models: models.map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: null,
    })),
    slashCommands: [],
    skills: [],
  };
}

function makeAppThread(
  id: ThreadId,
  instanceId: ProviderInstanceId,
  model: string,
): OrchestrationV2AppThread {
  const created = DateTime.makeUnsafe(nowMs - HOUR_MS);
  return {
    createdBy: "user",
    creationSource: "web",
    id,
    projectId: ProjectId.make("proj-failover"),
    title: TrimmedNonEmptyString.make("Failover test"),
    providerInstanceId: instanceId,
    modelSelection: {
      instanceId,
      model: TrimmedNonEmptyString.make(model),
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: id,
    },
    forkedFrom: null,
    createdAt: created,
    updatedAt: created,
    archivedAt: null,
    lastVisitedAt: null,
    settledOverride: null,
    settledAt: null,
    deletedAt: null,
  };
}

describe("headless cross-provider quota failover", () => {
  it.effect(
    "switches modelSelection and immediately dispatches continuation, prevents ping-pong, and falls back to timed wait",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(nowMs);
        const threadId = ThreadId.make("thread:limited");
        const providers: ReadonlyArray<ServerProvider> = [
          makeProvider(CODEX_ID, "codex", ["gpt-5.4"]),
          makeProvider(CLAUDE_ID, "claudeAgent", ["claude-sonnet-4-5"]),
        ];

        const dispatchedCommands = yield* Queue.unbounded<OrchestrationV2Command>();
        const armedRecoveries = yield* Queue.unbounded<{
          readonly threadId: ThreadId;
          readonly resetAt: string;
        }>();
        const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();

        let currentInstanceId = CODEX_ID;
        let currentModel = "gpt-5.4";
        let currentRunId = RunId.make("run-1");
        let armedLimitRecovery: ProjectionStore.ProjectionLimitRecoveryCandidate["limitRecovery"] =
          null;
        let autoResumeOnFailover = true;

        const layer = UsageLimitRecoveryWorker.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Scheduler.layer,
              Layer.mock(ProviderRegistry.ProviderRegistry)({
                getProviders: Effect.succeed(providers),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getLimitRecoveryCandidates: () =>
                  Effect.succeed([
                    {
                      ...failedThread(60_000, -30 * 60_000),
                      id: threadId,
                      latestRunId: currentRunId,
                      limitRecovery: armedLimitRecovery,
                    },
                  ]),
                getLimitRecoveryWakeAt: () => Effect.succeed(null),
                findThread: () =>
                  Effect.succeed(makeAppThread(threadId, currentInstanceId, currentModel)),
              }),
              Layer.mock(ThreadManagement.ThreadManagementService)({
                dispatch: (command) =>
                  Queue.offer(dispatchedCommands, command as OrchestrationV2Command).pipe(
                    Effect.as({} as never),
                  ),
              }),
              Layer.mock(Orchestrator.OrchestratorV2)({
                streamDomainEvents: Stream.fromQueue(events),
                autoArmLimitRecovery: (input) =>
                  Effect.gen(function* () {
                    armedLimitRecovery = {
                      runId: input.limitRecovery.runId,
                      resetAt: input.limitRecovery.resetAt,
                      autoResume: input.limitRecovery.autoResume ?? true,
                    };
                    yield* Queue.offer(armedRecoveries, {
                      threadId: input.threadId,
                      resetAt: input.limitRecovery.resetAt,
                    });
                  }),
              }),
              Layer.mock(ServerSettings.ServerSettingsService)({
                getSettings: Effect.sync(() => ({
                  ...DEFAULT_SERVER_SETTINGS,
                  autoResumeLimitedThreads: true,
                  snoozeLimitedThreads: false,
                  quotaFailover: {
                    enabled: true,
                    autoResumeOnFailover,
                    chain: [
                      { instanceId: CLAUDE_ID, model: "claude-sonnet-4-5", enabled: true },
                      { instanceId: CODEX_ID, model: "gpt-5.4", enabled: true },
                    ],
                  },
                })),
                streamChanges: Stream.never,
              }),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          // 1. First sweep fails over from codex:gpt-5.4 -> claudeAgent:claude-sonnet-4-5.
          const switchCmd = yield* Queue.take(dispatchedCommands);
          const resumeCmd = yield* Queue.take(dispatchedCommands);
          expect(switchCmd.type).toBe("thread.model-selection.set");
          if (switchCmd.type === "thread.model-selection.set") {
            expect(switchCmd.modelSelection.instanceId).toBe(CLAUDE_ID);
            expect(switchCmd.modelSelection.model).toBe("claude-sonnet-4-5");
          }
          expect(resumeCmd.type).toBe("message.dispatch");
          if (resumeCmd.type === "message.dispatch") {
            expect(resumeCmd.text).toBe("Continue where you left off.");
            expect(resumeCmd.usageLimitContinuationOfRunId).toBe(RunId.make("run-1"));
          }
          expect(yield* Queue.size(armedRecoveries)).toBe(0);

          // 2. Fallback provider also hits usage_limit on run-2 -> must NOT ping-pong to codex;
          //    instead falls back to timed usageLimitResetAt arming.
          currentInstanceId = CLAUDE_ID;
          currentModel = "claude-sonnet-4-5";
          currentRunId = RunId.make("run-2");
          yield* Queue.offer(events, {
            type: "run.updated",
            threadId,
            payload: { status: "failed" },
          } as never);
          yield* TestClock.adjust("5 seconds");

          const armed = yield* Queue.take(armedRecoveries);
          expect(armed.threadId).toBe(threadId);
          expect(yield* Queue.size(dispatchedCommands)).toBe(0);

          // 3. When autoResumeOnFailover is false, no failover occurs even on a new run.
          autoResumeOnFailover = false;
          currentInstanceId = CODEX_ID;
          currentModel = "gpt-5.4";
          currentRunId = RunId.make("run-3");
          armedLimitRecovery = null;
          yield* Queue.offer(events, {
            type: "run.created",
            threadId,
            payload: { id: currentRunId },
          } as never);
          yield* TestClock.adjust("5 seconds");

          const manualModeArmed = yield* Queue.take(armedRecoveries);
          expect(manualModeArmed.threadId).toBe(threadId);
          expect(yield* Queue.size(dispatchedCommands)).toBe(0);
        }).pipe(Effect.provide(layer));
      }),
  );
});
