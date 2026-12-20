import {
  CommandId,
  MessageId,
  ProviderInstanceId,
  resolveProjectProviderInstanceEnabled,
  TrimmedNonEmptyString,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type RunId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { resolveSelectableModel } from "@t3tools/shared/model";
import { routineSpan } from "@t3tools/shared/observability";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNextQuotaFallback } from "@t3tools/shared/quotaFailover";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as DueHint from "../scheduling/DueHint.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

export const MAX_OVERDUE_ARM_MS = 24 * 60 * 60 * 1000;

function isFreshLimitFailure(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  nowMs: number,
): boolean {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  ) {
    return false;
  }
  const resetMs = Date.parse(thread.usageLimitResetAt);
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  ) {
    return false;
  }
  const recovery = thread.limitRecovery;
  if (recovery?.runId === thread.latestRunId && recovery.resetAt === thread.usageLimitResetAt) {
    return false;
  }
  return nowMs - resetMs <= MAX_OVERDUE_ARM_MS;
}

export function limitRecoveryCommand(
  thread: ProjectionStore.ProjectionLimitRecoveryCandidate,
  autoResume: boolean,
  nowMs: number,
  snooze = false,
): OrchestrationV2Command | null {
  if (
    thread.status !== "failed" ||
    thread.lastErrorClass !== "usage_limit" ||
    !thread.latestRunId ||
    !thread.usageLimitResetAt ||
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    thread.pendingRuntimeRequest !== null
  )
    return null;
  const resetMs = Date.parse(thread.usageLimitResetAt);
  // An already-expired window reported with a fresh failure cannot start a retry loop.
  if (
    !Number.isFinite(resetMs) ||
    resetMs <= DateTime.toEpochMillis(thread.latestRunCompletedAt ?? thread.updatedAt)
  )
    return null;
  const identity = `${thread.id}:${thread.latestRunId}:${resetMs}`;
  const recovery = thread.limitRecovery;
  if (recovery?.runId !== thread.latestRunId || recovery.resetAt !== thread.usageLimitResetAt) {
    if (nowMs - resetMs > MAX_OVERDUE_ARM_MS) return null;
    if (!autoResume && (!snooze || resetMs <= nowMs)) return null;
    return {
      type: "thread.metadata.update",
      commandId: CommandId.make(`limit-arm:${identity}`),
      threadId: thread.id,
      limitRecovery: {
        runId: thread.latestRunId,
        resetAt: thread.usageLimitResetAt,
        autoResume,
        snooze: snooze && resetMs > nowMs,
      },
    };
  }
  if (
    !recovery.autoResume ||
    resetMs > nowMs ||
    (thread.snoozedUntil != null && DateTime.toEpochMillis(thread.snoozedUntil) > nowMs)
  )
    return null;
  const deliveryIdentity = `${identity}:${recovery.requestId ?? "legacy"}`;
  return {
    type: "message.dispatch",
    commandId: CommandId.make(`limit-resume:${deliveryIdentity}`),
    messageId: MessageId.make(`limit-resume:${deliveryIdentity}`),
    threadId: thread.id,
    usageLimitContinuationOfRunId: thread.latestRunId,
    ...(recovery.requestId === undefined
      ? {}
      : { usageLimitRecoveryRequestId: recovery.requestId }),
    text: "Continue where you left off.",
    attachments: [],
    dispatchMode: { type: "start_immediately" },
    createdBy: "agent",
    creationSource: "server",
  };
}

// Events that can make a thread a candidate or change its command; streaming items cannot.
const affectsLimitRecovery = (event: OrchestrationV2DomainEvent) =>
  event.type.startsWith("thread.") ||
  event.type === "run.created" ||
  event.type === "run.updated" ||
  event.type === "runtime-request.updated" ||
  event.type.startsWith("provider-session.") ||
  (event.type === "turn-item.updated" && event.payload.type === "error");

function failoverSelectionKey(instanceId: ProviderInstanceId, model: string): string {
  return `${instanceId}\0${model.trim()}`;
}

