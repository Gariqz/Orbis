import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  deriveMissionControlBoard,
  deriveMissionControlCard,
  type MissionControlCard,
  type MissionControlColumn,
  type MissionControlGrouping,
  type MissionControlLane,
  type MissionControlStatusReason,
  type MissionControlVerificationStatus,
} from "@t3tools/client-runtime/state/mission-control";
import {
  formatWorkingDurationLabel,
  type EnvironmentProject,
} from "@t3tools/client-runtime/state/models";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { isThreadWorking } from "@t3tools/client-runtime/state/thread-inbox";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import { resolveThreadCurrentPullRequestLink } from "@t3tools/client-runtime/thread-pull-requests";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  resolveEnvironmentMachineKind,
  WS_METHODS,
  type EnvironmentId,
  type HarnessRunPipelineResult,
  type ProviderInstanceId,
  type RuntimeRequestId,
  type ThreadId,
} from "@t3tools/contracts";
import { buildRedactedTraceMarkdown } from "@t3tools/shared/localAiAdvisor";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { Link, useNavigate } from "@tanstack/react-router";
import { msg, part, plural, T, useGT, useLocale, useMessages } from "gt-react";
import {
  CheckIcon,
  Columns3Icon,
  ExternalLinkIcon,
  FileDiffIcon,
  FileOutputIcon,
  FlagIcon,
  FolderGit2Icon,
  GitBranchIcon,
  GitCommitIcon,
  KanbanIcon,
  PlusIcon,
  SearchIcon,
  SendIcon,
  Trash2Icon,
  WorkflowIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useOpenLink } from "../browser/useOpenLink";
import { isCommandPaletteOpen } from "../commandPaletteBus";
import { connectionAtomRuntime } from "../connection/runtime";
import { isElectron } from "../env";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useNowMinute } from "../hooks/useNowMinute";
import { cn, newMessageId, randomUUID } from "../lib/utils";
import { workspaceAreaProps } from "../lib/workspaceFocus";
import { useRightPanelStore } from "../rightPanelStore";
import {
  useDelegatedUnderParent,
  useProjects,
  useQuietThreadProjection,
  useVisibleThreadShells,
} from "../state/entities";
import { useEnvironmentMachines, useEnvironments } from "../state/environments";
import { useLinkedThreadPullRequestSummary } from "../state/pullRequests";
import { useEnvironmentQuery } from "../state/query";
import { providersIgnoringCheckedAtAtom } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import { useGitStackedAction } from "../state/sourceControlActions";
import { threadEnvironment } from "../state/threads";
import { useAtomCommand } from "../state/use-atom-command";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { vcsEnvironment } from "../state/vcs";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatRelativeTimeLabel } from "../timestampFormat";
import { EnvironmentMachineIcon } from "./EnvironmentMachineIcon";
import { PullRequestGlyph } from "./pullRequest/pullRequestIcons";
import { Alert, AlertDescription, AlertTitle } from "./ui/alert";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogAction,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "./ui/empty";
import { Input } from "./ui/input";
import { ScrollArea } from "./ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { SidebarInset } from "./ui/sidebar";
import { Spinner } from "./ui/spinner";
import { Textarea } from "./ui/textarea";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { ToggleGroup, ToggleGroupItem } from "./ui/toggle-group";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbText,
} from "./WorkspaceBreadcrumb";
import { WorkspacePageHeader } from "./WorkspacePageHeader";

const MAX_LIVE_CARD_QUERIES = 16;
const MIN_RACE_CANDIDATES = 2;
const MAX_RACE_CANDIDATES = 8;

const harnessRunModelRaceCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness:run-model-race",
  tag: WS_METHODS.harnessRunModelRace,
});

const harnessRunPipelineCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness:run-pipeline",
  tag: WS_METHODS.harnessRunPipeline,
});

const PIPELINE_PRESETS = [
  {
    id: "feature",
    label: msg("Feature"),
    roles: ["architect", "coder", "tester"],
  },
  {
    id: "bugfix",
    label: msg("Bugfix"),
    roles: ["debugger", "coder", "tester"],
  },
  {
    id: "audit",
    label: msg("Security Audit"),
    roles: ["architect", "security", "reviewer"],
  },
] as const;

type PipelinePresetId = (typeof PIPELINE_PRESETS)[number]["id"];

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return (
    target.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"]',
    ) !== null
  );
}

const LANE_DOT_CLASS: Readonly<Record<MissionControlLane, string>> = {
  input_needed: "bg-warning",
  running: "bg-info",
  verifying: "bg-primary",
  needs_review: "bg-warning/75",
  ready_to_merge: "bg-success",
};

function laneTitle(lane: MissionControlLane, gt: ReturnType<typeof useGT>): string {
  switch (lane) {
    case "input_needed":
      return gt`Input needed`;
    case "running":
      return gt`Running`;
    case "verifying":
      return gt`Verifying`;
    case "needs_review":
      return gt`Needs review`;
    case "ready_to_merge":
      return gt`Ready to merge`;
  }
}

function laneDescription(lane: MissionControlLane, gt: ReturnType<typeof useGT>): string {
  switch (lane) {
    case "input_needed":
      return gt`Approvals, questions, and blocked runs`;
    case "running":
      return gt`Active agent turns in progress`;
    case "verifying":
      return gt`Checks running or retryable failures`;
    case "needs_review":
      return gt`Completed diffs awaiting review`;
    case "ready_to_merge":
      return gt`Passed checks and settled work`;
  }
}

function statusReasonLabel(
  reason: MissionControlStatusReason,
  gt: ReturnType<typeof useGT>,
): string {
  switch (reason) {
    case "approval_needed":
      return gt`Approval needed`;
    case "user_input_needed":
      return gt`Awaiting input`;
    case "subagent_approval":
      return gt`Child approval`;
    case "subagent_input":
      return gt`Child input`;
    case "guest_request":
      return gt`Guest request`;
    case "plan_ready":
      return gt`Plan ready`;
    case "blocked_wait":
      return gt`Blocked`;
    case "limit_reached":
      return gt`Limit reached`;
    case "run_failed":
      return gt`Run failed`;
    case "offline":
      return gt`Offline`;
    case "verifying_running":
      return gt`Checks running`;
    case "verifying_retryable_failed":
      return gt`Check failed (retry)`;
    case "verifying_failed":
      return gt`Check failed`;
    case "agent_running":
      return gt`Working`;
    case "changes_requested":
      return gt`Changes requested`;
    case "review_required":
      return gt`Review requested`;
    case "conflicting":
      return gt`Merge conflict`;
    case "needs_review":
      return gt`Unreviewed diff`;
    case "checks_passed":
      return gt`Checks passed`;
    case "ready_to_merge":
      return gt`Ready`;
  }
}

