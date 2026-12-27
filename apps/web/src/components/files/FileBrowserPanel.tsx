import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { contextMenuSourceOf } from "../../contextMenuSource";
import { m } from "~/i18n/messages";
import { RefreshIcon } from "~/components/ui/refresh-icon";
import type {
  ContextMenuItem as TreeContextMenuItem,
  ContextMenuOpenContext as TreeContextMenuOpenContext,
} from "@pierre/trees";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type DesktopDroppedEntryInfo,
  type EnvironmentId,
  type ProjectEntry,
  type ProjectId,
} from "@t3tools/contracts";
import { FileTree, useFileTree, useFileTreeSearch, useFileTreeSelector } from "@pierre/trees/react";
import { useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { serializeComposerFileLink } from "@t3tools/shared/composerTrigger";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { AtomRegistry } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { msg, part, plural, T, useGT, useMessages } from "gt-react";
import { ChevronsDownUpIcon, ChevronsUpDownIcon, FilePlusIcon, UploadIcon } from "lucide-react";
import { type DragEvent, type Ref, useEffect, useEffectEvent, useRef, useState } from "react";

import { resolveAssetUrl } from "~/assets/assetUrls";
import { Button } from "~/components/ui/button";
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
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { InputGroup, InputGroupInput } from "~/components/ui/input-group";
import { toastManager } from "~/components/ui/toast";
import { useComposerHandleContext } from "~/composerHandleContext";
import { connectionAtomRuntime } from "~/connection/runtime";
import { writeTextToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { useWorkspaceMutationRefresh } from "~/hooks/useWorkspaceMutationRefresh";
import { useFileContextMenu, type FileContextMenuAction } from "~/fileContextMenu";
import { readLocalApi } from "~/localApi";
import {
  droppedEntriesToBrowserFiles,
  dropPathBaseName,
  isPointInsideRect,
  type NativeDragDropDetail,
  resolveNativeDropDirectories,
  resolveNativeDropFiles,
} from "~/lib/nativeDragDrop";
import { T3_PIERRE_ICONS } from "~/pierre-icons";
import {
  PIERRE_TREE_UNSAFE_CSS,
  pierreTreeStyle,
  titleClippedPierreTreeRow,
} from "~/pierre-tree-theme";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { readProjects, readThreadShells } from "~/state/entities";
import { projectEnvironment } from "~/state/projects";
import { readEnvironmentScope, readPreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";

import { splitTransferredFiles } from "../chat/workspaceFileDrop";
import { joinHostPath } from "./filePath";
import { isMarkdownPreviewFile } from "./filePreviewMode";
import { createFileTreeDragMentionController } from "./fileTreeDragMention";
import {
  areAllDirectoriesExpanded,
  coalesceReentrantCalls,
  onlyChildren,
  readExpandedDirectories,
  setAllDirectoriesExpanded,
  writeExpandedDirectories,
} from "./fileTreeExpansion";
import { buildFileTreePathUpdates, shouldRebuildFileTree } from "./fileTreePathReconciliation";
import { loadFileAncestors } from "./loadFileAncestors";
import { useDirectoryEntries } from "./useDirectoryEntries";
import { useFileDownload } from "./useFileDownload";
import { useProjectPathSearch } from "~/state/queries";
import { isMacPlatform } from "~/lib/utils";
import { type PreviewAction, subscribePreviewAction } from "../preview/previewActionBus";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

interface FileBrowserPanelProps {
  environmentId: EnvironmentId;
  cwd: string;
  projectName: string;
  projectId?: ProjectId | undefined;
  selectedPath: string | null;
  selectedPathRevealId: number;
  onOpenFile: (relativePath: string) => void;
  onOpenFilePreview?: (relativePath: string) => void;
  /** Host-folder entries use absolute paths. Avoid full traversal: disable expand-all and search only
   * loaded folders. */
  hostFolder?: boolean;
  onRefreshSelectedFile?: () => void;
  workspaceMutationId: string | null;
  answersPanelFind?: boolean;
}

const MAX_WORKSPACE_UPLOAD_BYTES = 50 * 1024 * 1024;
const ASCII_HEADER_VALUE_PATTERN = /^[\x20-\x7e]+$/;

function isExternalFileDrag(event: DragEvent): boolean {
  return event.dataTransfer.types.includes("Files");
}

function normalizeDirectoryPath(path: string): string {
  const trimmed = path.trim();
  if (trimmed === "/" || trimmed === "\\") return trimmed;
  return trimmed.replace(/[/\\]+$/, "");
}

function resolveUploadTarget(input: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly projectId?: ProjectId | undefined;
  readonly hostFolder: boolean;
}): { readonly projectId: ProjectId; readonly relativeDir?: string } | null {
  const projects = readProjects();
  const normalizedCwd = normalizeDirectoryPath(input.cwd);
  const matchedProject =
    input.projectId !== undefined
      ? projects.find(
          (project) =>
            project.environmentId === input.environmentId && project.id === input.projectId,
        )
      : projects.find(
          (project) =>
            project.environmentId === input.environmentId &&
            normalizeDirectoryPath(project.workspaceRoot) === normalizedCwd,
        );

  if (matchedProject) {
    const root = normalizeDirectoryPath(matchedProject.workspaceRoot);
    if (normalizedCwd.startsWith(`${root}/`) || normalizedCwd.startsWith(`${root}\\`)) {
      const relativeDir = normalizedCwd.slice(root.length + 1).replace(/\\/g, "/");
      return relativeDir.length > 0
        ? { projectId: matchedProject.id, relativeDir }
        : { projectId: matchedProject.id };
    }
    return { projectId: matchedProject.id };
  }
  if (input.projectId !== undefined) {
    return { projectId: input.projectId };
  }
  if (input.hostFolder) {
    return null;
  }
  const threadMatch = readThreadShells().find(
    (thread) =>
      thread.environmentId === input.environmentId &&
      thread.worktreePath !== null &&
      normalizeDirectoryPath(thread.worktreePath) === normalizedCwd,
  );
  return threadMatch ? { projectId: threadMatch.projectId } : null;
}

function parseUploadErrorBody(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { readonly message?: unknown };
    return typeof parsed.message === "string" && parsed.message.trim().length > 0
      ? parsed.message.trim()
      : null;
  } catch {
    return null;
  }
}

async function readUploadErrorMessage(response: Response): Promise<string> {
  const body = await response.text().catch(() => "");
  return (
    parseUploadErrorBody(body) ?? m(msg`Upload rejected (${{ status: String(response.status) }})`)
  );
}

async function resolveProjectUploadRequest(
  connection: NonNullable<ReturnType<typeof readPreparedConnection>>,
): Promise<{
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly credentials: RequestCredentials;
}> {
  const url =
    resolveAssetUrl(connection.httpBaseUrl, "/api/projects/upload") ??
    new URL("/api/projects/upload", connection.httpBaseUrl).toString();
  const auth = connection.httpAuthorization;
  if (auth === null) {
    return { url, headers: {}, credentials: "include" };
  }
  if (auth._tag === "Bearer") {
    return {
      url,
      headers: { Authorization: `Bearer ${auth.token}` },
      credentials: "omit",
    };
  }
  const proof = await Effect.runPromise(
    AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
      Effect.flatMap((context) =>
        Effect.provide(
          Effect.flatMap(Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner), (signer) => {
            if (Option.isNone(signer)) {
              return Effect.succeed<string | null>(null);
            }
            return signer.value
              .createProof({
                method: "POST",
                url,
                accessToken: auth.accessToken,
              })
              .pipe(Effect.map((value): string | null => value));
          }),
          context,
        ),
      ),
    ),
  );
  if (proof === null) {
    throw new Error(m(msg("Could not authorize the upload request.")));
  }
  return {
    url,
    headers: {
      Authorization: `DPoP ${auth.accessToken}`,
      DPoP: proof,
    },
    credentials: "omit",
  };
}

