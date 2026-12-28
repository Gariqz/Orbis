import { T, useGT, useMessages, Var, plural, part } from "gt-react";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import { useAtomValue } from "@effect/atom-react";
import type { FileDiffContentsLoader, FileDiffMetadata } from "@pierre/diffs";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { safeErrorLogAttributes } from "@t3tools/client-runtime/errors";
import { useNavigate } from "@tanstack/react-router";
import { scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  CHECKPOINT_DIFF_TRUNCATED_MARKER,
  WS_METHODS,
  type ReviewBranchCommitsResult,
  type ScopedProjectRef,
  type ScopedThreadRef,
  type RunId,
} from "@t3tools/contracts";
import {
  ArrowRightIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  Columns2Icon,
  EyeIcon,
  FlaskConicalOffIcon,
  FolderGit2Icon,
  FolderTreeIcon,
  ImageIcon,
  LayersIcon,
  PilcrowIcon,
  Rows3Icon,
  SendHorizontalIcon,
  SlidersHorizontalIcon,
  TextWrapIcon,
  Trash2Icon,
  Undo2Icon,
  ChevronRightIcon,
  ChevronsDownUpIcon,
  ChevronsUpDownIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import { type MouseEvent, useEffect, useRef, useState } from "react";
import { useCodeViewFileReveal } from "./diffs/useCodeViewFileReveal";
import { useCodeViewScrollRestore } from "./diffs/useCodeViewScrollRestore";
import { useFilesystemReadAccess } from "~/state/filesystem";
import { useOpenInPreferredEditor } from "../editorPreferences";
import { useFileContextMenuHandler } from "../fileContextMenu";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { openDiffFilePrimaryAction, resolveDiffPathForWorkspace } from "../diffFileActions";
import { toolCallDiff } from "../lib/toolCallDiff";
import { useCheckpointDiff, useTurnItemDetail } from "~/state/queries";
import {
  branchChangesStatusRevision,
  revisionedQuery,
  workingTreeStatusRevision,
} from "@t3tools/client-runtime/state/revisionedQuery";
import { cn } from "~/lib/utils";
import {
  type DiffPanelSelection,
  resolveToolCallDiffTarget,
  selectThreadBranchBaseRef,
  selectThreadGitRepositoryPath,
  selectThreadDiffPanelSelection,
  useDiffPanelSessionStore,
  useDiffPanelStore,
} from "../diffPanelStore";
import { useLocalStorage } from "../hooks/useLocalStorage";
import { isTestChangedFile } from "@t3tools/shared/changedFileKind";
import {
  countViewedFiles,
  nextUnviewedFile,
  prevUnviewedFile,
  type DiffFileRisk,
} from "@t3tools/shared/diffReviewTriage";
import { formatReviewCommentFence, type ReviewCommentContext } from "../reviewCommentContext";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import { isEditableFocused } from "../lib/editableFocus";
import { workspaceRelativeFilePath } from "@t3tools/shared/path";
import { isWorkspaceImagePreviewPath } from "@t3tools/shared/mediaPreview";
import { ChatMarkdownAssetImage } from "./chat/ChatMarkdownMedia";
import { workspaceAssetResource } from "./files/filePreviewMode";
import { useHideTestFiles } from "./diffs/useHideTestFiles";
import { useRenderedAppearance } from "../hooks/useTheme";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  buildFileDiffEntries,
  getDiffLineStat,
  getRenderablePatch,
  getRenderablePatchSections,
  useDiffThemeName,
  resolveFileDiffPath,
} from "../lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "../lib/syntaxHighlighting";
import { areAllDiffFilesCollapsed, toggleAllDiffFiles } from "../lib/diffCollapse";
import { LIVE_REFRESH_MIN_INTERVAL_MS, useLiveRefresh } from "../hooks/useLiveRefresh";
import {
  useProject,
  useThreadCheckpointSummaries,
  useQuietThreadShell,
  useQuietThreadVisibleTurnItems,
  useQuietThreadProjection,
} from "../state/entities";
import { useClientSettings, updateClientSettings } from "../hooks/useSettings";
import { formatRelativeTimeLabel, formatShortTimestamp } from "../timestampFormat";
import { DiffFilePathCopyButton } from "./DiffFilePathCopyButton";
import { DiffPanelLoadingState, DiffPanelShell, type DiffPanelMode } from "./DiffPanelShell";
import { DiffStatLabel } from "./chat/DiffStatLabel";
import { AnnotatableCodeView, type AnnotatableCodeViewHandle } from "./diffs/AnnotatableCodeView";
import { AiDiffAuditButton } from "./diffs/AiDiffAuditButton";
import { DiffImpactMapDrawer } from "./diffs/DiffImpactMapDrawer";
import { parseAiDiffAuditFindings, type AuditConversationMessage } from "./diffs/aiDiffAudit.logic";
import { DiffFileTree } from "./diffs/DiffFileTree";
import { FileExplorerPane } from "./files/FileExplorerPane";
import {
  diffFileTreeEntries,
  diffFileTriageEntries,
  flattenTriageOrderPaths,
  readViewedDiffFiles,
  writeViewedDiffFiles,
} from "./diffs/diffFileTree.logic";
import { getDiffHeaderClickAction } from "./diffs/diffHeaderClick";
import { Badge } from "./ui/badge";
import { Button, InlineButton } from "./ui/button";
import { ToggleGroup, Toggle } from "./ui/toggle-group";
import { Switch } from "./ui/switch";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxSearchInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
} from "./ui/combobox";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
  MenuItemDetail,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { toastManager } from "./ui/toast";
import { connectionAtomRuntime } from "~/connection/runtime";
import { useEnvironmentQuery, useEnvironmentQueryRefresh } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { serverEnvironment } from "../state/server";
import { reviewEnvironment } from "../state/review";
import { filesystemEnvironment } from "../state/filesystem";
import { environmentThreadShells } from "../state/threads";
import { vcsEnvironment } from "../state/vcs";
import { buildThreadRouteParams } from "../threadRoutes";
import { formatWorktreePathForDisplay } from "../worktreeCleanup";
import { buildBaseRefChoices, filterBaseRefChoices } from "../lib/baseRefChoices";
import { createGitDiffFileContentsLoader } from "../lib/diffFileContents";

import { observeIntersection } from "~/lib/observeIntersection";
import { useReviewFilePatches } from "./diffs/useReviewFilePatches";
import { DiffFileLoadingBoundary } from "./diffs/DiffFileLoadingBoundary";
import { DiffFileStatus } from "./diffs/DiffFileStatus";
import { useThreadRouteRef } from "../hooks/useThreadRouteTarget";
import { projectCommitUrl } from "@t3tools/client-runtime/change-request-links";
import {
  isRelativePathInsideFolder,
  repositorySectionForPath,
  threadChangedRepositories,
  threadGitRepositories,
  turnDiffSections,
  type TurnDiffSection,
} from "@t3tools/client-runtime/state/thread-repositories";
import { useOpenLink } from "../browser/useOpenLink";

type DiffThemeType = "light" | "dark";
const AUTOMATIC_BASE_REF = "__automatic_base_ref__";
const ALL_REPOSITORIES = "__all_repositories__";
const THREAD_FOLDER = "__thread_folder__";
const NO_GIT_REPOSITORIES: ReturnType<typeof threadChangedRepositories> = Object.freeze([]);
const NO_TURN_DIFF_SECTIONS: ReadonlyArray<TurnDiffSection> = [];
const DIFF_FILE_TREE_STORAGE_KEY = "t3code.diffFileTreeOpen";

const EMPTY_COLLAPSED_DIFF_FILE_KEYS: ReadonlySet<string> = new Set();
const EMPTY_SCOPED_PROJECT_REFS: ReadonlyArray<ScopedProjectRef> = [];
const EMPTY_AUDIT_MESSAGES: ReadonlyArray<AuditConversationMessage> = [];
const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];

const checkpointRestoreScopedFilesCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:checkpoint:restore-scoped-files",
  tag: WS_METHODS.checkpointRestoreScopedFiles,
});

type DiffFileRole = "contracts" | "implementation" | "tests" | "other";

const DIFF_FILE_ROLE_ORDER: ReadonlyArray<DiffFileRole> = [
  "contracts",
  "implementation",
  "tests",
  "other",
];

const CONTRACTS_TYPES_PATH_PATTERN =
  /(^|\/)(contracts?|schemas?|types?|interfaces?|proto|graphql|openapi)(\/|$)/i;
const CONTRACTS_TYPES_FILE_PATTERN =
  /(\.d\.[cm]?ts$|^(?:types?|schemas?|contracts?|interfaces?|models?)\.[cm]?[jt]sx?$|\.(?:proto|graphql|gql|avsc)$)/i;
const CONFIG_FILENAME_PATTERN =
  /(?:^|\/)(?:vite|vitest|playwright|tailwind|postcss|eslint|prettier|oxlint|oxfmt|tsup|rollup|webpack|babel|jest|drizzle|prisma)\.config\.[^/]+$/i;
const IMPLEMENTATION_EXT_PATTERN =
  /\.(?:[cm]?[jt]sx?|py|rb|go|rs|java|kt|kts|swift|c|cc|cpp|cxx|h|hpp|cs|php|scala|clj|ex|exs|erl|hs|lua|pl|r|sh|bash|zsh|fish|ps1|sql|vue|svelte|astro|css|scss|sass|less|html)$/i;

function classifyDiffFileRole(filePath: string): DiffFileRole {
  const normalized = filePath.trim().replaceAll("\\", "/");
  const basename = normalized.split("/").at(-1) ?? normalized;
  if (isTestChangedFile(normalized)) {
    return "tests";
  }
  if (
    CONTRACTS_TYPES_PATH_PATTERN.test(normalized) ||
    CONTRACTS_TYPES_FILE_PATTERN.test(basename)
  ) {
    return "contracts";
  }
  if (IMPLEMENTATION_EXT_PATTERN.test(basename) && !CONFIG_FILENAME_PATTERN.test(normalized)) {
    return "implementation";
  }
  return "other";
}

function diffFileRoleLabel(role: DiffFileRole, gt: ReturnType<typeof useGT>): string {
  switch (role) {
    case "contracts":
      return gt({ context: "diff file role group" })`Contracts / Types`;
    case "implementation":
      return gt({ context: "diff file role group" })`Implementation`;
    case "tests":
      return gt({ context: "diff file role group" })`Tests`;
    case "other":
      return gt({ context: "diff file role group" })`Other`;
  }
}

function sortEntriesByRole<T>(
  entries: ReadonlyArray<T>,
  getPath: (entry: T) => string,
): ReadonlyArray<T> {
  const buckets = new Map<DiffFileRole, T[]>(DIFF_FILE_ROLE_ORDER.map((role) => [role, []]));
  for (const entry of entries) {
    const role = classifyDiffFileRole(getPath(entry));
    buckets.get(role)?.push(entry);
  }
  return DIFF_FILE_ROLE_ORDER.flatMap((role) => buckets.get(role) ?? []);
}

function formatCombinedReviewCommentsPrompt(comments: ReadonlyArray<ReviewCommentContext>): string {
  return comments
    .map((comment, index) => {
      const header = `${index + 1}. \`${comment.filePath}\` (${comment.rangeLabel}):`;
      const trimmedDiff = comment.diff.trim();
      if (trimmedDiff.length === 0) {
        return `${header}\n${comment.text}`;
      }
      return `${header}\n${comment.text}\n\n${formatReviewCommentFence(comment.fenceLanguage ?? "diff", trimmedDiff)}`;
    })
    .join("\n\n---\n\n");
}

function riskBadgeVariant(risk: DiffFileRisk): "error" | "warning" | "secondary" {
  switch (risk) {
    case "high":
      return "error";
    case "medium":
      return "warning";
    case "low":
      return "secondary";
  }
}

function riskBadgeLabel(risk: DiffFileRisk, gt: ReturnType<typeof useGT>): string {
  switch (risk) {
    case "high":
      return gt({ context: "diff risk level" })`High`;
    case "medium":
      return gt({ context: "diff risk level" })`Med`;
    case "low":
      return gt({ context: "diff risk level" })`Low`;
  }
}

function DiffFileCollapseToggle({
  filePath,
  fileKey,
  collapsed,
  onToggle,
  load,
}: {
  filePath: string;
  fileKey: string;
  collapsed: boolean;
  load?: () => void;
  onToggle: (fileKey: string) => void;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-micro"
          variant="ghost"
          className="-ms-0.5"
          aria-label={
            collapsed ? gt`Expand ${{ path: filePath }}` : gt`Collapse ${{ path: filePath }}`
          }
          aria-expanded={!collapsed}
          ref={(node) => {
            if (!node || !load) return;
            return observeIntersection(
              node,
              (entry) => {
                if (entry.isIntersecting) load();
              },
              { rootMargin: "600px" },
            );
          }}
          data-diff-file-key={fileKey}
          onClick={(event) => {
            event.stopPropagation();
            onToggle(fileKey);
          }}
        />
      }
      label={collapsed ? gt`Expand diff` : gt`Collapse diff`}
    >
      {collapsed ? (
        <ChevronRightIcon className="size-4 text-muted-foreground/80" />
      ) : (
        <ChevronDownIcon className="size-4 text-muted-foreground/80" />
      )}
    </SharedTooltipTrigger>
  );
}

