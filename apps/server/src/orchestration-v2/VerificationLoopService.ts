import {
  CommandId,
  MAX_VERIFICATION_AUTO_FIX_RETRIES,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ProjectId,
  type RunId,
  type ServerSettings as ServerSettingsValue,
  type ThreadId,
  type VerificationGateCommandResult,
  type VerificationGateRunInput,
  type VerificationGateRunResult,
  type VerificationRunnerError,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getEnabledVerificationGates } from "@t3tools/shared/verificationGates";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VerificationRunner from "../workspace/VerificationRunner.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";

const VERIFICATION_LOOP_MESSAGE_PREFIX = "verification-loop:";
const MAX_PROCESSED_RUN_IDS = 1_024;
const MAX_GATE_OUTPUT_SNIPPET_CHARS = 2_000;
const MAX_FOLLOW_UP_PROMPT_CHARS = 12_000;

export interface VerificationPolicyHint {
  readonly enabled: boolean;
  readonly maxAutoFixRetries?: number | undefined;
}

export interface VerificationLoopThreadContext {
  readonly thread: Pick<
    OrchestrationV2AppThread,
    | "id"
    | "projectId"
    | "interactionMode"
    | "worktreePath"
    | "archivedAt"
    | "deletedAt"
    | "lineage"
    | "delegatedFrom"
  > & {
    readonly verificationPolicy?: VerificationPolicyHint | undefined;
  };
  readonly run:
    | (Pick<OrchestrationV2Run, "id" | "status" | "userMessageId"> & {
        readonly verificationPolicy?: VerificationPolicyHint | undefined;
      })
    | null;
  readonly latestRun: Pick<OrchestrationV2Run, "id" | "status" | "userMessageId"> | null;
  readonly cwd: string | null;
}

export interface VerificationLoopExhaustedEvent {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly runId: RunId;
  readonly retriesUsed: number;
  readonly maxAutoFixRetries: number;
  readonly failingGates: ReadonlyArray<VerificationGateCommandResult>;
  readonly summary: string;
}

export type VerificationLoopOnExhausted = (
  event: VerificationLoopExhaustedEvent,
) => Effect.Effect<void>;

type ThreadDispatchError = Effect.Error<
  ReturnType<ThreadManagement.ThreadManagementService["Service"]["dispatch"]>
>;

export type VerificationLoopOutcome =
  | { readonly status: "passed" }
  | {
      readonly status: "dispatched_fix";
      readonly retryAttempt: number;
      readonly maxAutoFixRetries: number;
    }
  | {
      readonly status: "exhausted";
      readonly retriesUsed: number;
      readonly maxAutoFixRetries: number;
    }
  | { readonly status: "runner_error" }
  | { readonly status: "skipped"; readonly reason: string };

export interface VerificationLoopTestOptions {
  readonly getSettings: () => Effect.Effect<ServerSettingsValue>;
  readonly getThreadContext: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<VerificationLoopThreadContext | null>;
  readonly runGates: (
    input: VerificationGateRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly dispatch: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<unknown, ThreadDispatchError>;
  readonly onExhausted?: VerificationLoopOnExhausted | undefined;
  readonly domainEvents?: Stream.Stream<OrchestrationV2DomainEvent> | undefined;
}

export class VerificationLoopService extends Context.Service<
  VerificationLoopService,
  {
    readonly startMilestoneSubscriber: Effect.Effect<void, never, Scope.Scope>;
    readonly evaluateSettledRun: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly outcome?: "completed" | "failed" | "interrupted" | "cancelled";
    }) => Effect.Effect<VerificationLoopOutcome>;
  }
>()("t3/orchestration-v2/VerificationLoopService") {}

function isVerificationLoopMessageId(messageId: MessageId): boolean {
  return messageId.startsWith(VERIFICATION_LOOP_MESSAGE_PREFIX);
}

function clampAutoFixRetries(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_VERIFICATION_AUTO_FIX_RETRIES, Math.floor(value)));
}

function isRootDefaultBuildThread(thread: VerificationLoopThreadContext["thread"]): boolean {
  return (
    thread.archivedAt === null &&
    thread.deletedAt === null &&
    thread.interactionMode === "default" &&
    thread.lineage.parentThreadId === null &&
    thread.lineage.relationshipToParent === null &&
    thread.lineage.sideChat !== true &&
    thread.lineage.workflowStep !== true &&
    thread.delegatedFrom == null
  );
}

function truncateGateOutput(output: string, maxChars: number): string {
  const trimmed = output.trim();
  if (trimmed.length <= maxChars) {
    return trimmed;
  }
  const marker = "\n...[truncated]...\n";
  const budget = Math.max(0, maxChars - marker.length);
  const headChars = Math.ceil(budget * 0.5);
  const tailChars = Math.max(0, budget - headChars);
  return `${trimmed.slice(0, headChars)}${marker}${trimmed.slice(trimmed.length - tailChars)}`;
}