function verificationBadgeProps(
  status: MissionControlVerificationStatus,
  checksCount: number | null,
  gt: ReturnType<typeof useGT>,
): {
  readonly variant: "secondary" | "warning" | "error" | "success" | "info";
  readonly text: string;
} | null {
  switch (status) {
    case "running":
      return {
        variant: "info",
        text:
          checksCount !== null && checksCount > 0
            ? gt`Checks (${{ count: checksCount }})`
            : gt`Verifying`,
      };
    case "retryable_failed":
      return { variant: "warning", text: gt`Retry check` };
    case "failed":
      return { variant: "error", text: gt`Checks failed` };
    case "passed":
      return {
        variant: "success",
        text:
          checksCount !== null && checksCount > 0
            ? gt`Passed (${{ count: checksCount }})`
            : gt`Checks passed`,
      };
    case "none":
      return null;
  }
}

function statusBadgeVariant(
  lane: MissionControlLane,
): "warning" | "info" | "secondary" | "success" | "outline" {
  switch (lane) {
    case "input_needed":
      return "warning";
    case "running":
      return "info";
    case "verifying":
      return "secondary";
    case "needs_review":
      return "outline";
    case "ready_to_merge":
      return "success";
  }
}

function formatUsageLabel(
  usage: MissionControlCard["usage"],
  locale: string | undefined,
): string | null {
  if (!usage) return null;
  const parts: string[] = [];
  if (usage.tokensUsed !== null) {
    parts.push(
      usage.tokenBudget !== null
        ? `${formatTokens(usage.tokensUsed)} / ${formatTokens(usage.tokenBudget)}`
        : formatTokens(usage.tokensUsed),
    );
  }
  if (usage.costAmount !== null) {
    parts.push(formatUsd(usage.costAmount, locale));
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

export function MissionControlBoard() {
  const gt = useGT();
  const navigate = useNavigate();
  const [grouping, setGrouping] = useState<MissionControlGrouping>("lane");
  const [searchQuery, setSearchQuery] = useState("");
  const [focusedCardKey, setFocusedCardKey] = useState<string | null>(null);
  const [modelRaceOpen, setModelRaceOpen] = useState(false);
  const [pipelineOpen, setPipelineOpen] = useState(false);
  const [mountNowMs] = useState(() => Date.now());
  const nowMinute = useNowMinute();
  const parsedNowMs = Date.parse(`${nowMinute}:00Z`);
  const nowMs = Number.isFinite(parsedNowMs) ? parsedNowMs : mountNowMs;
  const cardElementByKeyRef = useRef(new Map<string, HTMLElement>());

  const threads = useVisibleThreadShells();
  const projects = useProjects();
  const delegatedUnderParent = useDelegatedUnderParent();
  const { environments } = useEnvironments();
  const machines = useEnvironmentMachines();

  const environmentInfos = environments.map((env) => {
    const machineKind =
      machines.get(env.environmentId) ?? resolveEnvironmentMachineKind(env.serverConfig ?? null);
    return {
      environmentId: env.environmentId,
      label: env.label,
      machineKind,
      connectionPhase: env.connection.phase ?? undefined,
    };
  });

  const projectByKey = new Map<string, EnvironmentProject>();
  for (const project of projects) {
    projectByKey.set(`${project.environmentId}:${project.id}`, project);
  }

  const environmentById = new Map(environmentInfos.map((env) => [env.environmentId, env]));

  const board = deriveMissionControlBoard({
    threads,
    projects,
    environments: environmentInfos,
    delegatedUnderParent,
    grouping,
    searchQuery,
    nowMs: Number.isFinite(nowMs) ? nowMs : undefined,
  });

  const orderedCards = board.columns.flatMap((column) => column.cards);
  const orderedCardKeys = orderedCards.map((card) => card.key);
  const resolvedFocusedCardKey =
    focusedCardKey !== null && orderedCardKeys.includes(focusedCardKey) ? focusedCardKey : null;
  const liveEligibleCardKeys = new Set(
    board.cards.slice(0, MAX_LIVE_CARD_QUERIES).map((card) => card.key),
  );

  const registerCardElement = (cardKey: string, element: HTMLElement | null) => {
    if (element === null) {
      cardElementByKeyRef.current.delete(cardKey);
    } else {
      cardElementByKeyRef.current.set(cardKey, element);
    }
  };

  const handleBoardKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.defaultPrevented ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.isComposing ||
      isCommandPaletteOpen() ||
      modelRaceOpen ||
      pipelineOpen
    ) {
      return;
    }
    if (
      isEditableKeyboardTarget(event.target) ||
      isEditableKeyboardTarget(document.activeElement)
    ) {
      return;
    }
    if (orderedCards.length === 0) return;

    const lowerKey = event.key.toLowerCase();
    if (lowerKey === "j" || lowerKey === "k") {
      event.preventDefault();
      const currentIndex =
        resolvedFocusedCardKey === null ? -1 : orderedCardKeys.indexOf(resolvedFocusedCardKey);
      const nextIndex =
        lowerKey === "j"
          ? currentIndex < 0
            ? 0
            : Math.min(orderedCards.length - 1, currentIndex + 1)
          : currentIndex < 0
            ? orderedCards.length - 1
            : Math.max(0, currentIndex - 1);
      const nextCard = orderedCards[nextIndex];
      if (!nextCard) return;
      setFocusedCardKey(nextCard.key);
      cardElementByKeyRef.current.get(nextCard.key)?.scrollIntoView({
        block: "nearest",
        inline: "nearest",
      });
      return;
    }

    if (event.key === "Enter" && resolvedFocusedCardKey !== null) {
      const activeElement = document.activeElement;
      if (
        activeElement instanceof Element &&
        activeElement.closest('button, a[href], [role="button"], [role="menuitem"]') !== null
      ) {
        return;
      }
      const focusedCard = orderedCards.find((card) => card.key === resolvedFocusedCardKey);
      if (!focusedCard) return;
      event.preventDefault();
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(focusedCard.threadRef),
      });
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- handles J/K/Enter keyboard triage across Mission Control cards
  useEffect(() => {
    window.addEventListener("keydown", handleBoardKeyDown);
    return () => {
      window.removeEventListener("keydown", handleBoardKeyDown);
    };
  }, []);

  const mainArea = workspaceAreaProps("main", 0, gt`Mission Control Board`);

  return (
    <SidebarInset className="h-dvh min-w-0 overflow-hidden" {...mainArea}>
      <WorkspacePageHeader
        electron={isElectron}
        className="justify-between border-b border-border/60"
      >
        <div className="flex min-w-0 items-center gap-2.5 [-webkit-app-region:no-drag]">
          <WorkspaceBreadcrumb ariaLabel={gt`Navigation`}>
            <WorkspaceBreadcrumbItem current>
              <WorkspaceBreadcrumbText>
                <span className="inline-flex items-center gap-2">
                  <KanbanIcon className="size-4 text-muted-foreground" aria-hidden />
                  <span>
                    <T>Mission Control</T>
                  </span>
                </span>
              </WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <div className="hidden items-center gap-1.5 sm:flex">
            <Badge variant="secondary" size="sm">
              {gt`${plural(
                { count: board.counts.total },
                {
                  one: part`${{ count: board.counts.total }} thread`,
                  other: part`${{ count: board.counts.total }} threads`,
                },
              )}`}
            </Badge>
            {board.counts.byLane.input_needed > 0 ? (
              <Badge variant="warning" size="sm">
                {gt`${{ count: board.counts.byLane.input_needed }} awaiting input`}
              </Badge>
            ) : null}
            {board.counts.activeCount > 0 ? (
              <Badge variant="info" size="sm">
                {gt`${{ count: board.counts.activeCount }} active`}
              </Badge>
            ) : null}
            {board.counts.machineCount > 1 ? (
              <Badge variant="outline" size="sm">
                {gt`${plural(
                  { count: board.counts.machineCount },
                  {
                    one: part`${{ count: board.counts.machineCount }} machine`,
                    other: part`${{ count: board.counts.machineCount }} machines`,
                  },
                )}`}
              </Badge>
            ) : null}
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <div className="relative w-44 sm:w-56">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <div className="[&_input]:ps-7">
              <Input
                type="search"
                size="compact"
                aria-label={gt`Filter threads`}
                placeholder={gt`Filter threads, projects, machines...`}
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
          </div>
          <ToggleGroup
            aria-label={gt`Group board by`}
            variant="segmented"
            value={[grouping]}
            onValueChange={(next) => {
              const selected = next[0];
              if (selected === "lane" || selected === "project" || selected === "machine") {
                setGrouping(selected);
              }
            }}
          >
            <ToggleGroupItem value="lane" size="compact">
              <T>Lane</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="project" size="compact">
              <T>Project</T>
            </ToggleGroupItem>
            <ToggleGroupItem value="machine" size="compact">
              <T>Machine</T>
            </ToggleGroupItem>
          </ToggleGroup>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={projects.length === 0}
            onClick={() => setPipelineOpen(true)}
          >
            <WorkflowIcon className="size-3.5" aria-hidden="true" />
            <T>Run Pipeline</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={projects.length === 0}
            onClick={() => setModelRaceOpen(true)}
          >
            <FlagIcon className="size-3.5" aria-hidden="true" />
            <T>Model Race</T>
          </Button>
        </div>
      </WorkspacePageHeader>

      {board.columns.length === 0 ? (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6">
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <Columns3Icon />
              </EmptyMedia>
              <EmptyTitle>
                {searchQuery.trim() ? <T>No matching threads</T> : <T>No active threads</T>}
              </EmptyTitle>
              <EmptyDescription>
                {searchQuery.trim() ? (
                  <T>Try clearing your filter or switching grouping mode.</T>
                ) : (
                  <T>
                    Start a thread from the sidebar or command palette to monitor runs across your
                    fleet.
                  </T>
                )}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        </div>
      ) : (
        <ScrollArea className="min-h-0 flex-1">
          <div
            className={cn(
              "flex min-h-full items-start gap-3.5 px-5 pt-4 pb-6",
              grouping === "lane" ? "min-w-max" : "flex-wrap sm:flex-nowrap",
            )}
          >
            {board.columns.map((column) => (
              <MissionControlColumnView
                key={column.id}
                column={column}
                grouping={grouping}
                nowMs={nowMs}
                projectByKey={projectByKey}
                environmentById={environmentById}
                focusedCardKey={resolvedFocusedCardKey}
                liveEligibleCardKeys={liveEligibleCardKeys}
                onFocusCard={setFocusedCardKey}
                registerCardElement={registerCardElement}
              />
            ))}
          </div>
        </ScrollArea>
      )}
      <PipelineDialog open={pipelineOpen} onOpenChange={setPipelineOpen} projects={projects} />
      <ModelRaceDialog open={modelRaceOpen} onOpenChange={setModelRaceOpen} projects={projects} />
    </SidebarInset>
  );
}

