import {
  CommandId,
  HarnessRaceCandidateScore,
  HarnessRaceSummary,
  HarnessRunKind,
  ProjectId,
  ThreadId,
  VerificationRunnerError,
  type ModelSelection,
  type RuntimeMode,
  type VerificationGateRunInput,
  type VerificationGateRunResult,
} from "@t3tools/contracts";
import {
  DEFAULT_AGENT_ROLES,
  type AgentRoleConfig,
  type VerificationGateCommand,
} from "@t3tools/contracts/settings";
import {
  DEFAULT_ROLE_PIPELINES,
  buildRoleScopedPrompt,
  findRolePipeline,
  type AgentRolePipeline,
  type AgentRolePipelineStage,
} from "@t3tools/shared/agentRolePipelines";
import { findConfiguredAgentRole } from "@t3tools/shared/agentRoles";
import { buildGoalAutopilotPrompt } from "@t3tools/shared/goalAutopilot";
import { getEnabledVerificationGates } from "@t3tools/shared/verificationGates";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VerificationRunner from "../workspace/VerificationRunner.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";

export class HarnessPipelineError extends Schema.TaggedError<HarnessPipelineError>()(
  "HarnessPipelineError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export interface HarnessPipelineRoleDispatchInput {
  readonly projectId: ProjectId;
  readonly parentThreadId: ThreadId | null;
  readonly pipelineId: string;
  readonly stageIndex: number;
  readonly roleId: string;
  readonly role: AgentRoleConfig | undefined;
  readonly interactionMode: "plan" | "default";
  readonly prompt: string;
}

export interface HarnessPipelineRoleDispatchResult {
  readonly threadId: ThreadId;
  readonly roleId: string;
  readonly summary: string;
  readonly ok: boolean;
  readonly error?: string | null | undefined;
}

export interface HarnessPipelineStageResult {
  readonly stageIndex: number;
  readonly interactionMode: "plan" | "default";
  readonly roles: ReadonlyArray<string>;
  readonly dispatches: ReadonlyArray<HarnessPipelineRoleDispatchResult>;
  readonly stageSummary: string;
  readonly verificationAfterStage: VerificationGateRunResult | null;
}

export interface RunPipelineInput {
  readonly projectId: ProjectId;
  readonly pipelineId: string;
  readonly prompt: string;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly cwd?: string | undefined;
  readonly verificationGates?: ReadonlyArray<VerificationGateCommand> | undefined;
  readonly runVerificationBetweenBuildAndReview?: boolean | undefined;
  readonly pipelines?: ReadonlyArray<AgentRolePipeline> | undefined;
  readonly roles?: ReadonlyArray<AgentRoleConfig> | undefined;
}

export interface HarnessPipelineRunResult {
  readonly kind: HarnessRunKind;
  readonly pipelineId: string;
  readonly projectId: ProjectId;
  readonly parentThreadId: ThreadId | null;
  readonly stages: ReadonlyArray<HarnessPipelineStageResult>;
  readonly verificationResult: VerificationGateRunResult | null;
  readonly passed: boolean;
  readonly finalSummary: string;
}

export interface LaunchGoalWithWorktreeInput {
  readonly projectId: ProjectId;
  readonly prompt: string;
  readonly worktreeRequested: boolean;
  readonly baseRef?: string | undefined;
  readonly modelSelection?: ModelSelection | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly title?: string | undefined;
}

export interface LaunchGoalWithWorktreeResult {
  readonly kind: HarnessRunKind;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly worktreeIsolated: boolean;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly prompt: string;
}

export interface HarnessRaceCandidateInput {
  readonly candidateId?: string | undefined;
  readonly providerInstanceId: string;
  readonly model: string;
  readonly runtimeMode?: RuntimeMode | undefined;
}

export interface RunModelRaceInput {
  readonly raceId?: string | undefined;
  readonly projectId: ProjectId;
  readonly prompt: string;
  readonly baseRef: string;
  readonly candidates: ReadonlyArray<HarnessRaceCandidateInput>;
  readonly verificationGates?: ReadonlyArray<VerificationGateCommand> | undefined;
}