export function buildVerificationFollowUpPrompt(input: {
  readonly results: ReadonlyArray<VerificationGateCommandResult>;
  readonly retryAttempt: number;
  readonly maxRetries: number;
}): string {
  const failing = input.results.filter(
    (result) => result.status === "failed" || result.status === "timed_out",
  );
  const sections: Array<string> = [
    `Verification gates failed after your changes (auto-fix attempt ${input.retryAttempt} of ${input.maxRetries}). Diagnose and fix the failing checks below:`,
  ];

  for (const gate of failing) {
    const exitNote = gate.exitCode === null ? "" : ` (exit ${gate.exitCode})`;
    const header = `- ${gate.label} [${gate.id}] (\`${gate.command}\`): ${gate.status}${exitNote}`;
    const diffLine = gate.diffImagePath ? `  Visual diff image: ${gate.diffImagePath}` : null;
    const outputSnippet = truncateGateOutput(gate.output, MAX_GATE_OUTPUT_SNIPPET_CHARS);
    const gateBlock = [
      header,
      ...(diffLine === null ? [] : [diffLine]),
      ...(outputSnippet.length > 0 ? ["```", outputSnippet, "```"] : []),
    ].join("\n");
    sections.push(gateBlock);
  }

  const joined = sections.join("\n\n");
  return joined.length <= MAX_FOLLOW_UP_PROMPT_CHARS
    ? joined
    : `${joined.slice(0, MAX_FOLLOW_UP_PROMPT_CHARS - 16)}\n...[truncated]`;
}

function summarizeExhaustedGates(
  failingGates: ReadonlyArray<VerificationGateCommandResult>,
  retriesUsed: number,
  maxAutoFixRetries: number,
): string {
  const names = failingGates.map((gate) => `${gate.label} (${gate.status})`).join(", ");
  return `Verification failed after ${retriesUsed}/${maxAutoFixRetries} auto-fix retries: ${names}`;
}