function DiffFileHeaderSuffix({
  filePath,
  workspaceRoot,
  hasStat,
  error,
  truncated,
  onRetry,
  risk,
  roleLabel,
  viewed,
  onToggleViewed,
  canRevert,
  reverting,
  onRevert,
}: {
  filePath: string;
  workspaceRoot: string | undefined;
  hasStat: boolean;
  error: boolean;
  truncated: boolean;
  onRetry: (path: string) => void;
  risk?: DiffFileRisk | undefined;
  roleLabel?: string | undefined;
  viewed?: boolean | undefined;
  onToggleViewed?: ((path: string) => void) | undefined;
  canRevert?: boolean | undefined;
  reverting?: boolean | undefined;
  onRevert?: ((path: string) => void) | undefined;
}) {
  const gt = useGT();
  return (
    <>
      {roleLabel !== undefined ? (
        <Badge size="sm" variant="outline">
          {roleLabel}
        </Badge>
      ) : null}
      {risk !== undefined ? (
        <Badge size="sm" variant={riskBadgeVariant(risk)}>
          {riskBadgeLabel(risk, gt)}
        </Badge>
      ) : null}
      {onToggleViewed ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant={viewed ? "secondary" : "ghost-muted"}
              aria-label={
                viewed
                  ? gt`Mark ${{ path: filePath }} unviewed`
                  : gt`Mark ${{ path: filePath }} viewed`
              }
              aria-pressed={viewed === true}
              onClick={(event) => {
                event.stopPropagation();
                onToggleViewed(filePath);
              }}
            />
          }
          label={viewed ? gt`Viewed (V to toggle)` : gt`Mark viewed (V)`}
        >
          <EyeIcon className="size-3" />
          <span className="text-3xs">{viewed ? <T>Viewed</T> : <T>Mark viewed</T>}</span>
        </SharedTooltipTrigger>
      ) : null}
      {canRevert && onRevert ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              size="xs"
              variant="ghost-muted"
              disabled={reverting}
              aria-label={gt`Revert uncommitted changes to ${{ path: filePath }}`}
              onClick={(event) => {
                event.stopPropagation();
                onRevert(filePath);
              }}
            />
          }
          label={gt`Revert file to HEAD`}
        >
          <Undo2Icon className="size-3" />
          <span className="text-3xs">{reverting ? <T>Reverting…</T> : <T>Revert</T>}</span>
        </SharedTooltipTrigger>
      ) : null}
      <span data-diff-copy-path className="inline-flex">
        <DiffFilePathCopyButton filePath={filePath} workspaceRoot={workspaceRoot} />
      </span>
      {hasStat ? (
        <DiffFileStatus error={error} truncated={truncated} retry={() => onRetry(filePath)} />
      ) : null}
    </>
  );
}

interface DiffPanelProps {
  mode?: DiffPanelMode;
  composerDraftTarget: ScopedThreadRef | DraftId;
  workspaceMutationId: string | null;
  visible: boolean;
  onSendPrompt?: ((prompt: string) => void) | undefined;
}

