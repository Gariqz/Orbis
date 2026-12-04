import { useAtomValue } from "@effect/atom-react";
import type { ThreadStructure } from "@t3tools/client-runtime/state/shell";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2Subagent,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type { AgentRoleConfig, TaskCompanionStyle } from "@t3tools/contracts/settings";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import {
  CheckCircle2Icon,
  CheckIcon,
  ChevronDownIcon,
  CircleDashedIcon,
  CircleDotIcon,
} from "lucide-react";
import { use, useState, type ReactNode } from "react";

import { SideThreadsOpenContext, useSideThreadTrigger } from "~/hooks/useSideThreadTrigger";
import { updateClientSettings, useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { observeVisibleAnimation } from "~/lib/visibleAnimation";
import { deriveProviderInstanceEntries } from "~/providerInstances";
import { providersIgnoringCheckedAtAtom, serverEnvironment } from "~/state/server";
import { environmentThreadDetails } from "~/state/threads";
import { findLatestTaskList } from "~/session-logic";
import { DEFAULT_INTERACTION_MODE } from "~/types";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { AgentElapsed } from "./AgentElapsed";
import { AgentRoleBadge, agentRoleActiveBorderClassName } from "./AgentRoleBadge";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";
import { MiniSubagentCompanionDot, TaskCompanionSprite } from "./TaskCompanionSprites";
import { deriveTaskCompanionModel } from "./taskCompanion.logic";
import { TimelineLiveWorkCtx, TimelineRowActivityCtx, TimelineRowCtx } from "./timelineRowContext";
import { EnvironmentSubagentAvatar } from "./V2LifecycleRow";

const EMPTY_PLANS: ThreadStructure["plans"] = [];
const EMPTY_RUNS: ThreadStructure["runs"] = [];
const EMPTY_SUBAGENTS: ReadonlyArray<OrchestrationV2Subagent> = [];
const EMPTY_AGENT_ROLES: ReadonlyArray<AgentRoleConfig> = [];

type ActiveCompanionStyle = Exclude<TaskCompanionStyle, "off">;

const COMPANION_STYLE_OPTIONS: ReadonlyArray<readonly [ActiveCompanionStyle, Msg | string]> = [
  ["pixel-cat", msg({ context: "working task companion avatar" })`Pixel Cat`],
  ["pixel-bot", msg({ context: "working task companion avatar" })`Pixel Bot`],
  ["spark-orb", msg({ context: "working task companion avatar" })`Spark Orb`],
  ["minimal", msg({ context: "working task companion avatar" })`Minimal`],
];

export function TaskCompanionStrip({
  threadRef,
  compacting,
  timerNode,
  backgroundSetupChip,
  fallback,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly compacting: boolean;
  readonly timerNode: ReactNode;
  readonly backgroundSetupChip: ReactNode;
  readonly fallback: ReactNode;
}) {
  const gt = useGT();
  const messages = useMessages();
  const style = useClientSettings((settings) => settings.taskCompanionStyle);
  const { onOpenThread } = use(TimelineRowCtx);
  const { isPreparingWorktree, awaitingUser, latestRunId } = use(TimelineRowActivityCtx);
  const liveWorkSummary = use(TimelineLiveWorkCtx);
  const threadAtom = environmentThreadDetails.quietThreadAtom(threadRef);
  const hasProjection = useAtomValue(threadAtom, (thread) => thread?.projection !== undefined);
  const plans = useAtomValue(threadAtom, (thread) => thread?.projection.plans ?? EMPTY_PLANS);
  const runs = useAtomValue(threadAtom, (thread) => thread?.projection.runs ?? EMPTY_RUNS);
  const subagents = useAtomValue(
    threadAtom,
    (thread) => thread?.projection.subagents ?? EMPTY_SUBAGENTS,
  );
  const threadModelSelection = useAtomValue(
    threadAtom,
    (thread) => thread?.projection.thread.modelSelection ?? null,
  );
  const interactionMode = useAtomValue(
    threadAtom,
    (thread) => thread?.projection.thread.interactionMode ?? DEFAULT_INTERACTION_MODE,
  );
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(threadRef.environmentId));
  const agentRoles = useAtomValue(
    serverEnvironment.settingsValueAtom(threadRef.environmentId),
    (settings) => settings?.agentRoles ?? EMPTY_AGENT_ROLES,
  );
  const trigger = useSideThreadTrigger();
  const canOpen = use(SideThreadsOpenContext);
  const [stepsExpanded, setStepsExpanded] = useState(false);
  const [celebrateCount, setCelebrateCount] = useState(0);

  if (style === "off") {
    return null;
  }
  if (!hasProjection) {
    return <>{fallback}</>;
  }

  const taskList = findLatestTaskList({ runs, plans });
  const latestRun = latestRunId === null ? runs.at(-1) : runs.find((run) => run.id === latestRunId);
  const model = deriveTaskCompanionModel(
    {
      isCompacting: compacting,
      isPreparingWorktree,
      awaitingUser,
      liveWork: liveWorkSummary,
      taskList,
      subagents,
      latestRunId,
      agentRoles,
      providers,
      orchestratorModelSelection: latestRun?.modelSelection ?? threadModelSelection,
      interactionMode,
    },
    messages,
  );

  const isPlanMode = model.interactionMode === "plan";
  const entries = deriveProviderInstanceEntries(providers);
  const orchestratorEntry = model.orchestrator.providerInstanceId
    ? entries.find((entry) => entry.instanceId === model.orchestrator.providerInstanceId)
    : undefined;
  const progressPercent = Math.round(model.progressRatio * 100);
  const activeSubagentCount = model.squad.filter((member) =>
    isOrchestrationV2WorkActive(member.status),
  ).length;
  const sweepActive = model.pose !== "waiting";

  return (
    <div
      data-task-companion-strip="true"
      className={cn(
        "rounded-xl border px-3 py-2.5 text-xs transition-colors",
        isPlanMode
          ? "border-warning/30 bg-warning-surface/65"
          : "border-success/30 bg-success-surface/65",
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Popover>
          <PopoverTrigger
            render={
              <button
                type="button"
                aria-label={gt`Change working companion style`}
                onClick={() => setCelebrateCount((count) => count + 1)}
                className="cursor-pointer rounded-lg outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
              >
                <TaskCompanionSprite
                  style={style}
                  pose={model.pose}
                  activeSubagentCount={activeSubagentCount}
                  celebrateCount={celebrateCount}
                />
              </button>
            }
          />
          <PopoverPopup side="top" align="start" padding="compact" className="w-44">
            <div className="px-1.5 pb-1 text-3xs font-medium text-muted-foreground">
              <T>Companion</T>
            </div>
            <div className="flex flex-col gap-0.5">
              {COMPANION_STYLE_OPTIONS.map(([optionStyle, label]) => {
                const selected = optionStyle === style;
                return (
                  <button
                    key={optionStyle}
                    type="button"
                    onClick={() => {
                      setCelebrateCount((count) => count + 1);
                      void updateClientSettings({ taskCompanionStyle: optionStyle });
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected && "bg-accent/70 font-medium text-foreground",
                    )}
                  >
                    <span className="truncate">{messages(label)}</span>
                    {selected ? (
                      <CheckIcon className="size-3 shrink-0 text-primary" aria-hidden />
                    ) : null}
                  </button>
                );
              })}
            </div>
          </PopoverPopup>
        </Popover>

        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 items-center gap-1.5">
            {model.orchestrator.driver ? (
              <span className="inline-flex max-w-44 shrink-0 items-center gap-1 rounded-full border border-border/60 bg-background/70 px-1.5 py-0.5 text-3xs font-medium text-foreground">
                <ProviderInstanceIcon
                  driverKind={model.orchestrator.driver}
                  displayName={
                    orchestratorEntry?.displayName ??
                    model.orchestrator.displayName ??
                    model.orchestrator.driver
                  }
                  accentColor={orchestratorEntry?.accentColor}
                  acpRegistryIconUrl={orchestratorEntry?.acpRegistryIconUrl}
                  showBadge={false}
                  size="compact"
                  iconClassName="size-3"
                />
                <span className="truncate">{model.orchestrator.modelLabel}</span>
              </span>
            ) : null}

            <span className="inline-flex shrink-0 items-center rounded-full border border-border/50 bg-background/55 px-1.5 py-0.5 text-3xs font-medium text-muted-foreground">
              {model.phaseLabel}
            </span>

            <span className="min-w-0 flex-1 truncate font-medium text-foreground">
              {model.actionText}
            </span>
          </div>

          <div className="mt-1.5 flex items-center gap-2">
            <div
              role="progressbar"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={progressPercent}
              aria-label={gt`Task progress`}
              className="relative h-1.5 min-w-0 flex-1 overflow-hidden rounded-full bg-background/70"
            >
              <div
                className={cn(
                  "relative h-full overflow-hidden rounded-full transition-[width] duration-300 ease-drawer motion-reduce:transition-none",
                  isPlanMode ? "bg-warning" : "bg-success",
                )}
                style={{ width: `${progressPercent}%` }}
              >
                {sweepActive ? (
                  <span
                    ref={observeVisibleAnimation}
                    aria-hidden
                    className="task-companion-progress-sweep pointer-events-none absolute inset-y-0 left-0 w-1/2 bg-gradient-to-r from-transparent via-background/45 to-transparent"
                  />
                ) : null}
              </div>
            </div>
            <span className="shrink-0 font-mono text-3xs tabular-nums text-muted-foreground">
              {progressPercent}%
            </span>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {model.completedTools > 0 ? (
            <span className="rounded-full border border-border/50 bg-background/55 px-1.5 py-0.5 font-mono text-3xs tabular-nums text-muted-foreground">
              <T>
                <Var>{model.completedTools}</Var> ops
              </T>
            </span>
          ) : null}
          {model.totalSteps > 0 ? (
            <button
              type="button"
              aria-expanded={stepsExpanded}
              onClick={() => setStepsExpanded((open) => !open)}
              className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-border/60 bg-background/70 px-2 py-0.5 text-3xs font-medium tabular-nums text-foreground transition-colors hover:bg-accent/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            >
              <span>
                {model.completedSteps}/{model.totalSteps}
              </span>
              <ChevronDownIcon
                aria-hidden
                className={cn("size-3 transition-transform", stepsExpanded && "rotate-180")}
              />
            </button>
          ) : null}

          <span className="text-2xs tabular-nums text-muted-foreground">{timerNode}</span>
          {backgroundSetupChip}
        </div>
      </div>

      {stepsExpanded && model.steps.length > 0 ? (
        <ul className="mt-2 space-y-1 border-t border-border/50 pt-2">
          {model.steps.map((step) => (
            <li
              key={step.id}
              className={cn(
                "flex items-start gap-1.5 text-2xs leading-snug",
                step.status === "completed"
                  ? "text-muted-foreground line-through"
                  : step.status === "running"
                    ? "font-medium text-foreground"
                    : "text-muted-foreground",
              )}
            >
              {step.status === "completed" ? (
                <CheckCircle2Icon
                  className="animate-step-in mt-0.5 size-3 shrink-0 text-success"
                  aria-hidden
                />
              ) : step.status === "running" ? (
                <CircleDotIcon
                  ref={observeVisibleAnimation}
                  className="task-companion-beacon mt-0.5 size-3 shrink-0 text-info"
                  aria-hidden
                />
              ) : (
                <CircleDashedIcon
                  className="mt-0.5 size-3 shrink-0 text-muted-foreground/60"
                  aria-hidden
                />
              )}
              <span className="min-w-0 flex-1 break-words">{step.text}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {model.squad.length > 0 ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2">
          <span className="text-3xs font-medium text-muted-foreground">
            <T>Subagents</T>:
          </span>
          {model.squad.map((member) => {
            const active = isOrchestrationV2WorkActive(member.status);
            const open =
              canOpen && member.childThreadId
                ? (intent: Parameters<typeof onOpenThread>[2]) =>
                    onOpenThread(member.childThreadId!, undefined, intent)
                : null;
            const tooltipLabel = member.roleName
              ? `${member.roleName} · ${member.modelLabel} (${member.status})`
              : `${member.title} · ${member.modelLabel} (${member.status})`;
            const pillContent = (
              <>
                <EnvironmentSubagentAvatar
                  environmentId={threadRef.environmentId}
                  providerInstanceId={member.providerInstanceId}
                  driver={member.driver}
                  remote={member.remoteChild}
                  status={member.status}
                  className="size-5"
                />
                <MiniSubagentCompanionDot style={style} active={active} color={member.roleColor} />
                {member.roleName ? (
                  <AgentRoleBadge roleName={member.roleName} color={member.roleColor} />
                ) : null}
                <span className="max-w-32 truncate font-medium text-foreground">
                  {member.title}
                </span>
                <span className="rounded bg-muted/70 px-1 py-0.5 text-3xs leading-none text-muted-foreground">
                  {member.modelLabel}
                </span>
                <span className="text-3xs text-muted-foreground tabular-nums">
                  <AgentElapsed
                    compact
                    agent={{
                      status: member.status,
                      startedAt: member.startedAt,
                      completedAt: member.completedAt,
                    }}
                  />
                </span>
              </>
            );
            const chip = open ? (
              <button
                type="button"
                {...trigger(open, { panel: true })}
                className={cn(
                  "inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border bg-background/70 px-2 py-0.5 text-left transition-colors hover:bg-accent/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  active ? agentRoleActiveBorderClassName(member.roleColor) : "border-border/60",
                )}
              >
                {pillContent}
              </button>
            ) : (
              <span
                className={cn(
                  "inline-flex max-w-full items-center gap-1.5 rounded-full border bg-background/60 px-2 py-0.5",
                  active ? agentRoleActiveBorderClassName(member.roleColor) : "border-border/60",
                )}
              >
                {pillContent}
              </span>
            );
            return <SharedTooltipTrigger key={member.id} label={tooltipLabel} render={chip} />;
          })}
        </div>
      ) : null}
    </div>
  );
}