interface VerificationLoopDeps {
  readonly milestoneHub: MilestoneHub.MilestoneHub["Service"];
  readonly getSettings: () => Effect.Effect<ServerSettingsValue>;
  readonly getThreadContext: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<VerificationLoopThreadContext | null>;
  readonly runGates: (
    input: VerificationGateRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly dispatch: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<unknown, ThreadDispatchError>;
  readonly onExhausted?: VerificationLoopOnExhausted | undefined;
  readonly domainEvents?: Stream.Stream<OrchestrationV2DomainEvent> | undefined;
}

function createVerificationLoopService(
  deps: VerificationLoopDeps,
): VerificationLoopService["Service"] {
  const retriesByThread = new Map<ThreadId, number>();
  const inFlightThreads = new Set<ThreadId>();
  const processedRunIds = new Set<RunId>();

  const rememberProcessedRun = (runId: RunId) => {
    processedRunIds.add(runId);
    if (processedRunIds.size > MAX_PROCESSED_RUN_IDS) {
      const oldest = processedRunIds.values().next().value;
      if (oldest !== undefined) {
        processedRunIds.delete(oldest);
      }
    }
  };

  const evaluateInternal = Effect.fn("VerificationLoopService.evaluateSettledRun")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly outcome?: "completed" | "failed" | "interrupted" | "cancelled";
    }): Effect.fn.Return<VerificationLoopOutcome> {
      if (processedRunIds.has(input.runId)) {
        return { status: "skipped", reason: "already_processed" };
      }
      rememberProcessedRun(input.runId);

      const ctx = yield* deps.getThreadContext(input.threadId, input.runId);
      if (ctx === null || ctx.run === null) {
        return { status: "skipped", reason: "thread_or_run_missing" };
      }

      if (!isVerificationLoopMessageId(ctx.run.userMessageId)) {
        retriesByThread.delete(input.threadId);
      }

      if (input.outcome !== undefined && input.outcome !== "completed") {
        return { status: "skipped", reason: `outcome_${input.outcome}` };
      }
      if (ctx.run.status !== "completed") {
        return { status: "skipped", reason: `run_status_${ctx.run.status}` };
      }
      if (!isRootDefaultBuildThread(ctx.thread)) {
        return { status: "skipped", reason: "not_root_default_thread" };
      }
      if (ctx.latestRun !== null && ctx.latestRun.id !== input.runId) {
        return { status: "skipped", reason: "superseded_by_newer_run" };
      }

      const rawSettings = yield* deps.getSettings();
      const resolvedSettings = resolveProjectSettings(rawSettings, ctx.thread.projectId).settings;
      const policy = ctx.run.verificationPolicy ?? ctx.thread.verificationPolicy;
      if (policy?.enabled === false) {
        return { status: "skipped", reason: "policy_disabled" };
      }

      const gatesConfig = resolvedSettings.verificationGates;
      const enabledBySettings = gatesConfig.enabled && gatesConfig.autoRunAfterBuild;
      const enabledByPolicy = policy?.enabled === true;
      if (!enabledBySettings && !enabledByPolicy) {
        return { status: "skipped", reason: "verification_gates_disabled" };
      }

      const enabledGates = getEnabledVerificationGates(gatesConfig.commands);
      if (enabledGates.length === 0) {
        return { status: "skipped", reason: "no_enabled_gates" };
      }

      const cwd = ctx.cwd?.trim() ?? "";
      if (cwd.length === 0) {
        return { status: "skipped", reason: "missing_cwd" };
      }

      const maxAutoFixRetries = clampAutoFixRetries(
        policy?.maxAutoFixRetries ?? gatesConfig.maxAutoFixRetries,
      );

      const gateOutcome = yield* deps.runGates({ cwd, commands: enabledGates }).pipe(
        Effect.map((result) => ({ ok: true as const, result })),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.verification-loop.run-gates-failed", {
            threadId: input.threadId,
            runId: input.runId,
            cause,
          }).pipe(Effect.as({ ok: false as const })),
        ),
      );
      if (!gateOutcome.ok) {
        return { status: "runner_error" };
      }

      if (gateOutcome.result.passed) {
        retriesByThread.delete(input.threadId);
        return { status: "passed" };
      }

      const latestCtx = yield* deps.getThreadContext(input.threadId, input.runId);
      if (
        latestCtx === null ||
        !isRootDefaultBuildThread(latestCtx.thread) ||
        (latestCtx.latestRun !== null && latestCtx.latestRun.id !== input.runId)
      ) {
        return { status: "skipped", reason: "superseded_during_verification" };
      }

      const retriesUsed = retriesByThread.get(input.threadId) ?? 0;
      const failingGates = gateOutcome.result.results.filter(
        (result) => result.status === "failed" || result.status === "timed_out",
      );

      if (retriesUsed >= maxAutoFixRetries) {
        const summary = summarizeExhaustedGates(failingGates, retriesUsed, maxAutoFixRetries);
        yield* Effect.logWarning("orchestration-v2.verification-loop.retries-exhausted", {
          threadId: input.threadId,
          runId: input.runId,
          retriesUsed,
          maxAutoFixRetries,
          failingGates: failingGates.map((gate) => ({
            id: gate.id,
            status: gate.status,
            exitCode: gate.exitCode,
          })),
        });
        if (deps.onExhausted !== undefined) {
          yield* deps
            .onExhausted({
              threadId: input.threadId,
              projectId: ctx.thread.projectId,
              runId: input.runId,
              retriesUsed,
              maxAutoFixRetries,
              failingGates,
              summary,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.verification-loop.on-exhausted-failed", {
                  threadId: input.threadId,
                  runId: input.runId,
                  cause,
                }),
              ),
            );
        }
        return { status: "exhausted", retriesUsed, maxAutoFixRetries };
      }

      const nextRetry = retriesUsed + 1;
      retriesByThread.set(input.threadId, nextRetry);

      const prompt = buildVerificationFollowUpPrompt({
        results: gateOutcome.result.results,
        retryAttempt: nextRetry,
        maxRetries: maxAutoFixRetries,
      });

      const commandId = CommandId.make(
        `${VERIFICATION_LOOP_MESSAGE_PREFIX}${input.threadId}:${input.runId}:retry-${nextRetry}`,
      );
      const messageId = MessageId.make(
        `${VERIFICATION_LOOP_MESSAGE_PREFIX}${input.threadId}:${input.runId}:retry-${nextRetry}`,
      );

      const dispatchOutcome = yield* deps
        .dispatch({
          type: "message.dispatch",
          commandId,
          messageId,
          threadId: input.threadId,
          text: prompt,
          attachments: [],
          dispatchMode: { type: "start_immediately" },
          createdBy: "agent",
          creationSource: "server",
        })
        .pipe(
          Effect.as({ ok: true as const }),
          Effect.catchCause((cause) =>
            Effect.logWarning("orchestration-v2.verification-loop.dispatch-failed", {
              threadId: input.threadId,
              runId: input.runId,
              retryAttempt: nextRetry,
              cause,
            }).pipe(Effect.as({ ok: false as const })),
          ),
        );

      if (!dispatchOutcome.ok) {
        return { status: "skipped", reason: "dispatch_failed" };
      }

      return {
        status: "dispatched_fix",
        retryAttempt: nextRetry,
        maxAutoFixRetries,
      };
    },
  );

  const evaluateSettledRun: VerificationLoopService["Service"]["evaluateSettledRun"] = (input) => {
    if (inFlightThreads.has(input.threadId)) {
      return Effect.succeed({ status: "skipped", reason: "in_flight" });
    }
    inFlightThreads.add(input.threadId);
    return evaluateInternal(input).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          inFlightThreads.delete(input.threadId);
        }),
      ),
    );
  };

  const startMilestoneSubscriber: VerificationLoopService["Service"]["startMilestoneSubscriber"] =
    Effect.gen(function* () {
      if (deps.domainEvents !== undefined) {
        yield* deps.domainEvents.pipe(
          Stream.runForEach((event) =>
            Effect.sync(() => {
              if (
                event.type === "run.created" &&
                !isVerificationLoopMessageId(event.payload.userMessageId) &&
                event.payload.usageLimitContinuationOfRunId === undefined &&
                event.payload.restartContinuationOfRunId === undefined
              ) {
                retriesByThread.delete(event.threadId);
              }
            }),
          ),
          Effect.forkScoped,
        );
      }

      const events = yield* deps.milestoneHub.subscribe({ types: ["thread.run_settled"] });
      yield* events.pipe(
        Stream.runForEach((event) => {
          if (
            event.type !== "thread.run_settled" ||
            event.threadId === null ||
            event.isSubagentChild
          ) {
            return Effect.void;
          }
          const threadId = event.threadId;
          if (inFlightThreads.has(threadId) || processedRunIds.has(event.runId)) {
            return Effect.void;
          }
          // Mark in-flight synchronously before forking so back-to-back events cannot re-enter.
          inFlightThreads.add(threadId);
          return evaluateInternal({
            threadId,
            runId: event.runId,
            outcome: event.outcome,
          }).pipe(
            Effect.asVoid,
            Effect.ensuring(
              Effect.sync(() => {
                inFlightThreads.delete(threadId);
              }),
            ),
            Effect.forkScoped,
            Effect.asVoid,
          );
        }),
        Effect.forkScoped,
      );
    }).pipe(Effect.withSpan("VerificationLoopService.startMilestoneSubscriber"));

  return VerificationLoopService.of({
    startMilestoneSubscriber,
    evaluateSettledRun,
  });
}