interface ProjectUploadBatchResult {
  readonly uploadedNames: string[];
  readonly failedNames: string[];
  readonly firstError: string | null;
}

async function uploadBrowserFilesToProject(input: {
  readonly connection: NonNullable<ReturnType<typeof readPreparedConnection>>;
  readonly projectId: ProjectId;
  readonly relativeDir?: string;
  readonly files: ReadonlyArray<File>;
}): Promise<ProjectUploadBatchResult> {
  const uploadedNames: string[] = [];
  const failedNames: string[] = [];
  let firstError: string | null = null;

  for (const file of input.files) {
    if (file.size > MAX_WORKSPACE_UPLOAD_BYTES) {
      failedNames.push(file.name);
      firstError ??= m(msg`'${{ name: file.name }}' exceeds the 50 MB upload limit.`);
      continue;
    }
    try {
      const auth = await resolveProjectUploadRequest(input.connection);
      const formData = new FormData();
      formData.append("projectId", input.projectId);
      if (input.relativeDir) {
        formData.append("relativeDir", input.relativeDir);
      }
      formData.append("file", file, file.name);
      const response = await fetch(auth.url, {
        method: "POST",
        headers: auth.headers,
        credentials: auth.credentials,
        body: formData,
      });
      if (!response.ok) {
        const errorMessage = await readUploadErrorMessage(response);
        failedNames.push(file.name);
        firstError ??= errorMessage;
        continue;
      }
      uploadedNames.push(file.name);
    } catch (error) {
      failedNames.push(file.name);
      firstError ??= thrownErrorMessage(error, m) ?? m(msg("Upload failed."));
    }
  }

  return { uploadedNames, failedNames, firstError };
}

async function uploadNativeDropEntriesToProject(input: {
  readonly connection: NonNullable<ReturnType<typeof readPreparedConnection>>;
  readonly projectId: ProjectId;
  readonly relativeDir?: string;
  readonly dropId: string;
  readonly entries: ReadonlyArray<string | DesktopDroppedEntryInfo>;
  readonly bridge: NonNullable<Window["desktopBridge"]>;
}): Promise<ProjectUploadBatchResult> {
  const uploadedNames: string[] = [];
  const failedNames: string[] = [];
  let firstError: string | null = null;
  const browserFallbackEntries: Array<string | DesktopDroppedEntryInfo> = [];

  for (const item of input.entries) {
    const filePath = typeof item === "string" ? item : item.path;
    const name =
      typeof item === "string" ? dropPathBaseName(item) : item.name || dropPathBaseName(item.path);
    if (typeof item !== "string" && item.isDirectory) {
      continue;
    }
    if (typeof item !== "string" && item.sizeBytes > MAX_WORKSPACE_UPLOAD_BYTES) {
      failedNames.push(name);
      firstError ??= m(msg`'${{ name }}' exceeds the 50 MB upload limit.`);
      continue;
    }
    const canUseDirectUpload =
      typeof input.bridge.uploadDroppedFile === "function" &&
      input.connection.httpAuthorization !== null &&
      ASCII_HEADER_VALUE_PATTERN.test(name) &&
      (!input.relativeDir || ASCII_HEADER_VALUE_PATTERN.test(input.relativeDir));

    if (!canUseDirectUpload) {
      browserFallbackEntries.push(item);
      continue;
    }

    try {
      const auth = await resolveProjectUploadRequest(input.connection);
      const result = await input.bridge.uploadDroppedFile!({
        dropId: input.dropId,
        filePath,
        uploadUrl: auth.url,
        method: "POST",
        headers: {
          ...auth.headers,
          "x-orbis-project-id": input.projectId,
          "x-orbis-file-name": name,
          ...(input.relativeDir ? { "x-orbis-relative-dir": input.relativeDir } : {}),
          "content-type":
            typeof item === "string"
              ? "application/octet-stream"
              : item.mimeType || "application/octet-stream",
        },
      });
      if (result.status < 200 || result.status >= 300) {
        failedNames.push(name);
        firstError ??=
          parseUploadErrorBody(result.body) ??
          m(msg`Upload rejected (${{ status: String(result.status) }})`);
        continue;
      }
      uploadedNames.push(name);
    } catch (error) {
      failedNames.push(name);
      firstError ??= thrownErrorMessage(error, m) ?? m(msg("Upload failed."));
    }
  }

  if (browserFallbackEntries.length > 0) {
    const { files, skipped } = await droppedEntriesToBrowserFiles(
      input.dropId,
      browserFallbackEntries,
      input.bridge,
    );
    for (const entry of skipped) {
      failedNames.push(entry.name);
      firstError ??=
        entry.reason === "too-large"
          ? m(msg`'${{ name: entry.name }}' exceeds the 32 MB drop read limit.`)
          : m(msg`Could not read '${{ name: entry.name }}'.`);
    }
    if (files.length > 0) {
      const fallbackResult = await uploadBrowserFilesToProject({
        connection: input.connection,
        projectId: input.projectId,
        ...(input.relativeDir ? { relativeDir: input.relativeDir } : {}),
        files,
      });
      uploadedNames.push(...fallbackResult.uploadedNames);
      failedNames.push(...fallbackResult.failedNames);
      firstError ??= fallbackResult.firstError;
    }
  }

  return { uploadedNames, failedNames, firstError };
}

