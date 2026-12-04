import {
  isOrchestrationV2WorkActive,
  type ModelSelection,
  type OrchestrationV2PlanStep,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type ProviderDriverKind,
  type ProviderInteractionMode,
  type ProviderInstanceId,
  type RunId,
  type ServerProvider,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type { AgentRoleAccentColor, AgentRoleConfig } from "@t3tools/contracts/settings";
import { parseSubagentRoleBadge } from "@t3tools/shared/agentRoles";
import { formatModelSlugName } from "@t3tools/shared/model";
import { resolveSubagentMetadata } from "@t3tools/client-runtime/state/subagent-display";
import { msg, type Msg } from "gt-react";
import { m, type MessageResolver } from "~/i18n/messages";
import type { TimelineEntry, TaskListPlan, WorkLogEntry } from "../../session-logic";
import { getTriggerDisplayModelName } from "./providerIconUtils";

export type CompanionPose =
  | "thinking"
  | "exploring"
  | "coding"
  | "running"
  | "orchestrating"
  | "waiting"
  | "compacting"
  | "worktree";

export interface LiveWorkSummary {
  readonly completedTools: number;
  readonly activeItemType: OrchestrationV2TurnItem["type"] | null;
  readonly activeRequestKind: string | null;
  readonly activeActionText: string | null;
}

export const EMPTY_LIVE_WORK_SUMMARY: LiveWorkSummary = {
  completedTools: 0,
  activeItemType: null,
  activeRequestKind: null,
  activeActionText: null,
};

export interface CompanionSubagentChip {
  readonly id: OrchestrationV2Subagent["id"];
  readonly title: string;
  readonly roleName: string | null;
  readonly roleColor: AgentRoleAccentColor;
  readonly modelLabel: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly driver: ProviderDriverKind;
  readonly status: OrchestrationV2Subagent["status"];
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly childThreadId: OrchestrationV2Subagent["childThreadId"];
  readonly remoteChild: OrchestrationV2Subagent["remoteChild"];
}

export interface TaskCompanionViewModel {
  readonly pose: CompanionPose;
  readonly phaseLabel: string;
  readonly actionText: string;
  readonly completedTools: number;
  readonly progressRatio: number;
  readonly interactionMode: ProviderInteractionMode;
  readonly orchestrator: {
    readonly providerInstanceId: ProviderInstanceId | null;
    readonly driver: ProviderDriverKind | null;
    readonly displayName: string | null;
    readonly modelLabel: string | null;
  };
  readonly steps: ReadonlyArray<OrchestrationV2PlanStep>;
  readonly completedSteps: number;
  readonly totalSteps: number;
  readonly squad: ReadonlyArray<CompanionSubagentChip>;
}

const POSE_PHASE_LABELS: Record<CompanionPose, Msg | string> = {
  thinking: msg({ context: "agent companion live phase" })`Thinking`,
  exploring: msg({ context: "agent companion live phase" })`Exploring`,
  coding: msg({ context: "agent companion live phase" })`Coding`,
  running: msg({ context: "agent companion live phase" })`Running`,
  orchestrating: msg({ context: "agent companion live phase" })`Orchestrating`,
  waiting: msg({ context: "agent companion live phase" })`Waiting`,
  compacting: msg({ context: "agent companion live phase" })`Compacting`,
  worktree: msg({ context: "agent companion live phase" })`Worktree`,
};

const POSE_ACTION_FALLBACKS: Record<CompanionPose, Msg | string> = {
  thinking: msg("Reasoning"),
  exploring: msg("Exploring workspace"),
  coding: msg("Editing files"),
  running: msg("Running command"),
  orchestrating: msg("Coordinating subagents"),
  waiting: msg("Waiting for input"),
  compacting: msg("Compacting context"),
  worktree: msg("Preparing worktree"),
};

function workEntryBelongsToRun(entry: WorkLogEntry, latestRunId: RunId | null): boolean {
  if (latestRunId === null) return true;
  return entry.runId === undefined || entry.runId === null || entry.runId === latestRunId;
}

function workEntryIsCompleted(entry: WorkLogEntry): boolean {
  return (
    entry.toolLifecycleStatus === "completed" ||
    entry.toolLifecycleStatus === "failed" ||
    entry.toolLifecycleStatus === "declined" ||
    entry.toolLifecycleStatus === "stopped"
  );
}

export function deriveLiveWorkSummary(
  entries: ReadonlyArray<TimelineEntry>,
  latestRunId: RunId | null,
): LiveWorkSummary {
  let completedTools = 0;
  let activeWork: WorkLogEntry | null = null;
  let lastWork: WorkLogEntry | null = null;

  for (const entry of entries) {
    if (entry.kind !== "work") continue;
    if (!workEntryBelongsToRun(entry.entry, latestRunId)) continue;
    if (entry.entry.itemType === "system_notice") continue;
    lastWork = entry.entry;
    if (entry.entry.toolLifecycleStatus === "inProgress") {
      activeWork = entry.entry;
    } else if (workEntryIsCompleted(entry.entry)) {
      completedTools += 1;
    }
  }

  const focus = activeWork ?? lastWork;
  if (focus === null) {
    return {
      completedTools,
      activeItemType: null,
      activeRequestKind: null,
      activeActionText: null,
    };
  }
  const candidateLabel = focus.label.trim() || focus.detail?.trim() || null;
  return {
    completedTools,
    activeItemType: focus.itemType ?? null,
    activeRequestKind: focus.requestKind ?? null,
    activeActionText: candidateLabel ? candidateLabel.slice(0, 72) : null,
  };
}

function poseFromLiveWork(liveWork: LiveWorkSummary): CompanionPose {
  if (liveWork.activeItemType === "file_change" || liveWork.activeRequestKind === "file-change") {
    return "coding";
  }
  if (liveWork.activeItemType === "command_execution" || liveWork.activeRequestKind === "command") {
    return "running";
  }
  if (
    liveWork.activeItemType === "file_search" ||
    liveWork.activeItemType === "web_search" ||
    liveWork.activeRequestKind === "file-read"
  ) {
    return "exploring";
  }
  if (liveWork.activeItemType === "subagent") {
    return "orchestrating";
  }
  if (liveWork.activeItemType === "compaction") {
    return "compacting";
  }
  return "thinking";
}

function resolveModelLabel(
  selection: ModelSelection | null,
  providers: ReadonlyArray<ServerProvider>,
): {
  readonly providerInstanceId: ProviderInstanceId | null;
  readonly driver: ProviderDriverKind | null;
  readonly displayName: string | null;
  readonly modelLabel: string | null;
} {
  if (selection === null) {
    return { providerInstanceId: null, driver: null, displayName: null, modelLabel: null };
  }
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model = provider?.models.find((candidate) => candidate.slug === selection.model);
  return {
    providerInstanceId: selection.instanceId,
    driver: provider?.driver ?? null,
    displayName: provider?.displayName ?? null,
    modelLabel: model
      ? getTriggerDisplayModelName(model, provider?.driver)
      : formatModelSlugName(selection.model),
  };
}

export function deriveTaskCompanionModel(
  input: {
    readonly isCompacting: boolean;
    readonly isPreparingWorktree: boolean;
    readonly awaitingUser: boolean;
    readonly liveWork: LiveWorkSummary;
    readonly taskList: TaskListPlan | null;
    readonly subagents: ReadonlyArray<OrchestrationV2Subagent>;
    readonly latestRunId: RunId | null;
    readonly agentRoles: ReadonlyArray<AgentRoleConfig>;
    readonly providers: ReadonlyArray<ServerProvider>;
    readonly orchestratorModelSelection: ModelSelection | null;
    readonly interactionMode: ProviderInteractionMode;
  },
  resolve: MessageResolver = m,
): TaskCompanionViewModel {
  const runSubagents = input.subagents.filter(
    (agent) =>
      isOrchestrationV2WorkActive(agent.status) ||
      (input.latestRunId !== null && agent.runId === input.latestRunId),
  );
  const activeSubagentCount = runSubagents.filter((agent) =>
    isOrchestrationV2WorkActive(agent.status),
  ).length;

  let pose: CompanionPose;
  if (input.awaitingUser) pose = "waiting";
  else if (input.isPreparingWorktree) pose = "worktree";
  else if (input.isCompacting) pose = "compacting";
  else if (activeSubagentCount > 0) pose = "orchestrating";
  else pose = poseFromLiveWork(input.liveWork);

  const steps = input.taskList?.steps ?? [];
  const totalSteps = steps.length;
  const completedSteps = steps.filter((step) => step.status === "completed").length;
  const runningSteps = steps.filter((step) => step.status === "running").length;
  const activeStep = steps.find((step) => step.status === "running") ?? null;

  const progressRatio =
    totalSteps > 0
      ? Math.min(0.96, Math.max(0.08, (completedSteps + runningSteps * 0.5) / totalSteps))
      : Math.min(0.92, 0.1 + (1 - 1 / (1 + input.liveWork.completedTools * 0.28)) * 0.82);

  const actionText =
    pose === "waiting" || pose === "worktree" || pose === "compacting"
      ? resolve(POSE_ACTION_FALLBACKS[pose])
      : activeStep?.text.trim() ||
        input.liveWork.activeActionText ||
        resolve(POSE_ACTION_FALLBACKS[pose]);

  const squad: Array<CompanionSubagentChip> = runSubagents.map((agent) => {
    const provider = input.providers.find(
      (candidate) => candidate.instanceId === agent.providerInstanceId,
    );
    const { badge, displayTitle } = parseSubagentRoleBadge(agent.title, input.agentRoles);
    const { modelLabel } = resolveSubagentMetadata(
      {
        model: agent.executedModel ?? agent.model ?? null,
        modelSelection: agent.modelSelection,
        provider,
      },
      resolve,
    );
    return {
      id: agent.id,
      title: displayTitle || agent.title || resolve(msg("Subagent")),
      roleName: badge?.roleName ?? null,
      roleColor: badge?.color ?? "info",
      modelLabel,
      providerInstanceId: agent.providerInstanceId,
      driver: provider?.driver ?? agent.driver,
      status: agent.status,
      startedAt: agent.startedAt ? DateTime.formatIso(agent.startedAt) : null,
      completedAt: agent.completedAt ? DateTime.formatIso(agent.completedAt) : null,
      childThreadId: agent.childThreadId,
      remoteChild: agent.remoteChild,
    };
  });

  return {
    pose,
    phaseLabel: resolve(POSE_PHASE_LABELS[pose]),
    actionText,
    completedTools: input.liveWork.completedTools,
    progressRatio,
    interactionMode: input.interactionMode,
    orchestrator: resolveModelLabel(input.orchestratorModelSelection, input.providers),
    steps,
    completedSteps,
    totalSteps,
    squad,
  };
}
