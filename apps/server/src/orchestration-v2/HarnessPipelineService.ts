import {
  CommandId,
  HarnessRaceCandidateScore,
  HarnessRaceSummary,
  HarnessRunKind,
  type MilestoneEvent,
  type ModelSelection,
  type OrchestrationV2Run,
  ProjectId,
  type RunId,
  type RuntimeMode,
  ThreadId,
  VerificationRunnerError,
  type VerificationGateRunInput,
  type VerificationGateRunResult,
} from "@t3tools/contracts";
import {
  DEFAULT_AGENT_ROLES,
  type AgentRoleConfig,
  type AgentRoleId,
  type VerificationGateCommand,
} from "@t3tools/contracts/settings";
import { subagentResultForRun } from "@t3tools/provider-core/server/subagentProjection";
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
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as VerificationRunner from "../workspace/VerificationRunner.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";

const DEFAULT_RUN_SETTLE_TIMEOUT_MS = 10 * 60 * 1_000;
const MAX_REVIEW_DIFF_CHARS = 80_000;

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
  readonly cwd?: string | undefined;
  readonly baseRef?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface HarnessPipelineRoleDispatchResult {
  readonly threadId: ThreadId;
  readonly roleId: string;
  readonly summary: string;
  readonly ok: boolean;
  readonly error?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly diffStats?: HarnessDiffStats | undefined;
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
  readonly baseRef?: string | undefined;
  readonly timeoutMs?: number | undefined;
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
  readonly timeoutMs?: number | undefined;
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

export type CrossModelReviewVerdict = "approve" | "reject";
export type CrossModelReviewSeverity = "low" | "medium" | "high" | "critical";

export interface CrossModelReviewFinding {
  readonly file: string;
  readonly line?: number | undefined;
  readonly severity: CrossModelReviewSeverity;
  readonly evidence: string;
}

export interface RunCrossModelReviewInput {
  readonly projectId: ProjectId;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly worktreePath?: string | undefined;
  readonly cwd?: string | undefined;
  readonly baseRef?: string | undefined;
  readonly diff?: string | undefined;
  readonly taskCriteria?: string | undefined;
  readonly authorModelSelection?: ModelSelection | undefined;
  readonly reviewerModelSelection?: ModelSelection | undefined;
  readonly availableModels?: ReadonlyArray<ModelSelection> | undefined;
  readonly timeoutMs?: number | undefined;
}

export interface CrossModelReviewResult {
  readonly verdict: CrossModelReviewVerdict;
  readonly findings: ReadonlyArray<CrossModelReviewFinding>;
  readonly reviewerModelSelection: ModelSelection;
  readonly reviewerProviderFamily: string;
  readonly authorProviderFamily: string | null;
  readonly differentFamilySelected: boolean;
  readonly threadId: ThreadId;
  readonly rawOutput: string;
  readonly parseFallback: boolean;
}

export interface HarnessThreadSettleResult {
  readonly settled: boolean;
  readonly outcome: "completed" | "failed" | "interrupted" | "cancelled" | "timed_out";
  readonly summary: string;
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
      readonly runId?: RunId | undefined;
      readonly branch: string | null;
      readonly worktreePath: string | null;
    },
    HarnessPipelineError
  >;
  readonly awaitThreadSettled?: (input: {
    readonly projectId: ProjectId;
    readonly threadId: ThreadId;
    readonly runId?: RunId | undefined;
    readonly timeoutMs?: number | undefined;
  }) => Effect.Effect<HarnessThreadSettleResult, HarnessPipelineError>;
  readonly runVerificationGates: (
    input: VerificationGateRunInput,
  ) => Effect.Effect<VerificationGateRunResult, VerificationRunnerError>;
  readonly readDiffStats: (input: {
    readonly worktreePath: string;
    readonly baseRef: string;
  }) => Effect.Effect<HarnessDiffStats, HarnessPipelineError>;
  readonly readDiffText?: (input: {
    readonly worktreePath: string;
    readonly baseRef: string;
  }) => Effect.Effect<string, HarnessPipelineError>;
  readonly promoteBranch: (input: {
    readonly raceId: string;
    readonly projectId?: ProjectId | undefined;
    readonly baseRef?: string | undefined;
    readonly winner: HarnessRaceCandidateScore;
    readonly allCandidates: ReadonlyArray<HarnessRaceCandidateScore>;
  }) => Effect.Effect<void, HarnessPipelineError>;
  readonly getVerificationGatesConfig?: () => Effect.Effect<ReadonlyArray<VerificationGateCommand>>;
  readonly getAgentRoles?: () => Effect.Effect<ReadonlyArray<AgentRoleConfig>>;
  readonly getAvailableModels?: () => Effect.Effect<ReadonlyArray<ModelSelection>>;
  readonly resolveProjectCwd?: (
    projectId: ProjectId,
  ) => Effect.Effect<string, HarnessPipelineError>;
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
  readonly runCrossModelReview: (
    input: RunCrossModelReviewInput,
  ) => Effect.Effect<CrossModelReviewResult, HarnessPipelineError>;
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

function resolveProviderFamily(selection: Pick<ModelSelection, "instanceId" | "model">): string {
  const model = selection.model.toLowerCase();
  if (/(claude|opus|sonnet|haiku)/u.test(model)) return "anthropic";
  if (/(gpt-|o1|o3|o4|codex)/u.test(model)) return "openai";
  if (/(gemini|gemma)/u.test(model)) return "google";
  if (/grok/u.test(model)) return "xai";
  if (/deepseek/u.test(model)) return "deepseek";
  if (/qwen/u.test(model)) return "qwen";
  if (/llama/u.test(model)) return "meta";

  const instance = String(selection.instanceId).toLowerCase();
  if (instance.startsWith("claude")) return "anthropic";
  if (instance.startsWith("codex")) return "openai";
  if (instance.startsWith("antigravity") || instance.startsWith("gemini")) return "google";
  if (instance.startsWith("grok")) return "xai";
  const prefix = instance.split(/[_:-]/u)[0];
  return prefix && prefix.length > 0 ? prefix : instance;
}

function selectCrossModelReviewer(input: {
  readonly authorModelSelection?: ModelSelection | undefined;
  readonly explicitReviewer?: ModelSelection | undefined;
  readonly availableModels: ReadonlyArray<ModelSelection>;
  readonly fallbackSelection: ModelSelection;
}): {
  readonly selection: ModelSelection;
  readonly authorFamily: string | null;
  readonly reviewerFamily: string;
  readonly differentFamilySelected: boolean;
} {
  const authorFamily = input.authorModelSelection
    ? resolveProviderFamily(input.authorModelSelection)
    : null;

  if (input.explicitReviewer !== undefined) {
    const reviewerFamily = resolveProviderFamily(input.explicitReviewer);
    return {
      selection: input.explicitReviewer,
      authorFamily,
      reviewerFamily,
      differentFamilySelected: authorFamily !== null && reviewerFamily !== authorFamily,
    };
  }

  const differentFamilyCandidate =
    authorFamily === null
      ? input.availableModels[0]
      : input.availableModels.find(
          (candidate) => resolveProviderFamily(candidate) !== authorFamily,
        );

  const selection = differentFamilyCandidate ?? input.availableModels[0] ?? input.fallbackSelection;
  const reviewerFamily = resolveProviderFamily(selection);
  return {
    selection,
    authorFamily,
    reviewerFamily,
    differentFamilySelected: authorFamily !== null && reviewerFamily !== authorFamily,
  };
}

function extractJsonObjectText(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) return trimmed;

  const fenced = /```(?:json)?\s*([\s\S]*?)```/iu.exec(trimmed);
  if (fenced?.[1]) {
    const candidate = fenced[1].trim();
    if (candidate.startsWith("{") && candidate.endsWith("}")) return candidate;
  }

  const firstBrace = trimmed.indexOf("{");
  const lastBrace = trimmed.lastIndexOf("}");
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return null;
}