export interface PromoteWinnerInput {
  readonly raceId: string;
  readonly winnerThreadId: ThreadId;
}

export interface PromoteWinnerResult {
  readonly raceId: string;
  readonly winnerThreadId: ThreadId;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly promoted: boolean;
}

export interface HarnessDiffStats {
  readonly filesChanged: number;
  readonly insertions: number;
  readonly deletions: number;
}

export interface HarnessPipelineDependencies {
  readonly dispatchRole: (
    input: HarnessPipelineRoleDispatchInput,
  ) => Effect.Effect<HarnessPipelineRoleDispatchResult, HarnessPipelineError>;
  readonly provisionWorktree: (input: {
    readonly projectId: ProjectId;
    readonly baseRef: string;
    readonly branchHint?: string | undefined;
  }) => Effect.Effect<
    { readonly branch: string | null; readonly worktreePath: string },
    HarnessPipelineError
  >;
  readonly launchThread: (input: {
    readonly projectId: ProjectId;
    readonly title: string;
    readonly prompt: string;
    readonly modelSelection?: ModelSelection | undefined;
    readonly runtimeMode?: RuntimeMode | undefined;
    readonly workspaceStrategy:
      | { readonly type: "root" }
      | {
          readonly type: "worktree";
          readonly baseRef: string;
          readonly branch?: string | null | undefined;
          readonly worktreePath?: string | null | undefined;
        };
  }) => Effect.Effect<
    {
      readonly threadId: ThreadId;
      readonly branch: string | null;
      readonly worktreePath: string | null;
    },
    HarnessPipelineError
  >;
  readonly runVerificationGates: (
    input: VerificationGateRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly readDiffStats: (input: {
    readonly worktreePath: string;
    readonly baseRef: string;
  }) => Effect.Effect<HarnessDiffStats, HarnessPipelineError>;
  readonly promoteBranch: (input: {
    readonly raceId: string;
    readonly winner: HarnessRaceCandidateScore;
    readonly allCandidates: ReadonlyArray<HarnessRaceCandidateScore>;
  }) => Effect.Effect<void, HarnessPipelineError>;
  readonly getVerificationGatesConfig?: () => Effect.Effect<ReadonlyArray<VerificationGateCommand>>;
  readonly getAgentRoles?: () => Effect.Effect<ReadonlyArray<AgentRoleConfig>>;
}

export interface HarnessPipelineServiceShape {
  readonly runPipeline: (
    input: RunPipelineInput,
  ) => Effect.Effect<HarnessPipelineRunResult, HarnessPipelineError>;
  readonly launchGoalWithWorktree: (
    input: LaunchGoalWithWorktreeInput,
  ) => Effect.Effect<LaunchGoalWithWorktreeResult, HarnessPipelineError>;
  readonly runModelRace: (
    input: RunModelRaceInput,
  ) => Effect.Effect<HarnessRaceSummary, HarnessPipelineError>;
  readonly promoteWinner: (
    input: PromoteWinnerInput,
  ) => Effect.Effect<PromoteWinnerResult, HarnessPipelineError>;
}

export class HarnessPipelineService extends Context.Service<
  HarnessPipelineService,
  HarnessPipelineServiceShape
>()("t3/orchestration-v2/HarnessPipelineService") {}

const BUILD_ROLE_IDS = new Set(["coder", "ui-ux", "debugger"]);
const REVIEW_OR_TEST_ROLE_IDS = new Set(["reviewer", "tester", "security"]);

function isBuildStage(stage: AgentRolePipelineStage): boolean {
  if (stage.interactionMode !== "default") {
    return false;
  }
  const hasBuildRole = stage.roles.some((role) => BUILD_ROLE_IDS.has(role));
  const onlyReviewRoles =
    stage.roles.length > 0 && stage.roles.every((role) => REVIEW_OR_TEST_ROLE_IDS.has(role));
  return hasBuildRole && !onlyReviewRoles;
}

function isReviewOrTestStage(stage: AgentRolePipelineStage): boolean {
  return stage.roles.some((role) => REVIEW_OR_TEST_ROLE_IDS.has(role));
}

function formatVerificationSummary(stageIndex: number, result: VerificationGateRunResult): string {
  const passedCount = result.results.filter(
    (item) => item.status === "passed" || item.status === "skipped",
  ).length;
  const gateLines = result.results.map((item) => `  - ${item.label} (${item.id}): ${item.status}`);
  return [
    `Verification gates after Stage ${stageIndex + 1}: ${result.passed ? "PASSED" : "FAILED"} (${passedCount}/${result.results.length})`,
    ...gateLines,
  ].join("\n");
}

function buildStagePrompt(
  basePrompt: string,
  stageIndex: number,
  stage: AgentRolePipelineStage,
  priorStageSummaries: ReadonlyArray<string>,
): string {
  const sections = [`[Pipeline Stage ${stageIndex + 1}: ${stage.summary}]`, basePrompt.trim()];
  if (priorStageSummaries.length > 0) {
    sections.push(`Prior stage context:\n${priorStageSummaries.join("\n\n")}`);
  }
  return sections.join("\n\n");
}

export function pickRecommendedRaceWinner(
  candidates: ReadonlyArray<HarnessRaceCandidateScore>,
): ThreadId | null {
  const eligible = candidates
    .map((candidate, index) => ({ candidate, index }))
    .filter((entry) => entry.candidate.error === null);
  if (eligible.length === 0) {
    return null;
  }

  eligible.sort((left, right) => {
    const a = left.candidate;
    const b = right.candidate;
    if (a.verificationPassed !== b.verificationPassed) {
      return a.verificationPassed ? -1 : 1;
    }
    if (a.passedGates !== b.passedGates) {
      return b.passedGates - a.passedGates;
    }
    const diffLinesA = a.insertions + a.deletions;
    const diffLinesB = b.insertions + b.deletions;
    if (diffLinesA !== diffLinesB) {
      return diffLinesA - diffLinesB;
    }
    if (a.filesChanged !== b.filesChanged) {
      return a.filesChanged - b.filesChanged;
    }
    if (a.durationMs !== b.durationMs) {
      return a.durationMs - b.durationMs;
    }
    return left.index - right.index;
  });

  return eligible[0]!.candidate.threadId;
}

export function parseGitNumstat(output: string): HarnessDiffStats {
  let filesChanged = 0;
  let insertions = 0;
  let deletions = 0;
  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.length === 0) {
      continue;
    }
    const [addedRaw, removedRaw] = line.split("\t");
    if (addedRaw === undefined || removedRaw === undefined) {
      continue;
    }
    filesChanged += 1;
    const added = Number.parseInt(addedRaw, 10);
    const removed = Number.parseInt(removedRaw, 10);
    if (Number.isFinite(added)) {
      insertions += added;
    }
    if (Number.isFinite(removed)) {
      deletions += removed;
    }
  }
  return { filesChanged, insertions, deletions };
}