function treePath(entry: ProjectEntry): string {
  return entry.kind === "directory" ? `${entry.path}/` : entry.path;
}

function validateNewFileRelativePath(
  rawPath: string,
):
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly reason: "empty" | "absolute" | "trailing_slash" | "traversal" } {
  const trimmed = rawPath.trim().replaceAll("\\", "/");
  if (trimmed.length === 0) return { ok: false, reason: "empty" };
  if (trimmed.startsWith("/") || /^[A-Za-z]:/.test(trimmed)) {
    return { ok: false, reason: "absolute" };
  }
  if (trimmed.endsWith("/")) return { ok: false, reason: "trailing_slash" };
  const segments = trimmed.split("/");
  if (segments.some((segment) => segment.length === 0 || segment === "." || segment === "..")) {
    return { ok: false, reason: "traversal" };
  }
  return { ok: true, path: trimmed };
}

function parentRelativeDirOf(path: string | null, kind: ProjectEntry["kind"] | undefined): string {
  if (!path) return "";
  const normalized = path.replaceAll("\\", "/").replace(/\/+$/, "");
  if (kind === "directory") return normalized;
  const slashIndex = normalized.lastIndexOf("/");
  return slashIndex >= 0 ? normalized.slice(0, slashIndex) : "";
}

function RefreshFilesButton(props: { isPending: boolean; onRefresh: () => void }) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={gt`Refresh workspace files`}
          onClick={props.onRefresh}
        />
      }
      label={props.isPending ? gt`Refreshing…` : gt`Refresh files`}
    >
      <RefreshIcon refreshing={props.isPending} />
    </SharedTooltipTrigger>
  );
}

function FileSearchField({
  ref,
  ...props
}: {
  ariaLabel: string;
  name: string;
  onClose: () => void;
  onValueChange: (value: string) => void;
  ref: Ref<HTMLInputElement>;
  value: string;
}) {
  const gt = useGT();
  return (
    <InputGroup variant="ghost" className="h-7 min-w-0 flex-1">
      {/* Native search inputs clear on Escape even during IME composition. */}
      <InputGroupInput
        ref={ref}
        type="text"
        role="searchbox"
        name={props.name}
        size="sm"
        value={props.value}
        aria-label={props.ariaLabel}
        placeholder={gt`Search files`}
        data-workspace-focus-default
        spellCheck={false}
        onChange={(event) => props.onValueChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229)
            return;
          if (props.value || event.repeat) {
            event.preventDefault();
            event.stopPropagation();
            if (props.value) props.onClose();
            return;
          }
          props.onClose();
          event.currentTarget.blur();
        }}
      />
    </InputGroup>
  );
}

function buildTreeEntries(
  directoryEntries: readonly ProjectEntry[],
  searchEntries: readonly ProjectEntry[],
  searchPending: boolean,
  query: string,
) {
  const result = new Map(directoryEntries.map((entry) => [entry.path, entry]));
  if (query.trim() && !searchPending) {
    for (const entry of searchEntries) {
      if (!result.has(entry.path)) result.set(entry.path, entry);
      const segments = entry.path.split("/");
      for (let index = 1; index < segments.length; index++) {
        const path = segments.slice(0, index).join("/");
        if (!result.has(path)) result.set(path, { path, kind: "directory" });
      }
    }
  }
  const entries = [...result.values()];
  const entryKinds: ReadonlyMap<string, ProjectEntry["kind"]> = new Map(
    entries.map((entry) => [entry.path, entry.kind] as const),
  );
  const treePaths = entries.map(treePath);
  const directories = entries.filter((entry) => entry.kind === "directory");
  const directoryPaths = directories.map(treePath);
  // Expanding a folder lists it, and an ignored one such as `node_modules` can hold tens of
  // thousands, so expand all skips ignored folders. They still open by hand.
  const expandableDirectoryPaths = directories.filter((entry) => !entry.ignored).map(treePath);
  return { entries, entryKinds, treePaths, directoryPaths, expandableDirectoryPaths };
}

// A symlink to its own parent lists itself as an only child without end.
const MAX_FOLDERS_OPENED_WITH_PARENT = 16;