function makeLayer(options?: { readonly onExhausted?: VerificationLoopOnExhausted | undefined }) {
  return Layer.effect(
    VerificationLoopService,
    Effect.gen(function* () {
      const milestoneHub = yield* MilestoneHub.MilestoneHub;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const projectStore = yield* ProjectStore.ProjectStoreV2;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const verificationRunner = yield* VerificationRunner.VerificationRunner;
      const threads = yield* ThreadManagement.ThreadManagementService;
      const orchestratorOpt = yield* Effect.serviceOption(Orchestrator.OrchestratorV2);

      const getThreadContext = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
        const records = yield* projections
          .getThreadRecords(threadId, ["runs"], {
            runIds: [runId],
            runStatuses: ["preparing", "queued", "starting", "running"],
            includeLatestRun: true,
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.verification-loop.load-thread-failed", {
                threadId,
                runId,
                cause,
              }).pipe(Effect.as(null)),
            ),
          );
        if (records === null) {
          return null;
        }
        const run = records.runs.find((candidate) => candidate.id === runId) ?? null;
        const latestRun =
          records.runs.reduce<(typeof records.runs)[number] | null>(
            (latest, candidate) =>
              latest === null || candidate.ordinal > latest.ordinal ? candidate : latest,
            null,
          ) ?? null;

        let cwd = records.thread.worktreePath;
        if (cwd === null) {
          const projectOpt = yield* projectStore
            .get(records.thread.projectId)
            .pipe(Effect.catchCause(() => Effect.succeedNone));
          cwd = Option.isSome(projectOpt) ? projectOpt.value.workspaceRoot : null;
        }

        return {
          thread: records.thread,
          run,
          latestRun,
          cwd,
        } satisfies VerificationLoopThreadContext;
      });

      return createVerificationLoopService({
        milestoneHub,
        getSettings: () => serverSettings.getSettings.pipe(Effect.orDie),
        getThreadContext,
        runGates: (input) => verificationRunner.runGates(input),
        dispatch: (command) => threads.dispatch(command),
        onExhausted: options?.onExhausted,
        domainEvents: Option.isSome(orchestratorOpt)
          ? orchestratorOpt.value.streamDomainEvents.pipe(Stream.catch(() => Stream.empty))
          : undefined,
      });
    }),
  );
}

export const layer = makeLayer();

export function makeLayerForTest(options: VerificationLoopTestOptions) {
  return Layer.effect(
    VerificationLoopService,
    Effect.gen(function* () {
      const milestoneHub = yield* MilestoneHub.MilestoneHub;
      return createVerificationLoopService({
        milestoneHub,
        ...options,
      });
    }),
  );
}