function MissionControlColumnView({
  column,
  grouping,
  nowMs,
  projectByKey,
  environmentById,
  focusedCardKey,
  liveEligibleCardKeys,
  onFocusCard,
  registerCardElement,
}: {
  readonly column: MissionControlColumn;
  readonly grouping: MissionControlGrouping;
  readonly nowMs: number;
  readonly projectByKey: ReadonlyMap<string, EnvironmentProject>;
  readonly environmentById: ReadonlyMap<
    EnvironmentId,
    {
      readonly environmentId: EnvironmentId;
      readonly label: string;
      readonly machineKind: ReturnType<typeof resolveEnvironmentMachineKind>;
      readonly connectionPhase: EnvironmentId extends never
        ? never
        : MissionControlCard["connectionPhase"];
    }
  >;
  readonly focusedCardKey: string | null;
  readonly liveEligibleCardKeys: ReadonlySet<string>;
  readonly onFocusCard: (cardKey: string) => void;
  readonly registerCardElement: (cardKey: string, element: HTMLElement | null) => void;
}) {
  const gt = useGT();
  const title = column.kind === "lane" && column.lane ? laneTitle(column.lane, gt) : column.title;
  const subtitle =
    column.kind === "lane" && column.lane ? laneDescription(column.lane, gt) : column.subtitle;

  return (
    <section
      aria-label={title}
      className="flex w-[18.75rem] shrink-0 flex-col rounded-xl border border-border/70 bg-muted/25 p-2.5"
    >
      <header className="mb-2.5 flex items-start justify-between gap-2 px-1 pt-0.5">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            {column.kind === "lane" && column.lane ? (
              <span
                aria-hidden
                className={cn("size-2 shrink-0 rounded-full", LANE_DOT_CLASS[column.lane])}
              />
            ) : column.kind === "machine" && column.machineKind ? (
              <EnvironmentMachineIcon
                kind={column.machineKind}
                className="size-3.5 shrink-0 text-muted-foreground"
                aria-hidden
              />
            ) : (
              <FolderGit2Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <h2 className="truncate text-xs font-semibold tracking-tight text-foreground">
              {title}
            </h2>
          </div>
          {subtitle ? (
            <p className="mt-0.5 truncate text-2xs text-muted-foreground">{subtitle}</p>
          ) : null}
        </div>
        <Badge variant="secondary" size="sm">
          {column.cards.length}
        </Badge>
      </header>

      {column.cards.length === 0 ? (
        <div className="flex min-h-24 items-center justify-center rounded-lg border border-dashed border-border/60 px-3 py-6 text-center text-xs text-muted-foreground/75">
          {grouping === "lane" ? <T>No threads in this lane</T> : <T>No threads</T>}
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          {column.cards.map((card) => (
            <MissionControlCardItem
              key={card.key}
              baseCard={card}
              nowMs={nowMs}
              project={projectByKey.get(`${card.environmentId}:${card.projectId}`)}
              environment={environmentById.get(card.environmentId)}
              isFocused={focusedCardKey === card.key}
              isWithinLiveCap={liveEligibleCardKeys.has(card.key)}
              onFocus={() => onFocusCard(card.key)}
              registerElement={registerCardElement}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function MissionControlCardItem({
  baseCard,
  nowMs,
  project,
  environment,
  isFocused,
  isWithinLiveCap,
  onFocus,
  registerElement,
}: {
  readonly baseCard: MissionControlCard;
  readonly nowMs: number;
  readonly project: EnvironmentProject | undefined;
  readonly environment:
    | {
        readonly environmentId: EnvironmentId;
        readonly label: string;
        readonly machineKind: ReturnType<typeof resolveEnvironmentMachineKind>;
        readonly connectionPhase: MissionControlCard["connectionPhase"];
      }
    | undefined;
  readonly isFocused: boolean;
  readonly isWithinLiveCap: boolean;
  readonly onFocus: () => void;
  readonly registerElement: (cardKey: string, element: HTMLElement | null) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const navigate = useNavigate();
  const cardRef = useRef<HTMLElement | null>(null);
  const [isCardVisible, setIsCardVisible] = useState(
    () => typeof IntersectionObserver === "undefined",
  );
  const [respondingRequestId, setRespondingRequestId] = useState<RuntimeRequestId | null>(null);
  const [pendingPrAction, setPendingPrAction] = useState<"commit_push_pr" | "create_pr" | null>(
    null,
  );
  const [quickReplyText, setQuickReplyText] = useState("");
  const [isSendingQuickReply, setIsSendingQuickReply] = useState(false);

  const { copyToClipboard: copyTraceToClipboard, isCopied: isTraceCopied } = useCopyToClipboard({
    onCopy: () => {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: gt`Redacted trace copied`,
          description: card.title || gt`Untitled thread`,
          data: { threadRef: card.threadRef },
        }),
      );
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not copy redacted trace`,
          description: thrownErrorMessage(error, messages) ?? error.message,
          data: { threadRef: card.threadRef },
        }),
      );
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks viewport intersection to defer off-screen card RPC polling
  useEffect(() => {
    const element = cardRef.current;
    if (!element || typeof IntersectionObserver === "undefined") {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setIsCardVisible(entry.isIntersecting);
      },
      { rootMargin: "120px" },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  const enableLiveQueries = isWithinLiveCap && (isCardVisible || isFocused);

  const canOperate = useEnvironmentScope(baseCard.environmentId, AuthOrchestrationOperateScope);
  const canReadOrchestration = useEnvironmentScope(
    baseCard.environmentId,
    AuthOrchestrationReadScope,
  );
  const canWriteSourceControl = useAtomValue(
    vcsEnvironment.pull.permissionAtom(baseCard.environmentId),
  );
  const respondToApproval = useOrchestrationCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondToUserInput = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const openLink = useOpenLink(baseCard.threadRef);

  const currentPrLink = resolveThreadCurrentPullRequestLink(baseCard.thread.pullRequests);
  const pullRequestSummary = useLinkedThreadPullRequestSummary(
    baseCard.environmentId,
    baseCard.projectId,
    enableLiveQueries ? currentPrLink : null,
  );

  const gitCwd = baseCard.worktreePath ?? project?.workspaceRoot ?? null;
  const gitStackedAction = useGitStackedAction({
    environmentId: baseCard.environmentId,
    cwd: enableLiveQueries ? gitCwd : null,
  });
  const gitStatusQuery = useEnvironmentQuery(
    enableLiveQueries &&
      gitCwd !== null &&
      (baseCard.branch !== null || baseCard.worktreePath !== null)
      ? vcsEnvironment.status({
          environmentId: baseCard.environmentId,
          input: { cwd: gitCwd, includeRemote: false },
        })
      : null,
  );

  const shouldSubscribeProjection =
    baseCard.thread.hasPendingApprovals ||
    baseCard.thread.hasPendingUserInput ||
    isThreadWorking(baseCard.thread);
  const quietThread = useQuietThreadProjection(
    enableLiveQueries && shouldSubscribeProjection ? baseCard.threadRef : null,
  );

  const card = deriveMissionControlCard({
    thread: baseCard.thread,
    project,
    environment: environment
      ? {
          ...environment,
          connectionPhase: environment.connectionPhase ?? undefined,
        }
      : {
          environmentId: baseCard.environmentId,
          label: baseCard.machineLabel,
          machineKind: baseCard.machineKind,
          connectionPhase: baseCard.connectionPhase ?? undefined,
        },
    projection: quietThread?.projection ?? null,
    gitStatus: gitStatusQuery.data ?? null,
    pullRequest: pullRequestSummary ?? null,
    nowMs,
  });

  const liveRequests = quietThread?.projection
    ? derivePendingThreadRequests(quietThread.projection)
    : undefined;
  const liveApproval = liveRequests?.approvals[0];
  const liveUserInput = liveRequests?.userInputs[0];
  const approvalRequestId = liveApproval?.requestId ?? card.pendingApproval?.requestId ?? null;
  const canApproveLive = liveApproval ? liveApproval.responseCapability === "live" : true;
  const isApproving = approvalRequestId !== null && respondingRequestId === approvalRequestId;

  const handleQuickReply = async () => {
    const trimmed = quickReplyText.trim();
    if (trimmed.length === 0 || !canOperate || isSendingQuickReply) {
      return;
    }
    setIsSendingQuickReply(true);
    const liveSingleQuestion =
      liveUserInput?.responseCapability === "live" && liveUserInput.questions.length === 1
        ? liveUserInput.questions[0]
        : undefined;
    const result =
      liveUserInput && liveSingleQuestion
        ? await respondToUserInput({
            environmentId: card.environmentId,
            input: {
              threadId: card.threadRef.threadId,
              requestId: liveUserInput.requestId,
              answers: {
                [liveSingleQuestion.id]: trimmed,
              },
            },
          })
        : await startThreadTurn({
            environmentId: card.environmentId,
            input: {
              threadId: card.threadRef.threadId,
              message: {
                messageId: newMessageId(),
                role: "user",
                text: trimmed,
                attachments: [],
              },
              runtimeMode: card.thread.runtimeMode ?? "full-access",
              interactionMode:
                card.statusReason === "plan_ready"
                  ? "default"
                  : (card.thread.interactionMode ?? "default"),
              dispatchMode: "queue",
            },
          });
    setIsSendingQuickReply(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Could not send quick reply`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`Failed to send reply to thread.`,
            data: { threadRef: card.threadRef },
          }),
        );
      }
      return;
    }
    setQuickReplyText("");
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Reply sent`,
        description: card.title || gt`Untitled thread`,
        data: { threadRef: card.threadRef },
      }),
    );
  };

  const openThread = () => {
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(card.threadRef),
    });
  };

  const openReview = () => {
    useRightPanelStore.getState().open(card.threadRef, "diff");
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(card.threadRef),
    });
  };

  const gitStatus = gitStatusQuery.data ?? null;
  const canRunPrStackedAction =
    canWriteSourceControl && canReadOrchestration && gitStackedAction.isAllowed;
  const isPrActionPending = pendingPrAction !== null || gitStackedAction.isPending;

  const handleRunPrAction = async (action: "commit_push_pr" | "create_pr") => {
    if (!canRunPrStackedAction || isPrActionPending || !gitStatus) return;
    setPendingPrAction(action);
    const result = await gitStackedAction.run({
      actionId: randomUUID(),
      action,
      ...(action === "commit_push_pr" && gitStatus.isDefaultRef ? { featureBranch: true } : {}),
      ...(gitStatus.refName ? { expectedBranch: gitStatus.refName } : {}),
      threadId: card.threadRef.threadId,
      projectId: card.projectId,
    });
    setPendingPrAction(null);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title:
              action === "commit_push_pr"
                ? gt`Could not commit and open PR`
                : gt`Could not open PR`,
            description:
              error instanceof Error
                ? (thrownErrorMessage(error, messages) ?? error.message)
                : gt`Failed to complete source control action.`,
            data: { threadRef: card.threadRef },
          }),
        );
      }
      return;
    }
    if (result.value.branch.status === "created" && result.value.branch.name && canOperate) {
      void updateThreadMetadata({
        environmentId: card.environmentId,
        input: {
          threadId: card.threadRef.threadId,
          branch: result.value.branch.name,
          ...(gitStatus.refName !== null ? { expectedBranch: gitStatus.refName } : {}),
        },
      });
    }
    void gitStatusQuery.refresh();
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title:
          result.value.pr.status === "created" ? gt`Pull request opened` : result.value.toast.title,
        description: result.value.pr.url ?? result.value.toast.description ?? undefined,
        data: { threadRef: card.threadRef },
      }),
    );
  };

  const handleOpenExistingPr = async (url: string) => {
    try {
      await openLink(url);
    } catch (error) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not open pull request`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`Failed to open pull request link.`,
          data: { threadRef: card.threadRef },
        }),
      );
    }
  };

  const handleExportTrace = () => {
    const diffSummary = card.diff
      ? card.diff.changedFiles !== null
        ? `${card.diff.changedFiles} files changed (+${card.diff.additions} / -${card.diff.deletions})`
        : `+${card.diff.additions} / -${card.diff.deletions}`
      : undefined;
    const verificationSummary = card.verification.label
      ? `${card.verification.status}: ${card.verification.label}`
      : card.verification.status;
    const markdown = buildRedactedTraceMarkdown({
      title: card.title || gt`Untitled thread`,
      status: `${card.lane} (${card.statusReason})`,
      ...(card.branch ? { branch: card.branch } : {}),
      ...(card.thread.modelSelection.model ? { model: card.thread.modelSelection.model } : {}),
      ...(diffSummary !== undefined ? { diffSummary } : {}),
      verificationSummary,
      ...(card.usage?.tokensUsed !== null && card.usage?.tokensUsed !== undefined
        ? { tokens: card.usage.tokensUsed }
        : {}),
      ...(card.elapsedMs !== null ? { durationMs: card.elapsedMs } : {}),
    });
    copyTraceToClipboard(markdown, undefined);
  };

  const handleApprove = async () => {
    if (approvalRequestId === null || !canOperate || !canApproveLive || isApproving) return;
    setRespondingRequestId(approvalRequestId);
    const result = await respondToApproval({
      environmentId: card.environmentId,
      input: {
        threadId: card.threadRef.threadId,
        requestId: approvalRequestId,
        decision: "accept",
      },
    });
    setRespondingRequestId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not approve request`,
        description:
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Failed to submit approval decision.`,
      });
    }
  };

  const verificationBadge = verificationBadgeProps(
    card.verification.status,
    card.verification.checksCount,
    gt,
  );
  const usageLabel = formatUsageLabel(card.usage, locale);
  const timeLabel =
    card.elapsedMs !== null
      ? formatWorkingDurationLabel(card.elapsedMs, messages)
      : formatRelativeTimeLabel(card.updatedAt, nowMs, messages);
  const isActionableReviewOrMergeLane =
    card.lane === "ready_to_merge" || card.lane === "needs_review";
  const existingPrUrl = gitStatus?.pr?.url ?? card.pullRequestUrl;
  const hasOpenPr =
    gitStatus?.pr?.state === "open" ||
    (card.pullRequestUrl !== null &&
      card.pullRequestState !== "closed" &&
      card.pullRequestState !== "merged");
  const canCommitAndOpenPr =
    isActionableReviewOrMergeLane &&
    gitStatus !== null &&
    gitStatus.isRepo &&
    gitStatus.hasWorkingTreeChanges &&
    !hasOpenPr &&
    gitStatus.refName !== null &&
    gitStatus.hasPrimaryRemote &&
    gitStatus.behindCount === 0;
  const canCreatePr =
    isActionableReviewOrMergeLane &&
    gitStatus !== null &&
    gitStatus.isRepo &&
    !gitStatus.hasWorkingTreeChanges &&
    !hasOpenPr &&
    gitStatus.refName !== null &&
    !gitStatus.isDefaultRef &&
    gitStatus.hasPrimaryRemote &&
    gitStatus.behindCount === 0 &&
    (gitStatus.aheadOfDefaultCount ?? gitStatus.aheadCount) > 0;
  const showOpenPrButton =
    isActionableReviewOrMergeLane && !canCommitAndOpenPr && (canCreatePr || existingPrUrl !== null);
  const showReviewDiff =
    card.lane === "needs_review" ||
    (card.lane === "ready_to_merge" && (card.hasDiff || existingPrUrl !== null));
  const showOpenReviewFallback =
    !isActionableReviewOrMergeLane && (card.hasDiff || card.pullRequestUrl !== null);
  const hasPrimaryLaneAction =
    approvalRequestId !== null ||
    canCommitAndOpenPr ||
    showOpenPrButton ||
    showReviewDiff ||
    showOpenReviewFallback;

  const attachCardRef = (element: HTMLElement | null) => {
    cardRef.current = element;
    registerElement(baseCard.key, element);
  };

  return (
    <article
      ref={attachCardRef}
      tabIndex={-1}
      data-mission-control-card={baseCard.key}
      data-focused-card={isFocused ? "true" : undefined}
      onFocus={onFocus}
      className={cn(
        "flex flex-col gap-2 rounded-lg border bg-card p-3 shadow-xs/5 transition-colors outline-none hover:border-border",
        card.lane === "input_needed" ? "border-warning/45" : "border-border/80",
        isFocused && "border-primary/60 ring-2 ring-ring ring-offset-1 ring-offset-background",
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={openThread}
          className="min-w-0 flex-1 cursor-pointer rounded-xs text-left text-sm leading-snug font-medium text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <span className="line-clamp-2">{card.title || gt`Untitled thread`}</span>
        </button>
        {timeLabel ? (
          <span className="shrink-0 pt-0.5 text-2xs text-muted-foreground tabular-nums">
            {timeLabel}
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-muted-foreground">
        <span className="inline-flex min-w-0 items-center gap-1">
          <FolderGit2Icon className="size-3 shrink-0 opacity-75" aria-hidden />
          <span className="max-w-28 truncate">{card.projectName ?? gt`Project`}</span>
        </span>
        <span className="inline-flex min-w-0 items-center gap-1">
          <EnvironmentMachineIcon
            kind={card.machineKind}
            className="size-3 shrink-0 opacity-75"
            aria-hidden
          />
          <span className="max-w-24 truncate">{card.machineLabel}</span>
        </span>
        {card.branch ? (
          <span className="inline-flex min-w-0 items-center gap-1 font-mono text-3xs">
            <GitBranchIcon className="size-3 shrink-0 opacity-75" aria-hidden />
            <span className="max-w-28 truncate">{card.branch}</span>
          </span>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={statusBadgeVariant(card.lane)} size="sm">
          {statusReasonLabel(card.statusReason, gt)}
        </Badge>
        {card.diff ? (
          <Badge variant="outline" size="sm">
            <span className="inline-flex items-center gap-1 font-mono tabular-nums">
              <span className="text-diff-addition-foreground">+{card.diff.additions}</span>
              <span className="text-diff-deletion-foreground">-{card.diff.deletions}</span>
            </span>
          </Badge>
        ) : null}
        {verificationBadge ? (
          <Badge variant={verificationBadge.variant} size="sm">
            {verificationBadge.text}
          </Badge>
        ) : null}
        {usageLabel ? (
          <Badge variant="secondary" size="sm">
            <span className="tabular-nums">{usageLabel}</span>
          </Badge>
        ) : null}
        {card.pullRequestNumber !== null ? (
          <Badge variant="outline" size="sm">
            <PullRequestGlyph.pullRequest aria-hidden />
            <span className="tabular-nums">#{card.pullRequestNumber}</span>
          </Badge>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
        {approvalRequestId !== null ? (
          <Button
            size="xs"
            variant="default"
            disabled={!canOperate || !canApproveLive || isApproving}
            onClick={() => void handleApprove()}
          >
            <CheckIcon aria-hidden />
            <span>{isApproving ? gt`Approving…` : gt`Approve`}</span>
          </Button>
        ) : null}
        {canCommitAndOpenPr ? (
          <Button
            size="xs"
            variant="default"
            disabled={!canRunPrStackedAction || isPrActionPending}
            onClick={() => void handleRunPrAction("commit_push_pr")}
          >
            {pendingPrAction === "commit_push_pr" ? (
              <Spinner size="sm" aria-hidden />
            ) : (
              <GitCommitIcon aria-hidden />
            )}
            <span>
              {pendingPrAction === "commit_push_pr" ? (
                <T>Committing &amp; opening PR…</T>
              ) : (
                <T>Commit &amp; Open PR</T>
              )}
            </span>
          </Button>
        ) : null}
        {showOpenPrButton ? (
          <Button
            size="xs"
            variant={card.lane === "ready_to_merge" || canCreatePr ? "default" : "outline"}
            disabled={canCreatePr && (!canRunPrStackedAction || isPrActionPending)}
            onClick={() => {
              if (existingPrUrl !== null) {
                void handleOpenExistingPr(existingPrUrl);
              } else {
                void handleRunPrAction("create_pr");
              }
            }}
          >
            {pendingPrAction === "create_pr" ? (
              <Spinner size="sm" aria-hidden />
            ) : existingPrUrl !== null ? (
              <ExternalLinkIcon aria-hidden />
            ) : (
              <PullRequestGlyph.pullRequest aria-hidden />
            )}
            <span>{pendingPrAction === "create_pr" ? <T>Opening PR…</T> : <T>Open PR</T>}</span>
          </Button>
        ) : null}
        {showReviewDiff ? (
          <Button
            size="xs"
            variant={
              card.lane === "needs_review" && !canCommitAndOpenPr && !canCreatePr
                ? "default"
                : "outline"
            }
            onClick={openReview}
          >
            <FileDiffIcon aria-hidden />
            <span>
              <T>Review Diff</T>
            </span>
          </Button>
        ) : null}
        {showOpenReviewFallback ? (
          <Button size="xs" variant="outline" onClick={openReview}>
            <FileDiffIcon aria-hidden />
            <span>
              <T>Open Review</T>
            </span>
          </Button>
        ) : null}
        <Button size="xs" variant={hasPrimaryLaneAction ? "ghost" : "outline"} onClick={openThread}>
          <span>
            <T>Open Thread</T>
          </span>
        </Button>
        {isActionableReviewOrMergeLane ? (
          <Button
            type="button"
            size="xs"
            variant="ghost-muted"
            aria-label={gt`Export Trace`}
            onClick={handleExportTrace}
          >
            {isTraceCopied ? <CheckIcon aria-hidden /> : <FileOutputIcon aria-hidden />}
            <span>{isTraceCopied ? <T>Copied</T> : <T>Export Trace</T>}</span>
          </Button>
        ) : null}
      </div>

      {card.lane === "input_needed" ? (
        <form
          className="flex items-center gap-1.5 border-t border-border/50 pt-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleQuickReply();
          }}
        >
          <Input
            size="compact"
            aria-label={gt`Quick reply to ${{ title: card.title || gt`thread` }}`}
            placeholder={gt`Quick reply…`}
            disabled={!canOperate || isSendingQuickReply}
            value={quickReplyText}
            onChange={(event) => setQuickReplyText(event.target.value)}
            className="min-w-0 flex-1"
          />
          <Button
            type="submit"
            size="xs"
            variant="secondary"
            disabled={!canOperate || isSendingQuickReply || quickReplyText.trim().length === 0}
          >
            {isSendingQuickReply ? (
              <Spinner size="sm" aria-hidden />
            ) : (
              <SendIcon className="size-3" aria-hidden />
            )}
            <T>Reply</T>
          </Button>
        </form>
      ) : null}
    </article>
  );
}

interface RaceModelOption {
  readonly key: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly model: string;
  readonly label: string;
}

function ModelRaceDialog({
  open,
  onOpenChange,
  projects,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        {open && projects.length > 0 ? (
          <ModelRaceDialogContent projects={projects} onOpenChange={onOpenChange} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function ModelRaceDialogContent({
  projects,
  onOpenChange,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [selectedProjectKey, setSelectedProjectKey] = useState(() => {
    const first = projects[0];
    return first ? `${first.environmentId}:${first.id}` : "";
  });
  const selectedProject =
    projects.find((project) => `${project.environmentId}:${project.id}` === selectedProjectKey) ??
    projects[0];

  if (!selectedProject) {
    return null;
  }

  return (
    <ModelRaceDialogForm
      key={`${selectedProject.environmentId}:${selectedProject.id}`}
      projects={projects}
      selectedProject={selectedProject}
      onSelectProjectKey={setSelectedProjectKey}
      onOpenChange={onOpenChange}
    />
  );
}

function ModelRaceDialogForm({
  projects,
  selectedProject,
  onSelectProjectKey,
  onOpenChange,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedProject: EnvironmentProject;
  readonly onSelectProjectKey: (key: string) => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(selectedProject.environmentId));
  const canRunRace = useAtomValue(
    harnessRunModelRaceCommand.permissionAtom(selectedProject.environmentId),
  );
  const runModelRace = useAtomCommand(harnessRunModelRaceCommand, { reportFailure: false });

  const modelOptions: RaceModelOption[] = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) => {
      const providerLabel = provider.displayName ?? provider.driver;
      return provider.models.map((model) => ({
        key: `${provider.instanceId}::${model.slug}`,
        providerInstanceId: provider.instanceId,
        model: model.slug,
        label: `${providerLabel} · ${model.name}`,
      }));
    });

  const [prompt, setPrompt] = useState("");
  const [baseRef, setBaseRef] = useState("");
  const [candidates, setCandidates] = useState<
    ReadonlyArray<{ readonly id: string; readonly key: string }>
  >(() => [
    { id: randomUUID(), key: modelOptions[0]?.key ?? "" },
    { id: randomUUID(), key: modelOptions[1]?.key ?? modelOptions[0]?.key ?? "" },
  ]);
  const [isLaunching, setIsLaunching] = useState(false);

  const selectedCandidates = candidates
    .map((candidate) => modelOptions.find((option) => option.key === candidate.key))
    .filter((option): option is RaceModelOption => option !== undefined);
  const hasMinCandidates = selectedCandidates.length >= MIN_RACE_CANDIDATES;
  const canSubmit =
    canRunRace &&
    !isLaunching &&
    prompt.trim().length > 0 &&
    hasMinCandidates &&
    modelOptions.length > 0;

  const handleLaunchRace = async () => {
    const trimmedPrompt = prompt.trim();
    if (!canSubmit || trimmedPrompt.length === 0) {
      return;
    }
    const trimmedBaseRef = baseRef.trim();
    setIsLaunching(true);
    const result = await runModelRace({
      environmentId: selectedProject.environmentId,
      input: {
        projectId: selectedProject.id,
        prompt: trimmedPrompt,
        ...(trimmedBaseRef.length > 0 ? { baseRef: trimmedBaseRef } : {}),
        candidates: selectedCandidates.map((candidate, index) => ({
          candidateId: `race-${index + 1}`,
          providerInstanceId: candidate.providerInstanceId,
          model: candidate.model,
        })),
      },
    });
    setIsLaunching(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Could not start model race`,
          description:
            error instanceof Error
              ? (thrownErrorMessage(error, messages) ?? error.message)
              : gt`Failed to launch model race.`,
        });
      }
      return;
    }
    onOpenChange(false);
    toastManager.add({
      type: "success",
      title: gt`Model race completed`,
      description: gt`${{ count: result.value.candidates.length }} contenders evaluated on ${{ ref: result.value.baseRef }}.`,
    });
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void handleLaunchRace();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Launch Model Race</T>
        </DialogTitle>
        <DialogDescription>
          <T>
            Run the same prompt across 2 or more models in isolated worktrees and compare results.
          </T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              <T>Project</T>
            </label>
            <Select
              value={`${selectedProject.environmentId}:${selectedProject.id}`}
              onValueChange={(value) => {
                if (value) onSelectProjectKey(value);
              }}
            >
              <SelectTrigger aria-label={gt`Project`} size="sm">
                <SelectValue>{selectedProject.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((project) => {
                  const key = `${project.environmentId}:${project.id}`;
                  return (
                    <SelectItem key={key} value={key}>
                      {project.title}
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              <T>Race prompt</T>
            </label>
            <Textarea
              rows={4}
              aria-label={gt`Race prompt`}
              placeholder={gt`Describe the task for the competing models…`}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              <T>Base ref (optional)</T>
            </label>
            <Input
              size="compact"
              aria-label={gt`Base ref`}
              placeholder={gt`HEAD`}
              value={baseRef}
              onChange={(event) => setBaseRef(event.target.value)}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-foreground">
                <T>Contenders (2+)</T>
              </span>
              {candidates.length < MAX_RACE_CANDIDATES && modelOptions.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() =>
                    setCandidates((current) => [
                      ...current,
                      {
                        id: randomUUID(),
                        key: modelOptions[current.length % modelOptions.length]?.key ?? "",
                      },
                    ])
                  }
                >
                  <PlusIcon className="size-3.5" aria-hidden="true" />
                  <T>Add contender</T>
                </Button>
              ) : null}
            </div>

            {modelOptions.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                <T>No enabled models found for this environment.</T>
              </p>
            ) : (
              <div className="space-y-2">
                {candidates.map((candidate, index) => {
                  const selectedOption = modelOptions.find(
                    (option) => option.key === candidate.key,
                  );
                  return (
                    <div key={candidate.id} className="flex items-center gap-2">
                      <Select
                        value={candidate.key}
                        onValueChange={(value) => {
                          if (!value) return;
                          setCandidates((current) =>
                            current.map((entry) =>
                              entry.id === candidate.id ? { ...entry, key: value } : entry,
                            ),
                          );
                        }}
                      >
                        <SelectTrigger
                          aria-label={gt`Contender ${{ number: index + 1 }}`}
                          size="compact"
                          className="min-w-0 flex-1"
                        >
                          <SelectValue>
                            {selectedOption ? selectedOption.label : gt`Select model…`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup>
                          {modelOptions.map((option) => (
                            <SelectItem key={option.key} value={option.key}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                      {candidates.length > MIN_RACE_CANDIDATES ? (
                        <Button
                          type="button"
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Remove contender ${{ number: index + 1 }}`}
                          onClick={() =>
                            setCandidates((current) =>
                              current.filter((entry) => entry.id !== candidate.id),
                            )
                          }
                        >
                          <Trash2Icon className="size-3.5" aria-hidden="true" />
                        </Button>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          <T>Cancel</T>
        </DialogClose>
        <DialogAction type="submit" disabled={!canSubmit}>
          {isLaunching ? <Spinner size="sm" aria-hidden="true" /> : <FlagIcon aria-hidden="true" />}
          <span>{isLaunching ? <T>Running race…</T> : <T>Start Model Race</T>}</span>
        </DialogAction>
      </DialogFooter>
    </form>
  );
}

interface PipelineResultThread {
  readonly threadId: ThreadId;
  readonly roleId: string;
  readonly ok: boolean;
  readonly error: string | null;
}

function collectPipelineResultThreads(
  result: HarnessRunPipelineResult,
): ReadonlyArray<PipelineResultThread> {
  const seen = new Set<ThreadId>();
  const threads: PipelineResultThread[] = [];
  for (const stage of result.stages) {
    for (const dispatch of stage.dispatches) {
      if (seen.has(dispatch.threadId)) continue;
      seen.add(dispatch.threadId);
      threads.push({
        threadId: dispatch.threadId,
        roleId: dispatch.roleId,
        ok: dispatch.ok,
        error: dispatch.error ?? null,
      });
    }
  }
  if (result.parentThreadId !== null && !seen.has(result.parentThreadId)) {
    threads.unshift({
      threadId: result.parentThreadId,
      roleId: result.pipelineId,
      ok: result.passed,
      error: null,
    });
  }
  return threads;
}

function PipelineDialog({
  open,
  onOpenChange,
  projects,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projects: ReadonlyArray<EnvironmentProject>;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-xl">
        {open && projects.length > 0 ? (
          <PipelineDialogContent projects={projects} onOpenChange={onOpenChange} />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function PipelineDialogContent({
  projects,
  onOpenChange,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const [selectedProjectKey, setSelectedProjectKey] = useState(() => {
    const first = projects[0];
    return first ? `${first.environmentId}:${first.id}` : "";
  });
  const selectedProject =
    projects.find((project) => `${project.environmentId}:${project.id}` === selectedProjectKey) ??
    projects[0];

  if (!selectedProject) {
    return null;
  }

  return (
    <PipelineDialogForm
      key={`${selectedProject.environmentId}:${selectedProject.id}`}
      projects={projects}
      selectedProject={selectedProject}
      onSelectProjectKey={setSelectedProjectKey}
      onOpenChange={onOpenChange}
    />
  );
}

function PipelineDialogForm({
  projects,
  selectedProject,
  onSelectProjectKey,
  onOpenChange,
}: {
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly selectedProject: EnvironmentProject;
  readonly onSelectProjectKey: (key: string) => void;
  readonly onOpenChange: (open: boolean) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canRunPipeline = useAtomValue(
    harnessRunPipelineCommand.permissionAtom(selectedProject.environmentId),
  );
  const runPipeline = useAtomCommand(harnessRunPipelineCommand, { reportFailure: false });

  const [presetId, setPresetId] = useState<PipelinePresetId>("feature");
  const [prompt, setPrompt] = useState("");
  const [isRunning, setIsRunning] = useState(false);
  const [pipelineError, setPipelineError] = useState<string | null>(null);
  const [pipelineResult, setPipelineResult] = useState<HarnessRunPipelineResult | null>(null);

  const canSubmit = canRunPipeline && !isRunning && prompt.trim().length > 0;
  const resultThreads = pipelineResult ? collectPipelineResultThreads(pipelineResult) : [];

  const handleRunPipeline = async () => {
    const trimmedPrompt = prompt.trim();
    if (!canSubmit || trimmedPrompt.length === 0) {
      return;
    }
    setIsRunning(true);
    setPipelineError(null);
    setPipelineResult(null);

    const result = await runPipeline({
      environmentId: selectedProject.environmentId,
      input: {
        projectId: selectedProject.id,
        pipelineId: presetId,
        prompt: trimmedPrompt,
      },
    });
    setIsRunning(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        setPipelineError(
          error instanceof Error
            ? (thrownErrorMessage(error, messages) ?? error.message)
            : gt`Failed to run pipeline.`,
        );
      }
      return;
    }

    setPipelineResult(result.value);
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void handleRunPipeline();
      }}
    >
      <DialogHeader>
        <DialogTitle>
          <T>Run Pipeline</T>
        </DialogTitle>
        <DialogDescription>
          <T>Execute a multi-stage agent role pipeline on the selected project.</T>
        </DialogDescription>
      </DialogHeader>

      <DialogPanel>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              <T>Project</T>
            </label>
            <Select
              value={`${selectedProject.environmentId}:${selectedProject.id}`}
              onValueChange={(value) => {
                if (value) onSelectProjectKey(value);
              }}
            >
              <SelectTrigger aria-label={gt`Project`} size="sm">
                <SelectValue>{selectedProject.title}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {projects.map((project) => {
                  const key = `${project.environmentId}:${project.id}`;
                  return (
                    <SelectItem key={key} value={key}>
                      {project.title}
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          </div>

          <div className="space-y-1.5">
            <span className="text-xs font-medium text-foreground">
              <T>Pipeline preset</T>
            </span>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              {PIPELINE_PRESETS.map((preset) => {
                const selected = presetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    disabled={isRunning}
                    onClick={() => setPresetId(preset.id)}
                    className={cn(
                      "flex cursor-pointer flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                      selected
                        ? "border-primary bg-primary/8 text-foreground"
                        : "border-border/70 bg-card/50 text-foreground hover:border-border hover:bg-accent/40",
                    )}
                  >
                    <span className="text-xs font-medium">{messages(preset.label)}</span>
                    <span className="font-mono text-3xs text-muted-foreground">
                      {preset.roles.join(" -> ")}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1.5">
            <label className="text-xs font-medium text-foreground">
              <T>Task prompt</T>
            </label>
            <Textarea
              rows={4}
              aria-label={gt`Task prompt`}
              placeholder={gt`Describe the task for the pipeline stages…`}
              disabled={isRunning}
              value={prompt}
              onChange={(event) => setPrompt(event.target.value)}
            />
          </div>

          {pipelineError !== null ? (
            <Alert variant="error" size="compact">
              <AlertTitle>
                <T>Pipeline failed</T>
              </AlertTitle>
              <AlertDescription>{pipelineError}</AlertDescription>
            </Alert>
          ) : null}

          {pipelineResult !== null ? (
            <Alert variant={pipelineResult.passed ? "success" : "warning"} size="compact">
              <AlertTitle>
                <span className="inline-flex items-center gap-2">
                  <span>
                    {pipelineResult.passed ? (
                      <T>Pipeline completed</T>
                    ) : (
                      <T>Pipeline completed with failures</T>
                    )}
                  </span>
                  <Badge variant="outline" size="sm">
                    {pipelineResult.pipelineId}
                  </Badge>
                </span>
              </AlertTitle>
              <AlertDescription>
                <div className="space-y-2">
                  {resultThreads.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {resultThreads.map((entry) => (
                        <Link
                          key={entry.threadId}
                          to="/$environmentId/$threadId"
                          params={buildThreadRouteParams({
                            environmentId: selectedProject.environmentId,
                            threadId: entry.threadId,
                          })}
                          onClick={() => onOpenChange(false)}
                          className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/80 px-2 py-0.5 font-mono text-2xs text-foreground transition-colors hover:bg-accent"
                        >
                          <span>@{entry.roleId}</span>
                          <ExternalLinkIcon className="size-3 text-muted-foreground" aria-hidden />
                        </Link>
                      ))}
                    </div>
                  ) : null}
                  {pipelineResult.finalSummary.trim().length > 0 ? (
                    <p className="max-h-32 overflow-y-auto whitespace-pre-wrap rounded-md border border-border/50 bg-background/60 p-2 font-mono text-2xs text-foreground">
                      {pipelineResult.finalSummary}
                    </p>
                  ) : null}
                </div>
              </AlertDescription>
            </Alert>
          ) : null}
        </div>
      </DialogPanel>

      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>
          {pipelineResult !== null ? <T>Close</T> : <T>Cancel</T>}
        </DialogClose>
        <DialogAction type="submit" disabled={!canSubmit}>
          {isRunning ? (
            <Spinner size="sm" aria-hidden="true" />
          ) : (
            <WorkflowIcon aria-hidden="true" />
          )}
          <span>{isRunning ? <T>Running pipeline…</T> : <T>Run Pipeline</T>}</span>
        </DialogAction>
      </DialogFooter>
    </form>
  );
}