function recordSelectionAsTried(
  triedKeys: Set<string>,
  instanceId: ProviderInstanceId,
  model: string,
  providers: ReadonlyArray<ServerProvider>,
): void {
  triedKeys.add(failoverSelectionKey(instanceId, model));
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  if (provider !== undefined) {
    const resolved = resolveSelectableModel(provider.driver, model, provider.models);
    if (resolved !== null) {
      triedKeys.add(failoverSelectionKey(instanceId, resolved));
    }
  }
}

function isChainEntryTried(
  triedKeys: ReadonlySet<string>,
  instanceId: ProviderInstanceId,
  model: string,
  providers: ReadonlyArray<ServerProvider>,
): boolean {
  if (triedKeys.has(failoverSelectionKey(instanceId, model))) {
    return true;
  }
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  if (provider === undefined) {
    return false;
  }
  const resolved = resolveSelectableModel(provider.driver, model, provider.models);
  return resolved !== null && triedKeys.has(failoverSelectionKey(instanceId, resolved));
}

interface FailoverAttemptState {
  readonly triedKeys: Set<string>;
  lastAttemptedRunId: RunId | null;
}

export interface UsageLimitRecoveryWorkerOptions {
  readonly getProviders?: (() => Effect.Effect<ReadonlyArray<ServerProvider>>) | undefined;
}

