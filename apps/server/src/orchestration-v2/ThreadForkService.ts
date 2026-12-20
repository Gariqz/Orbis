import {
  CheckpointId,
  CheckpointRef,
  ContextTransferId,
  OrchestrationV2Actor,
  OrchestrationV2AppThread,
  OrchestrationV2Checkpoint,
  OrchestrationV2ContextSourcePoint,
  OrchestrationV2ContextTransfer,
  OrchestrationV2CreationSource,
  OrchestrationV2ProviderThread,
  OrchestrationV2ProviderTurnTokenUsage,
  OrchestrationV2Run,
  OrchestrationV2ThreadProjection,
  ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export interface ThreadForkIsolatedWorktreePlan {
  readonly strategy: "worktree";
  readonly sourceWorktreePath: string | null;
  readonly sourceBranch: string | null;
  readonly baseRef: CheckpointRef | string | null;
  readonly checkpointId: CheckpointId | null;
}

export interface ThreadForkPlanV2 {
  readonly targetThread: OrchestrationV2AppThread;
  readonly transfer: OrchestrationV2ContextTransfer;
  readonly isolatedWorktree?: ThreadForkIsolatedWorktreePlan | undefined;
}

export class ThreadForkPlanError extends Schema.TaggedError<ThreadForkPlanError>()(
  "ThreadForkPlanError",
  {
    sourceThreadId: ThreadId,
    targetThreadId: ThreadId,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/** waiting means provider-finished with checkpoint capture pending. */
export function isForkableSourceRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "completed" ||
    status === "waiting" ||
    status === "failed" ||
    status === "interrupted" ||
    status === "cancelled"
  );
}

export function forkableSourceRunStatusError(
  run: Pick<OrchestrationV2Run, "id" | "status">,
): string {
  return `Fork source run ${run.id} is ${run.status}; in-progress and rolled-back runs cannot be forked.`;
}

export interface ThreadForkServiceV2Shape {
  readonly plan: (input: {
    readonly sourceProjection: Pick<OrchestrationV2ThreadProjection, "thread"> &
      Partial<Pick<OrchestrationV2ThreadProjection, "checkpoints">>;
    /** Null only for a side chat whose parent has no stable run yet. */
    readonly sourceRun: OrchestrationV2Run | null;
    readonly sourceProviderThread: OrchestrationV2ProviderThread | undefined;
    readonly sourceTokenUsage?: OrchestrationV2ProviderTurnTokenUsage | undefined;
    readonly canonicalSourcePoint: OrchestrationV2ContextSourcePoint;
    readonly transferId: ContextTransferId;
    readonly targetThreadId: ThreadId;
    readonly title?: string;
    readonly sideChat?: boolean;
    readonly isolateWorktree?: boolean;
    readonly checkpointRef?: CheckpointRef | null | undefined;
    readonly sourceCheckpoints?:
      | ReadonlyArray<Pick<OrchestrationV2Checkpoint, "id" | "runId" | "ref" | "status">>
      | undefined;
    readonly createdBy: OrchestrationV2Actor;
    readonly creationSource: OrchestrationV2CreationSource;
    readonly createdAt: DateTime.Utc;
  }) => Effect.Effect<ThreadForkPlanV2, ThreadForkPlanError>;
}

function resolveIsolatedWorktreePlan(input: {
  readonly sourceThread: Pick<OrchestrationV2AppThread, "worktreePath" | "branch">;
  readonly sourceRun: OrchestrationV2Run | null;
  readonly canonicalSourcePoint: OrchestrationV2ContextSourcePoint;
  readonly checkpointRef?: CheckpointRef | null | undefined;
  readonly checkpoints: ReadonlyArray<
    Pick<OrchestrationV2Checkpoint, "id" | "runId" | "ref" | "status">
  >;
}): ThreadForkIsolatedWorktreePlan {
  const targetCheckpointId =
    input.canonicalSourcePoint.checkpointId ?? input.sourceRun?.checkpointId;
  const targetRunId = input.canonicalSourcePoint.runId ?? input.sourceRun?.id;

  const matchedById =
    targetCheckpointId === undefined
      ? undefined
      : input.checkpoints.find((checkpoint) => checkpoint.id === targetCheckpointId);
  const matchedByRun =
    matchedById ??
    (targetRunId === undefined
      ? undefined
      : (input.checkpoints.findLast(
          (checkpoint) => checkpoint.runId === targetRunId && checkpoint.status === "ready",
        ) ?? input.checkpoints.findLast((checkpoint) => checkpoint.runId === targetRunId)));

  const baseRef =
    input.checkpointRef ??
    (matchedByRun?.status === "ready" ? matchedByRun.ref : undefined) ??
    input.sourceThread.branch ??
    null;

  return {
    strategy: "worktree",
    sourceWorktreePath: input.sourceThread.worktreePath,
    sourceBranch: input.sourceThread.branch,
    baseRef,
    checkpointId: matchedByRun?.id ?? targetCheckpointId ?? null,
  };
}

export class ThreadForkServiceV2 extends Context.Service<
  ThreadForkServiceV2,
  ThreadForkServiceV2Shape
>()("t3/orchestration-v2/ThreadForkService/ThreadForkServiceV2") {}

export const layer: Layer.Layer<ThreadForkServiceV2> = Layer.succeed(
  ThreadForkServiceV2,
  ThreadForkServiceV2.of({
    plan: Effect.fn("ThreadForkService.plan")(function* (input) {
      const { sourceRun } = input;
      const sourceLineage = input.sourceProjection.thread.lineage;
      // A task a linked environment delegated here is a subagent of a remote thread.
      if (
        input.sideChat &&
        (sourceLineage.sideChat ||
          sourceLineage.relationshipToParent === "subagent" ||
          input.sourceProjection.thread.delegatedFrom !== undefined)
      ) {
        return yield* new ThreadForkPlanError({
          sourceThreadId: input.sourceProjection.thread.id,
          targetThreadId: input.targetThreadId,
          cause: sourceLineage.sideChat
            ? "A side chat cannot start another side chat."
            : "A subagent cannot start a side chat.",
        });
      }
      if (input.sideChat && input.isolateWorktree) {
        return yield* new ThreadForkPlanError({
          sourceThreadId: input.sourceProjection.thread.id,
          targetThreadId: input.targetThreadId,
          cause: "A side chat cannot use an isolated worktree.",
        });
      }
      if (sourceRun !== null && !isForkableSourceRunStatus(sourceRun.status)) {
        return yield* new ThreadForkPlanError({
          sourceThreadId: input.sourceProjection.thread.id,
          targetThreadId: input.targetThreadId,
          cause: forkableSourceRunStatusError(sourceRun),
        });
      }
      // The remote parent delegated the source thread, not its forks.
      // Nor is a fork a step of the run its source was one of.
      const {
        delegatedFrom: _delegatedFrom,
        workflowRun: _workflowRun,
        ...inherited
      } = input.sourceProjection.thread;
      const isolatedWorktree =
        input.isolateWorktree === true
          ? resolveIsolatedWorktreePlan({
              sourceThread: inherited,
              sourceRun,
              canonicalSourcePoint: input.canonicalSourcePoint,
              checkpointRef: input.checkpointRef,
              checkpoints: input.sourceCheckpoints ?? input.sourceProjection.checkpoints ?? [],
            })
          : undefined;
      const targetThread: OrchestrationV2AppThread = {
        ...inherited,
        ...(isolatedWorktree !== undefined ? { branch: null, worktreePath: null } : {}),
        // PR context follows the conversation; watching remains the source thread's responsibility.
        pullRequests: input.sourceProjection.thread.pullRequests?.map(
          ({ watch: _watch, ...link }) => link,
        ),
        createdBy: input.createdBy,
        creationSource: input.creationSource,
        id: input.targetThreadId,
        title: input.title ?? `${input.sourceProjection.thread.title} fork`,
        // The source's title job and rename stay with the source thread.
        titleRegeneration: null,
        titleRenamed: false,
        activeProviderThreadId: null,
        lineage: {
          parentThreadId: input.sourceProjection.thread.id,
          relationshipToParent: "fork",
          rootThreadId: input.sourceProjection.thread.lineage.rootThreadId,
          ...(input.sideChat ? { sideChat: true } : {}),
        },
        forkedFrom:
          sourceRun === null
            ? null
            : { type: "run", threadId: input.sourceProjection.thread.id, runId: sourceRun.id },
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
        archivedAt: null,
        settledOverride: null,
        settledAt: null,
        snoozedUntil: null,
        snoozedAt: null,
        lastSnoozeWakeAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        activeOrderKey: null,
        autoSettleDisabledAt: null,
        // A guest link belongs to the thread it was made for.
        guestShare: null,
        lastVisitedAt: null,
        // A fork is a new thread; it does not inherit how often the source was opened.
        opens: null,
        deletedAt: null,
      };
      const transfer: OrchestrationV2ContextTransfer = {
        id: input.transferId,
        type: "fork",
        sourceThreadId: input.sourceProjection.thread.id,
        targetThreadId: input.targetThreadId,
        sourcePoint: input.canonicalSourcePoint,
        basePoint: null,
        sourceProviderInstanceId:
          sourceRun?.providerInstanceId ?? input.sourceProjection.thread.providerInstanceId,
        // Only native forks retain this context; portable handoffs rebuild it.
        sourceTokenUsage:
          (sourceRun?.status === "completed" || sourceRun?.status === "waiting") &&
          input.sourceProviderThread?.nativeThreadRef?.strength === "strong"
            ? input.sourceTokenUsage
            : undefined,
        targetProviderInstanceId: null,
        targetRunId: null,
        status: "pending",
        resolution: null,
        createdBy: input.createdBy,
        error:
          input.sourceProviderThread?.nativeThreadRef?.strength === "strong"
            ? null
            : "Source provider thread does not expose a strong native thread ref.",
        createdAt: input.createdAt,
        updatedAt: input.createdAt,
        consumedAt: null,
      };
      return {
        targetThread,
        transfer,
        ...(isolatedWorktree === undefined ? {} : { isolatedWorktree }),
      };
    }),
  }),
);
