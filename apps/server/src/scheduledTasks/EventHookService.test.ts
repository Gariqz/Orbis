import { MilestoneId, ProjectId, RunId, ThreadId, TrimmedNonEmptyString } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import Migration127TaskBacklog from "../persistence/Migrations/127_TaskBacklog.ts";
import * as EventHookService from "./EventHookService.ts";
import * as TaskBacklogService from "./TaskBacklogService.ts";

const makeSqlLayer = () => {
  const sqliteLayer = NodeSqliteClient.layer({ filename: ":memory:" });
  return Layer.effectDiscard(Migration127TaskBacklog).pipe(
    Layer.provideMerge(sqliteLayer),
    Layer.orDie,
  );
};

describe("EventHookService", () => {
  it.effect("lists, upserts, updates in-place, and removes hooks", () =>
    Effect.gen(function* () {
      const sqlLayer = makeSqlLayer();
      const serviceLayer = EventHookService.makeLayerForTest().pipe(Layer.provideMerge(sqlLayer));

      yield* Effect.gen(function* () {
        const svc = yield* EventHookService.EventHookService;
        const projA = ProjectId.make("proj-hook-a");
        const projB = ProjectId.make("proj-hook-b");

        const created = yield* svc.upsert({
          projectId: projA,
          kind: "pr.ci_failed",
          enabled: true,
          promptTemplate: TrimmedNonEmptyString.make("Fix CI on #{{prNumber}}: {{summary}}"),
          useWorktree: true,
        });
        expect(created.enabled).toBe(true);
        expect(created.useWorktree).toBe(true);

        const updated = yield* svc.upsert({
          id: created.id,
          projectId: projA,
          kind: "pr.ci_failed",
          enabled: false,
          promptTemplate: TrimmedNonEmptyString.make("Updated prompt {{summary}}"),
          useWorktree: false,
        });
        expect(updated.id).toBe(created.id);
        expect(updated.createdAt).toBe(created.createdAt);
        expect(updated.enabled).toBe(false);
        expect(updated.useWorktree).toBe(false);

        yield* TestClock.adjust("10 millis");
        const second = yield* svc.upsert({
          projectId: projB,
          kind: "run.settled",
          enabled: true,
          promptTemplate: TrimmedNonEmptyString.make("Review {{threadId}}"),
        });

        expect((yield* svc.list()).hooks.map((h) => h.id)).toEqual([created.id, second.id]);
        expect((yield* svc.list({ projectId: projA })).hooks.map((h) => h.id)).toEqual([
          created.id,
        ]);

        expect(yield* svc.remove({ id: created.id })).toEqual({ deleted: true });
        expect(yield* svc.remove({ id: created.id })).toEqual({ deleted: false });
        expect((yield* svc.list()).hooks.map((h) => h.id)).toEqual([second.id]);
      }).pipe(Effect.provide(serviceLayer));
    }),
  );

  it.effect(
    "maps milestone & direct events onto EventHookKind, interpolates template vars, and deduplicates repeat events",
    () =>
      Effect.gen(function* () {
        const sqlLayer = makeSqlLayer();
        const backlogLayer = TaskBacklogService.makeLayerForTest().pipe(
          Layer.provideMerge(sqlLayer),
        );
        const serviceLayer = EventHookService.layer.pipe(
          Layer.provideMerge(Layer.mergeAll(sqlLayer, backlogLayer)),
        );

        yield* Effect.gen(function* () {
          const hooks = yield* EventHookService.EventHookService;
          const backlog = yield* TaskBacklogService.TaskBacklogService;
          const proj = ProjectId.make("proj-events");
          const otherProj = ProjectId.make("proj-other");

          yield* hooks.upsert({
            projectId: proj,
            kind: "pr.ci_failed",
            enabled: true,
            promptTemplate: TrimmedNonEmptyString.make(
              "Fix PR #{{prNumber}} from {{threadId}}: {{summary}}",
            ),
            useWorktree: true,
          });
          yield* hooks.upsert({
            projectId: proj,
            kind: "pr.merged",
            enabled: true,
            promptTemplate: TrimmedNonEmptyString.make("Post-merge verify PR #{{prNumber}}"),
            useWorktree: false,
          });
          yield* hooks.upsert({
            projectId: proj,
            kind: "pr.review_requested",
            enabled: false,
            promptTemplate: TrimmedNonEmptyString.make("Disabled review hook"),
          });
          yield* hooks.upsert({
            projectId: proj,
            kind: "issue.assigned",
            enabled: true,
            promptTemplate: TrimmedNonEmptyString.make("Handle issue: {{summary}}"),
          });
          yield* hooks.upsert({
            projectId: otherProj,
            kind: "pr.ci_failed",
            enabled: true,
            promptTemplate: TrimmedNonEmptyString.make("Should not trigger for proj"),
          });

          const ciFailedEvent = {
            id: MilestoneId.make("evt-ci-1"),
            type: "pr.watch_wake" as const,
            occurredAt: "2026-12-20T01:00:00.000Z",
            projectId: proj,
            threadId: ThreadId.make("thread-pr-42"),
            parentThreadId: null,
            actor: { type: "system" as const },
            isSubagentChild: false,
            pullRequests: [{ host: "github.com", repository: "me/app", number: 42 }],
            outcome: "failed" as const,
            summary: "#42: unit tests failed",
            watchEnded: false,
          };

          const firstRun = yield* hooks.handleEvent(ciFailedEvent);
          expect(firstRun).toHaveLength(1);
          expect(firstRun[0]?.prompt).toBe("Fix PR #42 from thread-pr-42: #42: unit tests failed");
          expect(firstRun[0]?.useWorktree).toBe(true);

          // Repeat of the exact same event id must be deduplicated.
          const duplicateRun = yield* hooks.handleEvent(ciFailedEvent);
          expect(duplicateRun).toEqual([]);

          // Unrelated checks-passed wake should not trigger pr.merged/pr.ci_failed/pr.review_requested.
          const passedWake = yield* hooks.handleEvent({
            ...ciFailedEvent,
            id: MilestoneId.make("evt-passed-1"),
            outcome: "completed",
            summary: "#42: checks passed",
          });
          expect(passedWake).toEqual([]);

          // Merged wake fires pr.merged hook.
          const mergedRun = yield* hooks.handleEvent({
            ...ciFailedEvent,
            id: MilestoneId.make("evt-merged-1"),
            outcome: "completed",
            summary: "#42: PR merged to main",
            watchEnded: true,
          });
          expect(mergedRun).toHaveLength(1);
          expect(mergedRun[0]?.prompt).toBe("Post-merge verify PR #42");
          expect(mergedRun[0]?.useWorktree).toBe(false);

          // Disabled pr.review_requested hook must not fire.
          const reviewWake = yield* hooks.handleEvent({
            ...ciFailedEvent,
            id: MilestoneId.make("evt-review-1"),
            outcome: "updated",
            summary: "#42: review requested from @alice",
          });
          expect(reviewWake).toEqual([]);

          // Direct issue.assigned event fires issue.assigned hook.
          const issueRun = yield* hooks.handleEvent({
            kind: "issue.assigned",
            projectId: proj,
            eventId: "issue-99",
            summary: "ENG-99 Fix backlog race",
          });
          expect(issueRun).toHaveLength(1);
          expect(issueRun[0]?.prompt).toBe("Handle issue: ENG-99 Fix backlog race");

          expect((yield* backlog.list({ projectId: proj })).items).toHaveLength(3);
          expect((yield* backlog.list({ projectId: otherProj })).items).toEqual([]);
        }).pipe(Effect.provide(serviceLayer));
      }),
  );

  it.effect("startMilestoneSubscriber listens to MilestoneHub and ignores subagent children", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sqlLayer = makeSqlLayer();
        const enqueued = yield* Deferred.make<void>();
        const receivedPrompts: Array<string> = [];

        const baseLayer = Layer.mergeAll(sqlLayer, MilestoneHub.layer);
        const backlogLayer = TaskBacklogService.makeLayerForTest().pipe(
          Layer.provideMerge(baseLayer),
        );
        const serviceLayer = EventHookService.makeLayerForTest({
          enqueueTask: (input) =>
            Effect.gen(function* () {
              const backlog = yield* TaskBacklogService.TaskBacklogService;
              const item = yield* backlog.enqueue(input);
              receivedPrompts.push(item.prompt);
              yield* Deferred.succeed(enqueued, undefined);
              return item;
            }).pipe(Effect.provide(backlogLayer)),
        }).pipe(Layer.provideMerge(baseLayer));

        yield* Effect.gen(function* () {
          const hooks = yield* EventHookService.EventHookService;
          const hub = yield* MilestoneHub.MilestoneHub;
          const projectId = ProjectId.make("proj-sub");

          yield* hooks.upsert({
            projectId,
            kind: "run.settled",
            enabled: true,
            promptTemplate: TrimmedNonEmptyString.make("Follow up on {{threadId}}: {{summary}}"),
          });

          yield* hooks.startMilestoneSubscriber();

          // Subagent child milestone must be ignored by MilestoneHub filter.
          yield* hub.publish({
            id: MilestoneId.make("m-child"),
            type: "thread.run_settled",
            occurredAt: "2026-12-20T02:00:00.000Z",
            projectId,
            threadId: ThreadId.make("thread-child"),
            parentThreadId: ThreadId.make("thread-parent"),
            actor: { type: "agent" },
            isSubagentChild: true,
            runId: RunId.make("run-child"),
            outcome: "completed",
          });

          // Root milestone fires the hook once.
          yield* hub.publish({
            id: MilestoneId.make("m-parent"),
            type: "thread.run_settled",
            occurredAt: "2026-12-20T02:00:01.000Z",
            projectId,
            threadId: ThreadId.make("thread-parent"),
            parentThreadId: null,
            actor: { type: "agent" },
            isSubagentChild: false,
            runId: RunId.make("run-parent"),
            outcome: "completed",
          });

          yield* Deferred.await(enqueued);
          expect(receivedPrompts).toEqual([
            "Follow up on thread-parent: Thread run run-parent completed.",
          ]);
        }).pipe(Effect.provide(serviceLayer));
      }),
    ),
  );
});