const makeSweep = Effect.fn("UsageLimitRecoveryWorker.makeSweep")(function* (
  options?: UsageLimitRecoveryWorkerOptions,
) {
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
  const due = DueHint.make();
  const failoverStateByThread = new Map<ThreadId, FailoverAttemptState>();

  const getProviders: () => Effect.Effect<ReadonlyArray<ServerProvider>> =
    options?.getProviders ??
    (Option.isSome(providerRegistryOpt)
      ? () => providerRegistryOpt.value.getProviders
      : () => Effect.succeed([]));

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
      if (event.type === "run.updated" && event.payload.status === "completed") {
        failoverStateByThread.delete(event.threadId);
      } else if (
        event.type === "run.created" &&
        event.payload.usageLimitContinuationOfRunId === undefined
      ) {
        failoverStateByThread.delete(event.threadId);
      }
      return affectsLimitRecovery(event) ? due.invalidate : Effect.void;
    }),
  );
  yield* forkParked(Stream.runForEach(settings.streamChanges, () => due.invalidate));

  // Runs inside UsageLimitRecoveryWorker.sweep's span.
  const attemptQuotaFailover = Effect.fnUntraced(function* (input: {
    readonly thread: ProjectionStore.ProjectionLimitRecoveryCandidate;
    readonly preferences: ServerSettings.ServerSettingsService["Service"] extends never
      ? never
      : Awaited<Effect.Effect.Success<typeof settings.getSettings>>;
    readonly loadProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  }) {
    const { thread, preferences, loadProviders } = input;
    if (thread.latestRunId === null) return false;
    const existingState = failoverStateByThread.get(thread.id);
    if (existingState?.lastAttemptedRunId === thread.latestRunId) return false;

    const fullThread = yield* projections.findThread(thread.id).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("orchestration-v2.limit-recovery.load-thread-failed", {
          threadId: thread.id,
          cause,
        }).pipe(Effect.as(null)),
      ),
    );
    if (fullThread === null) return false;

    const quotaConfig = resolveProjectSettings(preferences, fullThread.projectId).settings
      .quotaFailover;
    if (quotaConfig?.enabled !== true || quotaConfig?.autoResumeOnFailover !== true) {
      return false;
    }

    const providers = yield* loadProviders;
    const projectProviders = providers.filter((provider) =>
      resolveProjectProviderInstanceEnabled(preferences, fullThread.projectId, provider.instanceId),
    );
    const threadState: FailoverAttemptState = existingState ?? {
      triedKeys: new Set<string>(),
      lastAttemptedRunId: null,
    };
    failoverStateByThread.set(thread.id, threadState);
    recordSelectionAsTried(
      threadState.triedKeys,
      fullThread.modelSelection.instanceId,
      fullThread.modelSelection.model,
      projectProviders,
    );
    threadState.lastAttemptedRunId = thread.latestRunId;

    while (true) {
      const untriedChain = quotaConfig.chain.filter(
        (entry) =>
          !isChainEntryTried(
            threadState.triedKeys,
            entry.instanceId,
            entry.model,
            projectProviders,
          ),
      );
      const candidate = resolveNextQuotaFallback({
        currentInstanceId: fullThread.modelSelection.instanceId,
        currentModel: fullThread.modelSelection.model,
        config: { ...quotaConfig, chain: untriedChain },
        providers: projectProviders,
      });
      if (candidate === null) {
        return false;
      }
      recordSelectionAsTried(
        threadState.triedKeys,
        candidate.instanceId,
        candidate.model,
        projectProviders,
      );

      const nextModelSelection = {
        instanceId: candidate.instanceId,
        model: TrimmedNonEmptyString.make(candidate.model),
      };
      const failoverIdentity = `${thread.id}:${thread.latestRunId}:${candidate.instanceId}:${candidate.model}`;
      const dispatched = yield* Effect.gen(function* () {
        yield* threads.dispatch({
          type: "thread.model-selection.set",
          commandId: CommandId.make(`limit-failover-model:${failoverIdentity}`),
          threadId: thread.id,
          modelSelection: nextModelSelection,
        });
        yield* threads.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make(`limit-failover-resume:${failoverIdentity}`),
          messageId: MessageId.make(`limit-failover-resume:${failoverIdentity}`),
          threadId: thread.id,
          modelSelection: nextModelSelection,
          usageLimitContinuationOfRunId: thread.latestRunId!,
          text: "Continue where you left off.",
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        });
      }).pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.failover-dispatch-failed", {
            threadId: thread.id,
            targetInstanceId: candidate.instanceId,
            targetModel: candidate.model,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
      if (dispatched) {
        return true;
      }
    }
  });

  return Effect.fn("UsageLimitRecoveryWorker.sweep", { attributes: routineSpan })(function* () {
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    if (yield* due.isIdle(nowMs)) return;
    const readVersion = yield* due.version;
    const preferences = yield* settings.getSettings;
    const anyAutoFailover =
      preferences.quotaFailover?.enabled === true &&
      preferences.quotaFailover?.autoResumeOnFailover === true;

    const candidates = yield* projections.getLimitRecoveryCandidates({
      now,
      autoResume: preferences.autoResumeLimitedThreads || anyAutoFailover,
      snooze: preferences.snoozeLimitedThreads,
    });

    let cachedProviders: ReadonlyArray<ServerProvider> | null = null;
    const loadProviders = Effect.gen(function* () {
      if (cachedProviders !== null) {
        return cachedProviders;
      }
      cachedProviders = yield* getProviders().pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.load-providers-failed", {
            cause,
          }).pipe(Effect.as([] as ReadonlyArray<ServerProvider>)),
        ),
      );
      return cachedProviders;
    });

    let acted = false;
    for (const thread of candidates) {
      if (anyAutoFailover && isFreshLimitFailure(thread, nowMs)) {
        const failedOver = yield* attemptQuotaFailover({ thread, preferences, loadProviders });
        if (failedOver) {
          acted = true;
          continue;
        }
      }

      const command = limitRecoveryCommand(
        thread,
        preferences.autoResumeLimitedThreads,
        nowMs,
        preferences.snoozeLimitedThreads,
      );
      if (command === null) continue;
      acted = true;
      yield* Effect.gen(function* () {
        if (command.type === "thread.metadata.update" && command.limitRecovery != null) {
          yield* orchestrator.autoArmLimitRecovery({
            commandId: command.commandId,
            threadId: command.threadId,
            limitRecovery: command.limitRecovery,
          });
        } else {
          failoverStateByThread.delete(thread.id);
          yield* threads.dispatch(command);
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.limit-recovery.dispatch-failed", {
            threadId: thread.id,
            cause,
          }),
        ),
      );
    }
    // A sweep that acted, or failed to, re-checks on the next tick.
    if (acted) return;
    const wakeAt = yield* projections.getLimitRecoveryWakeAt(now);
    yield* due.record(readVersion, wakeAt ?? Infinity, nowMs);
  });
});

function makeLayer(options?: UsageLimitRecoveryWorkerOptions) {
  return Layer.effectDiscard(
    Effect.gen(function* () {
      const sweep = yield* makeSweep(options);
      const scheduler = yield* Scheduler.Scheduler;
      yield* scheduler.register("usage-limit-recovery", sweep());
    }),
  );
}

export const layer = makeLayer();