const VALID_SEVERITIES = new Set<CrossModelReviewSeverity>(["low", "medium", "high", "critical"]);

function normalizeReviewSeverity(value: unknown): CrossModelReviewSeverity {
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase() as CrossModelReviewSeverity;
    if (VALID_SEVERITIES.has(normalized)) return normalized;
  }
  return "medium";
}

function parseCrossModelReviewOutput(rawOutput: string): {
  readonly verdict: CrossModelReviewVerdict;
  readonly findings: ReadonlyArray<CrossModelReviewFinding>;
  readonly parseFallback: boolean;
} {
  const jsonText = extractJsonObjectText(rawOutput);
  if (jsonText !== null) {
    try {
      const parsed: unknown = JSON.parse(jsonText);
      if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
        const record = parsed as Record<string, unknown>;
        const rawVerdict =
          typeof record.verdict === "string" ? record.verdict.trim().toLowerCase() : "";
        if (rawVerdict === "approve" || rawVerdict === "reject") {
          const rawFindings = Array.isArray(record.findings) ? record.findings : [];
          const findings: Array<CrossModelReviewFinding> = [];
          for (const item of rawFindings) {
            if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
            const entry = item as Record<string, unknown>;
            const file =
              typeof entry.file === "string" && entry.file.trim().length > 0
                ? entry.file.trim()
                : "unknown";
            const line =
              typeof entry.line === "number" && Number.isInteger(entry.line) && entry.line > 0
                ? entry.line
                : undefined;
            const severity = normalizeReviewSeverity(entry.severity);
            const evidence =
              typeof entry.evidence === "string" && entry.evidence.trim().length > 0
                ? entry.evidence.trim()
                : JSON.stringify(entry);
            findings.push({
              file,
              ...(line === undefined ? {} : { line }),
              severity,
              evidence,
            });
          }
          return {
            verdict: rawVerdict,
            findings,
            parseFallback: false,
          };
        }
      }
    } catch {
      // Fall through to fail-closed fallback below.
    }
  }

  const trimmed = rawOutput.trim();
  return {
    verdict: "reject",
    parseFallback: true,
    findings: [
      {
        file: "review",
        severity: "high",
        evidence:
          trimmed.length > 0
            ? `Cross-model reviewer returned non-JSON or invalid verdict (fail-closed): ${trimmed.slice(0, 500)}`
            : "Cross-model reviewer returned empty output (fail-closed).",
      },
    ],
  };
}

