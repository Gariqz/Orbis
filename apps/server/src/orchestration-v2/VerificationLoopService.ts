import {
  type CheckpointId,
  type CheckpointRef,
  type CheckpointScopeId,
  CommandId,
  MAX_VERIFICATION_AUTO_FIX_RETRIES,
  MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2Command,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type ProjectId,
  type ProviderThreadId,
  type RunId,
  type ServerSettings as ServerSettingsValue,
  type ThreadId,
  type VerificationGateCommandResult,
  type VerificationGateRunInput,
  type VerificationGateRunResult,
  VerificationRunnerError,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { getEnabledVerificationGates } from "@t3tools/shared/verificationGates";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as RepoMapService from "../workspace/RepoMapService.ts";
import * as VerificationRunner from "../workspace/VerificationRunner.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as HarnessPipelineService from "./HarnessPipelineService.ts";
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
  readonly enableCrossModelReview?: boolean | undefined;
}

export interface VerificationCheckpointRefInfo {
  readonly checkpointId: CheckpointId;
  readonly scopeId: CheckpointScopeId;
  readonly providerThreadId: ProviderThreadId;
  readonly ref?: CheckpointRef | undefined;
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
  readonly checkpoint?: VerificationCheckpointRefInfo | null | undefined;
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

export interface VerificationRegressionTestWarningEvent {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId | null;
  readonly runId: RunId;
  readonly changedFiles: ReadonlyArray<string>;
  readonly warning: string;
}

export type VerificationLoopOnExhausted = (
  event: VerificationLoopExhaustedEvent,
) => Effect.Effect<void>;

export type VerificationLoopOnRegressionTestWarning = (
  event: VerificationRegressionTestWarningEvent,
) => Effect.Effect<void>;

type ThreadDispatchError = Effect.Error<
  ReturnType<ThreadManagement.ThreadManagementService["Service"]["dispatch"]>
>;

export type VerificationLoopOutcome =
  | {
      readonly status: "passed";
      readonly missingRegressionTest?: boolean | undefined;
      readonly warning?: string | undefined;
      readonly crossModelReview?: HarnessPipelineService.CrossModelReviewResult | undefined;
    }
  | {
      readonly status: "dispatched_fix";
      readonly retryAttempt: number;
      readonly maxAutoFixRetries: number;
      readonly impactSummary?: string | undefined;
    }
  | {
      readonly status: "rolled_back";
      readonly reason: "regression";
      readonly rolledBack: boolean;
      readonly rolledBackToCheckpointId?: CheckpointId | undefined;
      readonly retriesUsed: number;
      readonly previousBestFailingGates: number;
      readonly currentFailingGates: number;
      readonly impactSummary?: string | undefined;
    }
  | {
      readonly status: "exhausted";
      readonly retriesUsed: number;
      readonly maxAutoFixRetries: number;
      readonly impactSummary?: string | undefined;
    }
  | { readonly status: "runner_error" }
  | { readonly status: "skipped"; readonly reason: string };

export interface VerificationLoopTestOptions {
  readonly getSettings: () => Effect.Effect<ServerSettingsValue>;
  readonly getThreadContext: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<VerificationLoopThreadContext | null>;
  readonly runGates?: (
    input: VerificationGateRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly runTieredVerification?: (
    input: VerificationRunner.TieredVerificationRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly dispatch: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<unknown, ThreadDispatchError>;
  readonly rollbackToCheckpoint?: (input: {
    readonly threadId: ThreadId;
    readonly checkpoint: VerificationCheckpointRefInfo;
  }) => Effect.Effect<boolean>;
  readonly readChangedFiles?: (input: {
    readonly cwd: string;
    readonly baseRef?: CheckpointRef | undefined;
  }) => Effect.Effect<ReadonlyArray<string> | null>;
  readonly onExhausted?: VerificationLoopOnExhausted | undefined;
  readonly onRegressionTestWarning?: VerificationLoopOnRegressionTestWarning | undefined;
  readonly domainEvents?: Stream.Stream<OrchestrationV2DomainEvent> | undefined;
  readonly enableCrossModelReview?: boolean | undefined;
}

export class VerificationLoopService extends Context.Service<
  VerificationLoopService,
  {
    readonly startMilestoneSubscriber: Effect.Effect<void, never, Scope.Scope>;
    readonly evaluateSettledRun: (input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly outcome?: "completed" | "failed" | "interrupted" | "cancelled";
      readonly enableCrossModelReview?: boolean | undefined;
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
  readonly impactContext?: string | undefined;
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

  const trimmedImpact = input.impactContext?.trim();
  if (trimmedImpact !== undefined && trimmedImpact.length > 0) {
    sections.push(trimmedImpact);
  }

  const joined = sections.join("\n\n");
  return joined.length <= MAX_FOLLOW_UP_PROMPT_CHARS
    ? joined
    : `${joined.slice(0, MAX_FOLLOW_UP_PROMPT_CHARS - 16)}\n...[truncated]`;
}

function formatImpactRadiusPromptSection(
  impact: RepoMapService.RepoMapImpactRadiusResult | null,
): string | undefined {
  if (
    impact === null ||
    (impact.affectedFiles.length === 0 && impact.suggestedTestFiles.length === 0)
  ) {
    return undefined;
  }

  const lines: Array<string> = [
    `Impact radius for changed files (${impact.totalAffected} dependent ${impact.totalAffected === 1 ? "file" : "files"}):`,
  ];
  for (const file of impact.affectedFiles.slice(0, 8)) {
    const symbolsSuffix =
      file.matchedSymbols.length > 0
        ? `, symbols: ${file.matchedSymbols.slice(0, 6).join(", ")}`
        : "";
    lines.push(`- ${file.filePath} (distance ${file.distance}, via ${file.via}${symbolsSuffix})`);
  }
  if (impact.affectedFiles.length > 8 || impact.truncated) {
    const remaining = Math.max(0, impact.totalAffected - 8);
    lines.push(
      remaining > 0 ? `- ...and ${remaining} more affected files` : "- ...(impact graph truncated)",
    );
  }
  if (impact.suggestedTestFiles.length > 0) {
    const tests = impact.suggestedTestFiles
      .slice(0, 5)
      .map((entry) => entry.filePath)
      .join(", ");
    lines.push(`Suggested related tests: ${tests}`);
  }
  return lines.join("\n");
}

function formatImpactRadiusSummary(
  impact: RepoMapService.RepoMapImpactRadiusResult | null,
): string | undefined {
  if (
    impact === null ||
    (impact.affectedFiles.length === 0 && impact.suggestedTestFiles.length === 0)
  ) {
    return undefined;
  }

  const parts: Array<string> = [];
  if (impact.affectedFiles.length > 0) {
    const filesPreview = impact.affectedFiles
      .slice(0, 4)
      .map((file) => file.filePath)
      .join(", ");
    const symbols = Array.from(
      new Set(impact.affectedFiles.flatMap((file) => file.matchedSymbols)),
    ).slice(0, 6);
    const symbolNote = symbols.length > 0 ? ` (symbols: ${symbols.join(", ")})` : "";
    parts.push(
      `Impact radius: ${impact.totalAffected} dependent ${impact.totalAffected === 1 ? "file" : "files"} [${filesPreview}${impact.affectedFiles.length > 4 ? ", ..." : ""}]${symbolNote}`,
    );
  }
  if (impact.suggestedTestFiles.length > 0) {
    const testsPreview = impact.suggestedTestFiles
      .slice(0, 3)
      .map((entry) => entry.filePath)
      .join(", ");
    parts.push(`suggested tests: ${testsPreview}`);
  }
  return parts.join("; ");
}

const TEST_FILE_PATTERN = /(?:^|[/\\])[^/\\]+(?:\.(?:test|spec)\.[^./\\]+|_test\.[^./\\]+)$/iu;

export function isTestFilePath(filePath: string): boolean {
  return TEST_FILE_PATTERN.test(filePath.trim());
}

function summarizeExhaustedGates(
  failingGates: ReadonlyArray<VerificationGateCommandResult>,
  retriesUsed: number,
  maxAutoFixRetries: number,
): string {
  const names = failingGates.map((gate) => `${gate.label} (${gate.status})`).join(", ");
  return `Verification failed after ${retriesUsed}/${maxAutoFixRetries} auto-fix retries: ${names}`;
}

interface ThreadHealingState {
  readonly retriesUsed: number;
  readonly bestFailingGateCount: number;
  readonly bestPassingGateIds: ReadonlySet<string>;
  readonly bestCheckpoint: VerificationCheckpointRefInfo | null;
  readonly initialCheckpointRef?: CheckpointRef | undefined;
  readonly initialGateFailed: boolean;
}

interface VerificationLoopDeps {
  readonly milestoneHub: MilestoneHub.MilestoneHub["Service"];
  readonly getSettings: () => Effect.Effect<ServerSettingsValue>;
  readonly getThreadContext: (
    threadId: ThreadId,
    runId: RunId,
  ) => Effect.Effect<VerificationLoopThreadContext | null>;
  readonly runGates?: (
    input: VerificationGateRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly runTieredVerification?: (
    input: VerificationRunner.TieredVerificationRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly repoMapOpt?: Option.Option<RepoMapService.RepoMapService["Service"]> | undefined;
  readonly harnessPipelineOpt?:
    | Option.Option<HarnessPipelineService.HarnessPipelineService["Service"]>
    | undefined;
  readonly enableCrossModelReview?: boolean | undefined;
  readonly dispatch: (
    command: Extract<OrchestrationV2Command, { readonly type: "message.dispatch" }>,
  ) => Effect.Effect<unknown, ThreadDispatchError>;
  readonly rollbackToCheckpoint?: (input: {
    readonly threadId: ThreadId;
    readonly checkpoint: VerificationCheckpointRefInfo;
  }) => Effect.Effect<boolean>;
  readonly readChangedFiles?: (input: {
    readonly cwd: string;
    readonly baseRef?: CheckpointRef | undefined;
  }) => Effect.Effect<ReadonlyArray<string> | null>;
  readonly onExhausted?: VerificationLoopOnExhausted | undefined;
  readonly onRegressionTestWarning?: VerificationLoopOnRegressionTestWarning | undefined;
  readonly domainEvents?: Stream.Stream<OrchestrationV2DomainEvent> | undefined;
}

function createVerificationLoopService(
  deps: VerificationLoopDeps,
): VerificationLoopService["Service"] {
  const healingStateByThread = new Map<ThreadId, ThreadHealingState>();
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
      readonly enableCrossModelReview?: boolean | undefined;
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
        healingStateByThread.delete(input.threadId);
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

      const gateEffect =
        deps.runTieredVerification !== undefined
          ? deps.runTieredVerification({
              cwd,
              commands: enabledGates,
              stopOnTierFailure: true,
            })
          : deps.runGates !== undefined
            ? deps.runGates({ cwd, commands: enabledGates })
            : Effect.fail(
                new VerificationRunnerError({
                  message: "No verification gate runner configured.",
                }),
              );

      const gateOutcome = yield* gateEffect.pipe(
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

      const priorState = healingStateByThread.get(input.threadId);
      const initialPassCheckpoint = ctx.checkpoint ?? null;
      const crossModelReviewEnabled =
        input.enableCrossModelReview ??
        policy?.enableCrossModelReview ??
        deps.enableCrossModelReview ??
        false;

      if (gateOutcome.result.passed) {
        healingStateByThread.delete(input.threadId);

        const changedFilesForPass =
          deps.readChangedFiles !== undefined &&
          (priorState?.initialGateFailed === true || crossModelReviewEnabled)
            ? yield* deps
                .readChangedFiles({
                  cwd,
                  ...(priorState?.initialCheckpointRef !== undefined
                    ? { baseRef: priorState.initialCheckpointRef }
                    : initialPassCheckpoint?.ref !== undefined
                      ? { baseRef: initialPassCheckpoint.ref }
                      : {}),
                })
                .pipe(Effect.catchCause(() => Effect.succeed(null)))
            : null;

        let crossModelReview: HarnessPipelineService.CrossModelReviewResult | undefined;
        if (
          crossModelReviewEnabled &&
          (changedFilesForPass === null || changedFilesForPass.length > 0)
        ) {
          const runtimeHarnessOpt = yield* Effect.serviceOption(
            HarnessPipelineService.HarnessPipelineService,
          );
          const activeHarnessOpt = Option.isSome(runtimeHarnessOpt)
            ? runtimeHarnessOpt
            : (deps.harnessPipelineOpt ?? Option.none());
          if (Option.isSome(activeHarnessOpt)) {
            const baseRef = priorState?.initialCheckpointRef ?? initialPassCheckpoint?.ref;
            const reviewOutcome = yield* activeHarnessOpt.value
              .runCrossModelReview({
                projectId: ctx.thread.projectId,
                parentThreadId: input.threadId,
                cwd,
                ...(baseRef === undefined ? {} : { baseRef }),
              })
              .pipe(
                Effect.map((result) => result),
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "orchestration-v2.verification-loop.cross-model-review-failed",
                    {
                      threadId: input.threadId,
                      runId: input.runId,
                      cause,
                    },
                  ).pipe(Effect.as(undefined)),
                ),
              );
            if (reviewOutcome !== undefined) {
              crossModelReview = reviewOutcome;
              if (reviewOutcome.verdict === "reject") {
                yield* Effect.logWarning(
                  "orchestration-v2.verification-loop.cross-model-review-rejected",
                  {
                    threadId: input.threadId,
                    runId: input.runId,
                    findingsCount: reviewOutcome.findings.length,
                  },
                );
              }
            }
          }
        }

        if (priorState?.initialGateFailed === true && changedFilesForPass !== null) {
          if (!changedFilesForPass.some(isTestFilePath)) {
            const warning =
              "Bugfix verification recovered and passed, but no modified test file (*.test.* / *.spec.* / *_test.*) was detected in git diff.";
            yield* Effect.logWarning(
              "orchestration-v2.verification-loop.bugfix-missing-regression-test",
              {
                threadId: input.threadId,
                projectId: ctx.thread.projectId,
                runId: input.runId,
                changedFiles: changedFilesForPass,
              },
            );
            if (deps.onRegressionTestWarning !== undefined) {
              yield* deps
                .onRegressionTestWarning({
                  threadId: input.threadId,
                  projectId: ctx.thread.projectId,
                  runId: input.runId,
                  changedFiles: changedFilesForPass,
                  warning,
                })
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      "orchestration-v2.verification-loop.on-regression-test-warning-failed",
                      { threadId: input.threadId, runId: input.runId, cause },
                    ),
                  ),
                );
            }
            return {
              status: "passed",
              missingRegressionTest: true,
              warning,
              ...(crossModelReview === undefined ? {} : { crossModelReview }),
            };
          }
        }

        return {
          status: "passed",
          ...(crossModelReview === undefined ? {} : { crossModelReview }),
        };
      }

      const latestCtx = yield* deps.getThreadContext(input.threadId, input.runId);
      if (
        latestCtx === null ||
        !isRootDefaultBuildThread(latestCtx.thread) ||
        (latestCtx.latestRun !== null && latestCtx.latestRun.id !== input.runId)
      ) {
        return { status: "skipped", reason: "superseded_during_verification" };
      }

      const retriesUsed = priorState?.retriesUsed ?? 0;
      const failingGates = gateOutcome.result.results.filter(
        (result) => result.status === "failed" || result.status === "timed_out",
      );
      const failingCount = failingGates.length;
      const passingGateIds = new Set(
        gateOutcome.result.results
          .filter((result) => result.status === "passed")
          .map((result) => result.id),
      );

      const currentCheckpoint = latestCtx.checkpoint ?? ctx.checkpoint ?? null;
      const runtimeRepoMapOpt = yield* Effect.serviceOption(RepoMapService.RepoMapService);
      const activeRepoMapOpt = Option.isSome(runtimeRepoMapOpt)
        ? runtimeRepoMapOpt
        : (deps.repoMapOpt ?? Option.none());

      let impactResult: RepoMapService.RepoMapImpactRadiusResult | null = null;
      if (Option.isSome(activeRepoMapOpt) && deps.readChangedFiles !== undefined) {
        const baseRef = priorState?.initialCheckpointRef ?? currentCheckpoint?.ref;
        const changedFiles = yield* deps
          .readChangedFiles({
            cwd,
            ...(baseRef === undefined ? {} : { baseRef }),
          })
          .pipe(Effect.catchCause(() => Effect.succeed(null)));

        if (changedFiles !== null && changedFiles.length > 0) {
          impactResult = yield* Effect.suspend(() =>
            activeRepoMapOpt.value.computeImpactRadius({
              workspaceRoot: cwd,
              changedFiles,
              maxDepth: 2,
              maxFiles: 20,
            }),
          ).pipe(Effect.catchCause(() => Effect.succeed(null)));
        }
      }

      const impactPromptSection = formatImpactRadiusPromptSection(impactResult);
      const impactSummary = formatImpactRadiusSummary(impactResult);

      const introducedRegression =
        priorState !== undefined &&
        priorState.retriesUsed > 0 &&
        (failingCount > priorState.bestFailingGateCount ||
          failingGates.some((gate) => priorState.bestPassingGateIds.has(gate.id)));

      if (introducedRegression && priorState !== undefined) {
        let rolledBack = false;
        let rolledBackToCheckpointId: CheckpointId | undefined;
        if (priorState.bestCheckpoint !== null && deps.rollbackToCheckpoint !== undefined) {
          rolledBack = yield* deps
            .rollbackToCheckpoint({
              threadId: input.threadId,
              checkpoint: priorState.bestCheckpoint,
            })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("orchestration-v2.verification-loop.regression-rollback-failed", {
                  threadId: input.threadId,
                  runId: input.runId,
                  checkpointId: priorState.bestCheckpoint?.checkpointId,
                  cause,
                }).pipe(Effect.as(false)),
              ),
            );
          if (rolledBack) {
            rolledBackToCheckpointId = priorState.bestCheckpoint.checkpointId;
          }
        }

