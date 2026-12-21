import {
  MilestoneId,
  ProjectId,
  RunId,
  TaskBacklogError,
  ThreadId,
  TrimmedNonEmptyString,
  USAGE_CONTRACT_VERSION,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import type * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AutomationDeliveryService from "./AutomationDeliveryService.ts";
import * as VerificationLoopService from "../orchestration-v2/VerificationLoopService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as UsageService from "../usage/UsageService.ts";
import * as CostBudgetGuard from "../workspace/CostBudgetGuard.ts";
import * as TaskBacklogService from "./TaskBacklogService.ts";

const makeSqlLayer = () => SqlitePersistence.layerMemory;

describe("TaskBacklogService", () => {
  it.effect("enqueues, lists by priority/FIFO with filters, and cancels queued/blocked tasks", () =>
    Effect.gen(function* () {
      const sqlLayer = makeSqlLayer();
      const serviceLayer = TaskBacklogService.makeLayerForTest().pipe(Layer.provideMerge(sqlLayer));

      yield* Effect.gen(function* () {
        const svc = yield* TaskBacklogService.TaskBacklogService;
        const projA = ProjectId.make("project-a");
        const projB = ProjectId.make("project-b");

        const low = yield* svc.enqueue({
          projectId: projA,
          title: TrimmedNonEmptyString.make("Low priority"),
          prompt: TrimmedNonEmptyString.make("Run low task"),
          priority: 20,
        });
        yield* TestClock.adjust("10 millis");
        const high = yield* svc.enqueue({
          projectId: projA,
          title: TrimmedNonEmptyString.make("High priority"),
          prompt: TrimmedNonEmptyString.make("Run high task"),
          priority: 90,
          useWorktree: false,
          verificationRequired: false,
        });
        yield* TestClock.adjust("10 millis");
        const other = yield* svc.enqueue({
          projectId: projB,
          title: TrimmedNonEmptyString.make("Other project"),
          prompt: TrimmedNonEmptyString.make("Run other task"),
        });

        expect(other.priority).toBe(50);
        expect(other.useWorktree).toBe(true);
        expect(other.verificationRequired).toBe(true);
        expect(other.status).toBe("queued");

        const all = yield* svc.list();
        expect(all.items.map((item) => item.id)).toEqual([high.id, other.id, low.id]);

        const projAOnly = yield* svc.list({ projectId: projA });
        expect(projAOnly.items.map((item) => item.id)).toEqual([high.id, low.id]);

        const cancelled = yield* svc.cancel({ id: low.id });
        expect(cancelled.cancelled).toBe(true);
        expect(cancelled.item?.status).toBe("cancelled");

        // Cancelling an already-cancelled task is a no-op.
        const secondCancel = yield* svc.cancel({ id: low.id });
        expect(secondCancel.cancelled).toBe(false);
        expect(secondCancel.item?.status).toBe("cancelled");

        const missingCancel = yield* svc.cancel({
          id: TrimmedNonEmptyString.make("backlog:missing"),
        });
        expect(missingCancel).toEqual({ cancelled: false, item: null });

        const queuedOnly = yield* svc.list({ status: "queued" });
        expect(queuedOnly.items.map((item) => item.id)).toEqual([high.id, other.id]);
      }).pipe(Effect.provide(serviceLayer));
    }),
  );

  it.effect(
    "respects maxConcurrentQueueRuns = 2, workspaceStrategy, dependencies, and failed/cancelled blocking",
    () =>
      Effect.gen(function* () {
        const sqlLayer = makeSqlLayer();
        const launched: Array<{
          readonly id: string;
          readonly threadId: ThreadId;
          readonly strategy: ThreadLaunchService.ThreadLaunchWorkspaceStrategy;
        }> = [];
        let seq = 0;

        const serviceLayer = TaskBacklogService.makeLayerForTest({
          launchTask: ({ item, workspaceStrategy }) =>
            Effect.sync(() => {
              seq += 1;
              const threadId = ThreadId.make(`thread-${seq}`);
              launched.push({ id: item.id, threadId, strategy: workspaceStrategy });
              return { threadId };
            }),
        }).pipe(Layer.provideMerge(sqlLayer));

        yield* Effect.gen(function* () {
          const svc = yield* TaskBacklogService.TaskBacklogService;
          const projectId = ProjectId.make("project-drain");

          const first = yield* svc.enqueue({
            projectId,
            title: TrimmedNonEmptyString.make("Task 1"),
            prompt: TrimmedNonEmptyString.make("Prompt 1"),
            priority: 80,
            useWorktree: true,
          });
          const second = yield* svc.enqueue({
            projectId,
            title: TrimmedNonEmptyString.make("Task 2"),
            prompt: TrimmedNonEmptyString.make("Prompt 2"),
            priority: 70,
            useWorktree: false,
          });
          const third = yield* svc.enqueue({
            projectId,
            title: TrimmedNonEmptyString.make("Task 3"),
            prompt: TrimmedNonEmptyString.make("Prompt 3"),
            priority: 60,
          });
          const blockedByMissing = yield* svc.enqueue({
            projectId,
            title: TrimmedNonEmptyString.make("Blocked missing"),
            prompt: TrimmedNonEmptyString.make("Prompt 4"),
            priority: 95,
            dependsOn: [TrimmedNonEmptyString.make("backlog:nonexistent")],
          });
          const cancelledDep = yield* svc.enqueue({
            projectId,
            title: TrimmedNonEmptyString.make("Cancelled dep"),
            prompt: TrimmedNonEmptyString.make("Prompt 5"),
          });
          yield* svc.cancel({ id: cancelledDep.id });

          const blockedByCancelled = yield* svc.enqueue({
            projectId,
            title: TrimmedNonEmptyString.make("Blocked cancelled"),
            prompt: TrimmedNonEmptyString.make("Prompt 6"),
            priority: 90,
            dependsOn: [cancelledDep.id],
          });

          const count = yield* svc.drainOnce();
          expect(count).toBe(2);
          expect(launched).toHaveLength(2);
          expect(launched[0]).toEqual({
            id: first.id,
            threadId: ThreadId.make("thread-1"),
            strategy: { type: "worktree", baseRef: "main", startFromOrigin: true },
          });
          expect(launched[1]).toEqual({
            id: second.id,
            threadId: ThreadId.make("thread-2"),
            strategy: { type: "root" },
          });

          // Third stays queued due to maxConcurrentQueueRuns = 2.
          const afterDrain = yield* svc.list();
          const byId = new Map(afterDrain.items.map((item) => [item.id, item]));
          expect(byId.get(first.id)?.status).toBe("running");
          expect(byId.get(second.id)?.status).toBe("running");
          expect(byId.get(third.id)?.status).toBe("queued");
          expect(byId.get(blockedByMissing.id)?.status).toBe("blocked");
          expect(byId.get(blockedByCancelled.id)?.status).toBe("blocked");

          // Second drain while 2 are running dispatches 0 more.
          expect(yield* svc.drainOnce()).toBe(0);
        }).pipe(Effect.provide(serviceLayer));
      }),
  );

  it.effect(
    "startWorker transitions running tasks on thread.run_settled, notifies digest, unblocks dependents, and polls periodically",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const sqlLayer = makeSqlLayer();
          const digests: Array<{ readonly id: string; readonly outcome: "completed" | "failed" }> =
            [];
          const firstSettled = yield* Deferred.make<void>();
          const secondSettled = yield* Deferred.make<void>();
          const childLaunched = yield* Deferred.make<void>();
          const pollLaunched = yield* Deferred.make<void>();
          let seq = 0;

          const baseLayer = Layer.mergeAll(sqlLayer, MilestoneHub.layer);
          const serviceLayer = TaskBacklogService.makeLayerForTest({
            pollInterval: "5 seconds",
            launchTask: ({ item }) =>
              Effect.gen(function* () {
                seq += 1;
                const threadId = ThreadId.make(`thread-${seq}`);
                if (item.title === "Dependent task") {
                  yield* Deferred.succeed(childLaunched, undefined);
                }
                if (item.title === "Polled task") {
                  yield* Deferred.succeed(pollLaunched, undefined);
                }
                return { threadId };
              }),
            notifyDigest: ({ item, outcome }) =>
              Effect.gen(function* () {
                digests.push({ id: item.id, outcome });
                if (digests.length === 1) {
                  yield* Deferred.succeed(firstSettled, undefined);
                } else if (digests.length === 2) {
                  yield* Deferred.succeed(secondSettled, undefined);
                }
              }),
          }).pipe(Layer.provideMerge(baseLayer));

          yield* Effect.gen(function* () {
            const svc = yield* TaskBacklogService.TaskBacklogService;
            const hub = yield* MilestoneHub.MilestoneHub;
            const projectId = ProjectId.make("project-worker");

            const rootTask = yield* svc.enqueue({
              projectId,
              title: TrimmedNonEmptyString.make("Root task"),
              prompt: TrimmedNonEmptyString.make("Do root work"),
              priority: 90,
            });
            const failTask = yield* svc.enqueue({
              projectId,
              title: TrimmedNonEmptyString.make("Failing task"),
              prompt: TrimmedNonEmptyString.make("Will fail"),
              priority: 80,
            });
            const dependentTask = yield* svc.enqueue({
              projectId,
              title: TrimmedNonEmptyString.make("Dependent task"),
              prompt: TrimmedNonEmptyString.make("Needs root"),
              priority: 70,
              dependsOn: [rootTask.id],
            });
            const doomedDependent = yield* svc.enqueue({
              projectId,
              title: TrimmedNonEmptyString.make("Doomed dependent"),
              prompt: TrimmedNonEmptyString.make("Needs failing"),
              priority: 60,
              dependsOn: [failTask.id],
            });

            yield* svc.startWorker();
            // Yield once so initial drain launches rootTask (thread-1) and failTask (thread-2).
            yield* Effect.yieldNow;

            yield* hub.publish({
              id: MilestoneId.make("m-root-done"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:01.000Z",
              projectId,
              threadId: ThreadId.make("thread-1"),
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-1"),
              outcome: "completed",
            });
            yield* Deferred.await(firstSettled);
            yield* Deferred.await(childLaunched);

            yield* hub.publish({
              id: MilestoneId.make("m-fail-done"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:02.000Z",
              projectId,
              threadId: ThreadId.make("thread-2"),
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-2"),
              outcome: "failed",
            });
            yield* Deferred.await(secondSettled);

            // Allow follow-up drain after failTask settles to mark doomedDependent blocked.
            yield* svc.drainOnce();

            const afterSettle = yield* svc.list();
            const byId = new Map(afterSettle.items.map((item) => [item.id, item]));
            expect(byId.get(rootTask.id)?.status).toBe("completed");
            expect(byId.get(failTask.id)?.status).toBe("failed");
            expect(byId.get(dependentTask.id)?.status).toBe("running");
            expect(byId.get(doomedDependent.id)?.status).toBe("blocked");
            expect(digests).toEqual([
              { id: rootTask.id, outcome: "completed" },
              { id: failTask.id, outcome: "failed" },
            ]);

            // Periodic poll picks up newly enqueued task after pollInterval elapses.
            const polled = yield* svc.enqueue({
              projectId,
              title: TrimmedNonEmptyString.make("Polled task"),
              prompt: TrimmedNonEmptyString.make("Picked up by timer"),
            });
            yield* TestClock.adjust("5 seconds");
            yield* Deferred.await(pollLaunched);
            const polledRow = (yield* svc.list()).items.find((item) => item.id === polled.id);
            expect(polledRow?.status).toBe("running");
          }).pipe(Effect.provide(serviceLayer));
        }),
      ),
  );

  it.effect("blocks launch when CostBudgetGuard reports hard limit exceeded", () =>
    Effect.gen(function* () {
      const sqlLayer = makeSqlLayer();
      const settingsLayer = ServerSettings.ServerSettingsService.layerTest({
        costBudget: {
          enabled: true,
          monthlyHardLimitUsd: 50,
          monthlySoftLimitUsd: 40,
          enforceHardLimit: true,
        },
      });
      const usageLayer = Layer.mock(UsageService.UsageService)({
        readSummary: (input) =>
          Effect.succeed({
            contractVersion: USAGE_CONTRACT_VERSION,
            readAt: "2026-12-20T00:00:00.000Z",
            timeZone: input.timeZone,
            sinceDay: input.sinceDay,
            untilDay: input.untilDay,
            buckets: [
              {
                day: input.untilDay,
                provider: "claude",
                model: "claude-test",
                totals: {
                  uncachedInputTokens: 1000,
                  cachedInputTokens: 0,
                  cacheCreationTokens: 0,
                  outputTokens: 500,
                  reasoningTokens: 0,
                },
                costUsd: 75,
                cacheSavingsUsd: 0,
                costSource: "modelPriced",
                records: 1,
                unpricedRecords: 0,
                sessions: 1,
              },
            ],
            sources: [],
            pricing: {
              status: "fresh",
              source: "test",
              fetchedAt: null,
              knownModels: 0,
            },
            scanDurationMs: 1,
          }),
      });
      const budgetLayer = CostBudgetGuard.layer.pipe(
        Layer.provide(Layer.mergeAll(settingsLayer, usageLayer)),
      );
      let launchCalls = 0;
      const serviceLayer = TaskBacklogService.makeLayerForTest({
        launchTask: () =>
          Effect.sync(() => {
            launchCalls += 1;
            return { threadId: ThreadId.make("thread-should-not-launch") };
          }),
      }).pipe(Layer.provideMerge(Layer.mergeAll(sqlLayer, budgetLayer)));

      yield* Effect.gen(function* () {
        const svc = yield* TaskBacklogService.TaskBacklogService;
        const item = yield* svc.enqueue({
          projectId: ProjectId.make("project-budget"),
          title: TrimmedNonEmptyString.make("Budget blocked task"),
          prompt: TrimmedNonEmptyString.make("Should stay queued"),
        });

        const launched = yield* svc.drainOnce();
        expect(launched).toBe(0);
        expect(launchCalls).toBe(0);
        const list = yield* svc.list();
        expect(list.items[0]?.id).toBe(item.id);
        expect(list.items[0]?.status).toBe("queued");
      }).pipe(Effect.provide(serviceLayer));
    }),
  );

  it.effect("marks task failed and invokes digest when launcher fails", () =>
    Effect.gen(function* () {
      const sqlLayer = makeSqlLayer();
      const digests: Array<{ readonly id: string; readonly outcome: "completed" | "failed" }> = [];
      const serviceLayer = TaskBacklogService.makeLayerForTest({
        launchTask: () =>
          Effect.fail(new TaskBacklogError({ message: "Worktree provisioning exploded" })),
        notifyDigest: ({ item, outcome }) =>
          Effect.sync(() => {
            digests.push({ id: item.id, outcome });
          }),
      }).pipe(Layer.provideMerge(sqlLayer));

      yield* Effect.gen(function* () {
        const svc = yield* TaskBacklogService.TaskBacklogService;
        const item = yield* svc.enqueue({
          projectId: ProjectId.make("project-fail"),
          title: TrimmedNonEmptyString.make("Broken launch"),
          prompt: TrimmedNonEmptyString.make("Fail immediately"),
        });

        const launched = yield* svc.drainOnce();
        expect(launched).toBe(0);
        const rows = yield* svc.list();
        expect(rows.items[0]?.status).toBe("failed");
        expect(rows.items[0]?.error).toContain("Worktree provisioning exploded");
        expect(digests).toEqual([{ id: item.id, outcome: "failed" }]);
      }).pipe(Effect.provide(serviceLayer));
    }),
  );

  it.effect(
    "drives verificationRequired items through verifying -> dispatched_fix -> passed/exhausted and routes delivery through AutomationDeliveryService",
    () =>
      Effect.gen(function* () {
        const sqlLayer = makeSqlLayer();
        const projectId = ProjectId.make("project-verify");
        const passedDeferred = yield* Deferred.make<void>();
        const exhaustedDeferred = yield* Deferred.make<void>();
        const deliveries: Array<{ readonly backlogItemId?: string; readonly status: string }> = [];
        const loopCalls: Array<{ readonly threadId: string; readonly runId: string }> = [];
        const hubLayer = MilestoneHub.layer;

        const verificationLayer = Layer.mock(VerificationLoopService.VerificationLoopService)({
          evaluateSettledRun: (input) =>
            Effect.sync(() => {
              loopCalls.push({ threadId: input.threadId, runId: input.runId });
              if (input.runId === "run-fix-1") {
                return { status: "dispatched_fix" as const, retryAttempt: 1, maxAutoFixRetries: 2 };
              }
              if (input.runId === "run-fix-2") {
                return { status: "passed" as const };
              }
              return { status: "exhausted" as const, retriesUsed: 2, maxAutoFixRetries: 2 };
            }),
        });

        const deliveryLayer = Layer.mock(AutomationDeliveryService.AutomationDeliveryService)({
          deliverRunOutcome: (input) =>
            Effect.sync(() => {
              deliveries.push({
                ...(input.backlogItemId === undefined
                  ? {}
                  : { backlogItemId: input.backlogItemId }),
                status: input.status,
              });
              return {
                deliveredTargets: ["in_app"] as const,
                nextHash: "hash-backlog-1",
                milestoneEmitted: true,
              };
            }).pipe(
              Effect.tap(() =>
                input.status === "succeeded"
                  ? Deferred.succeed(passedDeferred, undefined)
                  : Deferred.succeed(exhaustedDeferred, undefined),
              ),
            ),
        });

        let seq = 0;
        const serviceLayer = TaskBacklogService.makeLayerForTest({
          launchTask: () =>
            Effect.sync(() => {
              seq += 1;
              return { threadId: ThreadId.make(`thread-verify-${seq}`) };
            }),
        }).pipe(
          Layer.provideMerge(Layer.mergeAll(sqlLayer, hubLayer, verificationLayer, deliveryLayer)),
        );

        yield* Effect.scoped(
          Effect.gen(function* () {
            const svc = yield* TaskBacklogService.TaskBacklogService;
            const hub = yield* MilestoneHub.MilestoneHub;
            yield* svc.startWorker();

            const itemPass = yield* svc.enqueue({
              projectId,
              title: TrimmedNonEmptyString.make("Verified task passes"),
              prompt: TrimmedNonEmptyString.make("Fix and verify"),
              priority: 90,
              verificationRequired: true,
              delivery: { targets: [{ kind: "in_app" }] },
              hookChainDepth: 1,
            });
            const itemExhausted = yield* svc.enqueue({
              projectId,
              title: TrimmedNonEmptyString.make("Verified task exhausts"),
              prompt: TrimmedNonEmptyString.make("Cannot fix"),
              priority: 50,
              verificationRequired: true,
              delivery: { targets: [{ kind: "in_app" }] },
              hookChainDepth: 2,
            });

            // Wait briefly for event-driven drainSignal (no poll timer needed).
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            const initial = yield* svc.list();
            expect(initial.items.find((i) => i.id === itemPass.id)?.status).toBe("running");
            expect(initial.items.find((i) => i.id === itemPass.id)?.hookChainDepth).toBe(1);
            expect(initial.items.find((i) => i.id === itemExhausted.id)?.status).toBe("running");

            yield* hub.publish({
              id: MilestoneId.make("m-verify-1"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:01.000Z",
              projectId,
              threadId: ThreadId.make("thread-verify-1"),
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-fix-1"),
              outcome: "completed",
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            expect((yield* svc.list()).items.find((i) => i.id === itemPass.id)?.status).toBe(
              "verifying",
            );

            yield* hub.publish({
              id: MilestoneId.make("m-verify-2"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:02.000Z",
              projectId,
              threadId: ThreadId.make("thread-verify-1"),
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-fix-2"),
              outcome: "completed",
            });
            yield* Deferred.await(passedDeferred);
            expect((yield* svc.list()).items.find((i) => i.id === itemPass.id)?.status).toBe(
              "completed",
            );

            yield* hub.publish({
              id: MilestoneId.make("m-verify-3"),
              type: "thread.run_settled",
              occurredAt: "2026-12-20T00:00:03.000Z",
              projectId,
              threadId: ThreadId.make("thread-verify-2"),
              parentThreadId: null,
              actor: { type: "agent" },
              isSubagentChild: false,
              runId: RunId.make("run-fix-3"),
              outcome: "completed",
            });
            yield* Deferred.await(exhaustedDeferred);
            const finalExhausted = (yield* svc.list()).items.find((i) => i.id === itemExhausted.id);
            expect(finalExhausted?.status).toBe("failed");
            expect(finalExhausted?.error).toContain("auto-fix retries");
            expect(loopCalls).toHaveLength(3);
            expect(deliveries).toEqual([
              { backlogItemId: itemPass.id, status: "succeeded" },
              { backlogItemId: itemExhausted.id, status: "failed" },
            ]);
          }).pipe(Effect.provide(serviceLayer)),
        );
      }),
  );
});