function buildBlindReviewPrompt(input: {
  readonly diff: string;
  readonly taskCriteria?: string | undefined;
}): string {
  const truncatedDiff =
    input.diff.length > MAX_REVIEW_DIFF_CHARS
      ? `${input.diff.slice(0, MAX_REVIEW_DIFF_CHARS)}\n\n...[diff truncated at ${MAX_REVIEW_DIFF_CHARS} chars]...`
      : input.diff;
  const sections = [
    "Perform a blind adversarial code review of the git diff below.",
    "No author rationale or explanation is provided so you can judge strictly from the code.",
    "Check for correctness bugs, regressions, edge cases, security issues, and missing tests.",
    ...(input.taskCriteria && input.taskCriteria.trim().length > 0
      ? [`Task criteria:\n${input.taskCriteria.trim()}`]
      : []),
    'Respond with ONLY a single valid JSON object matching:\n{"verdict":"approve"|"reject","findings":[{"file":"path","line":1,"severity":"low"|"medium"|"high"|"critical","evidence":"concrete issue"}]}',
    `Git diff:\n\`\`\`diff\n${truncatedDiff.trim()}\n\`\`\``,
  ];
  return sections.join("\n\n");
}

function createService(deps: HarnessPipelineDependencies): HarnessPipelineServiceShape {
  const races = new Map<string, HarnessRaceSummary>();
  const raceMeta = new Map<string, { readonly projectId: ProjectId; readonly baseRef: string }>();
  let raceCounter = 0;

  const awaitSettle =
    deps.awaitThreadSettled ??
    (() =>
      Effect.succeed({
        settled: true,
        outcome: "completed" as const,
        summary: "",
      }));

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
            ...(input.cwd !== undefined ? { cwd: input.cwd } : {}),
            ...(input.baseRef !== undefined ? { baseRef: input.baseRef } : {}),
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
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
      const stageVerificationCwd =
        input.cwd ?? dispatches.find((dispatch) => dispatch.worktreePath != null)?.worktreePath;
      if (
        nextStage !== undefined &&
        input.runVerificationBetweenBuildAndReview !== false &&
        isBuildStage(stage) &&
        isReviewOrTestStage(nextStage) &&
        stageVerificationCwd !== undefined &&
        stageVerificationCwd !== null
      ) {
        const gates =
          input.verificationGates ??
          (deps.getVerificationGatesConfig ? yield* deps.getVerificationGatesConfig() : []);
        const enabledGates = getEnabledVerificationGates(gates);
        if (enabledGates.length > 0) {
          verificationAfterStage = yield* deps
            .runVerificationGates({
              cwd: stageVerificationCwd,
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

          const settleOutcome = yield* awaitSettle({
            projectId: input.projectId,
            threadId: launchOutcome.result.threadId,
            runId: launchOutcome.result.runId,
            timeoutMs: input.timeoutMs ?? DEFAULT_RUN_SETTLE_TIMEOUT_MS,
          }).pipe(
            Effect.map((result) => ({ ok: true as const, result })),
            Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
          );

          if (!settleOutcome.ok) {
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
              verificationPassed: false,
              passedGates: 0,
              totalGates: enabledGates.length,
              filesChanged: Math.max(0, diffStats.filesChanged),
              insertions: Math.max(0, diffStats.insertions),
              deletions: Math.max(0, diffStats.deletions),
              durationMs: Math.max(0, Math.round(finishedAt - startedAt)),
              error: settleOutcome.error.message,
            } satisfies HarnessRaceCandidateScore;
          }

          if (!settleOutcome.result.settled || settleOutcome.result.outcome !== "completed") {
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
              verificationPassed: false,
              passedGates: 0,
              totalGates: enabledGates.length,
              filesChanged: Math.max(0, diffStats.filesChanged),
              insertions: Math.max(0, diffStats.insertions),
              deletions: Math.max(0, diffStats.deletions),
              durationMs: Math.max(0, Math.round(finishedAt - startedAt)),
              error:
                settleOutcome.result.outcome === "timed_out"
                  ? "Candidate timed out waiting for completion."
                  : `Candidate run ended with status "${settleOutcome.result.outcome}".`,
            } satisfies HarnessRaceCandidateScore;
          }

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
    raceMeta.set(raceId, { projectId: input.projectId, baseRef });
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
    const meta = raceMeta.get(input.raceId);
    yield* deps.promoteBranch({
      raceId: input.raceId,
      projectId: meta?.projectId,
      baseRef: meta?.baseRef ?? race.baseRef,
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

  const runCrossModelReview: HarnessPipelineServiceShape["runCrossModelReview"] = Effect.fn(
    "HarnessPipelineService.runCrossModelReview",
  )(function* (input) {
    const configuredRoles = deps.getAgentRoles ? yield* deps.getAgentRoles() : DEFAULT_AGENT_ROLES;
    const baseReviewerRole = findConfiguredAgentRole(configuredRoles, "reviewer");
    const availableModels =
      input.availableModels ?? (deps.getAvailableModels ? yield* deps.getAvailableModels() : []);
    const fallbackSelection: ModelSelection = baseReviewerRole?.modelSelection ?? {
      instanceId: "claudeAgent" as ModelSelection["instanceId"],
      model: "claude-sonnet-4-5",
    };

    const selected = selectCrossModelReviewer({
      authorModelSelection: input.authorModelSelection,
      explicitReviewer: input.reviewerModelSelection,
      availableModels,
      fallbackSelection,
    });

    const baseRef = input.baseRef?.trim() || "HEAD";
    let diffTargetCwd = input.worktreePath ?? input.cwd;
    if (diffTargetCwd === undefined && input.diff === undefined && deps.resolveProjectCwd) {
      diffTargetCwd = yield* deps.resolveProjectCwd(input.projectId);
    }
    const diffText =
      input.diff !== undefined
        ? input.diff
        : diffTargetCwd !== undefined && deps.readDiffText
          ? yield* deps.readDiffText({ worktreePath: diffTargetCwd, baseRef })
          : "";

    if (diffText.trim().length === 0) {
      return yield* new HarnessPipelineError({
        message: "Cross-model review requires a non-empty diff or readable workspace diff.",
      });
    }

    const blindPrompt = buildBlindReviewPrompt({
      diff: diffText,
      taskCriteria: input.taskCriteria,
    });

    const reviewerRole: AgentRoleConfig = {
      id: (baseReviewerRole?.id ?? "reviewer") as AgentRoleId,
      name: baseReviewerRole?.name ?? "Reviewer",
      description:
        baseReviewerRole?.description ??
        "Independent read-only audit for regressions, edge cases, and style rules.",
      modelSelection: selected.selection,
      interactionMode: "plan",
      isolation: "shared",
      instructions:
        baseReviewerRole?.instructions ??
        "Audit diffs critically for correctness, missing edge cases, security issues, and test gaps.",
      color: baseReviewerRole?.color ?? "guest",
      enabled: true,
    };

    const dispatchResult = yield* deps.dispatchRole({
      projectId: input.projectId,
      parentThreadId: input.parentThreadId ?? null,
      pipelineId: "cross-model-review",
      stageIndex: 0,
      roleId: reviewerRole.id,
      role: reviewerRole,
      interactionMode: "plan",
      prompt: blindPrompt,
      ...(diffTargetCwd !== undefined ? { cwd: diffTargetCwd } : {}),
      baseRef,
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    });

    if (!dispatchResult.ok) {
      const errorText = dispatchResult.error ?? dispatchResult.summary;
      return {
        verdict: "reject",
        findings: [
          {
            file: "review",
            severity: "high",
            evidence:
              errorText.trim().length > 0
                ? `Cross-model reviewer dispatch failed (fail-closed): ${errorText.trim()}`
                : "Cross-model reviewer dispatch failed (fail-closed).",
          },
        ],
        reviewerModelSelection: selected.selection,
        reviewerProviderFamily: selected.reviewerFamily,
        authorProviderFamily: selected.authorFamily,
        differentFamilySelected: selected.differentFamilySelected,
        threadId: dispatchResult.threadId,
        rawOutput: dispatchResult.summary,
        parseFallback: true,
      };
    }

    const parsed = parseCrossModelReviewOutput(dispatchResult.summary);
    return {
      verdict: parsed.verdict,
      findings: parsed.findings,
      reviewerModelSelection: selected.selection,
      reviewerProviderFamily: selected.reviewerFamily,
      authorProviderFamily: selected.authorFamily,
      differentFamilySelected: selected.differentFamilySelected,
      threadId: dispatchResult.threadId,
      rawOutput: dispatchResult.summary,
      parseFallback: parsed.parseFallback,
    };
  });

  return {
    runPipeline,
    launchGoalWithWorktree,
    runModelRace,
    promoteWinner,
    runCrossModelReview,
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
          runId: `run:harness:${threadSeq}` as RunId,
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
      Effect.succeed({
        settled: true,
        outcome: "completed" as const,
        summary: `Completed ${threadId}`,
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
    readDiffText: () => Effect.succeed(""),
    promoteBranch: () => Effect.void,
    getAvailableModels: () => Effect.succeed([]),
  };

  return makeLayer({ ...defaultDeps, ...overrides });
}

function isTerminalRunStatus(status: OrchestrationV2Run["status"]): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

function mapRunStatusToSettleOutcome(
  status: OrchestrationV2Run["status"],
): HarnessThreadSettleResult["outcome"] {
  switch (status) {
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "interrupted":
      return "interrupted";
    case "cancelled":
    case "rolled_back":
      return "cancelled";
    default:
      return "failed";
  }
}

function extractSummaryForRun(
  records: Pick<
    import("@t3tools/contracts").OrchestrationV2ThreadProjection,
    "runs" | "messages" | "turnItems" | "providerTurns"
  >,
  run: OrchestrationV2Run | undefined,
  settledOutcome?: "completed" | "failed" | "interrupted" | "cancelled" | undefined,
): string {
  if (run !== undefined) {
    const effectiveRun = settledOutcome !== undefined ? { ...run, status: settledOutcome } : run;
    const result = subagentResultForRun(records, effectiveRun);
    if (
      (result.messageId !== null || result.turnItemId !== null) &&
      result.text.trim().length > 0
    ) {
      return result.text.trim();
    }
  }
  for (let i = records.messages.length - 1; i >= 0; i -= 1) {
    const msg = records.messages[i]!;
    if (msg.role === "assistant" && msg.text.trim().length > 0) {
      return msg.text.trim();
    }
  }
  return "";
}

export const layer: Layer.Layer<HarnessPipelineService> = Layer.effect(
  HarnessPipelineService,
  Effect.gen(function* () {
    const verificationRunnerOpt = yield* Effect.serviceOption(
      VerificationRunner.VerificationRunner,
    );
    const serverSettingsOpt = yield* Effect.serviceOption(ServerSettings.ServerSettingsService);
    const projectStoreOpt = yield* Effect.serviceOption(ProjectStore.ProjectStoreV2);
    const projectionStoreOpt = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
    const milestoneHubOpt = yield* Effect.serviceOption(MilestoneHub.MilestoneHub);
    const providerRegistryOpt = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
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

    const readRunSummary = Effect.fnUntraced(function* (
      threadId: ThreadId,
      runId?: RunId | undefined,
      settledOutcome?: "completed" | "failed" | "interrupted" | "cancelled" | undefined,
    ) {
      if (Option.isNone(projectionStoreOpt)) {
        return { run: undefined, summary: "" };
      }
      const records = yield* projectionStoreOpt.value
        .getThreadRecords(threadId, ["runs", "messages", "turnItems", "providerTurns"])
        .pipe(Effect.orElseSucceed(() => null));
      if (records === null) {
        return { run: undefined, summary: "" };
      }
      const targetRun =
        runId !== undefined
          ? records.runs.find((candidate) => candidate.id === runId)
          : records.runs.reduce<OrchestrationV2Run | undefined>(
              (latest, candidate) =>
                latest === undefined || candidate.ordinal > latest.ordinal ? candidate : latest,
              undefined,
            );
      return {
        run: targetRun,
        summary: extractSummaryForRun(records, targetRun, settledOutcome),
      };
    });

    const awaitThreadSettled: NonNullable<HarnessPipelineDependencies["awaitThreadSettled"]> =
      Effect.fn("HarnessPipelineService.defaultAwaitThreadSettled")(function* (input) {
        const timeoutMs = input.timeoutMs ?? DEFAULT_RUN_SETTLE_TIMEOUT_MS;
        if (Option.isNone(milestoneHubOpt)) {
          const snapshot = yield* readRunSummary(input.threadId, input.runId);
          if (snapshot.run !== undefined && isTerminalRunStatus(snapshot.run.status)) {
            return {
              settled: true,
              outcome: mapRunStatusToSettleOutcome(snapshot.run.status),
              summary: snapshot.summary,
            };
          }
          return yield* new HarnessPipelineError({
            message: "MilestoneHub is unavailable to await thread completion.",
          });
        }

        const hub = milestoneHubOpt.value;
        return yield* Effect.scoped(
          Effect.gen(function* () {
            const settledDeferred =
              yield* Deferred.make<
                Extract<MilestoneEvent, { readonly type: "thread.run_settled" }>
              >();
            const filter = {
              types: ["thread.run_settled" as const],
              threadIds: [input.threadId],
              includeSubagentChildren: true,
            };
            const stream = yield* hub.subscribe(filter);
            const fiber = yield* stream.pipe(
              Stream.runForEach((event) => {
                if (
                  event.type === "thread.run_settled" &&
                  event.threadId === input.threadId &&
                  (input.runId === undefined || event.runId === input.runId)
                ) {
                  return Deferred.succeed(settledDeferred, event).pipe(Effect.ignore);
                }
                return Effect.void;
              }),
              Effect.ignoreCause,
              Effect.forkScoped,
            );

            // Check buffered recent milestones and projection after subscribing to close any race window.
            const recent = yield* hub.recent({ filter });
            const matchedRecent = [...recent.events]
              .reverse()
              .find(
                (
                  event,
                ): event is Extract<MilestoneEvent, { readonly type: "thread.run_settled" }> =>
                  event.type === "thread.run_settled" &&
                  event.threadId === input.threadId &&
                  (input.runId === undefined || event.runId === input.runId),
              );
            if (matchedRecent !== undefined) {
              yield* Deferred.succeed(settledDeferred, matchedRecent).pipe(Effect.ignore);
            } else {
              const snapshot = yield* readRunSummary(input.threadId, input.runId);
              if (snapshot.run !== undefined && isTerminalRunStatus(snapshot.run.status)) {
                yield* Fiber.interrupt(fiber).pipe(Effect.ignore);
                return {
                  settled: true,
                  outcome: mapRunStatusToSettleOutcome(snapshot.run.status),
                  summary: snapshot.summary,
                };
              }
            }

            const settledOpt = yield* Deferred.await(settledDeferred).pipe(
              Effect.timeoutOption(Duration.millis(timeoutMs)),
              Effect.ensuring(Fiber.interrupt(fiber).pipe(Effect.ignore)),
            );

            if (Option.isNone(settledOpt)) {
              return {
                settled: false,
                outcome: "timed_out" as const,
                summary: `Timed out after ${timeoutMs}ms waiting for thread ${input.threadId} to settle.`,
              };
            }

            const snapshot = yield* readRunSummary(
              input.threadId,
              settledOpt.value.runId,
              settledOpt.value.outcome,
            );
            return {
              settled: true,
              outcome: settledOpt.value.outcome,
              summary: snapshot.summary,
            };
          }),
        );
      });

    const readDiffStats: HarnessPipelineDependencies["readDiffStats"] = Effect.fn(
      "HarnessPipelineService.defaultReadDiffStats",
    )(function* (input) {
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
    });

    const readDiffText: NonNullable<HarnessPipelineDependencies["readDiffText"]> = Effect.fn(
      "HarnessPipelineService.defaultReadDiffText",
    )(function* (input) {
      if (Option.isNone(spawnerOpt)) {
        return "";
      }
      const withRef = yield* spawnerOpt.value
        .string(
          ChildProcess.make("git", ["diff", input.baseRef], {
            cwd: input.worktreePath,
          }),
        )
        .pipe(Effect.orElseSucceed(() => null));
      const raw =
        withRef !== null
          ? withRef
          : yield* spawnerOpt.value
              .string(ChildProcess.make("git", ["diff"], { cwd: input.worktreePath }))
              .pipe(Effect.orElseSucceed(() => ""));
      return raw.length > MAX_REVIEW_DIFF_CHARS ? raw.slice(0, MAX_REVIEW_DIFF_CHARS) : raw;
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
        const baseRef = input.baseRef?.trim() || "HEAD";
        const useWorktree = input.role?.isolation === "worktree";
        seq += 1;
        const launched = yield* threadLaunchOpt.value
          .launch({
            commandId: CommandId.make(`command:pipeline:${input.pipelineId}:${seq}`),
            projectId: input.projectId,
            title: `${input.role?.name ?? input.roleId} (Stage ${input.stageIndex + 1})`,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: input.interactionMode,
            workspaceStrategy: useWorktree ? { type: "worktree", baseRef } : { type: "root" },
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

        const launchedRunId = launched.projection.runs.at(-1)?.id;
        const settleOutcome = yield* awaitThreadSettled({
          projectId: input.projectId,
          threadId: launched.threadId,
          runId: launchedRunId,
          timeoutMs: input.timeoutMs ?? DEFAULT_RUN_SETTLE_TIMEOUT_MS,
        });

        const worktreePath = launched.projection.thread.worktreePath;
        const branch = launched.projection.thread.branch;
        const diffTargetCwd = worktreePath ?? input.cwd;
        const diffStats =
          diffTargetCwd !== undefined
            ? yield* readDiffStats({ worktreePath: diffTargetCwd, baseRef }).pipe(
                Effect.orElseSucceed(() => undefined),
              )
            : undefined;

        const ok = settleOutcome.settled && settleOutcome.outcome === "completed";
        const fallbackSummary =
          settleOutcome.summary.trim().length > 0
            ? settleOutcome.summary.trim()
            : ok
              ? `Completed @${input.roleId} on ${launched.threadId}`
              : `Role @${input.roleId} ended with ${settleOutcome.outcome}`;

        return {
          threadId: launched.threadId,
          roleId: input.roleId,
          summary: fallbackSummary,
          ok,
          ...(ok ? {} : { error: fallbackSummary }),
          branch,
          worktreePath,
          ...(diffStats === undefined ? {} : { diffStats }),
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
          runId: launched.projection.runs.at(-1)?.id,
          branch: launched.projection.thread.branch,
          worktreePath: launched.projection.thread.worktreePath,
        };
      }),

      awaitThreadSettled,

      runVerificationGates: (input) =>
        Option.isSome(verificationRunnerOpt)
          ? verificationRunnerOpt.value.runGates(input)
          : Effect.fail(
              new VerificationRunnerError({
                message: "VerificationRunner service is unavailable.",
              }),
            ),

      readDiffStats,
      readDiffText,

      promoteBranch: Effect.fn("HarnessPipelineService.defaultPromoteBranch")(function* (input) {
        const winnerBranch = input.winner.branch?.trim();
        if (!winnerBranch) {
          return yield* new HarnessPipelineError({
            message: `Winner candidate "${input.winner.threadId}" has no branch to promote.`,
          });
        }
        if (Option.isNone(spawnerOpt)) {
          return yield* new HarnessPipelineError({
            message: "ChildProcessSpawner is unavailable to promote winner branch.",
          });
        }
        const spawner = spawnerOpt.value;
        let targetCwd: string | null = null;
        if (input.projectId !== undefined) {
          targetCwd = yield* resolveProjectCwd(input.projectId);
        } else if (input.winner.worktreePath !== null && Option.isSome(gitWorkflowOpt)) {
          targetCwd = yield* gitWorkflowOpt.value
            .repositoryRoot(input.winner.worktreePath)
            .pipe(Effect.orElseSucceed(() => null));
        }
        if (targetCwd === null || targetCwd.trim().length === 0) {
          return yield* new HarnessPipelineError({
            message: `Unable to resolve target repository path to promote branch "${winnerBranch}".`,
          });
        }

        const dirtyOutput = yield* spawner
          .string(ChildProcess.make("git", ["status", "--porcelain"], { cwd: targetCwd }))
          .pipe(
            Effect.mapError(
              (cause) =>
                new HarnessPipelineError({
                  message: `Failed to inspect git status in "${targetCwd}".`,
                  cause,
                }),
            ),
          );
        if (dirtyOutput.trim().length > 0) {
          return yield* new HarnessPipelineError({
            message: `Cannot promote branch "${winnerBranch}" into dirty workspace "${targetCwd}".`,
          });
        }

        const baseRef = input.baseRef?.trim();
        if (baseRef && baseRef !== "HEAD" && Option.isSome(gitWorkflowOpt)) {
          const localBranches = yield* gitWorkflowOpt.value
            .listLocalBranchNames(targetCwd)
            .pipe(Effect.orElseSucceed(() => [] as string[]));
          if (localBranches.includes(baseRef)) {
            const current = yield* gitWorkflowOpt.value
              .currentBranch(targetCwd)
              .pipe(Effect.orElseSucceed(() => null));
            if (current !== baseRef) {
              yield* gitWorkflowOpt.value.switchRef({ cwd: targetCwd, refName: baseRef }).pipe(
                Effect.mapError(
                  (cause) =>
                    new HarnessPipelineError({
                      message: `Failed to switch target workspace to "${baseRef}" before promotion.`,
                      cause,
                    }),
                ),
              );
            }
          }
        }

        const ffExit = yield* spawner
          .exitCode(
            ChildProcess.make("git", ["merge", "--ff-only", winnerBranch], { cwd: targetCwd }),
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new HarnessPipelineError({
                  message: `Failed to fast-forward merge "${winnerBranch}".`,
                  cause,
                }),
            ),
          );

        if (Number(ffExit) !== 0) {
          const rangeStart = baseRef && baseRef.length > 0 ? baseRef : "HEAD";
          const commitsRaw = yield* spawner
            .string(
              ChildProcess.make(
                "git",
                ["rev-list", "--reverse", `${rangeStart}..${winnerBranch}`],
                {
                  cwd: targetCwd,
                },
              ),
            )
            .pipe(Effect.orElseSucceed(() => ""));
          const commits = commitsRaw
            .split(/\r?\n/u)
            .map((line) => line.trim())
            .filter((line) => line.length > 0);

          if (commits.length === 0) {
            const ancestorExit = yield* spawner
              .exitCode(
                ChildProcess.make("git", ["merge-base", "--is-ancestor", winnerBranch, "HEAD"], {
                  cwd: targetCwd,
                }),
              )
              .pipe(Effect.orElseSucceed(() => 1));
            if (Number(ancestorExit) !== 0) {
              return yield* new HarnessPipelineError({
                message: `Cannot promote "${winnerBranch}": fast-forward failed and no commits found in ${rangeStart}..${winnerBranch}.`,
              });
            }
          } else {
            const cherryExit = yield* spawner
              .exitCode(ChildProcess.make("git", ["cherry-pick", ...commits], { cwd: targetCwd }))
              .pipe(Effect.orElseSucceed(() => 1));
            if (Number(cherryExit) !== 0) {
              yield* spawner
                .exitCode(ChildProcess.make("git", ["cherry-pick", "--abort"], { cwd: targetCwd }))
                .pipe(Effect.ignore);
              return yield* new HarnessPipelineError({
                message: `Failed to promote "${winnerBranch}" via fast-forward merge or cherry-pick.`,
              });
            }
          }
        }

        if (Option.isSome(gitWorkflowOpt)) {
          yield* gitWorkflowOpt.value.invalidateStatus(targetCwd);
        }
      }),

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

      getAvailableModels: () =>
        Option.isSome(providerRegistryOpt)
          ? providerRegistryOpt.value.getProviders.pipe(
              Effect.map((providers) =>
                providers
                  .filter((p) => p.enabled && p.installed && p.status === "ready")
                  .flatMap((p) =>
                    p.models.slice(0, 1).map((m) => ({
                      instanceId: p.instanceId,
                      model: m.slug,
                    })),
                  ),
              ),
              Effect.orElseSucceed(() => []),
            )
          : Effect.succeed([]),
      resolveProjectCwd,
    };

    return createService(deps);
  }),
);