        healingStateByThread.delete(input.threadId);
        yield* Effect.logWarning("orchestration-v2.verification-loop.regression-detected", {
          threadId: input.threadId,
          runId: input.runId,
          retriesUsed,
          previousBestFailingGates: priorState.bestFailingGateCount,
          currentFailingGates: failingCount,
          rolledBack,
          rolledBackToCheckpointId,
        });

        if (deps.onExhausted !== undefined) {
          const rollbackNote = rolledBack
            ? `Rolled back to checkpoint ${rolledBackToCheckpointId}.`
            : "Stopped auto-fix retries to prevent further regressions.";
          const baseSummary = `Auto-fix attempt ${retriesUsed} regressed verification (${failingCount} failing vs best ${priorState.bestFailingGateCount}). ${rollbackNote}`;
          yield* deps
            .onExhausted({
              threadId: input.threadId,
              projectId: ctx.thread.projectId,
              runId: input.runId,
              retriesUsed,
              maxAutoFixRetries,
              failingGates,
              summary:
                impactSummary === undefined ? baseSummary : `${baseSummary} ${impactSummary}`,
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

        return {
          status: "rolled_back",
          reason: "regression",
          rolledBack,
          ...(rolledBackToCheckpointId === undefined ? {} : { rolledBackToCheckpointId }),
          retriesUsed,
          previousBestFailingGates: priorState.bestFailingGateCount,
          currentFailingGates: failingCount,
          ...(impactSummary === undefined ? {} : { impactSummary }),
        };
      }

      if (retriesUsed >= maxAutoFixRetries) {
        const baseSummary = summarizeExhaustedGates(failingGates, retriesUsed, maxAutoFixRetries);
        const summary =
          impactSummary === undefined ? baseSummary : `${baseSummary}. ${impactSummary}`;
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
        return {
          status: "exhausted",
          retriesUsed,
          maxAutoFixRetries,
          ...(impactSummary === undefined ? {} : { impactSummary }),
        };
      }

      const nextRetry = retriesUsed + 1;
      const improved = priorState === undefined || failingCount < priorState.bestFailingGateCount;
      healingStateByThread.set(input.threadId, {
        retriesUsed: nextRetry,
        bestFailingGateCount: improved ? failingCount : priorState.bestFailingGateCount,
        bestPassingGateIds: improved ? passingGateIds : priorState.bestPassingGateIds,
        bestCheckpoint: improved
          ? (currentCheckpoint ?? priorState?.bestCheckpoint ?? null)
          : priorState.bestCheckpoint,
        initialCheckpointRef: priorState?.initialCheckpointRef ?? currentCheckpoint?.ref,
        initialGateFailed: true,
      });

      const prompt = buildVerificationFollowUpPrompt({
        results: gateOutcome.result.results,
        retryAttempt: nextRetry,
        maxRetries: maxAutoFixRetries,
        impactContext: impactPromptSection,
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
        ...(impactSummary === undefined ? {} : { impactSummary }),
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
                healingStateByThread.delete(event.threadId);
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
      const checkpointRollbackOpt = yield* Effect.serviceOption(
        CheckpointRollbackService.CheckpointRollbackServiceV2,
      );
      const spawnerOpt = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
      const repoMapOpt = yield* Effect.serviceOption(RepoMapService.RepoMapService);
      const harnessPipelineOpt = yield* Effect.serviceOption(
        HarnessPipelineService.HarnessPipelineService,
      );

      const getThreadContext = Effect.fnUntraced(function* (threadId: ThreadId, runId: RunId) {
        const records = yield* projections
          .getThreadRecords(threadId, ["runs", "checkpoints", "checkpointScopes"], {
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

        const providerThreadId = run?.providerThreadId ?? records.thread.activeProviderThreadId;
        const threadScopeIds = new Set(
          records.checkpointScopes
            .filter((scope) => typeof scope.repositoryPath !== "string")
            .map((scope) => scope.id),
        );
        const readyCheckpoints = records.checkpoints.filter(
          (cp) =>
            cp.status === "ready" && (threadScopeIds.size === 0 || threadScopeIds.has(cp.scopeId)),
        );
        const matchedCheckpoint =
          (run?.checkpointId != null
            ? readyCheckpoints.find((cp) => cp.id === run.checkpointId)
            : undefined) ??
          readyCheckpoints.find((cp) => cp.runId === runId) ??
          readyCheckpoints.at(-1);
        const checkpoint: VerificationCheckpointRefInfo | null =
          matchedCheckpoint !== undefined && providerThreadId !== null
            ? {
                checkpointId: matchedCheckpoint.id,
                scopeId: matchedCheckpoint.scopeId,
                providerThreadId,
                ref: matchedCheckpoint.ref,
              }
            : null;

        return {
          thread: records.thread,
          run,
          latestRun,
          cwd,
          checkpoint,
        } satisfies VerificationLoopThreadContext;
      });

      const rollbackToCheckpoint: VerificationLoopDeps["rollbackToCheckpoint"] = Effect.fn(
        "VerificationLoopService.rollbackToCheckpoint",
      )(function* ({ threadId, checkpoint }) {
        if (Option.isNone(checkpointRollbackOpt)) {
          return false;
        }
        return yield* checkpointRollbackOpt.value
          .execute({
            threadId,
            providerThreadId: checkpoint.providerThreadId,
            checkpointId: checkpoint.checkpointId,
            scopeId: checkpoint.scopeId,
            restoreFiles: true,
          })
          .pipe(
            Effect.as(true),
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.verification-loop.checkpoint-rollback-failed", {
                threadId,
                checkpointId: checkpoint.checkpointId,
                cause,
              }).pipe(Effect.as(false)),
            ),
          );
      });

      const readChangedFiles: VerificationLoopDeps["readChangedFiles"] = Effect.fn(
        "VerificationLoopService.readChangedFiles",
      )(function* ({ cwd, baseRef }) {
        if (Option.isNone(spawnerOpt)) {
          return null;
        }
        const spawner = spawnerOpt.value;
        const diffAgainstHead = yield* spawner
          .string(ChildProcess.make("git", ["diff", "--name-only", "HEAD"], { cwd }))
          .pipe(
            Effect.catch(() =>
              spawner.string(ChildProcess.make("git", ["diff", "--name-only"], { cwd })),
            ),
            Effect.map((output) => ({ ok: true as const, output })),
            Effect.orElseSucceed(() => ({ ok: false as const, output: "" })),
          );
        if (!diffAgainstHead.ok) {
          return null;
        }
        const untracked = yield* spawner
          .string(ChildProcess.make("git", ["ls-files", "--others", "--exclude-standard"], { cwd }))
          .pipe(Effect.orElseSucceed(() => ""));
        const committedSinceCheckpoint =
          baseRef !== undefined
            ? yield* spawner
                .string(
                  ChildProcess.make("git", ["diff", "--name-only", `${baseRef}..HEAD`], { cwd }),
                )
                .pipe(Effect.orElseSucceed(() => ""))
            : "";

        const files = new Set<string>();
        for (const chunk of [diffAgainstHead.output, untracked, committedSinceCheckpoint]) {
          for (const rawLine of chunk.split(/\r?\n/u)) {
            const trimmed = rawLine.trim();
            if (trimmed.length > 0) {
              files.add(trimmed);
            }
          }
        }
        return Array.from(files);
      });

      return createVerificationLoopService({
        milestoneHub,
        getSettings: () => serverSettings.getSettings.pipe(Effect.orDie),
        getThreadContext,
        runTieredVerification: (input) => verificationRunner.runTieredVerification(input),
        repoMapOpt,
        harnessPipelineOpt,
        dispatch: (command) => threads.dispatch(command),
        rollbackToCheckpoint,
        readChangedFiles,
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
      const repoMapOpt = yield* Effect.serviceOption(RepoMapService.RepoMapService);
      const harnessPipelineOpt = yield* Effect.serviceOption(
        HarnessPipelineService.HarnessPipelineService,
      );
      return createVerificationLoopService({
        milestoneHub,
        repoMapOpt,
        harnessPipelineOpt,
        ...options,
      });
    }),
  );
}