export default function DiffPanel({
  mode = "inline",
  composerDraftTarget,
  workspaceMutationId,
  visible,
  onSendPrompt,
}: DiffPanelProps) {
  const gt = useGT();
  const messages = useMessages();
  const resolvedTheme = useRenderedAppearance();
  const diffThemeName = useDiffThemeName(resolvedTheme);
  const settings = useClientSettings((settings) => ({
    diffFilesCollapsed: settings.diffFilesCollapsed,
    diffIgnoreWhitespace: settings.diffIgnoreWhitespace,
    diffLayout: settings.diffLayout,
    timestampFormat: settings.timestampFormat,
    wordWrap: settings.wordWrap,
  }));
  const diffLayout = settings.diffLayout;
  const [wordWrapOverride, setWordWrapOverride] = useState<boolean | null>(null);
  const wordWrap = wordWrapOverride ?? settings.wordWrap;
  const diffIgnoreWhitespace =
    useDiffPanelSessionStore((state) => state.ignoreWhitespace) ?? settings.diffIgnoreWhitespace;
  const [fileTreeOpen, setFileTreeOpen] = useLocalStorage(
    DIFF_FILE_TREE_STORAGE_KEY,
    false,
    Schema.Boolean,
  );
  const [hideTestFiles, setHideTestFiles] = useHideTestFiles();
  const [groupByRole, setGroupByRole] = useState(false);
  const [baseRefQuery, setBaseRefQuery] = useState("");
  // The open commit menu keeps the list it opened with, so rows do not move under the pointer.
  const [openCommitMenu, setOpenCommitMenu] = useState<ReviewBranchCommitsResult | null>(null);
  const [activeReviewFilePath, setActiveReviewFilePath] = useState<string | null>(null);
  const [visualProofOpen, setVisualProofOpen] = useState(true);
  const [revertingFilePath, setRevertingFilePath] = useState<string | null>(null);
  const reviewComments = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const setReviewComments = useComposerDraftStore((store) => store.setReviewComments);
  const queuedDiffComments = reviewComments.filter(
    (comment) =>
      (comment.fenceLanguage ?? "diff") === "diff" &&
      !comment.sectionId.startsWith("file:") &&
      comment.pullRequest === undefined,
  );

  const routeThreadRef = useThreadRouteRef();
  const navigate = useNavigate();
  const activeThreadId = routeThreadRef?.threadId ?? null;
  const serverThread = useQuietThreadShell(routeThreadRef);
  // A new thread has no server thread yet; its draft names the checkout to diff.
  const draftThread = useComposerDraftStore((store) =>
    routeThreadRef === null && typeof composerDraftTarget === "string"
      ? store.getDraftSession(composerDraftTarget)
      : null,
  );
  const activeThread = serverThread ?? draftThread;
  const panelThreadRef =
    routeThreadRef ??
    (draftThread ? scopeThreadRef(draftThread.environmentId, draftThread.threadId) : null);
  const fileAccess = useFilesystemReadAccess(activeThread?.environmentId ?? null, messages);
  const { canReadFiles } = fileAccess;
  const activeProjectId = activeThread?.projectId ?? null;
  const activeProject = useProject(
    activeThread && activeProjectId
      ? {
          environmentId: activeThread.environmentId,
          projectId: activeProjectId,
        }
      : null,
  );
  const activeCwd = activeThread?.worktreePath ?? activeProject?.workspaceRoot;
  const projectThreadShells = useAtomValue(
    environmentThreadShells.threadShellsForProjectRefsAtom(
      activeThread && activeProjectId
        ? [scopeProjectRef(activeThread.environmentId, activeProjectId)]
        : EMPTY_SCOPED_PROJECT_REFS,
    ),
  );
  const activeWorktreeThreads = projectThreadShells.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.worktreePath !== null &&
      thread.worktreePath.trim().length > 0,
  );
  const canSwitchWorktrees =
    activeWorktreeThreads.length > 1 ||
    (activeWorktreeThreads.length === 1 && activeWorktreeThreads[0]?.id !== activeThreadId);
  const serverConfig = useAtomValue(
    serverEnvironment.configValueAtom(activeThread?.environmentId ?? null),
  );
  const onFileContextMenu = useFileContextMenuHandler(activeThread?.environmentId ?? null);
  const openInPreferredEditor = useOpenInPreferredEditor(
    activeThread?.environmentId ?? null,
    serverConfig?.availableEditors ?? [],
  );
  const getDiffFileContents = useAtomCommand(reviewEnvironment.diffFileContents);
  const gitStatusQuery = useEnvironmentQuery(
    activeThread !== null && activeThread !== undefined && activeCwd != null
      ? vcsEnvironment.status({
          environmentId: activeThread.environmentId,
          input: { cwd: activeCwd },
        })
      : null,
  );
  const activeRepositoryRoot =
    gitStatusQuery.data?.workingTree.rootPath ??
    (activeThread?.worktreePath ? undefined : activeProject?.repositoryIdentity?.rootPath);
  const storedDiffSelection = useDiffPanelStore((state) =>
    selectThreadDiffPanelSelection(state.byThreadKey, panelThreadRef),
  );
  const threadFolderIsRepo = gitStatusQuery.data?.isRepo ?? true;
  // The checkout the Git scopes read: the thread's folder, or a repository the thread changed.
  // A plain folder has no history of its own, so it starts on the latest one changed.
  const repositoryStructure = useQuietThreadProjection(routeThreadRef);
  const tracksFolders = (activeProject?.trackedFolders?.length ?? 0) > 0;
  const threadWorktreePath = activeThread?.worktreePath ?? null;
  // Unchanged repositories are listed too: work done outside a turn only shows in these scopes.
  const taskFolderQuery = useEnvironmentQuery(
    visible && tracksFolders && activeThread != null && threadWorktreePath !== null
      ? filesystemEnvironment.taskFolder({
          environmentId: activeThread.environmentId,
          input: { worktreePath: threadWorktreePath },
        })
      : null,
  );
  const projectFoldersQuery = useEnvironmentQuery(
    visible && tracksFolders && activeThread != null && threadWorktreePath === null
      ? filesystemEnvironment.listFolders({
          environmentId: activeThread.environmentId,
          input: { projectId: activeThread.projectId },
        })
      : null,
  );
  const gitRepositories = threadGitRepositories({
    changed:
      repositoryStructure === null
        ? NO_GIT_REPOSITORIES
        : threadChangedRepositories(repositoryStructure.projection),
    taskFolder: taskFolderQuery.data?.taskFolder ?? null,
    folders: projectFoldersQuery.data?.folders ?? null,
    threadCwd: activeCwd ?? null,
  });
  const gitRepositoryPath = useDiffPanelStore((state) =>
    selectThreadGitRepositoryPath(state, panelThreadRef),
  );
  const savedGitRepository = gitRepositories.find(
    (repository) => repository.repositoryPath === gitRepositoryPath,
  );
  // Until the listing names the saved repository, reading the thread folder would show its history.
  const gitRepositoryResolving =
    gitRepositoryPath !== null &&
    savedGitRepository === undefined &&
    (taskFolderQuery.isPending || projectFoldersQuery.isPending);
  const gitRepository =
    savedGitRepository ?? (threadFolderIsRepo ? null : (gitRepositories[0] ?? null));
  const gitCwd = gitRepositoryResolving ? null : (gitRepository?.cwd ?? activeCwd);
  const isGitRepo = threadFolderIsRepo || gitRepository !== null;
  const turnDiffSummaries = useThreadCheckpointSummaries(routeThreadRef);
  const orderedTurnDiffSummaries = turnDiffSummaries.toSorted((left, right) => {
    if (left.checkpointTurnCount !== right.checkpointTurnCount) {
      return right.checkpointTurnCount - left.checkpointTurnCount;
    }
    return right.completedAt.localeCompare(left.completedAt);
  });
  const latestTurn = orderedTurnDiffSummaries[0];
  const hasRepositoryChanges = turnDiffSummaries.some(
    (summary) => summary.repositories !== undefined,
  );
  // A plain folder holding tracked repositories has no branch or working tree of its own; every
  // way into the panel lands on its latest turn.
  const turnDiffsOnly = !isGitRepo && hasRepositoryChanges;
  const diffSelection: DiffPanelSelection =
    turnDiffsOnly &&
    latestTurn !== undefined &&
    storedDiffSelection.kind !== "turn" &&
    storedDiffSelection.kind !== "tool-call"
      ? { kind: "turn", turnId: latestTurn.runId, filePath: null, revealRequestId: 0 }
      : storedDiffSelection;
  const rememberedBaseRef = useDiffPanelStore((state) =>
    selectThreadBranchBaseRef(state, panelThreadRef),
  );
  const toolCallSelection = diffSelection.kind === "tool-call" ? diffSelection : null;
  // Turn and git diffs name files from the repository root; a tool call's diff names them as
  // its provider recorded them, absolute or relative to the workspace.
  const diffPathRepositoryRoot = toolCallSelection ? undefined : activeRepositoryRoot;
  const isGitSelection =
    diffSelection.kind === "branch" ||
    diffSelection.kind === "unstaged" ||
    diffSelection.kind === "commit";
  const toolCallItems = useQuietThreadVisibleTurnItems(toolCallSelection ? routeThreadRef : null);
  const toolCallDetail = useTurnItemDetail(
    toolCallSelection && routeThreadRef
      ? {
          ...resolveToolCallDiffTarget(toolCallSelection, toolCallItems),
          environmentId: routeThreadRef.environmentId,
        }
      : null,
  );
  const toolCallItem = toolCallDetail.data?.item;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- rewrites the persisted diff store selection to the latest turn when the selected turn disappears
  useEffect(() => {
    if (!routeThreadRef || storedDiffSelection.kind !== "turn") return;
    useDiffPanelStore.getState().reconcileTurnSelection(
      routeThreadRef,
      orderedTurnDiffSummaries.map((summary) => summary.runId),
    );
  }, [storedDiffSelection, orderedTurnDiffSummaries, routeThreadRef]);

  const selectedRunId = diffSelection.kind === "turn" ? diffSelection.turnId : null;
  const selectedGitScope =
    diffSelection.kind === "unstaged" || diffSelection.kind === "commit"
      ? diffSelection.kind
      : "branch";
  const selectedCommitSha = diffSelection.kind === "commit" ? diffSelection.sha : null;
  const selectedBaseRef =
    diffSelection.kind === "branch" || diffSelection.kind === "commit"
      ? diffSelection.baseRef
      : null;
  const selectedFilePath = diffSelection.kind === "turn" ? (diffSelection.filePath ?? null) : null;
  const selectedFileRevealRequestId =
    diffSelection.kind === "turn" ? diffSelection.revealRequestId : 0;
  const selectedTurn =
    selectedRunId === null
      ? undefined
      : (orderedTurnDiffSummaries.find((summary) => summary.runId === selectedRunId) ??
        orderedTurnDiffSummaries[0]);
  const selectedCheckpointTurnCount = selectedTurn?.checkpointTurnCount;
  const reviewSectionId = toolCallSelection
    ? `tool-call:${toolCallSelection.threadId}:${toolCallSelection.itemId}`
    : selectedTurn
      ? `turn:${selectedTurn.runId}`
      : selectedCommitSha !== null
        ? `commit:${selectedCommitSha}`
        : selectedGitScope;
  const collapseScopeKey = panelThreadRef
    ? `${panelThreadRef.environmentId}:${panelThreadRef.threadId}:${reviewSectionId}`
    : null;
  const codeViewMountKey = collapseScopeKey ?? reviewSectionId;
  const selectedCheckpointRange =
    typeof selectedCheckpointTurnCount === "number"
      ? {
          fromTurnCount: Math.max(0, selectedCheckpointTurnCount - 1),
          toTurnCount: selectedCheckpointTurnCount,
        }
      : null;
  const activeCheckpointDiff = useCheckpointDiff(
    {
      environmentId: activeThread?.environmentId ?? null,
      threadId: activeThreadId,
      fromTurnCount: selectedCheckpointRange?.fromTurnCount ?? null,
      toTurnCount: selectedCheckpointRange?.toTurnCount ?? null,
      ignoreWhitespace: diffIgnoreWhitespace,
      cacheScope: selectedTurn ? `turn:${selectedTurn.runId}` : null,
    },
    { enabled: (isGitRepo || hasRepositoryChanges) && selectedTurn !== undefined },
  );
  const branchDiffPreviewInput =
    canReadFiles && isGitSelection && activeThread && gitCwd
      ? {
          cwd: gitCwd,
          ...(selectedBaseRef ? { baseRef: selectedBaseRef } : {}),
          ...(selectedCommitSha !== null ? { commitSha: selectedCommitSha } : {}),
          ignoreWhitespace: diffIgnoreWhitespace,
          metadataOnly: true,
          ...(selectedCommitSha === null
            ? {
                sourceKind:
                  selectedGitScope === "unstaged"
                    ? ("working-tree" as const)
                    : ("branch-range" as const),
              }
            : {}),
        }
      : undefined;
  const canRefreshGitDiff = isGitRepo && isGitSelection && activeThread != null && gitCwd != null;
  // The repository the preview reads; the same query as the thread folder's when they match.
  const gitCwdStatusQuery = useEnvironmentQuery(
    branchDiffPreviewInput && selectedCommitSha === null && activeThread && gitCwd
      ? vcsEnvironment.status({
          environmentId: activeThread.environmentId,
          input: { cwd: gitCwd },
        })
      : null,
  );
  const statusRevision =
    selectedGitScope === "unstaged"
      ? workingTreeStatusRevision(gitCwdStatusQuery.data)
      : branchChangesStatusRevision(gitCwdStatusQuery.data);
  // Read under the workspace mutation id, so each mutation refetches the diff; the panel stays
  // mounted while hidden, so a mutation made then is already reflected when it shows.
  const branchDiffPreviewAtom =
    branchDiffPreviewInput && activeThread
      ? revisionedQuery(
          reviewEnvironment.diffPreview({
            environmentId: activeThread.environmentId,
            input: branchDiffPreviewInput,
          }),
          canRefreshGitDiff ? workspaceMutationId : undefined,
          statusRevision === undefined ? {} : { detail: statusRevision },
        )
      : null;
  const branchDiffPreview = useEnvironmentQuery(branchDiffPreviewAtom, messages);
  const branchDiffPreviewIsPending = useEnvironmentQueryRefresh(branchDiffPreviewAtom).isPending;
  const branchCommitsQuery = useEnvironmentQuery(
    visible && isGitRepo && canReadFiles && activeThread && gitCwd
      ? reviewEnvironment.branchCommits({
          environmentId: activeThread.environmentId,
          input: {
            cwd: gitCwd,
            ...(rememberedBaseRef ? { baseRef: rememberedBaseRef } : {}),
          },
        })
      : null,
    messages,
  );
  const branchCommits = openCommitMenu ?? branchCommitsQuery.data;
  const activeThreadRefreshKey = panelThreadRef
    ? `${panelThreadRef.environmentId}:${panelThreadRef.threadId}`
    : null;

  const selectedGitSource = branchDiffPreview.data?.sources.find(
    (source) =>
      source.kind ===
      (selectedGitScope === "unstaged"
        ? "working-tree"
        : selectedGitScope === "commit"
          ? "commit"
          : "branch-range"),
  );
  const comparisonHeadRef =
    selectedGitSource?.headRef ??
    (gitRepository === null ? gitStatusQuery.data?.refName : null) ??
    "HEAD";
  const comparisonBaseRef =
    selectedGitSource?.baseRef ??
    selectedBaseRef ??
    gt({ context: "compare against the default base ref" })`Automatic`;
  const selectedCommitSubject =
    selectedCommitSha !== null && selectedGitSource?.headRef === selectedCommitSha
      ? selectedGitSource.commitSubject
      : undefined;
  const selectedGitScopeLabel =
    selectedCommitSha !== null
      ? (selectedCommitSubject ?? gt`Commit ${{ sha: selectedCommitSha.slice(0, 7) }}`)
      : selectedGitScope === "unstaged"
        ? gt`Uncommitted`
        : gt`Changes`;
  const selectedTurnLabel = gt`Turn ${{ count: selectedCheckpointTurnCount ?? "?" }}`;
  const selectedScopeLabel = toolCallSelection
    ? gt`Tool call`
    : selectedRunId === null
      ? selectedCommitSha !== null
        ? (selectedCommitSubject ?? gt({ context: "a git commit" })`Commit`)
        : selectedGitScopeLabel
      : selectedTurn?.runId === latestTurn?.runId
        ? gt`Latest turn`
        : selectedTurnLabel;
  const reviewSectionTitle = toolCallSelection
    ? gt`Tool call`
    : selectedTurn
      ? selectedTurnLabel
      : selectedGitScopeLabel;
  const headerCommitSha = selectedRunId === null ? selectedCommitSha : null;
  // The project's remote is the thread folder's; another repository's commits are not on it.
  const commitLinkIdentity =
    gitRepository === null && !gitRepositoryResolving ? activeProject?.repositoryIdentity : null;
  const selectedCommitUrl =
    headerCommitSha !== null ? projectCommitUrl(commitLinkIdentity, headerCommitSha) : null;
  const openLink = useOpenLink(routeThreadRef);
  // A SHA link goes to the code host; it must not route back into this pane's commit selection.
  const openCommitUrl = (event: MouseEvent<HTMLElement>, url: string) => {
    event.stopPropagation();
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button === 1)
      return;
    event.preventDefault();
    void openLink(url, { event });
  };
  const refreshPreviewQuery = branchDiffPreview.refresh;
  const refreshDiffFromUserAction = refreshPreviewQuery;

  const threadFolderName = activeProject?.title ?? gt`Project folder`;
  const preview = branchDiffPreview.data;
  const gitDiff = selectedGitSource?.diff;

  const toolCallPreview =
    toolCallSelection && toolCallItem?.type === "file_change"
      ? toolCallDiff(toolCallItem, activeCwd, messages)
      : null;
  const turnSections =
    selectedTurn && activeCheckpointDiff.data
      ? turnDiffSections(activeCheckpointDiff.data, threadFolderName)
      : NO_TURN_DIFF_SECTIONS;
  // Sections only matter when a repository changed; otherwise the turn has its one patch.
  const repositorySections = turnSections.some((section) => section.repositoryPath !== null)
    ? turnSections
    : NO_TURN_DIFF_SECTIONS;
  const repositoryFilter =
    diffSelection.kind === "turn" ? (diffSelection.repository ?? null) : null;
  const selectedSection =
    repositorySections.find((section) => section.key === repositoryFilter) ?? null;
  const shownSections = selectedSection ? [selectedSection] : repositorySections;
  const selectedPatch = toolCallSelection
    ? toolCallPreview?.patch
    : selectedTurn
      ? shownSections.length > 0
        ? shownSections.map((section) => section.diff).join("\n")
        : activeCheckpointDiff.data?.diff
      : gitDiff;
  const isSelectedPatchTruncated =
    toolCallPreview?.truncated === true ||
    (isGitSelection && selectedGitSource?.truncated === true) ||
    (!toolCallSelection &&
      selectedTurn !== undefined &&
      selectedPatch?.endsWith(CHECKPOINT_DIFF_TRUNCATED_MARKER) === true);
  const selectedPatchQuery = toolCallSelection
    ? toolCallDetail
    : selectedTurn
      ? activeCheckpointDiff
      : branchDiffPreview;
  const isLoadingSelectedPatch =
    selectedPatchQuery.isPending &&
    (selectedPatchQuery.data === null ||
      (isGitSelection && preview?.incomplete === true && selectedGitSource?.files?.length === 0));
  const selectedPatchError = toolCallSelection
    ? toolCallDetail.error
    : selectedTurn
      ? activeCheckpointDiff.error
      : branchDiffPreview.error;
  const hasResolvedPatch = typeof selectedPatch === "string";
  const hasNoNetChanges =
    hasResolvedPatch &&
    selectedPatch.trim().length === 0 &&
    !preview?.incomplete &&
    (!selectedGitSource?.patchesDeferred || selectedGitSource.files?.length === 0);
  const lazySource =
    isGitSelection &&
    (selectedGitSource?.truncated || selectedGitSource?.patchesDeferred) &&
    selectedGitSource.files?.length
      ? selectedGitSource
      : null;
  const renderablePatch =
    shownSections.length > 0
      ? getRenderablePatchSections(shownSections, `diff-panel:${resolvedTheme}`)
      : getRenderablePatch(
          lazySource ? undefined : selectedPatch,
          `diff-panel:${resolvedTheme}`,
          {
            compactPartialHunkOffsets: isGitSelection,
            ...(toolCallSelection ? { ignoreWhitespace: diffIgnoreWhitespace } : {}),
          },
          messages,
        );
  const recordedToolCallFileCount =
    toolCallSelection && toolCallItem?.type === "file_change"
      ? (toolCallItem.changes?.length ?? 0)
      : 0;
  const omittedToolCallFiles =
    renderablePatch?.kind === "files"
      ? Math.max(0, recordedToolCallFileCount - renderablePatch.files.length)
      : 0;
  const fileStats = new Map(lazySource?.files?.map((file) => [file.path, file]));
  const sourceLineStat =
    isGitSelection && selectedGitSource?.files
      ? selectedGitSource.files.reduce(
          (total, file) => ({
            additions: total.additions + file.additions,
            deletions: total.deletions + file.deletions,
          }),
          { additions: 0, deletions: 0 },
        )
      : null;
  const currentLoadDiffFiles =
    isGitSelection && activeThread && preview && selectedGitSource && canReadFiles
      ? createGitDiffFileContentsLoader(getDiffFileContents, {
          environmentId: activeThread.environmentId,
          cwd: preview.cwd,
          sourceKind: selectedGitSource.kind,
          baseRef: selectedGitSource.baseRef,
          headRef: selectedGitSource.headRef,
          cacheKey: selectedGitSource.diffHash,
        })
      : undefined;
  const loadDiffFiles: FileDiffContentsLoader = useStableCallback(async (fileDiff) => {
    if (!currentLoadDiffFiles) {
      throw new Error(gt`Diff file contents are unavailable for this selection.`);
    }
    return currentLoadDiffFiles(fileDiff);
  });
  const canSelectBranchBase = canReadFiles && canRefreshGitDiff && selectedGitScope === "branch";
  const branchRefsCwd = branchDiffPreview.data?.cwd ?? gitCwd;
  const localBranchRefs = useEnvironmentQuery(
    canSelectBranchBase && activeThread && branchRefsCwd
      ? vcsEnvironment.listRefs({
          environmentId: activeThread.environmentId,
          input: {
            cwd: branchRefsCwd,
            includeMatchingRemoteRefs: true,
            refKind: "local",
            ...(baseRefQuery.trim().length > 0 ? { query: baseRefQuery.trim() } : {}),
            limit: 100,
          },
        })
      : null,
  );
  const remoteBranchRefs = useEnvironmentQuery(
    canSelectBranchBase && activeThread && branchRefsCwd
      ? vcsEnvironment.listRefs({
          environmentId: activeThread.environmentId,
          input: {
            cwd: branchRefsCwd,
            includeMatchingRemoteRefs: true,
            refKind: "remote",
            ...(baseRefQuery.trim().length > 0 ? { query: baseRefQuery.trim() } : {}),
            limit: 100,
          },
        })
      : null,
  );
  const baseRefChoices = buildBaseRefChoices(
    localBranchRefs.data?.refs.filter((ref) => ref.name !== comparisonHeadRef) ?? [],
    remoteBranchRefs.data?.refs ?? [],
  );
  const matchingBaseRefChoices = filterBaseRefChoices(baseRefChoices, baseRefQuery);
  const valueForBaseRefChoice = (choice: (typeof baseRefChoices)[number]) =>
    selectedBaseRef && selectedBaseRef === choice.remote?.name
      ? selectedBaseRef
      : (choice.local?.name ?? choice.remote?.name ?? choice.id);
  const baseRefChoiceByItem = new Map(
    baseRefChoices.map((choice) => [valueForBaseRefChoice(choice), choice]),
  );
  const baseRefItems = [AUTOMATIC_BASE_REF, ...baseRefChoiceByItem.keys()];
  const filteredBaseRefItems = [
    ...(baseRefQuery.trim().length === 0 ? [AUTOMATIC_BASE_REF] : []),
    ...matchingBaseRefChoices.map(valueForBaseRefChoice),
  ];
  const {
    isPending: areFilePatchesPending,
    fileStates,
    retry,
    requestFile,
    renderableFiles,
    remainingFileCount,
    loadNextFiles,
  } = useReviewFilePatches({
    environmentId: activeThread?.environmentId,
    cwd: branchDiffPreview.data?.cwd,
    source: lazySource,
    baseRef:
      selectedCommitSha !== null ? selectedBaseRef : (lazySource?.baseRef ?? selectedBaseRef),
    ignoreWhitespace: diffIgnoreWhitespace,
    theme: resolvedTheme,
    previewInput: branchDiffPreviewInput,
    preview: renderablePatch,
  });
  const refreshBranchDiffPreview = refreshPreviewQuery;
  const diffRefreshKey = `diff:${activeThreadRefreshKey ?? ""}`;

  // The panel stays mounted while hidden, and edits made outside T3 Code bump no mutation id, so
  // showing it revalidates the diff; that also stands in for focus events missed while hidden.
  // A git diff is too costly to repeat on a timer nobody asked for. A diff read within the floor,
  // such as a mutation's refetch while hidden, already counts as that revalidation.
  useLiveRefresh(
    branchDiffPreview.data !== null && !branchDiffPreview.isPending
      ? () => {
          // A read that began after this render, as a thread switch's, is that revalidation.
          if (branchDiffPreviewIsPending()) return false;
          if (Date.now() - branchDiffPreview.dataUpdatedAt < LIVE_REFRESH_MIN_INTERVAL_MS) {
            return false;
          }
          refreshBranchDiffPreview();
          return true;
        }
      : null,
    {
      enabled: visible && canReadFiles && canRefreshGitDiff,
      key: diffRefreshKey,
      intervalMs: null,
      refreshOnShow: true,
    },
  );

  const isRefreshingDiff = branchDiffPreview.isPending || areFilePatchesPending;
  const pathOccurrences = new Map<string, number>();
  const renderableFileEntries = buildFileDiffEntries(renderableFiles).map((entry) => {
    if (!isGitSelection) return entry;
    const { fileDiff } = entry;
    // Metadata's change type can be missing or differ from the patch's; key each path's identity by path.
    const pathKey = JSON.stringify([fileDiff.prevName ?? fileDiff.name, fileDiff.name]);
    const occurrence = pathOccurrences.get(pathKey) ?? 0;
    pathOccurrences.set(pathKey, occurrence + 1);
    return { ...entry, fileKey: `${pathKey}:${occurrence}` };
  });
  const diffFileKeys = renderableFileEntries.map((file) => file.fileKey);
  const testFileCount = renderableFiles.filter((file) =>
    isTestChangedFile(resolveFileDiffPath(file)),
  ).length;
  // Hiding is display-only: lazy loading indexes into the full list. A requested file stays visible.
  const isFileShown = (file: FileDiffMetadata) => {
    const path = resolveFileDiffPath(file);
    return !hideTestFiles || path === selectedFilePath || !isTestChangedFile(path);
  };
  const baseShownFileEntries = renderableFileEntries.filter(({ fileDiff }) =>
    isFileShown(fileDiff),
  );
  const shownFileEntries = groupByRole
    ? sortEntriesByRole(baseShownFileEntries, ({ fileDiff }) => resolveFileDiffPath(fileDiff))
    : baseShownFileEntries;
  const roleGroups = groupByRole
    ? DIFF_FILE_ROLE_ORDER.flatMap((role) => {
        const matches = shownFileEntries.filter(
          ({ fileDiff }) => classifyDiffFileRole(resolveFileDiffPath(fileDiff)) === role,
        );
        const first = matches[0];
        return first
          ? [
              {
                role,
                count: matches.length,
                firstPath: resolveFileDiffPath(first.fileDiff),
              },
            ]
          : [];
      })
    : [];
  const shownFileKeys = shownFileEntries.map((file) => file.fileKey);
  const auditFilePaths = Array.from(
    new Set(
      (renderableFileEntries.length > 0
        ? renderableFileEntries.map(({ fileDiff }) => resolveFileDiffPath(fileDiff))
        : (selectedGitSource?.files?.map((file) => file.path) ?? [])
      ).filter((filePath) => filePath.trim().length > 0),
    ),
  );
  const defaultCollapsedDiffFileKeys =
    !toolCallSelection && settings.diffFilesCollapsed
      ? new Set(diffFileKeys)
      : EMPTY_COLLAPSED_DIFF_FILE_KEYS;
  const storedCollapsedDiffFileKeys = useDiffPanelSessionStore((state) =>
    collapseScopeKey ? state.collapsedFileKeysByScopeKey[collapseScopeKey] : undefined,
  );
  const collapsedDiffFileKeys = storedCollapsedDiffFileKeys ?? defaultCollapsedDiffFileKeys;
  const updateCollapsedDiffFiles = (
    update: (current: ReadonlySet<string>) => ReadonlySet<string>,
  ) => {
    if (!collapseScopeKey) return;
    useDiffPanelSessionStore
      .getState()
      .updateCollapsedFileKeys(collapseScopeKey, defaultCollapsedDiffFileKeys, update);
  };
  const renderLoadingBoundary = () =>
    remainingFileCount > 0 ? (
      <DiffFileLoadingBoundary load={loadNextFiles} count={remainingFileCount} />
    ) : null;
  const codeViewFiles = shownFileEntries.map(({ fileDiff, fileKey, fileVersion }) => ({
    fileDiff,
    filePath: resolveFileDiffPath(fileDiff),
    fileKey,
    fileVersion,
    collapsed:
      collapsedDiffFileKeys.has(fileKey) || fileDiff.cacheKey?.endsWith(":pending") === true,
  }));
  const pendingFiles = renderableFiles.filter(
    (file) => file.cacheKey?.endsWith(":pending") && isFileShown(file),
  );
  const allDiffFilesCollapsed = areAllDiffFilesCollapsed(shownFileKeys, collapsedDiffFileKeys);
  const diffLineStat = sourceLineStat ?? getDiffLineStat(renderableFiles);
  const fileTreeEntries = diffFileTreeEntries(renderableFiles.filter(isFileShown));
  const shownTriageEntries = diffFileTriageEntries(renderableFiles.filter(isFileShown), fileStats);
  const triageByPath = new Map(shownTriageEntries.map((entry) => [entry.path, entry]));
  const orderedTriagePaths = flattenTriageOrderPaths(shownTriageEntries);
  const shownFilePaths = shownFileEntries.map(({ fileDiff }) => resolveFileDiffPath(fileDiff));
  const navigationPaths = orderedTriagePaths.length > 0 ? orderedTriagePaths : shownFilePaths;
  const viewedThreadKey = panelThreadRef
    ? `${panelThreadRef.environmentId}:${panelThreadRef.threadId}`
    : typeof composerDraftTarget === "string"
      ? `draft:${composerDraftTarget}`
      : null;
  const [viewedFilesState, setViewedFilesState] = useState<{
    readonly key: string | null;
    readonly paths: ReadonlySet<string>;
  }>(() => ({
    key: viewedThreadKey,
    paths: readViewedDiffFiles(viewedThreadKey),
  }));
  const viewedFileSet =
    viewedFilesState.key === viewedThreadKey
      ? viewedFilesState.paths
      : readViewedDiffFiles(viewedThreadKey);
  const viewedProgress = countViewedFiles(shownFilePaths, viewedFileSet);
  const resolvedActiveReviewPath =
    activeReviewFilePath !== null && navigationPaths.includes(activeReviewFilePath)
      ? activeReviewFilePath
      : selectedFilePath !== null && navigationPaths.includes(selectedFilePath)
        ? selectedFilePath
        : null;
  const nextUnviewedPath = nextUnviewedFile(
    navigationPaths,
    viewedFileSet,
    resolvedActiveReviewPath,
  );
  const prevUnviewedPath = prevUnviewedFile(
    navigationPaths,
    viewedFileSet,
    resolvedActiveReviewPath,
  );
  const siblingQueueThreads = projectThreadShells.filter(
    (thread) =>
      thread.archivedAt === null &&
      thread.id !== activeThreadId &&
      (thread.worktreePath !== null || thread.branch !== null),
  );
  const auditMessages = repositoryStructure?.projection.messages ?? EMPTY_AUDIT_MESSAGES;
  const auditFindings = parseAiDiffAuditFindings(auditMessages, auditFilePaths);
  const hunkApplyCwd =
    isGitSelection && selectedCommitSha === null && gitCwd != null ? gitCwd : undefined;
  const revertThreadId = panelThreadRef?.threadId ?? null;
  const canRevertScopedFilesPermission = useAtomValue(
    checkpointRestoreScopedFilesCommand.permissionAtom(
      isGitSelection &&
        selectedCommitSha === null &&
        gitCwd != null &&
        activeThread &&
        revertThreadId
        ? activeThread.environmentId
        : null,
    ),
  );
  const runCheckpointRestoreScopedFiles = useAtomCommand(checkpointRestoreScopedFilesCommand);
  const canRevertScopedFiles =
    canRevertScopedFilesPermission &&
    isGitSelection &&
    selectedCommitSha === null &&
    gitCwd != null &&
    activeThread != null &&
    revertThreadId !== null;
  const revertScopedFile = async (filePath: string) => {
    if (
      !canRevertScopedFiles ||
      !activeThread ||
      !revertThreadId ||
      !gitCwd ||
      revertingFilePath !== null
    ) {
      return;
    }
    if (!window.confirm(gt`Revert uncommitted changes to ${{ path: filePath }}?`)) return;
    setRevertingFilePath(filePath);
    let result: Awaited<ReturnType<typeof runCheckpointRestoreScopedFiles>>;
    try {
      result = await runCheckpointRestoreScopedFiles({
        environmentId: activeThread.environmentId,
        input: {
          threadId: revertThreadId,
          cwd: gitCwd,
          targetCommitSha: "HEAD",
          paths: [filePath],
        },
      });
    } catch (error) {
      setRevertingFilePath((current) => (current === filePath ? null : current));
      toastManager.add({
        type: "error",
        title: gt`Could not revert file`,
        description: error instanceof Error ? error.message : gt`Failed to revert file changes.`,
      });
      return;
    }
    setRevertingFilePath((current) => (current === filePath ? null : current));
    if (result._tag === "Success") {
      if (result.value.restoredPaths.length > 0) {
        toastManager.add({
          type: "success",
          title: gt`Reverted file`,
          description: filePath,
        });
      } else if (result.value.skippedPaths.length > 0) {
        toastManager.add({
          type: "warning",
          title: gt`File could not be reverted`,
          description: filePath,
        });
      } else {
        toastManager.add({
          type: "success",
          title: gt`Reverted file`,
          description: filePath,
        });
      }
      gitStatusQuery.refresh();
      gitCwdStatusQuery.refresh();
      refreshDiffFromUserAction();
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: gt`Could not revert file`,
        description: error instanceof Error ? error.message : gt`Failed to revert file changes.`,
      });
    }
  };
  const imageArtifactEntries = shownFileEntries.filter(({ fileDiff }) =>
    isWorkspaceImagePreviewPath(resolveFileDiffPath(fileDiff)),
  );
  const toggleFileViewed = useStableCallback((filePath: string) => {
    const current =
      viewedFilesState.key === viewedThreadKey
        ? viewedFilesState.paths
        : readViewedDiffFiles(viewedThreadKey);
    const next = new Set(current);
    if (next.has(filePath)) {
      next.delete(filePath);
    } else {
      next.add(filePath);
    }
    writeViewedDiffFiles(viewedThreadKey, next);
    setViewedFilesState({ key: viewedThreadKey, paths: next });
  });
  const codeViewReveal = useCodeViewFileReveal();
  // Lazy files that sat above the saved position load again only when asked for.
  const codeViewScroll = useCodeViewScrollRestore(
    collapseScopeKey,
    !isRefreshingDiff && remainingFileCount === 0,
    remainingFileCount > 0 ? loadNextFiles : null,
  );
  const attachCodeView = useStableCallback((handle: AnnotatableCodeViewHandle | null) => {
    codeViewScroll.attach(handle);
    codeViewReveal.attach(handle);
  });
  const flushCodeView = useStableCallback(() => {
    codeViewScroll.flush();
    codeViewReveal.flush();
  });
  const revealDiffFile = (filePath: string) => {
    const index = renderableFileEntries.findIndex(
      (candidate) => resolveFileDiffPath(candidate.fileDiff) === filePath,
    );
    const file = renderableFileEntries[index];
    if (!file) return false;
    setActiveReviewFilePath(filePath);
    codeViewScroll.discard();
    updateCollapsedDiffFiles((current) => {
      const next = new Set(current);
      next.delete(file.fileKey);
      return next;
    });
    if (lazySource) requestFile(filePath);
    codeViewReveal.request(file.fileKey);
    return true;
  };
  const revealDiffFileStable = useStableCallback(revealDiffFile);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- attaches a window keydown listener for J/K/V diff triage shortcuts while the panel is visible
  useEffect(() => {
    if (!visible || navigationPaths.length === 0) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey
      ) {
        return;
      }
      if (isEditableFocused(event.target) || isEditableFocused(document.activeElement)) {
        return;
      }
      if (event.target instanceof HTMLElement && event.target.isContentEditable) {
        return;
      }
      const lower = event.key.toLowerCase();
      if (lower === "j") {
        event.preventDefault();
        const currentIndex =
          resolvedActiveReviewPath === null
            ? -1
            : navigationPaths.indexOf(resolvedActiveReviewPath);
        const nextPath = navigationPaths[(currentIndex + 1) % navigationPaths.length];
        if (nextPath) revealDiffFileStable(nextPath);
      } else if (lower === "k") {
        event.preventDefault();
        const currentIndex =
          resolvedActiveReviewPath === null ? 0 : navigationPaths.indexOf(resolvedActiveReviewPath);
        const prevIndex = (currentIndex - 1 + navigationPaths.length) % navigationPaths.length;
        const prevPath = navigationPaths[prevIndex];
        if (prevPath) revealDiffFileStable(prevPath);
      } else if (lower === "v") {
        const targetPath = resolvedActiveReviewPath ?? navigationPaths[0];
        if (!targetPath) return;
        event.preventDefault();
        toggleFileViewed(targetPath);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [navigationPaths, resolvedActiveReviewPath, revealDiffFileStable, toggleFileViewed, visible]);

  // A file another view asked to reveal (a chat diff link): retried as the diff loads until it
  // holds the file, then not again until a new request, so it does not undo what the user did since.
  const externalRevealRef = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals an externally requested file in the diff viewer, retrying as the diff DOM loads
  useEffect(() => {
    if (!selectedFilePath) {
      externalRevealRef.current = null;
      return;
    }
    const key = JSON.stringify([collapseScopeKey, selectedFilePath, selectedFileRevealRequestId]);
    if (externalRevealRef.current === key) return;
    if (revealDiffFile(selectedFilePath)) {
      externalRevealRef.current = key;
    }
  }, [collapseScopeKey, selectedFilePath, selectedFileRevealRequestId, revealDiffFile]);

  // A tracked repository's file is named from the thread's folder; on disk it belongs to the
  // repository's own folder, which may sit outside the thread's.
  const repositoryFileTarget = (filePath: string) => {
    // A Git scope of a repository lists paths from that repository's folder.
    if (isGitSelection && gitRepository !== null) {
      const folder = workspaceRelativeFilePath(gitRepository.cwd, activeCwd);
      // A leading `~` reads as the home folder and a POSIX backslash as a separator.
      const readable = folder !== null && !folder.startsWith("~") && !folder.includes("\\");
      const threadPath = !readable ? null : folder === "." ? filePath : `${folder}/${filePath}`;
      return {
        path: filePath,
        // A path the file action would refuse (a POSIX folder named `a:repo`) opens in the editor.
        threadPath:
          threadPath !== null &&
          resolveDiffPathForWorkspace({
            filePath: threadPath,
            workspaceRoot: activeCwd,
            repositoryRoot: undefined,
          }) !== null
            ? threadPath
            : null,
        cwd: gitRepository.cwd,
      };
    }
    const match = repositorySectionForPath(repositorySections, filePath);
    if (match === null) return null;
    return {
      path: match.path,
      threadPath: isRelativePathInsideFolder(match.section.relativePath) ? filePath : null,
      cwd: selectedTurn?.repositories?.find(
        (repository) => repository.repositoryPath === match.section.repositoryPath,
      )?.cwd,
    };
  };
  // Only uncommitted and branch changes end at the working tree, the one version that can be shown.
  const workingTreeImagePath = (filePath: string) => {
    if (
      !isGitSelection ||
      selectedCommitSha !== null ||
      !activeCwd ||
      !isWorkspaceImagePreviewPath(filePath)
    ) {
      return null;
    }
    if (gitRepository !== null) return resolvePathLinkTarget(filePath, gitRepository.cwd);
    const workspacePath = resolveDiffPathForWorkspace({
      filePath,
      workspaceRoot: activeCwd,
      repositoryRoot: activeRepositoryRoot,
    });
    return workspacePath === null ? null : resolvePathLinkTarget(workspacePath, activeCwd);
  };
  const imagePreviewPath = (fileDiff: FileDiffMetadata) => {
    const filePath = resolveFileDiffPath(fileDiff);
    return fileDiff.hunks.length === 0 &&
      fileDiff.type !== "deleted" &&
      workingTreeImagePath(filePath) !== null
      ? filePath
      : null;
  };
  const renderImagePreview = (filePath: string) => {
    const absolutePath = workingTreeImagePath(filePath);
    if (!panelThreadRef || !activeCwd || absolutePath === null) return null;
    const resource = workspaceAssetResource({
      kind: "workspace-file",
      threadRef: panelThreadRef,
      draft: routeThreadRef === null,
      workspaceRoot: activeCwd,
      absolutePath,
    });
    return resource._tag === "workspace-file" ||
      resource._tag === "media-file" ||
      resource._tag === "draft-workspace-file" ? (
      <div className="flex justify-center p-3">
        <ChatMarkdownAssetImage
          environmentId={panelThreadRef.environmentId}
          resource={resource}
          alt={filePath}
          workspaceRoot={activeCwd}
          // A binary change keeps the same diff metadata, and a draft has no mutation id: follow
          // each diff fetch so Refresh diff also re-reads the image.
          workspaceMutationId={`${workspaceMutationId ?? ""}:${branchDiffPreview.dataUpdatedAt}`}
        />
      </div>
    ) : null;
  };
  const openDiffFile = (filePath: string) => {
    const repositoryFile = repositoryFileTarget(filePath);
    openDiffFilePrimaryAction({
      // The file viewer reads below the thread's folder; a repository outside it opens in the editor.
      threadRef: repositoryFile?.threadPath === null ? null : panelThreadRef,
      filePath:
        repositoryFile === null ? filePath : (repositoryFile.threadPath ?? repositoryFile.path),
      activeCwd: repositoryFile?.threadPath === null ? repositoryFile.cwd : activeCwd,
      repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
      openInEditor: (targetPath) => {
        void (async () => {
          const result = await openInPreferredEditor(targetPath);
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            console.warn("Failed to open diff file in editor.", {
              operation: "open-diff-file",
              ...(routeThreadRef
                ? {
                    environmentId: routeThreadRef.environmentId,
                    threadId: routeThreadRef.threadId,
                  }
                : {}),
              ...safeErrorLogAttributes(squashAtomCommandFailure(result)),
            });
          }
        })();
      },
    });
  };
  const toggleDiffFileCollapsed = useStableCallback((fileKey: string) => {
    const file = renderableFileEntries.find((file) => file.fileKey === fileKey);
    if (lazySource && file) requestFile(resolveFileDiffPath(file.fileDiff));
    const pending = file?.fileDiff.cacheKey?.endsWith(":pending") === true;
    updateCollapsedDiffFiles((current) => {
      const next = new Set(current);
      if (pending || next.has(fileKey)) {
        next.delete(fileKey);
      } else {
        next.add(fileKey);
      }
      return next;
    });
  });
  const setDiffFileCollapsed = useStableCallback((fileKey: string, collapsed: boolean) => {
    updateCollapsedDiffFiles((current) => {
      if (current.has(fileKey) === collapsed) return current;
      const next = new Set(current);
      if (collapsed) next.add(fileKey);
      else next.delete(fileKey);
      return next;
    });
  });

  const toggleDiffFileCollapse = () => {
    codeViewScroll.discard();
    updateCollapsedDiffFiles((current) => toggleAllDiffFiles(shownFileKeys, current));
  };

  const selectTurn = (runId: RunId) => {
    if (!routeThreadRef) return;
    useDiffPanelStore.getState().selectTurn(routeThreadRef, runId);
  };
  const selectGitScope = (scope: "branch" | "unstaged") => {
    if (!panelThreadRef) return;
    useDiffPanelStore.getState().selectGitScope(panelThreadRef, scope);
  };
  const selectBranchBaseRef = (baseRef: string | null) => {
    if (!panelThreadRef) return;
    useDiffPanelStore.getState().selectBranchBaseRef(panelThreadRef, baseRef);
  };
  const selectGitRepository = (value: string) => {
    const nextPath = value === THREAD_FOLDER ? null : value;
    if (nextPath === (gitRepository?.repositoryPath ?? null)) return;
    if (panelThreadRef) useDiffPanelStore.getState().selectGitRepository(panelThreadRef, nextPath);
    // A commit or base ref of the repository being left means nothing in the next one.
    if (selectedCommitSha === null && rememberedBaseRef === null) return;
    selectBranchBaseRef(null);
    if (selectedGitScope === "unstaged") selectGitScope("unstaged");
  };
  const selectedTurnValue = selectedTurn ? `turn:${selectedTurn.runId}` : "";
  const selectedCommitValue = selectedCommitSha !== null ? `commit:${selectedCommitSha}` : "";
  const selectedScopeValue = toolCallSelection
    ? ""
    : selectedRunId === null
      ? selectedCommitValue || selectedGitScope
      : selectedTurn?.runId === latestTurn?.runId
        ? "latest"
        : selectedTurnValue;
  const selectRepository = (key: string) => {
    if (!routeThreadRef || !selectedTurn) return;
    useDiffPanelStore
      .getState()
      .selectTurnRepository(
        routeThreadRef,
        selectedTurn.runId,
        key === ALL_REPOSITORIES ? null : key,
      );
  };
  const selectScopeValue = (value: string) => {
    if (value === "unstaged" || value === "branch") {
      selectGitScope(value);
    } else if (value === selectedCommitValue) {
      selectGitScope("branch");
    } else if (value.startsWith("commit:")) {
      if (panelThreadRef) {
        useDiffPanelStore
          .getState()
          .selectCommit(
            panelThreadRef,
            value.slice("commit:".length),
            gitRepository?.repositoryPath ?? null,
          );
      }
    } else if (value === "latest") {
      if (latestTurn) selectTurn(latestTurn.runId);
    } else {
      const turn = orderedTurnDiffSummaries.find((summary) => `turn:${summary.runId}` === value);
      if (turn) selectTurn(turn.runId);
    }
  };

  // Two pickers leave no room for these in a phone-width panel, where a split view cannot fit anyway.
  const narrowHeaderHidden =
    repositorySections.length > 0 ? "@max-[30rem]/diff-header:hidden" : undefined;
  const activeViewOptionCount =
    (wordWrap ? 1 : 0) +
    (diffIgnoreWhitespace ? 1 : 0) +
    (testFileCount > 0 && hideTestFiles ? 1 : 0) +
    (groupByRole ? 1 : 0) +
    (diffFileKeys.length > 0 && allDiffFilesCollapsed ? 1 : 0);
  const headerRow = (
    <>
      <div className="@container/diff-refs flex min-w-0 flex-1 items-center gap-3 [-webkit-app-region:no-drag]">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="xs" variant="secondary" />}
            className={cn(
              "max-w-full",
              headerCommitSha !== null && "min-w-0 shrink",
              repositorySections.length > 0 && "min-w-14 shrink",
            )}
            aria-label={gt`Diff scope: ${{ scope: selectedScopeLabel }}`}
            data-workspace-focus-default
          >
            <span className="truncate">{selectedScopeLabel}</span>
            <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
          </DropdownMenuTrigger>
          {headerCommitSha !== null ? (
            selectedCommitUrl ? (
              <SharedTooltipTrigger
                render={
                  <a
                    href={selectedCommitUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 font-mono text-xs text-muted-foreground underline underline-offset-4"
                    onClick={(event) => openCommitUrl(event, selectedCommitUrl)}
                  />
                }
                label={selectedCommitUrl}
              >
                {headerCommitSha.slice(0, 7)}
              </SharedTooltipTrigger>
            ) : (
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {headerCommitSha.slice(0, 7)}
              </span>
            )
          ) : null}
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={selectedScopeValue} onValueChange={selectScopeValue}>
              {turnDiffsOnly ? null : (
                <>
                  <DropdownMenuRadioItem value="branch" closeOnClick>
                    <span>
                      <T>Changes</T>
                    </span>
                  </DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="unstaged" closeOnClick>
                    <span>
                      <T>Uncommitted</T>
                    </span>
                  </DropdownMenuRadioItem>
                </>
              )}
              <DropdownMenuRadioItem value="latest" closeOnClick>
                <span>
                  <T>Latest turn</T>
                </span>
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <T context="agent turn">Turn</T>
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent>
                <DropdownMenuRadioGroup value={selectedTurnValue} onValueChange={selectScopeValue}>
                  {orderedTurnDiffSummaries.map((summary) => {
                    const turnCount = summary.checkpointTurnCount;
                    return (
                      <DropdownMenuRadioItem
                        key={summary.runId}
                        value={`turn:${summary.runId}`}
                        closeOnClick
                      >
                        <span className="flex items-center gap-2">
                          <span>
                            <T>
                              Turn <Var>{turnCount}</Var>
                            </T>
                          </span>
                          <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                            {formatShortTimestamp(summary.completedAt, settings.timestampFormat)}
                          </span>
                        </span>
                      </DropdownMenuRadioItem>
                    );
                  })}
                </DropdownMenuRadioGroup>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
            {turnDiffsOnly ? null : (
              <DropdownMenuSub
                onOpenChange={(open) => {
                  setOpenCommitMenu(open ? (branchCommitsQuery.data ?? null) : null);
                  if (!open) return;
                  // The menu keeps the list it opened with; the refreshed one shows next time.
                  branchCommitsQuery.refresh();
                }}
              >
                <DropdownMenuSubTrigger>
                  <T>Commits</T>
                </DropdownMenuSubTrigger>
                <DropdownMenuSubContent className="max-h-80 max-w-96">
                  <DropdownMenuRadioGroup
                    value={selectedCommitValue}
                    onValueChange={selectScopeValue}
                  >
                    {branchCommits?.commits.map((commit) => {
                      const commitUrl = projectCommitUrl(commitLinkIdentity, commit.sha);
                      return (
                        <div
                          key={commit.sha}
                          className={cn(
                            "flex items-center rounded-sm hover:bg-accent has-data-highlighted:bg-accent has-focus-visible:bg-accent [&_[data-checked]]:bg-transparent [&_[data-highlighted]]:bg-transparent",
                            selectedCommitSha === commit.sha && "bg-foreground/[0.08]",
                          )}
                        >
                          <SharedTooltipTrigger
                            render={
                              <DropdownMenuRadioItem
                                className="min-w-0 flex-1"
                                value={`commit:${commit.sha}`}
                                closeOnClick
                              />
                            }
                            label={commit.subject}
                            side="right"
                            className="max-w-80"
                          >
                            <span className="flex items-center gap-3">
                              <span className="min-w-0 flex-1 truncate">{commit.subject}</span>
                              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                                {formatRelativeTimeLabel(commit.committedAt, undefined, messages)}
                              </span>
                            </span>
                          </SharedTooltipTrigger>
                          {commitUrl ? (
                            <DropdownMenuItem
                              className="shrink-0"
                              render={
                                <a
                                  href={commitUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={gt`Open commit ${{ sha: commit.sha.slice(0, 7) }}`}
                                />
                              }
                              onClick={(event) => openCommitUrl(event, commitUrl)}
                            >
                              <span className="font-mono text-xs text-muted-foreground underline underline-offset-4">
                                {commit.sha.slice(0, 7)}
                              </span>
                            </DropdownMenuItem>
                          ) : (
                            <span className="shrink-0 px-2 font-mono text-xs text-muted-foreground">
                              {commit.sha.slice(0, 7)}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </DropdownMenuRadioGroup>
                  {branchCommitsQuery.error ? (
                    <DropdownMenuItem disabled>{branchCommitsQuery.error}</DropdownMenuItem>
                  ) : !canReadFiles ? (
                    <DropdownMenuItem disabled>
                      {fileAccess.isPending
                        ? gt`Checking file access...`
                        : (fileAccess.error ?? gt`This connection cannot read local diffs.`)}
                    </DropdownMenuItem>
                  ) : branchCommits === null ? (
                    <DropdownMenuItem disabled>
                      <T>Loading commits...</T>
                    </DropdownMenuItem>
                  ) : branchCommits.commits.length === 0 ? (
                    <DropdownMenuItem disabled>
                      <T>No commits on this branch.</T>
                    </DropdownMenuItem>
                  ) : branchCommits.truncated ? (
                    <DropdownMenuItem disabled>
                      {gt`${plural(
                        { count: branchCommits.commits.length },
                        {
                          one: part`Showing latest ${{ count: branchCommits.commits.length }} commits`,
                          other: part`Showing latest ${{ count: branchCommits.commits.length }} commits`,
                        },
                      )}`}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuSubContent>
              </DropdownMenuSub>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {isGitSelection && gitRepositories.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="xs" variant="ghost-muted" />}
              className="min-w-14 max-w-48 shrink"
              aria-label={gt`Repository: ${{ name: gitRepository?.name ?? threadFolderName }}`}
            >
              <span className="truncate">{gitRepository?.name ?? threadFolderName}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 max-w-72">
              <DropdownMenuRadioGroup
                value={gitRepository?.repositoryPath ?? THREAD_FOLDER}
                onValueChange={selectGitRepository}
              >
                {threadFolderIsRepo ? (
                  <DropdownMenuRadioItem value={THREAD_FOLDER} closeOnClick>
                    <span className="min-w-0 truncate">{threadFolderName}</span>
                  </DropdownMenuRadioItem>
                ) : null}
                {gitRepositories.map((repository) => (
                  <DropdownMenuRadioItem
                    key={repository.repositoryPath}
                    value={repository.repositoryPath}
                    closeOnClick
                  >
                    <span className="min-w-0 truncate">{repository.name}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {repositorySections.length > 0 && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="xs" variant="ghost-muted" />}
              className="min-w-14 max-w-48 shrink"
              aria-label={gt`Repository: ${{ name: selectedSection?.name ?? gt`All repositories` }}`}
            >
              <span className="truncate">{selectedSection?.name ?? gt`All repositories`}</span>
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 max-w-72">
              <DropdownMenuRadioGroup
                value={selectedSection?.key ?? ALL_REPOSITORIES}
                onValueChange={selectRepository}
              >
                <DropdownMenuRadioItem value={ALL_REPOSITORIES} closeOnClick>
                  <span>
                    <T>All repositories</T>
                  </span>
                </DropdownMenuRadioItem>
                {repositorySections.map((section) => (
                  <DropdownMenuRadioItem key={section.key} value={section.key} closeOnClick>
                    <span className="flex min-w-0 items-center gap-3">
                      <span className="min-w-0 truncate">{section.name}</span>
                      {section.relativePath !== "" && section.relativePath !== section.name ? (
                        <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
                          {section.relativePath}
                        </span>
                      ) : null}
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {canSwitchWorktrees ? (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={<Button size="xs" variant="ghost-muted" />}
              className="min-w-0 max-w-44 shrink"
              aria-label={gt`Switch active worktree`}
            >
              <FolderGit2Icon className="size-3.5 shrink-0 opacity-75" />
              <span className="truncate">
                {activeThread?.worktreePath
                  ? (activeThread.branch ?? formatWorktreePathForDisplay(activeThread.worktreePath))
                  : gt`Worktrees`}
              </span>
              <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                {activeWorktreeThreads.length}
              </span>
              <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-72 max-w-72">
              <DropdownMenuRadioGroup
                value={activeThreadId ?? ""}
                onValueChange={(nextThreadId) => {
                  const targetThread = activeWorktreeThreads.find(
                    (candidate) => candidate.id === nextThreadId,
                  );
                  if (!targetThread || targetThread.id === activeThreadId) return;
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(
                      scopeThreadRef(targetThread.environmentId, targetThread.id),
                    ),
                  });
                }}
              >
                {activeWorktreeThreads.map((worktreeThread) => {
                  const worktreeLabel = formatWorktreePathForDisplay(worktreeThread.worktreePath!);
                  return (
                    <DropdownMenuRadioItem
                      key={worktreeThread.id}
                      value={worktreeThread.id}
                      closeOnClick
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate font-medium">
                          {worktreeThread.branch ?? worktreeLabel}
                        </span>
                        <span className="truncate text-2xs text-muted-foreground">
                          {`${worktreeThread.title} · ${worktreeLabel}`}
                        </span>
                      </span>
                    </DropdownMenuRadioItem>
                  );
                })}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {canSelectBranchBase && (
          <div
            className="flex min-w-0 max-w-full items-center gap-2 overflow-hidden text-xs text-muted-foreground"
            aria-label={gt`Comparing ${{ head: comparisonHeadRef }} against ${{ base: comparisonBaseRef }}`}
          >
            <Tooltip>
              <TooltipTrigger
                render={
                  // Too narrow for both refs, keep the target readable and drop the head, which
                  // is the thread's own branch.
                  <span className="flex min-w-[min(3rem,calc(100%-2.75rem))] items-center gap-2 overflow-hidden @max-[20rem]/diff-refs:hidden" />
                }
              >
                <span className="min-w-0 max-w-48 truncate">{comparisonHeadRef}</span>
                <ArrowRightIcon className="size-3.5 shrink-0 opacity-70" />
              </TooltipTrigger>
              <TooltipPopup side="top">
                {`${comparisonHeadRef} → ${comparisonBaseRef}`}
              </TooltipPopup>
            </Tooltip>
            <SharedTooltipTrigger
              render={<span aria-hidden className="hidden @max-[20rem]/diff-refs:inline" />}
              label={`${comparisonHeadRef} → ${comparisonBaseRef}`}
            >
              <T>vs</T>
            </SharedTooltipTrigger>
            <Combobox
              items={baseRefItems}
              filteredItems={filteredBaseRefItems}
              value={selectedBaseRef ?? AUTOMATIC_BASE_REF}
              onOpenChange={(open) => {
                if (!open) setBaseRefQuery("");
              }}
              onValueChange={(value) => {
                if (!value) return;
                selectBranchBaseRef(value === AUTOMATIC_BASE_REF ? null : value);
              }}
              autoHighlight
            >
              <ComboboxTrigger
                render={<Button variant="ghost-muted" size="xs" />}
                className="min-w-9 max-w-48 shrink-0"
                aria-label={gt`Change comparison target. Currently ${{ base: comparisonBaseRef }}`}
              >
                <span className="min-w-0 truncate">{comparisonBaseRef}</span>
                <ChevronDownIcon className="size-3.5 shrink-0 opacity-70" />
              </ComboboxTrigger>
              <ComboboxPopup
                align="start"
                className="w-72 min-w-0 max-w-[calc(100vw-1rem)] overflow-hidden"
              >
                <ComboboxSearchInput
                  placeholder={gt`Search refs...`}
                  value={baseRefQuery}
                  onChange={(event) => setBaseRefQuery(event.target.value)}
                />
                <div className="grid shrink-0 grid-cols-[1rem_minmax(0,1fr)] items-center gap-2 border-b border-border/70 ps-3 pe-6.5 pt-2 pb-1.5 font-medium text-3xs text-muted-foreground uppercase tracking-wide">
                  <span aria-hidden="true" />
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_2rem] items-center">
                    <span>
                      <T context="git branch">Branch</T>
                    </span>
                    <span className="text-right">
                      <T context="git remote">Remote</T>
                    </span>
                  </div>
                </div>
                <ComboboxEmpty>
                  <T>No matching refs.</T>
                </ComboboxEmpty>
                <ComboboxList className="min-w-0 overflow-x-hidden" scrollAreaClassName="max-h-64">
                  {(item: string) => {
                    if (item === AUTOMATIC_BASE_REF) {
                      return (
                        <ComboboxItem
                          key={AUTOMATIC_BASE_REF}
                          className="w-full min-w-0 grid-cols-[1rem_minmax(0,1fr)]"
                          value={AUTOMATIC_BASE_REF}
                        >
                          <span className="block min-w-0 truncate">
                            <T context="compare against the default base ref">Automatic</T>
                          </span>
                        </ComboboxItem>
                      );
                    }
                    const choice = baseRefChoiceByItem.get(item);
                    if (!choice) return null;
                    const hasBoth = choice.local !== null && choice.remote !== null;
                    const useRemote = choice.remote?.name === item;
                    return (
                      <ComboboxItem
                        key={choice.id}
                        className="w-full min-w-0 grid-cols-[1rem_minmax(0,1fr)]"
                        value={item}
                      >
                        <div className="grid w-full min-w-0 grid-cols-[minmax(0,1fr)_2rem] items-center overflow-hidden">
                          <span className="block min-w-0 truncate pe-2">{choice.label}</span>
                          {hasBoth ? (
                            <div
                              className="flex justify-end"
                              onClick={(event) => event.stopPropagation()}
                              onPointerDown={(event) => event.stopPropagation()}
                            >
                              <Switch
                                aria-label={gt`Use remote version of ${{ ref: choice.label }}`}
                                checked={useRemote}
                                className="[--thumb-size:--spacing(3)]"
                                onCheckedChange={(checked) => {
                                  const nextRef = checked
                                    ? choice.remote?.name
                                    : choice.local?.name;
                                  if (nextRef) selectBranchBaseRef(nextRef);
                                }}
                              />
                            </div>
                          ) : choice.remote ? (
                            <SharedTooltipTrigger
                              render={
                                <span className="flex justify-end text-muted-foreground">
                                  <CheckIcon
                                    role="img"
                                    aria-label={gt`Remote only`}
                                    className="size-3"
                                  />
                                </span>
                              }
                              label={
                                <>
                                  <T>Remote only</T>
                                </>
                              }
                            />
                          ) : null}
                        </div>
                      </ComboboxItem>
                    );
                  }}
                </ComboboxList>
              </ComboboxPopup>
            </Combobox>
          </div>
        )}
      </div>
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 [-webkit-app-region:no-drag]",
          headerCommitSha !== null && "gap-0",
        )}
      >
        {codeViewFiles.length > 0 || (isGitSelection && selectedGitSource?.files?.length) ? (
          <span className={cn("contents", narrowHeaderHidden)}>
            <DiffStatLabel
              additions={diffLineStat.additions}
              deletions={diffLineStat.deletions}
              className="mr-1 text-2xs"
              layout="inline"
            />
          </span>
        ) : null}
        {gitCwd && auditFilePaths.length > 0 && (
          <DiffImpactMapDrawer
            environmentId={activeThread?.environmentId}
            cwd={gitCwd}
            filePaths={auditFilePaths}
            onSelectFile={(relPath) => {
              if (!revealDiffFile(relPath)) {
                openDiffFile(relPath);
              }
            }}
          />
        )}
        {onSendPrompt && auditFilePaths.length > 0 && (
          <AiDiffAuditButton
            files={auditFilePaths}
            additions={diffLineStat.additions}
            deletions={diffLineStat.deletions}
            commitSha={headerCommitSha}
            findingCount={auditFindings.length}
            onTriggerAudit={onSendPrompt}
            environmentId={activeThread?.environmentId}
            projectId={activeProjectId}
            parentThreadId={activeThreadId}
            cwd={gitCwd}
            worktreePath={activeThread?.worktreePath}
            baseRef={
              isGitSelection
                ? selectedGitScope === "unstaged"
                  ? "HEAD"
                  : (selectedGitSource?.baseRef ?? selectedBaseRef ?? undefined)
                : undefined
            }
            diff={
              typeof selectedPatch === "string" && selectedPatch.trim().length > 0
                ? selectedPatch
                : undefined
            }
            authorModelSelection={serverThread?.modelSelection}
          />
        )}
        {canRefreshGitDiff && (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={isRefreshingDiff ? gt`Refreshing diff` : gt`Refresh diff`}
                onClick={refreshDiffFromUserAction}
              />
            }
            label={isRefreshingDiff ? gt`Refreshing diff…` : gt`Refresh diff`}
          >
            <RefreshIcon size="sm" refreshing={isRefreshingDiff} />
          </SharedTooltipTrigger>
        )}
        <span className={cn("contents", narrowHeaderHidden)}>
          <ToggleGroup
            aria-label={gt`Diff layout`}
            className="shrink-0"
            variant="segmented"
            value={[diffLayout]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === "stacked" || next === "split") {
                updateClientSettings({ diffLayout: next });
              }
            }}
          >
            <Toggle aria-label={gt`Stacked diff view`} value="stacked">
              <Rows3Icon className="size-3.5" />
            </Toggle>
            <Toggle aria-label={gt`Split diff view`} value="split">
              <Columns2Icon className="size-3.5" />
            </Toggle>
          </ToggleGroup>
        </span>
        <DropdownMenu>
          <SharedTooltipTrigger
            render={
              <DropdownMenuTrigger
                render={
                  <Button
                    type="button"
                    size="xs"
                    variant={activeViewOptionCount > 0 ? "secondary" : "ghost"}
                    aria-label={
                      activeViewOptionCount > 0
                        ? gt`View options (${{ count: activeViewOptionCount }} active)`
                        : gt`View options`
                    }
                  />
                }
              />
            }
            label={gt`View options`}
          >
            <SlidersHorizontalIcon className="size-3.5" aria-hidden />
            <span className="@max-[24rem]/diff-header:hidden">
              <T>View</T>
            </span>
            {activeViewOptionCount > 0 ? (
              <Badge size="sm" variant="info">
                {activeViewOptionCount}
              </Badge>
            ) : null}
            <ChevronDownIcon className="size-3 opacity-70" aria-hidden />
          </SharedTooltipTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuLabel>
              <T>View options</T>
            </DropdownMenuLabel>
            <DropdownMenuCheckboxItem
              variant="switch"
              checked={wordWrap}
              title={wordWrap ? gt`Disable line wrapping` : gt`Enable line wrapping`}
              onCheckedChange={(checked) => {
                setWordWrapOverride(Boolean(checked));
              }}
            >
              <span className="inline-flex items-center gap-2">
                <TextWrapIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span>
                  <T>Wrap lines</T>
                </span>
              </span>
            </DropdownMenuCheckboxItem>
            <DropdownMenuCheckboxItem
              variant="switch"
              checked={diffIgnoreWhitespace}
              title={
                diffIgnoreWhitespace ? gt`Show whitespace changes` : gt`Hide whitespace changes`
              }
              onCheckedChange={(checked) => {
                useDiffPanelSessionStore.getState().setIgnoreWhitespace(Boolean(checked));
              }}
            >
              <span className="inline-flex items-center gap-2">
                <PilcrowIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span>
                  <T>Hide whitespace</T>
                </span>
              </span>
            </DropdownMenuCheckboxItem>
            {testFileCount > 0 && (
              <DropdownMenuCheckboxItem
                variant="switch"
                checked={hideTestFiles}
                title={
                  hideTestFiles
                    ? gt`${plural(
                        { count: testFileCount },
                        {
                          one: part`Show ${{ count: testFileCount }} hidden test file`,
                          other: part`Show ${{ count: testFileCount }} hidden test files`,
                        },
                      )}`
                    : gt`Hide test files`
                }
                onCheckedChange={(checked) => setHideTestFiles(Boolean(checked))}
              >
                <span className="inline-flex items-center gap-2">
                  <FlaskConicalOffIcon className="size-3.5 text-muted-foreground" aria-hidden />
                  <span>
                    <T>Hide test files</T>
                  </span>
                  <span className="text-2xs text-muted-foreground tabular-nums">
                    ({testFileCount})
                  </span>
                </span>
              </DropdownMenuCheckboxItem>
            )}
            <DropdownMenuCheckboxItem
              variant="switch"
              checked={groupByRole}
              title={
                groupByRole
                  ? gt`Show files in default order`
                  : gt`Group files by role (Contracts, Implementation, Tests, Other)`
              }
              onCheckedChange={(checked) => setGroupByRole(Boolean(checked))}
            >
              <span className="inline-flex items-center gap-2">
                <LayersIcon className="size-3.5 text-muted-foreground" aria-hidden />
                <span>
                  <T>Group by role</T>
                </span>
              </span>
            </DropdownMenuCheckboxItem>
            {diffFileKeys.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  closeOnClick={false}
                  title={allDiffFilesCollapsed ? gt`Expand all files` : gt`Collapse all files`}
                  onClick={toggleDiffFileCollapse}
                >
                  {allDiffFilesCollapsed ? (
                    <ChevronsUpDownIcon className="size-3.5" aria-hidden />
                  ) : (
                    <ChevronsDownUpIcon className="size-3.5" aria-hidden />
                  )}
                  <span>
                    {allDiffFilesCollapsed ? <T>Expand all files</T> : <T>Collapse all files</T>}
                  </span>
                  {allDiffFilesCollapsed ? (
                    <MenuItemDetail>
                      <T>Collapsed</T>
                    </MenuItemDetail>
                  ) : null}
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {diffFileKeys.length > 0 && (
          <SharedTooltipTrigger
            render={
              <Toggle
                aria-label={fileTreeOpen ? gt`Hide file tree` : gt`Show file tree`}
                variant="ghost"
                size="sm"
                pressed={fileTreeOpen}
                onPressedChange={(pressed) => setFileTreeOpen(Boolean(pressed))}
              />
            }
            label={fileTreeOpen ? gt`Hide file tree` : gt`Show file tree`}
          >
            <FolderTreeIcon className="size-3.5" />
          </SharedTooltipTrigger>
        )}
      </div>
    </>
  );

  return (
    <DiffPanelShell mode={mode} header={headerRow}>
      {!activeThread ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          <T>Select a thread to inspect turn diffs.</T>
        </div>
      ) : !isGitRepo && !hasRepositoryChanges && !toolCallSelection ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          <T>Turn diffs are unavailable because this project is not a git repository.</T>
        </div>
      ) : selectedRunId !== null && orderedTurnDiffSummaries.length === 0 ? (
        <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
          <T>No completed turns yet.</T>
        </div>
      ) : isGitSelection && !canReadFiles ? (
        fileAccess.isPending ? (
          <DiffPanelLoadingState label={gt`Checking file access...`} />
        ) : (
          <div className="flex flex-1 items-center justify-center px-5 text-center text-xs text-muted-foreground/70">
            {fileAccess.error ?? gt`This connection cannot read local diffs.`}
          </div>
        )
      ) : (
        <>
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
            {(shownFilePaths.length > 0 || siblingQueueThreads.length > 0) && (
              <div
                data-diff-review-queue
                className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 bg-muted/20 px-3 py-1 text-xs"
              >
                {shownFilePaths.length > 0 ? (
                  <>
                    <span className="font-medium text-foreground tabular-nums">
                      <T>
                        <Var>{viewedProgress.viewed}</Var>/<Var>{viewedProgress.total}</Var> viewed
                      </T>
                    </span>
                    {viewedProgress.remaining > 0 ? (
                      <Badge size="sm" variant="warning">
                        {gt`${{ count: viewedProgress.remaining }} pending`}
                      </Badge>
                    ) : (
                      <Badge size="sm" variant="success">
                        <T>All viewed</T>
                      </Badge>
                    )}
                    <div className="flex items-center gap-0.5">
                      <SharedTooltipTrigger
                        render={
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            disabled={prevUnviewedPath === null}
                            aria-label={gt`Previous unviewed file`}
                            onClick={() => {
                              if (prevUnviewedPath) revealDiffFile(prevUnviewedPath);
                            }}
                          />
                        }
                        label={gt`Previous unviewed file`}
                      >
                        <ChevronLeftIcon className="size-3.5" />
                      </SharedTooltipTrigger>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={nextUnviewedPath === null}
                        onClick={() => {
                          if (nextUnviewedPath) revealDiffFile(nextUnviewedPath);
                        }}
                      >
                        <T>Next unviewed</T>
                        <ChevronRightIcon className="size-3.5" />
                      </Button>
                    </div>
                    <span className="hidden text-3xs text-muted-foreground/70 sm:inline">
                      J/K · V
                    </span>
                    <Toggle
                      size="xs"
                      variant="outline"
                      pressed={groupByRole}
                      onPressedChange={(pressed) => setGroupByRole(Boolean(pressed))}
                      aria-label={gt`Group by role`}
                    >
                      <LayersIcon className="size-3" />
                      <span>
                        <T>Group by role</T>
                      </span>
                    </Toggle>
                  </>
                ) : null}
                {siblingQueueThreads.length > 0 ? (
                  <div className="ml-auto flex items-center gap-1.5">
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {gt`${plural(
                        { count: siblingQueueThreads.length },
                        {
                          one: part`${{ count: siblingQueueThreads.length }} thread in queue`,
                          other: part`${{ count: siblingQueueThreads.length }} threads in queue`,
                        },
                      )}`}
                    </span>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        const nextThread = siblingQueueThreads[0];
                        if (!nextThread) return;
                        void navigate({
                          to: "/$environmentId/$threadId",
                          params: buildThreadRouteParams(
                            scopeThreadRef(nextThread.environmentId, nextThread.id),
                          ),
                        });
                      }}
                    >
                      <FolderGit2Icon className="size-3" />
                      <T>Next thread</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            )}
            {groupByRole && roleGroups.length > 0 && (
              <div
                data-diff-role-groups
                className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 bg-muted/15 px-3 py-1 text-xs"
              >
                {roleGroups.map((group) => (
                  <Button
                    key={group.role}
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => revealDiffFile(group.firstPath)}
                  >
                    <span>{diffFileRoleLabel(group.role, gt)}</span>
                    <Badge size="sm" variant="secondary">
                      {group.count}
                    </Badge>
                  </Button>
                ))}
              </div>
            )}
            {imageArtifactEntries.length > 0 && activeThread && activeCwd ? (
              <div
                data-diff-visual-proof
                className="shrink-0 border-b border-border/60 bg-muted/15 px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-medium text-foreground">
                    <ImageIcon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                    <T>Visual proof</T>
                    <Badge size="sm" variant="info">
                      {imageArtifactEntries.length}
                    </Badge>
                  </div>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setVisualProofOpen((open) => !open)}
                  >
                    {visualProofOpen ? <T>Hide</T> : <T>Show</T>}
                  </Button>
                </div>
                {visualProofOpen ? (
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {imageArtifactEntries.slice(0, 4).map(({ fileDiff, fileKey }) => {
                      const path = resolveFileDiffPath(fileDiff);
                      const absolutePath = workingTreeImagePath(path);
                      const resource =
                        panelThreadRef && absolutePath !== null
                          ? workspaceAssetResource({
                              kind: "workspace-file",
                              threadRef: panelThreadRef,
                              draft: routeThreadRef === null,
                              workspaceRoot: activeCwd,
                              absolutePath,
                            })
                          : null;
                      const canRenderImage =
                        resource !== null &&
                        (resource._tag === "workspace-file" ||
                          resource._tag === "media-file" ||
                          resource._tag === "draft-workspace-file");
                      return (
                        <div
                          key={`proof:${fileKey}`}
                          className="rounded-md border border-border/60 bg-background/80 p-2"
                        >
                          <div className="mb-1.5 flex items-center justify-between gap-2">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => revealDiffFile(path)}
                            >
                              <span className="max-w-44 truncate font-mono text-2xs">{path}</span>
                            </Button>
                            <Badge size="sm" variant="secondary">
                              {fileDiff.type === "new" ? (
                                <T>Added</T>
                              ) : fileDiff.type === "deleted" ? (
                                <T>Removed</T>
                              ) : (
                                <T>Updated</T>
                              )}
                            </Badge>
                          </div>
                          <div className="grid grid-cols-2 gap-2 text-3xs text-muted-foreground">
                            <div className="flex min-h-14 items-center justify-center rounded border border-dashed border-border/60 bg-muted/25 p-1.5 text-center">
                              {fileDiff.type === "new" ? (
                                <T>Before: none</T>
                              ) : (
                                <span>{gt`Before: ${{ ref: comparisonBaseRef }}`}</span>
                              )}
                            </div>
                            <div className="flex min-h-14 items-center justify-center overflow-hidden rounded border border-border/60 bg-muted/20 p-1">
                              {fileDiff.type === "deleted" ? (
                                <T>After: deleted</T>
                              ) : canRenderImage && panelThreadRef ? (
                                <ChatMarkdownAssetImage
                                  environmentId={panelThreadRef.environmentId}
                                  resource={resource}
                                  alt={gt`After: ${{ path }}`}
                                  workspaceRoot={activeCwd}
                                  workspaceMutationId={`${workspaceMutationId ?? ""}:${branchDiffPreview.dataUpdatedAt}`}
                                />
                              ) : (
                                <T>After: working tree</T>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            ) : null}
            {preview?.incomplete && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {selectedPatchError
                  ? gt`Showing tracked changes. Untracked changes could not be loaded. Refresh to retry.`
                  : gt`Showing tracked changes. Checking untracked files...`}
              </p>
            )}
            {isSelectedPatchTruncated && !lazySource && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {isGitSelection && selectedGitSource?.files && !preview?.incomplete
                  ? gt`This preview exceeds the size limit. Changes shown are incomplete. Totals include all changes.`
                  : gt`This preview exceeds the size limit. Changes shown are incomplete.`}
              </p>
            )}
            {omittedToolCallFiles > 0 && (
              <p className="shrink-0 border-b border-border/70 bg-muted/40 px-3 py-1.5 text-2xs text-muted-foreground">
                {gt`This tool call changed ${{ recorded: recordedToolCallFileCount }} files. The recorded patch omits ${{ omitted: omittedToolCallFiles }} of them.`}
              </p>
            )}
            {selectedPatchError && !renderablePatch && (
              <div className="px-3">
                <p className="mb-2 text-2xs text-error/80">{selectedPatchError}</p>
              </div>
            )}
            {!renderablePatch && toolCallPreview && toolCallPreview.content.length > 0 ? (
              <div className="min-h-0 flex-1 space-y-3 overflow-auto p-3 text-xs">
                <p className="text-muted-foreground">
                  <T>The provider recorded file content without a diff.</T>
                </p>
                {toolCallPreview.content.map(({ label, text }) => (
                  <div key={label} className="space-y-1">
                    <p className="text-muted-foreground">{label}</p>
                    <pre
                      className={cn(
                        "overflow-auto font-mono text-2xs",
                        wordWrap && "whitespace-pre-wrap wrap-break-word",
                      )}
                    >
                      {text === "" ? gt`Empty content.` : text}
                    </pre>
                  </div>
                ))}
              </div>
            ) : !renderablePatch && !lazySource ? (
              isLoadingSelectedPatch ? (
                <DiffPanelLoadingState
                  label={
                    toolCallSelection
                      ? gt`Loading tool call diff...`
                      : selectedTurn
                        ? gt`Loading checkpoint diff...`
                        : selectedGitScope === "unstaged"
                          ? gt`Loading uncommitted changes...`
                          : selectedGitScope === "commit"
                            ? gt`Loading commit...`
                            : gt`Loading changes...`
                  }
                />
              ) : (
                <div className="flex h-full items-center justify-center px-3 py-2 text-xs text-muted-foreground/70">
                  <p>
                    {hasNoNetChanges
                      ? gt`No net changes in this selection.`
                      : gt`No patch available for this selection.`}
                  </p>
                </div>
              )
            ) : shownFileEntries.length === 0 && testFileCount > 0 ? (
              <div className="flex h-full flex-wrap items-center justify-center gap-2 px-3 py-2 text-xs text-muted-foreground/70">
                <p>
                  {gt`${plural(
                    { count: testFileCount },
                    {
                      one: part`${{ count: testFileCount }} test file hidden`,
                      other: part`${{ count: testFileCount }} test files hidden`,
                    },
                  )}`}
                </p>
                <InlineButton onClick={() => setHideTestFiles(false)}>
                  {gt`Show test files`}
                </InlineButton>
              </div>
            ) : lazySource || renderablePatch?.kind === "files" ? (
              <div className="flex min-h-0 flex-1 overflow-hidden">
                <div
                  className="min-h-0 min-w-0 flex-1"
                  onClickCapture={(event) => {
                    const action = getDiffHeaderClickAction(event.nativeEvent);
                    if (action?.type === "open") openDiffFile(action.filePath);
                    else if (action?.type === "toggle") toggleDiffFileCollapsed(action.fileKey);
                  }}
                  onContextMenuCapture={(event) => {
                    const composedPath = event.nativeEvent.composedPath?.() ?? [];
                    const title = composedPath.find(
                      (node): node is HTMLElement =>
                        node instanceof HTMLElement && node.hasAttribute("data-title"),
                    );
                    const filePath = title?.textContent;
                    if (!filePath) return;
                    event.preventDefault();
                    const repositoryFile = repositoryFileTarget(filePath);
                    onFileContextMenu(
                      repositoryFile?.cwd === undefined
                        ? {
                            environmentId: activeThread?.environmentId ?? null,
                            filePath,
                            workspaceRoot: activeCwd,
                            repositoryRoot: repositoryFile ? undefined : diffPathRepositoryRoot,
                          }
                        : {
                            environmentId: activeThread?.environmentId ?? null,
                            filePath: repositoryFile.path,
                            workspaceRoot: repositoryFile.cwd,
                          },
                      event,
                    );
                  }}
                >
                  <AnnotatableCodeView
                    key={collapseScopeKey ?? reviewSectionId}
                    environmentId={activeThread?.environmentId}
                    projectId={activeThread?.projectId}
                    viewerRef={attachCodeView}
                    onScroll={codeViewScroll.onScroll}
                    codeViewKey={codeViewMountKey}
                    className="h-full min-h-0 overflow-auto"
                    files={codeViewFiles}
                    pendingFiles={pendingFiles}
                    renderCodeViewFooter={renderLoadingBoundary}
                    sectionId={reviewSectionId}
                    sectionTitle={reviewSectionTitle}
                    composerDraftTarget={composerDraftTarget}
                    hunkApplyCwd={hunkApplyCwd}
                    onHunkApplied={refreshDiffFromUserAction}
                    auditFindings={auditFindings}
                    onSendPrompt={onSendPrompt}
                    renderHeaderFilenameSuffix={(fileDiff) => {
                      const path = resolveFileDiffPath(fileDiff);
                      const state = fileStates.get(path);
                      const triage = triageByPath.get(path);
                      return (
                        <DiffFileHeaderSuffix
                          filePath={path}
                          workspaceRoot={activeCwd}
                          hasStat={fileStats.has(path)}
                          error={state?.error ?? false}
                          truncated={state?.truncated ?? false}
                          onRetry={retry}
                          risk={triage?.risk}
                          roleLabel={
                            groupByRole
                              ? diffFileRoleLabel(classifyDiffFileRole(path), gt)
                              : undefined
                          }
                          viewed={viewedFileSet.has(path)}
                          onToggleViewed={toggleFileViewed}
                          canRevert={canRevertScopedFiles}
                          reverting={revertingFilePath === path}
                          onRevert={(targetPath) => {
                            void revertScopedFile(targetPath);
                          }}
                        />
                      );
                    }}
                    {...(lazySource
                      ? {
                          unsafeCSSExtra:
                            "[data-additions-count], [data-deletions-count] { display: none; }",
                          renderHeaderMetadata: (fileDiff: FileDiffMetadata) => {
                            const stat = fileStats.get(resolveFileDiffPath(fileDiff));
                            return stat ? (
                              <DiffStatLabel
                                additions={stat.additions}
                                deletions={stat.deletions}
                              />
                            ) : null;
                          },
                        }
                      : {})}
                    onFileCollapsedChange={setDiffFileCollapsed}
                    imagePreviewPath={imagePreviewPath}
                    renderImagePreview={renderImagePreview}
                    renderHeaderPrefix={(fileDiff, fileKey, collapsed) => {
                      return (
                        <DiffFileCollapseToggle
                          filePath={resolveFileDiffPath(fileDiff)}
                          fileKey={fileKey}
                          collapsed={collapsed}
                          onToggle={toggleDiffFileCollapsed}
                          {...(fileDiff.cacheKey?.endsWith(":pending") &&
                          !collapsedDiffFileKeys.has(fileKey)
                            ? {
                                load: () => requestFile(resolveFileDiffPath(fileDiff)),
                              }
                            : {})}
                        />
                      );
                    }}
                    options={{
                      diffStyle: diffLayout === "split" ? "split" : "unified",
                      lineDiffType: "none",
                      overflow: wordWrap ? "wrap" : "scroll",
                      theme: diffThemeName,
                      preferredHighlighter: PREFERRED_HIGHLIGHTER,
                      themeType: resolvedTheme as DiffThemeType,
                      stickyHeaders: true,
                      onPostRender: flushCodeView,
                      ...(currentLoadDiffFiles ? { loadDiffFiles } : {}),
                    }}
                  />
                </div>
                {fileTreeOpen ? (
                  <FileExplorerPane
                    resizable
                    storageKey="t3code:diff-file-tree-width"
                    defaultWidthFraction={0.4}
                    resizeLabel={gt`Resize Changes files`}
                  >
                    <DiffFileTree
                      ariaLabel={gt`${{ section: reviewSectionTitle }} files`}
                      entries={fileTreeEntries}
                      triageEntries={shownTriageEntries}
                      viewedPaths={viewedFileSet}
                      onToggleViewed={toggleFileViewed}
                      selectedPath={resolvedActiveReviewPath ?? selectedFilePath}
                      revealRequestId={selectedFileRevealRequestId}
                      onSelectFile={revealDiffFile}
                    />
                  </FileExplorerPane>
                ) : null}
              </div>
            ) : (
              <div className="min-h-0 flex-1 overflow-auto p-2">
                <div className="space-y-2">
                  <p className="text-2xs text-muted-foreground/75">
                    {renderablePatch?.kind === "raw" ? renderablePatch.reason : null}
                  </p>
                  <pre
                    className={cn(
                      "max-h-[72vh] rounded-md border border-border/70 bg-background/70 p-3 font-mono text-2xs leading-relaxed text-muted-foreground/90",
                      wordWrap
                        ? "overflow-auto whitespace-pre-wrap wrap-break-word"
                        : "overflow-auto",
                    )}
                  >
                    {renderablePatch?.kind === "raw" ? renderablePatch.text : null}
                  </pre>
                </div>
              </div>
            )}
            {queuedDiffComments.length > 0 && (
              <div
                data-diff-review-send-bar
                className="sticky bottom-0 z-10 flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-background/95 px-3 py-2 text-xs backdrop-blur-xs"
              >
                <div className="flex items-center gap-2 text-muted-foreground">
                  <Badge size="sm" variant="info">
                    {queuedDiffComments.length}
                  </Badge>
                  <span>
                    {gt`${plural(
                      { count: queuedDiffComments.length },
                      {
                        one: part`${{ count: queuedDiffComments.length }} queued review comment`,
                        other: part`${{ count: queuedDiffComments.length }} queued review comments`,
                      },
                    )}`}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    onClick={() => {
                      const queuedIds = new Set(queuedDiffComments.map((comment) => comment.id));
                      setReviewComments(
                        composerDraftTarget,
                        reviewComments.filter((comment) => !queuedIds.has(comment.id)),
                      );
                    }}
                  >
                    <Trash2Icon className="size-3" />
                    <T>Clear</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    onClick={() => {
                      const combinedPrompt = formatCombinedReviewCommentsPrompt(queuedDiffComments);
                      const queuedIds = new Set(queuedDiffComments.map((comment) => comment.id));
                      const remainingComments = reviewComments.filter(
                        (comment) => !queuedIds.has(comment.id),
                      );
                      if (onSendPrompt) {
                        onSendPrompt(combinedPrompt);
                      } else {
                        const existingPrompt =
                          useComposerDraftStore.getState().getComposerDraft(composerDraftTarget)
                            ?.prompt ?? "";
                        const nextPrompt =
                          existingPrompt.trim().length > 0
                            ? `${existingPrompt.trimEnd()}\n\n${combinedPrompt}`
                            : combinedPrompt;
                        useComposerDraftStore.getState().setPrompt(composerDraftTarget, nextPrompt);
                      }
                      setReviewComments(composerDraftTarget, remainingComments);
                    }}
                  >
                    <SendHorizontalIcon className="size-3" />
                    <span>
                      {gt`${plural(
                        { count: queuedDiffComments.length },
                        {
                          one: part`Send ${{ count: queuedDiffComments.length }} review comment to agent`,
                          other: part`Send ${{ count: queuedDiffComments.length }} review comments to agent`,
                        },
                      )}`}
                    </span>
                  </Button>
                </div>
              </div>
            )}
          </div>
        </>
      )}
    </DiffPanelShell>
  );
}