export default function FileBrowserPanel({
  environmentId,
  cwd,
  projectName,
  projectId,
  selectedPath,
  selectedPathRevealId,
  onOpenFile,
  onOpenFilePreview,
  onRefreshSelectedFile,
  workspaceMutationId,
  hostFolder = false,
  answersPanelFind = false,
}: FileBrowserPanelProps) {
  const panelPath = (relativePath: string) =>
    hostFolder ? joinHostPath(cwd, relativePath) : relativePath;
  const gt = useGT();
  const messages = useMessages();
  const { resolvedTheme } = useTheme();
  const composerRef = useComposerHandleContext();
  const canWriteFiles = useAtomValue(
    projectEnvironment.writeFile.permissionAtom(hostFolder ? null : environmentId),
  );
  const runWriteFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const [newFileOpen, setNewFileOpen] = useState(false);
  const [newFilePath, setNewFilePath] = useState("");
  const [newFileError, setNewFileError] = useState<string | null>(null);
  const [creatingFile, setCreatingFile] = useState(false);
  const openNewFileDialog = useStableCallback((parentDir: string = "") => {
    const cleanDir = parentDir.replace(/^\/+|\/+$/g, "");
    setNewFilePath(cleanDir.length > 0 ? `${cleanDir}/` : "");
    setNewFileError(null);
    setNewFileOpen(true);
  });
  const fileContextMenu = useFileContextMenu(
    environmentId,
    !hostFolder && canWriteFiles ? { onNewFile: openNewFileDialog } : undefined,
  );
  const downloadFile = useFileDownload(environmentId);
  const {
    entries: directoryEntries,
    load,
    refresh,
    revalidate,
    ready,
    error,
    isPending,
    loadingDirectories,
  } = useDirectoryEntries(environmentId, cwd);
  const [query, setQuery] = useState("");
  const [expandAll, setExpandAll] = useState(false);
  const pathSearch = useProjectPathSearch(
    { environmentId, cwd: hostFolder ? null : cwd, query: query.slice(0, 256) },
    200,
    undefined,
    messages,
  );
  const { entries, entryKinds, treePaths, directoryPaths, expandableDirectoryPaths } =
    buildTreeEntries(directoryEntries, pathSearch.entries, pathSearch.isPending, query);
  const entryKindsRef = useRef(entryKinds);
  const previousTreePathsRef = useRef<readonly string[] | null>(null);
  const syncingSelectionRef = useRef(false);
  const treeSelectionPathRef = useRef<string | null>(null);
  const handledRevealRef = useRef<{ path: string; revealId: number } | null>(null);
  // Tree path of the revealed row. Folders restored or loaded later insert rows above it, so each
  // path update scrolls to it again until the user takes over the scroll position.
  const followedRevealRef = useRef<string | null>(null);

  // Shadow-DOM row rects are unreliable; capture the composed contextmenu event's viewport position.
  const contextMenuPointerRef = useRef<{
    x: number;
    y: number;
    at: number;
    source: ContextMenuSource;
  } | null>(null);

  const showEntryContextMenu = useStableCallback(
    (item: TreeContextMenuItem, context: TreeContextMenuOpenContext) => {
      const api = readLocalApi();
      if (!api) {
        context.close();
        return;
      }
      const relativePath = item.path.replace(/\/$/, "");
      const mention = serializeComposerFileLink(panelPath(relativePath));
      const pointer = contextMenuPointerRef.current;
      const pointerIsFresh = pointer !== null && performance.now() - pointer.at < 1000;
      const anchorRect = context.anchorElement.getBoundingClientRect();
      const position = pointerIsFresh
        ? { x: pointer.x, y: pointer.y }
        : { x: anchorRect.left, y: anchorRect.bottom };
      const fileTarget = {
        environmentId,
        filePath: relativePath,
        workspaceRoot: cwd,
        isDirectory: item.kind === "directory",
      };
      const fileMenuItems = fileContextMenu.buildItems(fileTarget);
      const canOpenPreview =
        onOpenFilePreview !== undefined &&
        entryKindsRef.current.get(relativePath) === "file" &&
        isMarkdownPreviewFile(relativePath);
      // The app menu owns focus; the tree's outside-click handler would dismiss it before click.
      context.close({ restoreFocus: !pointerIsFresh });
      void settlePromise(async () => {
        const clicked = await api.contextMenu.show(
          [
            ...(canOpenPreview ? [{ id: "open-preview", label: gt`Open preview` }] : []),
            ...fileMenuItems,
            ...(downloadFile && item.kind !== "directory"
              ? [{ id: "download", label: gt({ context: "verb, saves a file" })`Download` }]
              : []),
            { id: "copy-path", label: gt`Copy path` },
            { id: "copy-mention", label: gt`Copy mention` },
            { id: "add-to-chat", label: gt`Add to chat` },
          ],
          position,
          pointerIsFresh ? pointer.source : undefined,
        );
        if (clicked === null) return;
        // Open-with submenu ids are absent from the top-level item list.
        const isFileMenuAction =
          fileMenuItems.some((entry) => entry.id === clicked) || clicked.startsWith("editor:");
        if (isFileMenuAction) {
          await fileContextMenu.activate(clicked as FileContextMenuAction, fileTarget);
          return;
        }
        if (clicked === "open-preview") {
          onOpenFilePreview?.(panelPath(relativePath));
          return;
        }
        if (clicked === "download") {
          downloadFile?.(cwd, relativePath);
          return;
        }
        if (clicked === "copy-path" || clicked === "copy-mention") {
          const copyingPath = clicked === "copy-path";
          try {
            await writeTextToClipboard(copyingPath ? joinHostPath(cwd, relativePath) : mention);
          } catch (error) {
            toastManager.add({
              type: "error",
              title: copyingPath ? gt`Failed to copy path` : gt`Failed to copy mention`,
              description: thrownErrorMessage(error, m) ?? gt`An error occurred.`,
            });
          }
          return;
        }
        if (clicked === "add-to-chat") {
          const composer = composerRef?.current;
          if (!composer) {
            toastManager.add({
              type: "error",
              title: gt`Unable to add to chat`,
              description: gt`Open a chat for this project and try again.`,
            });
            return;
          }
          const inserted = composer.insertTextAtEnd(`${mention} `, { ensureLeadingBoundary: true });
          if (!inserted) {
            toastManager.add({
              type: "error",
              title: gt`Unable to add to chat`,
              description: gt`The chat isn't ready to accept input right now.`,
            });
          }
        }
      }).then((result) => {
        if (!AsyncResult.isSuccess(result)) throw Cause.squash(result.cause);
      });
    },
  );

  const loadingDirectoriesRef = useRef(loadingDirectories);
  const revalidateDirectory = useStableCallback(revalidate);
  const dragMention = createFileTreeDragMentionController(
    hostFolder ? { mentionPath: (path: string) => joinHostPath(cwd, path) } : {},
  );
  const { model } = useFileTree({
    composition: {
      contextMenu: {
        triggerMode: "right-click",
        onOpen: (item, context) => {
          showEntryContextMenu(item, context);
        },
      },
    },
    dragAndDrop: { canDrop: () => false },
    density: "compact",
    fileTreeSearchMode: "hide-non-matches",
    flattenEmptyDirectories: true,
    initialExpansion: "closed",
    icons: T3_PIERRE_ICONS,
    onSelectionChange: (selectedPaths) => {
      // Update drag selection even for reveals so subsequent drags cannot use stale paths.
      dragMention.handleSelectionChange(selectedPaths);
      if (syncingSelectionRef.current) return;
      if (dragMention.isDragInProgress()) {
        return;
      }
      const selectedPath = selectedPaths.at(-1)?.replace(/\/$/, "");
      if (selectedPath && entryKindsRef.current.get(selectedPath) === "file") {
        treeSelectionPathRef.current = selectedPath;
        onOpenFile(panelPath(selectedPath));
      }
    },
    paths: [],
    renderRowDecoration: ({ item, row }) => {
      const path = item.path.replace(/\/$/, "");
      const open = row.kind === "directory" && row.isExpanded;
      // Pierre calls this for the rows it renders, which is the only sign of what is on screen.
      revalidateDirectory(open ? path : path.slice(0, Math.max(0, path.lastIndexOf("/"))));
      return open && loadingDirectoriesRef.current.has(path)
        ? { icon: "t3-tree-icon-loading", title: gt`Loading…` }
        : null;
    },
    search: false,
    onSearchChange: (value) => setQuery(value ?? ""),
    unsafeCSS: PIERRE_TREE_UNSAFE_CSS,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- makes the Pierre tree model re-render row decorations when loading directories change
  useEffect(() => {
    if (loadingDirectoriesRef.current === loadingDirectories) return;
    loadingDirectoriesRef.current = loadingDirectories;
    model.setComposition(model.getComposition());
  }, [loadingDirectories, model]);
  const search = useFileTreeSearch(model);
  // Pierre restores the unfiltered tree when a search has no matches.
  const hasNoSearchMatches = search.value.trim().length > 0 && search.matchingPaths.length === 0;
  const allDirectoriesExpanded = useFileTreeSelector(model, (currentModel) =>
    areAllDirectoriesExpanded(currentModel, expandableDirectoryPaths),
  );
  const toggleAllDirectories = () => {
    const expanded = !(expandAll || allDirectoriesExpanded);
    setExpandAll(expanded);
    setAllDirectoriesExpanded(
      model,
      expanded ? expandableDirectoryPaths : directoryPaths,
      expanded,
    );
  };
  const closeSearch = () => {
    setQuery("");
    search.close();
  };
  const searchInputRef = useRef<HTMLInputElement>(null);
  const focusSearch = () => {
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  };
  const onPanelAction = useEffectEvent((action: PreviewAction) => {
    // Hidden panel tabs stay mounted; only the visible Files tab answers.
    if (action === "find" && searchInputRef.current?.getClientRects().length) focusSearch();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the panel find command, which fires while focus is anywhere in the right panel
  useEffect(() => {
    if (!answersPanelFind) return;
    return subscribePreviewAction(onPanelAction);
  }, [answersPanelFind]);
  const expandedPathsRef = useRef(new Set<string>());
  const expansionRoot = `${environmentId}:${cwd}`;
  // Folders expanded when the panel last unmounted; each reopens once lazy loading lists it.
  const [pendingExpandedPaths] = useState(() => new Set(readExpandedDirectories(expansionRoot)));
  // Folders just opened and not listed yet, with how many only-child folders may open below each.
  // Pierre merges such a chain into one row that takes its open state from the last folder.
  const openingPathsRef = useRef(new Map<string, number>());
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the Pierre tree model to load directories as they are expanded
  useEffect(() => {
    const currentPaths = new Set(directoryPaths);
    for (const path of expandedPathsRef.current) {
      if (!currentPaths.has(path)) expandedPathsRef.current.delete(path);
    }
    for (const path of openingPathsRef.current.keys()) {
      if (!currentPaths.has(path)) openingPathsRef.current.delete(path);
    }
    let childrenByParent: ReadonlyMap<string, ProjectEntry | null> | null = null;
    const openOnlyChild = (path: string) => {
      const remaining = openingPathsRef.current.get(path);
      if (remaining === undefined) return;
      if (childrenByParent === null) childrenByParent = onlyChildren(directoryEntries);
      const child = childrenByParent.get(path.replace(/\/$/, ""));
      if (child === undefined) return;
      // Like expand all, leave an ignored folder such as `node_modules` to open by hand.
      const opensChild =
        child?.kind === "directory" &&
        (!child.ignored ||
          directoryEntries.some((entry) => entry.ignored && treePath(entry) === path));
      if (!opensChild || remaining === 0) {
        openingPathsRef.current.delete(path);
        return;
      }
      const childItem = model.getItem(treePath(child));
      // The listing reaches the tree after this effect, which notifies again.
      if (!childItem || !("expand" in childItem)) return;
      openingPathsRef.current.delete(path);
      if (childItem.isExpanded()) return;
      openingPathsRef.current.set(treePath(child), remaining - 1);
      childItem.expand();
    };
    // Restoring calls item.expand(), which notifies subscribers synchronously.
    const loadExpanded = coalesceReentrantCalls(() => {
      if (model.isSearchOpen()) return;
      let changed = false;
      for (const path of directoryPaths) {
        const item = model.getItem(path);
        const restored = item?.isDirectory() && pendingExpandedPaths.delete(path);
        if (restored && item && "expand" in item) item.expand();
        if (item?.isDirectory() && "isExpanded" in item && item.isExpanded()) {
          if (!expandedPathsRef.current.has(path)) {
            expandedPathsRef.current.add(path);
            changed = true;
            if (!restored && !openingPathsRef.current.has(path)) {
              openingPathsRef.current.set(path, MAX_FOLDERS_OPENED_WITH_PARENT);
            }
            void load(path.replace(/\/$/, ""));
          }
          openOnlyChild(path);
        } else {
          if (item?.isDirectory() && expandedPathsRef.current.has(path)) setExpandAll(false);
          openingPathsRef.current.delete(path);
          if (expandedPathsRef.current.delete(path)) changed = true;
        }
      }
      if (changed) {
        writeExpandedDirectories(expansionRoot, [
          ...expandedPathsRef.current,
          ...pendingExpandedPaths,
        ]);
      }
    });
    loadExpanded();
    return model.subscribe(loadExpanded);
  }, [directoryEntries, directoryPaths, expansionRoot, load, model, pendingExpandedPaths]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes ignored-file status into the imperative Pierre tree model
  useEffect(() => {
    model.setGitStatus(
      entries
        .filter((entry) => entry.ignored)
        .map((entry) => ({
          path: treePath(entry),
          status: "ignored",
        })),
    );
  }, [entries, model]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the selected file's ancestor directories and aborts on cleanup
  useEffect(() => {
    if (!selectedPath) return;
    const controller = new AbortController();
    void loadFileAncestors(selectedPath, load, { signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [load, selectedPath]);
  const stopFollowingReveal = () => {
    followedRevealRef.current = null;
  };
  const handleSearchValueChange = (value: string) => {
    setQuery(value);
    if (value.trim().length === 0) {
      search.close();
      return;
    }
    search.setValue(value);
  };
  const refreshDirectories = () => {
    refresh();
    // Renders the rows again, so each one on screen revalidates the folders it comes from.
    model.setComposition(model.getComposition());
  };
  const handleCreateNewFile = async () => {
    if (hostFolder || !canWriteFiles || creatingFile) return;
    const validation = validateNewFileRelativePath(newFilePath);
    if (!validation.ok) {
      setNewFileError(
        validation.reason === "empty"
          ? gt`Enter a file path.`
          : validation.reason === "absolute"
            ? gt`Use a path relative to the workspace.`
            : validation.reason === "trailing_slash"
              ? gt`Enter a file name, not a folder path.`
              : gt`Path cannot contain ".", "..", or empty segments.`,
      );
      return;
    }
    if (entryKinds.has(validation.path)) {
      setNewFileError(gt`An entry already exists at "${{ path: validation.path }}".`);
      return;
    }
    setCreatingFile(true);
    setNewFileError(null);
    const result = await runWriteFile({
      environmentId,
      input: { cwd, relativePath: validation.path, contents: "" },
    });
    setCreatingFile(false);
    if (result._tag === "Success") {
      const createdPath = result.value.relativePath;
      setNewFileOpen(false);
      setNewFilePath("");
      refreshDirectories();
      if (query.trim()) pathSearch.refresh();
      void loadFileAncestors(createdPath, load, { signal: new AbortController().signal });
      onOpenFile(panelPath(createdPath));
    } else if (!isAtomCommandInterrupted(result)) {
      const failure = squashAtomCommandFailure(result);
      setNewFileError(thrownErrorMessage(failure, m) ?? gt`Could not create file.`);
    }
  };
  const handleRefresh = () => {
    refreshDirectories();
    if (query.trim()) pathSearch.refresh();
    onRefreshSelectedFile?.();
  };
  useWorkspaceMutationRefresh({
    mutationId: workspaceMutationId,
    refresh: () => {
      refreshDirectories();
      if (query.trim()) pathSearch.refresh();
    },
    resourceKey: `files:${environmentId}:${cwd}`,
  });

  const panelRef = useRef<HTMLDivElement | null>(null);
  const [isFileDragActive, setIsFileDragActive] = useState(false);
  const nativeDragHasFilesRef = useRef(false);

  const isInsidePanel = (x: unknown, y: unknown) => {
    const panel = panelRef.current;
    if (!isPointInsideRect(x, y, panel?.getBoundingClientRect())) {
      return false;
    }
    if (typeof document !== "undefined" && typeof x === "number" && typeof y === "number") {
      const hit = document.elementFromPoint(x, y);
      if (hit !== null && !panel?.contains(hit)) {
        return false;
      }
    }
    return true;
  };

  const resolveUploadContext = () => {
    if (!readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) {
      toastManager.add({
        type: "error",
        title: gt`Could not upload files`,
        description: gt`This connection cannot upload files to the project.`,
      });
      return null;
    }
    const target = resolveUploadTarget({
      environmentId,
      cwd,
      projectId,
      hostFolder,
    });
    if (!target) {
      toastManager.add({
        type: "info",
        title: gt`Open a project directory to upload files`,
        description: gt`Files can only be dropped into a project workspace.`,
      });
      return null;
    }
    const connection = readPreparedConnection(environmentId);
    if (!connection) {
      toastManager.add({
        type: "error",
        title: gt`The environment is not connected`,
        description: gt`Reconnect to the environment and try again.`,
      });
      return null;
    }
    return { target, connection };
  };

  const reportUploadResult = (result: ProjectUploadBatchResult, skippedFoldersCount = 0) => {
    const uploadedCount = result.uploadedNames.length;
    const failedCount = result.failedNames.length;
    if (uploadedCount > 0) {
      handleRefresh();
      const totalCount = uploadedCount + failedCount + skippedFoldersCount;
      if (failedCount === 0 && skippedFoldersCount === 0) {
        toastManager.add({
          type: "success",
          title:
            uploadedCount === 1
              ? gt`Uploaded "${{ name: result.uploadedNames[0]! }}"`
              : gt`${plural(
                  { count: uploadedCount },
                  {
                    one: part`Uploaded ${{ count: uploadedCount }} file`,
                    other: part`Uploaded ${{ count: uploadedCount }} files`,
                  },
                )}`,
        });
      } else {
        toastManager.add({
          type: "warning",
          title: gt`Uploaded ${{ uploadedCount }} of ${{ totalCount }} files`,
          ...(result.firstError ? { description: result.firstError } : {}),
        });
      }
      return;
    }
    if (failedCount > 0) {
      toastManager.add({
        type: "error",
        title: gt`Could not upload files`,
        ...(result.firstError ? { description: result.firstError } : {}),
      });
    } else if (skippedFoldersCount > 0) {
      toastManager.add({
        type: "info",
        title: gt`Only files can be uploaded here`,
        description: gt`Drop individual files to upload them to this project.`,
      });
    }
  };

  const handleNativeDragDrop = useStableCallback((event: Event) => {
    const detail = (event as CustomEvent<NativeDragDropDetail>).detail;
    if (!detail || typeof detail !== "object") return;
    const dropFiles = resolveNativeDropFiles(detail);
    const dropDirectories = resolveNativeDropDirectories(detail);
    switch (detail.kind) {
      case "enter": {
        nativeDragHasFilesRef.current = dropFiles.length > 0;
        setIsFileDragActive(nativeDragHasFilesRef.current && isInsidePanel(detail.x, detail.y));
        break;
      }
      case "over": {
        setIsFileDragActive(nativeDragHasFilesRef.current && isInsidePanel(detail.x, detail.y));
        break;
      }
      case "leave": {
        nativeDragHasFilesRef.current = false;
        setIsFileDragActive(false);
        break;
      }
      case "drop": {
        nativeDragHasFilesRef.current = false;
        setIsFileDragActive(false);
        if (!isInsidePanel(detail.x, detail.y)) break;
        if (dropFiles.length === 0) {
          if (dropDirectories.length > 0) {
            toastManager.add({
              type: "info",
              title: gt`Only files can be uploaded here`,
              description: gt`Drop individual files to upload them to this project.`,
            });
          }
          break;
        }
        const bridge = window.desktopBridge;
        if (!detail.dropId || !bridge) break;
        const context = resolveUploadContext();
        if (!context) break;
        void uploadNativeDropEntriesToProject({
          connection: context.connection,
          projectId: context.target.projectId,
          ...(context.target.relativeDir ? { relativeDir: context.target.relativeDir } : {}),
          dropId: detail.dropId,
          entries: dropFiles,
          bridge,
        }).then((result) => reportUploadResult(result, dropDirectories.length));
        break;
      }
    }
  });

  const hasDesktopBridge = typeof window !== "undefined" && window.desktopBridge !== undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to native Tauri window drag-drop events forwarded by tauriBridge.js
  useEffect(() => {
    if (!hasDesktopBridge) return;
    window.addEventListener("orbis:native-drag-drop", handleNativeDragDrop);
    return () => {
      window.removeEventListener("orbis:native-drag-drop", handleNativeDragDrop);
    };
  }, [hasDesktopBridge, handleNativeDragDrop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears file drop highlight when an HTML5 drag ends outside the panel
  useEffect(() => {
    if (!isFileDragActive) return;
    const clearDrag = () => setIsFileDragActive(false);
    window.addEventListener("dragend", clearDrag);
    return () => window.removeEventListener("dragend", clearDrag);
  }, [isFileDragActive]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies tree path changes to the imperative Pierre tree model as a reset or batch update
  useEffect(() => {
    if (!ready) return;
    if (previousTreePathsRef.current === treePaths) return;
    entryKindsRef.current = entryKinds;
    const previousTreePaths = previousTreePathsRef.current;
    previousTreePathsRef.current = treePaths;
    if (previousTreePaths === null) {
      model.resetPaths(treePaths);
      return;
    }
    const updates = buildFileTreePathUpdates(previousTreePaths, treePaths);
    if (shouldRebuildFileTree(previousTreePaths, treePaths, updates)) {
      // A reset keeps old search matches, so search closes first and recomputes afterwards.
      const activeSearch = model.isSearchOpen() ? model.getSearchValue() : null;
      if (activeSearch !== null) model.closeSearch();
      model.resetPaths(treePaths, { initialExpandedPaths: [...expandedPathsRef.current] });
      if (activeSearch !== null) model.setSearch(activeSearch);
    } else if (updates.length > 0) {
      model.batch(updates);
    } else {
      return;
    }
    if (followedRevealRef.current !== null) {
      model.scrollToPath(followedRevealRef.current, { focus: false, offset: "center" });
    }
  }, [ready, entryKinds, model, treePaths]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands every directory in the Pierre tree model while expand-all is on and no search is active
  useEffect(() => {
    if (expandAll && !query.trim())
      setAllDirectoriesExpanded(model, expandableDirectoryPaths, true);
  }, [expandableDirectoryPaths, expandAll, model, query]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals an externally selected path in the Pierre tree model by expanding, selecting and scrolling
  useEffect(() => {
    if (!selectedPath) {
      handledRevealRef.current = null;
      followedRevealRef.current = null;
      return;
    }
    const selectedKind = entryKinds.get(selectedPath);
    if (selectedKind === undefined) {
      handledRevealRef.current = null;
      return;
    }
    const revealRequest = { path: selectedPath, revealId: selectedPathRevealId };
    const handledReveal = handledRevealRef.current;
    // Refresh rebuilds treePaths; replaying handled reveals would close search and steal focus.
    if (
      handledReveal?.path === revealRequest.path &&
      handledReveal.revealId === revealRequest.revealId
    ) {
      return;
    }
    const selectedTreePath = selectedKind === "directory" ? `${selectedPath}/` : selectedPath;
    const selectedItem = model.getItem(selectedTreePath);
    if (!selectedItem) return;

    // Reveal only external selections; tree selections are visible and re-revealing would close search.
    const selectedInTree = model
      .getSelectedPaths()
      .some((path) => path.replace(/\/$/, "") === selectedPath);
    if (selectedInTree && treeSelectionPathRef.current === selectedPath) {
      treeSelectionPathRef.current = null;
      handledRevealRef.current = revealRequest;
      followedRevealRef.current = null;
      return;
    }
    treeSelectionPathRef.current = null;
    handledRevealRef.current = revealRequest;

    syncingSelectionRef.current = true;
    setQuery("");
    model.closeSearch();
    for (const path of model.getSelectedPaths()) {
      model.getItem(path)?.deselect();
    }

    // Directory paths include trailing slashes; ancestor lookups must match.
    const segments = selectedPath.split("/");
    let ancestorPath = "";
    for (const segment of segments.slice(0, -1)) {
      ancestorPath = ancestorPath ? `${ancestorPath}/${segment}` : segment;
      const item = model.getItem(`${ancestorPath}/`) ?? model.getItem(ancestorPath);
      if (item && "expand" in item) item.expand();
    }

    if ("expand" in selectedItem) selectedItem.expand();
    selectedItem.select();
    model.scrollToPath(selectedTreePath, {
      focus: true,
      offset: "center",
    });
    followedRevealRef.current = selectedTreePath;
    queueMicrotask(() => {
      syncingSelectionRef.current = false;
    });
  }, [entryKinds, model, selectedPath, selectedPathRevealId]);

  return (
    <div
      ref={panelRef}
      className="relative flex min-h-0 flex-1 flex-col bg-background"
      data-file-browser-panel={`${environmentId}:${cwd}`}
      onDragEnter={(event) => {
        if (!isExternalFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        if (
          event.relatedTarget !== null &&
          event.currentTarget.contains(event.relatedTarget as Node)
        )
          return;
        setIsFileDragActive(true);
      }}
      onDragOver={(event) => {
        if (!isExternalFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "copy";
        setIsFileDragActive(true);
      }}
      onDragLeave={(event) => {
        if (!isExternalFileDrag(event)) return;
        event.preventDefault();
        if (
          event.relatedTarget !== null &&
          event.currentTarget.contains(event.relatedTarget as Node)
        )
          return;
        setIsFileDragActive(false);
      }}
      onDrop={(event) => {
        if (!isExternalFileDrag(event)) return;
        event.preventDefault();
        event.stopPropagation();
        setIsFileDragActive(false);
        const { files, folders } = splitTransferredFiles(event.dataTransfer);
        if (files.length === 0) {
          if (folders.length > 0) {
            toastManager.add({
              type: "info",
              title: gt`Only files can be uploaded here`,
              description: gt`Drop individual files to upload them to this project.`,
            });
          }
          return;
        }
        const context = resolveUploadContext();
        if (!context) return;
        void uploadBrowserFilesToProject({
          connection: context.connection,
          projectId: context.target.projectId,
          ...(context.target.relativeDir ? { relativeDir: context.target.relativeDir } : {}),
          files,
        }).then((result) => reportUploadResult(result, folders.length));
      }}
      // Capture runs before the tree's shadow-internal row handler opens the menu.
      onContextMenuCapture={(event) => {
        contextMenuPointerRef.current = {
          x: event.clientX,
          y: event.clientY,
          at: event.timeStamp,
          source: contextMenuSourceOf(event),
        };
      }}
      // Capture dragstart before the tree selects the row so selection sees the drag flag.
      onDragStartCapture={(event) => dragMention.handleDragStart(event.nativeEvent)}
      onDragEnd={() => dragMention.handleDragEnd((path) => model.getItem(path)?.deselect())}
      onWheel={stopFollowingReveal}
      onPointerDown={stopFollowingReveal}
      onTouchStart={stopFollowingReveal}
      onKeyDown={(event) => {
        stopFollowingReveal();
        const isModPressed = isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey;
        if (!isModPressed || event.altKey || event.shiftKey || event.key.toLowerCase() !== "f")
          return;
        event.preventDefault();
        focusSearch();
      }}
    >
      <div
        className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 in-data-[preview-panel-mode=inline]:mb-1 in-data-[preview-panel-mode=inline]:h-9 in-data-[preview-panel-mode=inline]:min-h-9 in-data-[preview-panel-mode=inline]:border-b-transparent"
        data-surface-subheader
      >
        <RefreshFilesButton isPending={isPending} onRefresh={handleRefresh} />
        <FileSearchField
          ref={searchInputRef}
          name="project-files-search"
          ariaLabel={gt`Search ${{ projectName }} files`}
          value={search.value}
          onValueChange={handleSearchValueChange}
          onClose={closeSearch}
        />
        {!hostFolder && canWriteFiles ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`New file`}
                onClick={() =>
                  openNewFileDialog(
                    parentRelativeDirOf(
                      selectedPath,
                      selectedPath ? entryKinds.get(selectedPath) : undefined,
                    ),
                  )
                }
              />
            }
            label={gt`New file`}
          >
            <FilePlusIcon className="size-3.5" />
          </SharedTooltipTrigger>
        ) : null}
        {directoryPaths.length > 0 && !hostFolder ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={
                  expandAll || allDirectoriesExpanded
                    ? gt`Collapse all folders`
                    : gt`Expand all folders`
                }
                onClick={toggleAllDirectories}
              />
            }
            label={
              expandAll || allDirectoriesExpanded
                ? gt`Collapse all folders`
                : gt`Expand all folders`
            }
          >
            {allDirectoriesExpanded ? (
              <ChevronsDownUpIcon className="size-3.5" />
            ) : (
              <ChevronsUpDownIcon className="size-3.5" />
            )}
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {error || pathSearch.error ? (
        <button
          type="button"
          onClick={handleRefresh}
          className="p-4 text-left text-xs leading-relaxed text-destructive"
        >
          {gt`${{ error: error ?? pathSearch.error }} Click to retry.`}
        </button>
      ) : null}
      {query.trim() && pathSearch.truncated && !pathSearch.isPending ? (
        <div className="px-3 py-1 text-xs text-muted-foreground">
          <T>More matches available. Refine your search.</T>
        </div>
      ) : null}
      {(!ready || pathSearch.isPending) && (
        <div
          role="status"
          className={
            entries.length > 0 && !hasNoSearchMatches
              ? "sr-only"
              : "px-3 py-1 text-xs text-muted-foreground"
          }
        >
          <T>Loading files…</T>
        </div>
      )}
      {hasNoSearchMatches ? (
        ready && !isPending && !pathSearch.isPending && !error && !pathSearch.error ? (
          <div role="status" className="px-3 py-4 text-xs text-muted-foreground">
            <T>No matching files.</T>
          </div>
        ) : null
      ) : (
        <FileTree
          model={model}
          aria-label={gt`${{ projectName }} files`}
          className="min-h-0 flex-1 overflow-hidden"
          onClickCapture={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              event.altKey ||
              dragMention.isDragInProgress()
            ) {
              return;
            }
            // Pierre emits no change for its sole selected row; read before the click to avoid double opens.
            const selected = model.getSelectedPaths();
            const path = selected.length === 1 ? selected[0] : undefined;
            if (!path || entryKindsRef.current.get(path) !== "file") return;
            const clickedSelectedRow = event.nativeEvent
              .composedPath()
              .some(
                (node) =>
                  node instanceof HTMLElement && node.getAttribute("data-item-path") === path,
              );
            if (!clickedSelectedRow) return;
            treeSelectionPathRef.current = path;
            onOpenFile(panelPath(path));
          }}
          style={pierreTreeStyle(resolvedTheme)}
          onPointerOver={titleClippedPierreTreeRow}
        />
      )}
      {isFileDragActive ? (
        <div
          aria-hidden="true"
          data-file-browser-drop-overlay="true"
          className="pointer-events-none absolute inset-1.5 z-30 flex flex-col items-center justify-center gap-1.5 rounded-lg border-2 border-dashed border-primary/60 bg-background/90 px-4 text-center"
        >
          <UploadIcon className="size-5 text-primary" />
          <span className="text-xs font-medium text-foreground">
            <T>Drop files to upload</T>
          </span>
        </div>
      ) : null}
      <Dialog
        open={newFileOpen}
        onOpenChange={(open) => {
          if (!creatingFile) {
            setNewFileOpen(open);
            if (!open) setNewFileError(null);
          }
        }}
      >
        <DialogPopup className="max-w-md">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void handleCreateNewFile();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                <T>New file</T>
              </DialogTitle>
              <DialogDescription>
                <T>Create a workspace file. Missing parent folders are created automatically.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <Input
                autoFocus
                size="sm"
                font="mono"
                value={newFilePath}
                aria-label={gt`New file path`}
                placeholder={gt`src/example.ts`}
                disabled={creatingFile}
                onChange={(event) => {
                  setNewFilePath(event.target.value);
                  if (newFileError !== null) setNewFileError(null);
                }}
              />
              {newFileError !== null ? (
                <p role="alert" className="text-xs text-destructive">
                  {newFileError}
                </p>
              ) : null}
            </DialogPanel>
            <DialogFooter>
              <DialogClose
                render={<Button type="button" variant="outline" disabled={creatingFile} />}
              >
                <T>Cancel</T>
              </DialogClose>
              <DialogAction
                type="submit"
                disabled={creatingFile || newFilePath.trim().length === 0}
              >
                {creatingFile ? <T>Creating…</T> : <T>Create file</T>}
              </DialogAction>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