function createService(deps: HarnessPipelineDependencies): HarnessPipelineServiceShape {
  const races = new Map<string, HarnessRaceSummary>();
  let raceCounter = 0;

  const runPipeline: HarnessPipelineServiceShape["runPipeline"] = Effect.fn(
    "HarnessPipelineService.runPipeline",
  )(function* (input) {
    const pipelines = input.pipelines ?? DEFAULT_ROLE_PIPELINES;
    const pipeline = findRolePipeline(pipelines, input.pipelineId);
    if (pipeline === undefined) {
      return yield* new HarnessPipelineError({
        message: `Unknown role pipeline "${input.pipelineId}".`,
      });
    }

    const configuredRoles =
      input.roles ?? (deps.getAgentRoles ? yield* deps.getAgentRoles() : DEFAULT_AGENT_ROLES);
    const parentThreadId = input.parentThreadId ?? null;
    const priorStageSummaries: Array<string> = [];
    const stageResults: Array<HarnessPipelineStageResult> = [];
    let lastVerificationResult: VerificationGateRunResult | null = null;
    let allOk = true;

    for (let stageIndex = 0; stageIndex < pipeline.stages.length; stageIndex += 1) {
      const stage = pipeline.stages[stageIndex]!;
      const stagePrompt = buildStagePrompt(input.prompt, stageIndex, stage, priorStageSummaries);

      const dispatches = yield* Effect.forEach(
        stage.roles,
        (roleId) => {
          const roleConfig = findConfiguredAgentRole(configuredRoles, roleId);
          const scopedPrompt =
            roleConfig !== undefined
              ? buildRoleScopedPrompt(stagePrompt, roleConfig)
              : `[Assigned Role: @${roleId}]\n\n${stagePrompt}`;
          return deps.dispatchRole({
            projectId: input.projectId,
            parentThreadId,
            pipelineId: pipeline.id,
            stageIndex,
            roleId,
            role: roleConfig,
            interactionMode: stage.interactionMode,
            prompt: scopedPrompt,
          });
        },
        { concurrency: "unbounded" },
      );

      if (dispatches.some((dispatch) => !dispatch.ok)) {
        allOk = false;
      }

      const stageSummary = [
        `Stage ${stageIndex + 1} (${stage.roles.join(", ")}):`,
        ...dispatches.map(
          (dispatch) =>
            `- @${dispatch.roleId} (${dispatch.threadId}): [${dispatch.ok ? "ok" : "failed"}] ${dispatch.summary.trim()}`,
        ),
      ].join("\n");
      priorStageSummaries.push(stageSummary);

      let verificationAfterStage: VerificationGateRunResult | null = null;
      const nextStage = pipeline.stages[stageIndex + 1];
      if (
        nextStage !== undefined &&
        input.runVerificationBetweenBuildAndReview !== false &&
        isBuildStage(stage) &&
        isReviewOrTestStage(nextStage) &&
        input.cwd !== undefined
      ) {
        const gates =
          input.verificationGates ??
          (deps.getVerificationGatesConfig ? yield* deps.getVerificationGatesConfig() : []);
        const enabledGates = getEnabledVerificationGates(gates);
        if (enabledGates.length > 0) {
          verificationAfterStage = yield* deps
            .runVerificationGates({
              cwd: input.cwd,
              commands: enabledGates,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new HarnessPipelineError({
                    message: `Verification gates failed after stage ${stageIndex + 1}: ${cause.message}`,
                    cause,
                  }),
              ),
            );
          lastVerificationResult = verificationAfterStage;
          if (!verificationAfterStage.passed) {
            allOk = false;
          }
          priorStageSummaries.push(formatVerificationSummary(stageIndex, verificationAfterStage));
        }
      }

      stageResults.push({
        stageIndex,
        interactionMode: stage.interactionMode,
        roles: stage.roles,
        dispatches,
        stageSummary,
        verificationAfterStage,
      });
    }

    return {
      kind: "pipeline",
      pipelineId: pipeline.id,
      projectId: input.projectId,
      parentThreadId,
      stages: stageResults,
      verificationResult: lastVerificationResult,
      passed: allOk,
      finalSummary: priorStageSummaries.join("\n\n"),
    };
  });

  const launchGoalWithWorktree: HarnessPipelineServiceShape["launchGoalWithWorktree"] = Effect.fn(
    "HarnessPipelineService.launchGoalWithWorktree",
  )(function* (input) {
    const trimmedPrompt = input.prompt.trim();
    if (trimmedPrompt.length === 0) {
      return yield* new HarnessPipelineError({
        message: "Goal prompt must not be empty.",
      });
    }

    const baseRef = input.baseRef?.trim() || "HEAD";
    const goalPrompt = buildGoalAutopilotPrompt({
      objective: trimmedPrompt,
      useWorktree: input.worktreeRequested,
    });

    if (input.worktreeRequested) {
      const provisioned = yield* deps.provisionWorktree({
        projectId: input.projectId,
        baseRef,
        branchHint: input.title,
      });
      const launched = yield* deps.launchThread({
        projectId: input.projectId,
        title: input.title ?? "Goal run",
        prompt: goalPrompt,
        modelSelection: input.modelSelection,
        runtimeMode: input.runtimeMode,
        workspaceStrategy: {
          type: "worktree",
          baseRef,
          branch: provisioned.branch,
          worktreePath: provisioned.worktreePath,
        },
      });
      return {
        kind: "goal",
        projectId: input.projectId,
        threadId: launched.threadId,
        worktreeIsolated: true,
        branch: launched.branch ?? provisioned.branch,
        worktreePath: launched.worktreePath ?? provisioned.worktreePath,
        prompt: goalPrompt,
      };
    }

    const launched = yield* deps.launchThread({
      projectId: input.projectId,
      title: input.title ?? "Goal run",
      prompt: goalPrompt,
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      workspaceStrategy: { type: "root" },
    });

    return {
      kind: "goal",
      projectId: input.projectId,
      threadId: launched.threadId,
      worktreeIsolated: false,
      branch: launched.branch,
      worktreePath: launched.worktreePath,
      prompt: goalPrompt,
    };
  });

  const runModelRace: HarnessPipelineServiceShape["runModelRace"] = Effect.fn(
    "HarnessPipelineService.runModelRace",
  )(function* (input) {
    if (input.candidates.length === 0) {
      return yield* new HarnessPipelineError({
        message: "Model race requires at least one candidate.",
      });
    }
    const baseRef = input.baseRef.trim();
    if (baseRef.length === 0) {
      return yield* new HarnessPipelineError({
        message: "Model race requires a non-empty baseRef.",
      });
    }

    raceCounter += 1;
    const raceId = input.raceId?.trim() || `race:${raceCounter}`;
    const configuredGates =
      input.verificationGates ??
      (deps.getVerificationGatesConfig ? yield* deps.getVerificationGatesConfig() : []);
    const enabledGates = getEnabledVerificationGates(configuredGates);

    const candidateScores = yield* Effect.forEach(
      input.candidates,
      (candidate, index) =>
        Effect.gen(function* () {
          const candidateId = candidate.candidateId?.trim() || `candidate-${index + 1}`;
          const startedAt = yield* Clock.currentTimeMillis;

          const provisioned = yield* deps.provisionWorktree({
            projectId: input.projectId,
            baseRef,
            branchHint: `${raceId}-${candidateId}`,
          });

          const launchOutcome = yield* deps
            .launchThread({
              projectId: input.projectId,
              title: `Race ${candidateId}: ${candidate.model}`,
              prompt: input.prompt,
              modelSelection: {
                instanceId: candidate.providerInstanceId as ModelSelection["instanceId"],
                model: candidate.model,
              },
              runtimeMode: candidate.runtimeMode,
              workspaceStrategy: {
                type: "worktree",
                baseRef,
                branch: provisioned.branch,
                worktreePath: provisioned.worktreePath,
              },
            })
            .pipe(
              Effect.map((result) => ({ ok: true as const, result })),
              Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
            );

          if (!launchOutcome.ok) {
            const finishedAt = yield* Clock.currentTimeMillis;
            return {
              candidateId,
              threadId: ThreadId.make(`${raceId}:${candidateId}`),
              providerInstanceId: candidate.providerInstanceId,
              model: candidate.model,
              branch: provisioned.branch,
              worktreePath: provisioned.worktreePath,
              verificationPassed: false,
              passedGates: 0,
              totalGates: enabledGates.length,
              filesChanged: 0,
              insertions: 0,
              deletions: 0,
              durationMs: Math.max(0, Math.round(finishedAt - startedAt)),
              error: launchOutcome.error.message,
            } satisfies HarnessRaceCandidateScore;
          }

          const worktreePath = launchOutcome.result.worktreePath ?? provisioned.worktreePath;
          const branch = launchOutcome.result.branch ?? provisioned.branch;

          let verificationPassed = true;
          let passedGates = 0;
          const totalGates = enabledGates.length;
          let gateError: string | null = null;

          if (enabledGates.length > 0) {
            const gateOutcome = yield* deps
              .runVerificationGates({
                cwd: worktreePath,
                commands: enabledGates,
              })
              .pipe(
                Effect.map((result) => ({ ok: true as const, result })),
                Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
              );
            if (!gateOutcome.ok) {
              verificationPassed = false;
              gateError = gateOutcome.error.message;
            } else {
              verificationPassed = gateOutcome.result.passed;
              passedGates = gateOutcome.result.results.filter(
                (item) => item.status === "passed" || item.status === "skipped",
              ).length;
            }
          }

          const diffStats = yield* deps
            .readDiffStats({
              worktreePath,
              baseRef,
            })
            .pipe(Effect.orElseSucceed(() => ({ filesChanged: 0, insertions: 0, deletions: 0 })));

          const finishedAt = yield* Clock.currentTimeMillis;

          return {
            candidateId,
            threadId: launchOutcome.result.threadId,
            providerInstanceId: candidate.providerInstanceId,
            model: candidate.model,
            branch,
            worktreePath,
            verificationPassed,
            passedGates,
            totalGates,
            filesChanged: Math.max(0, diffStats.filesChanged),
            insertions: Math.max(0, diffStats.insertions),
            deletions: Math.max(0, diffStats.deletions),
            durationMs: Math.max(0, Math.round(finishedAt - startedAt)),
            error: gateError,
          } satisfies HarnessRaceCandidateScore;
        }),
      { concurrency: "unbounded" },
    );

    const createdAt = DateTime.formatIso(yield* DateTime.now);
    const summary: HarnessRaceSummary = {
      raceId,
      baseRef,
      prompt: input.prompt,
      candidates: candidateScores,
      recommendedWinnerThreadId: pickRecommendedRaceWinner(candidateScores),
      createdAt,
    };
    races.set(raceId, summary);
    return summary;
  });

  const promoteWinner: HarnessPipelineServiceShape["promoteWinner"] = Effect.fn(
    "HarnessPipelineService.promoteWinner",
  )(function* (input) {
    const race = races.get(input.raceId);
    if (race === undefined) {
      return yield* new HarnessPipelineError({
        message: `Race "${input.raceId}" not found.`,
      });
    }
    const winner = race.candidates.find((candidate) => candidate.threadId === input.winnerThreadId);
    if (winner === undefined) {
      return yield* new HarnessPipelineError({
        message: `Candidate thread "${input.winnerThreadId}" not found in race "${input.raceId}".`,
      });
    }
    yield* deps.promoteBranch({
      raceId: input.raceId,
      winner,
      allCandidates: race.candidates,
    });
    return {
      raceId: input.raceId,
      winnerThreadId: winner.threadId,
      branch: winner.branch,
      worktreePath: winner.worktreePath,
      promoted: true,
    };
  });

  return {
    runPipeline,
    launchGoalWithWorktree,
    runModelRace,
    promoteWinner,
  };
}

function makeLayer(deps: HarnessPipelineDependencies): Layer.Layer<HarnessPipelineService> {
  return Layer.sync(HarnessPipelineService, () => createService(deps));
}

export function makeLayerForTest(
  overrides: Partial<HarnessPipelineDependencies> = {},
): Layer.Layer<HarnessPipelineService> {
  let threadSeq = 0;
  let worktreeSeq = 0;

  const defaultDeps: HarnessPipelineDependencies = {
    dispatchRole: (input) =>
      Effect.sync(() => {
        threadSeq += 1;
        return {
          threadId: ThreadId.make(
            `thread:pipeline:${input.pipelineId}:s${input.stageIndex}:${input.roleId}:${threadSeq}`,
          ),
          roleId: input.roleId,
          summary: `Completed ${input.roleId} stage ${input.stageIndex + 1}`,
          ok: true,
        };
      }),
    provisionWorktree: (input) =>
      Effect.sync(() => {
        worktreeSeq += 1;
        const suffix = input.branchHint
          ? input.branchHint.toLowerCase().replace(/[^a-z0-9-]+/g, "-")
          : `wt-${worktreeSeq}`;
        return {
          branch: `t3/worktree/${suffix}-${worktreeSeq}`,
          worktreePath: `/tmp/t3-worktree/${input.projectId}/${suffix}-${worktreeSeq}`,
        };
      }),
    launchThread: (input) =>
      Effect.sync(() => {
        threadSeq += 1;
        return {
          threadId: ThreadId.make(`thread:harness:${threadSeq}`),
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
    runVerificationGates: (input) =>
      Effect.sync(() => ({
        passed: true,
        totalDurationMs: 0,
        results: input.commands.map((cmd) => ({
          id: cmd.id,
          label: cmd.label,
          command: cmd.command,
          status: "passed" as const,
          exitCode: 0,
          durationMs: 0,
          output: "ok",
        })),
      })),
    readDiffStats: () =>
      Effect.succeed({
        filesChanged: 1,
        insertions: 10,
        deletions: 2,
      }),
    promoteBranch: () => Effect.void,
  };

  return makeLayer({ ...defaultDeps, ...overrides });
}

export const layer: Layer.Layer<HarnessPipelineService> = Layer.effect(
  HarnessPipelineService,
  Effect.gen(function* () {
    const verificationRunnerOpt = yield* Effect.serviceOption(
      VerificationRunner.VerificationRunner,
    );
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
    const gitWorkflowOpt = yield* Effect.serviceOption(GitWorkflowService.GitWorkflowService);
    const threadLaunchOpt = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
    const spawnerOpt = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);

    let seq = 0;

    const resolveProjectCwd = Effect.fnUntraced(function* (projectId: ProjectId) {
      if (Option.isNone(projectStoreOpt)) {
        return yield* new HarnessPipelineError({
          message: `ProjectStoreV2 is unavailable to resolve project "${projectId}".`,
        });
      }
      const project = yield* projectStoreOpt.value.get(projectId).pipe(
        Effect.mapError(
          (cause) =>
            new HarnessPipelineError({
              message: `Failed to read project "${projectId}".`,
              cause,
            }),
        ),
      );
      if (Option.isNone(project)) {
        return yield* new HarnessPipelineError({
          message: `Project "${projectId}" was not found.`,
        });
      }
      return project.value.workspaceRoot;
    });

    const deps: HarnessPipelineDependencies = {
      dispatchRole: Effect.fn("HarnessPipelineService.defaultDispatchRole")(function* (input) {
        if (Option.isNone(threadLaunchOpt)) {
          return yield* new HarnessPipelineError({
            message: "ThreadLaunchService is unavailable to dispatch pipeline roles.",
          });
        }
        const settings = Option.isSome(serverSettingsOpt)
          ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
          : null;
        const modelSelection = input.role?.modelSelection ??
          settings?.textGenerationModelSelection ?? {
            instanceId: "codex" as ModelSelection["instanceId"],
            model: "gpt-5.4",
          };
        seq += 1;
        const launched = yield* threadLaunchOpt.value
          .launch({
            commandId: CommandId.make(`command:pipeline:${input.pipelineId}:${seq}`),
            projectId: input.projectId,
            title: `${input.role?.name ?? input.roleId} (Stage ${input.stageIndex + 1})`,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: input.interactionMode,
            workspaceStrategy: { type: "root" },
            initialMessage: {
              ...(input.parentThreadId ? { senderThreadId: input.parentThreadId } : {}),
              text: input.prompt,
              attachments: [],
            },
            createdBy: "agent",
            creationSource: "server",
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new HarnessPipelineError({
                  message: `Failed to launch role "${input.roleId}" in stage ${input.stageIndex + 1}.`,
                  cause,
                }),
            ),
          );
        return {
          threadId: launched.threadId,
          roleId: input.roleId,
          summary: `Dispatched @${input.roleId} on ${launched.threadId}`,
          ok: true,
        };
      }),

      provisionWorktree: Effect.fn("HarnessPipelineService.defaultProvisionWorktree")(
        function* (input) {
          if (Option.isNone(gitWorkflowOpt)) {
            return yield* new HarnessPipelineError({
              message: "GitWorkflowService is unavailable to provision worktree.",
            });
          }
          const cwd = yield* resolveProjectCwd(input.projectId);
          seq += 1;
          const branchFragment = (input.branchHint ?? "harness")
            .toLowerCase()
            .replace(/[^a-z0-9-]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 32);
          const newBranch = `t3/${branchFragment || "harness"}-${seq}`;
          const created = yield* gitWorkflowOpt.value
            .createWorktree({
              cwd,
              refName: input.baseRef,
              newRefName: newBranch,
              path: null,
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new HarnessPipelineError({
                    message: `Failed to create isolated worktree from "${input.baseRef}".`,
                    cause,
                  }),
              ),
            );
          return {
            branch: created.worktree.refName,
            worktreePath: created.worktree.path,
          };
        },
      ),

      launchThread: Effect.fn("HarnessPipelineService.defaultLaunchThread")(function* (input) {
        if (Option.isNone(threadLaunchOpt)) {
          return yield* new HarnessPipelineError({
            message: "ThreadLaunchService is unavailable to launch thread.",
          });
        }
        const settings = Option.isSome(serverSettingsOpt)
          ? yield* serverSettingsOpt.value.getSettings.pipe(Effect.orElseSucceed(() => null))
          : null;
        const modelSelection = input.modelSelection ??
          settings?.textGenerationModelSelection ?? {
            instanceId: "codex" as ModelSelection["instanceId"],
            model: "gpt-5.4",
          };
        seq += 1;
        const launched = yield* threadLaunchOpt.value
          .launch({
            commandId: CommandId.make(`command:harness:${seq}`),
            projectId: input.projectId,
            title: input.title,
            modelSelection,
            runtimeMode: input.runtimeMode ?? "full-access",
            interactionMode: "default",
            workspaceStrategy:
              input.workspaceStrategy.type === "worktree" &&
              input.workspaceStrategy.worktreePath != null
                ? {
                    type: "existing_worktree",
                    worktreePath: input.workspaceStrategy.worktreePath,
                    ...(input.workspaceStrategy.branch
                      ? { branch: input.workspaceStrategy.branch }
                      : {}),
                  }
                : input.workspaceStrategy.type === "worktree"
                  ? { type: "worktree", baseRef: input.workspaceStrategy.baseRef }
                  : { type: "root" },
            initialMessage: {
              text: input.prompt,
              attachments: [],
            },
            createdBy: "agent",
            creationSource: "server",
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new HarnessPipelineError({
                  message: `Failed to launch thread "${input.title}".`,
                  cause,
                }),
            ),
          );
        return {
          threadId: launched.threadId,
          branch: launched.projection.thread.branch,
          worktreePath: launched.projection.thread.worktreePath,
        };
      }),

      runVerificationGates: (input) =>
        Option.isSome(verificationRunnerOpt)
          ? verificationRunnerOpt.value.runGates(input)
          : Effect.fail(
              new VerificationRunnerError({
                message: "VerificationRunner service is unavailable.",
              }),
            ),

      readDiffStats: Effect.fn("HarnessPipelineService.defaultReadDiffStats")(function* (input) {
        if (Option.isNone(spawnerOpt)) {
          return { filesChanged: 0, insertions: 0, deletions: 0 };
        }
        const output = yield* spawnerOpt.value
          .string(
            ChildProcess.make("git", ["diff", "--numstat", input.baseRef], {
              cwd: input.worktreePath,
            }),
          )
          .pipe(Effect.orElseSucceed(() => ""));
        return parseGitNumstat(output);
      }),

      promoteBranch: () => Effect.void,

      getVerificationGatesConfig: () =>
        Option.isSome(serverSettingsOpt)
          ? serverSettingsOpt.value.getSettings.pipe(
              Effect.map((settings) => settings.verificationGates.commands),
              Effect.orElseSucceed(() => []),
            )
          : Effect.succeed([]),

      getAgentRoles: () =>
        Option.isSome(serverSettingsOpt)
          ? serverSettingsOpt.value.getSettings.pipe(
              Effect.map((settings) => settings.agentRoles),
              Effect.orElseSucceed(() => DEFAULT_AGENT_ROLES),
            )
          : Effect.succeed(DEFAULT_AGENT_ROLES),
    };

    return createService(deps);
  }),
);
