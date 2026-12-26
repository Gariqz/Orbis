import type { GitStatusEntry } from "@pierre/trees";
import { FileTree, useFileTree } from "@pierre/trees/react";
import {
  countViewedFiles,
  type DiffFileIntent,
  type DiffFileRisk,
} from "@t3tools/shared/diffReviewTriage";
import { T, Var, useGT } from "gt-react";
import { ChevronsDownUpIcon, ChevronsUpDownIcon, FolderTreeIcon, LayersIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { cn } from "~/lib/utils";
import {
  PIERRE_TREE_UNSAFE_CSS,
  pierreTreeStyle,
  titleClippedPierreTreeRow,
} from "~/pierre-tree-theme";

import {
  areAllDirectoriesExpanded,
  setAllDirectoriesExpanded,
  subscribeOncePerTask,
} from "../files/fileTreeExpansion";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Toggle } from "../ui/toggle";
import {
  buildDiffFileTreeUpdates,
  compareDiffFileTreeEntries,
  collectDirectoryPaths,
  diffFileTreeModel,
  groupDiffFilesByIntent,
  type DiffFileTreeEntry,
  type DiffFileTriageEntry,
} from "./diffFileTree.logic";
import { diffFileTreePositions } from "@t3tools/client-runtime/diff-file-order";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export type { DiffFileTreeEntry } from "./diffFileTree.logic";

interface DiffFileTreeProps {
  readonly entries: ReadonlyArray<DiffFileTreeEntry>;
  readonly onSelectFile: (path: string) => void;
  readonly selectedPath?: string | null;
  readonly revealRequestId?: number;
  readonly ariaLabel: string;
  readonly headerAccessory?: ReactNode;
  readonly footer?: ReactNode;
  readonly className?: string;
  readonly triageEntries?: ReadonlyArray<DiffFileTriageEntry>;
  readonly viewedPaths?: ReadonlySet<string>;
  readonly onToggleViewed?: (path: string) => void;
}

function intentLabel(intent: DiffFileIntent, gt: ReturnType<typeof useGT>): string {
  switch (intent) {
    case "security_and_data":
      return gt`Security & data`;
    case "core_logic":
      return gt`Core logic`;
    case "ui_and_copy":
      return gt`UI & copy`;
    case "config_and_ci":
      return gt`Config & CI`;
    case "tests_and_docs":
      return gt`Tests & docs`;
  }
}

function riskLabel(risk: DiffFileRisk, gt: ReturnType<typeof useGT>): string {
  switch (risk) {
    case "high":
      return gt({ context: "diff risk level" })`High`;
    case "medium":
      return gt({ context: "diff risk level" })`Med`;
    case "low":
      return gt({ context: "diff risk level" })`Low`;
  }
}

function riskDotClass(risk: DiffFileRisk): string {
  switch (risk) {
    case "high":
      return "bg-destructive";
    case "medium":
      return "bg-warning";
    case "low":
      return "bg-muted-foreground/50";
  }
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

export function DiffFileTree({
  entries,
  onSelectFile,
  selectedPath = null,
  revealRequestId = 0,
  ariaLabel,
  headerAccessory,
  footer,
  className,
  triageEntries,
  viewedPaths,
  onToggleViewed,
}: DiffFileTreeProps) {
  const gt = useGT();
  const { resolvedTheme } = useTheme();
  const [viewMode, setViewMode] = useState<"tree" | "triage">("tree");
  const paths = entries.map((entry) => entry.path);
  const triageEnabled = triageEntries !== undefined && triageEntries.length > 0;
  const activeViewMode = triageEnabled ? viewMode : "tree";
  const viewedProgress = viewedPaths !== undefined ? countViewedFiles(paths, viewedPaths) : null;
  const triageGroups =
    activeViewMode === "triage" && triageEntries ? groupDiffFilesByIntent(triageEntries) : [];
  const presented = diffFileTreeModel(paths);
  const modelPaths = presented.paths;
  const icons = presented.icons;
  const directoryPaths = collectDirectoryPaths(modelPaths);
  const positions = diffFileTreePositions(modelPaths);
  const [ordering] = useState(() => {
    let currentPositions: ReadonlyMap<string, number> = new Map();
    return {
      sort: compareDiffFileTreeEntries(() => currentPositions),
      update: (nextPositions: ReadonlyMap<string, number>) => {
        currentPositions = nextPositions;
      },
    };
  });
  const gitStatus: ReadonlyArray<GitStatusEntry> = entries.map((entry) => ({
    path: presented.modelPath(entry.path),
    status: entry.status,
  }));
  const syncingSelectionRef = useRef(false);
  const handledRevealRef = useRef<{
    path: string;
    revealRequestId: number;
  } | null>(null);
  const mountedPresentationRef = useRef<ReturnType<typeof diffFileTreeModel> | null>(null);

  // The tree model keeps the first selection handler it was given.
  const handleSelectionChange = useStableCallback((selectedPaths: ReadonlyArray<string>) => {
    if (syncingSelectionRef.current) return;
    const modelPath = selectedPaths.at(-1);
    if (modelPath && modelPaths.includes(modelPath)) {
      onSelectFile(presented.selectionPath(modelPath));
    }
  });

  const { model } = useFileTree({
    density: "compact",
    flattenEmptyDirectories: true,
    initialExpansion: "open",
    icons,
    onSelectionChange: handleSelectionChange,
    paths: [],
    search: false,
    sort: ordering.sort,
    unsafeCSS: PIERRE_TREE_UNSAFE_CSS,
  });
  const allDirectoriesExpanded = useSyncExternalStore(
    (listener) => subscribeOncePerTask(model, listener),
    () => areAllDirectoriesExpanded(model, directoryPaths),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes the icon set into the imperative Pierre file tree model
  useEffect(() => {
    model.setIcons(icons);
  }, [icons, model]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies path updates, ordering and git status to the imperative Pierre file tree model
  useEffect(() => {
    ordering.update(positions);
    const mounted = mountedPresentationRef.current;
    if (mounted?.paths === modelPaths) return;
    mountedPresentationRef.current = presented;
    if (mounted === null) {
      model.resetPaths(modelPaths);
    } else if (mounted.paths.every((path, index) => modelPaths[index] === path)) {
      const updates = buildDiffFileTreeUpdates(mounted.paths, modelPaths);
      if (updates.length > 0) model.batch(updates);
    } else {
      // A reset can turn a file path into a directory. Carry selection and focus
      // through real paths so paging keeps the same file without revealing it again.
      const focusedPath = model.getFocusedPath();
      const nextFocusedPath =
        focusedPath === null ? null : presented.modelPath(mounted.selectionPath(focusedPath));
      const selectedPaths = model
        .getSelectedPaths()
        .map((path) => presented.modelPath(mounted.selectionPath(path)))
        .filter((path) => path.endsWith("/") || modelPaths.includes(path));
      const collapsedDirectories = directoryPaths.filter((path) => {
        const directory = model.getItem(path);
        return directory !== null && "isExpanded" in directory && !directory.isExpanded();
      });
      syncingSelectionRef.current = true;
      model.resetPaths(modelPaths);
      for (const path of model.getSelectedPaths()) model.getItem(path)?.deselect();
      for (const path of selectedPaths) model.getItem(path)?.select();
      queueMicrotask(() => {
        syncingSelectionRef.current = false;
      });
      for (const path of collapsedDirectories) {
        const directory = model.getItem(path);
        if (directory !== null && "collapse" in directory) directory.collapse();
      }
      if (
        nextFocusedPath !== null &&
        (modelPaths.includes(nextFocusedPath) || directoryPaths.includes(nextFocusedPath))
      ) {
        model.focusPath(nextFocusedPath);
      }
    }
    model.setGitStatus(gitStatus);
  }, [directoryPaths, gitStatus, model, modelPaths, ordering, positions, presented]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands ancestors, selects and scrolls to the requested file in the Pierre tree model
  useEffect(() => {
    if (selectedPath === null) {
      handledRevealRef.current = null;
      return;
    }
    const modelPath = presented.modelPath(selectedPath);
    const item = model.getItem(modelPath);
    if (item === null || item.isDirectory()) {
      handledRevealRef.current = null;
      return;
    }
    const handled = handledRevealRef.current;
    if (handled?.path === selectedPath && handled.revealRequestId === revealRequestId) {
      return;
    }
    handledRevealRef.current = { path: selectedPath, revealRequestId };
    syncingSelectionRef.current = true;
    for (const path of model.getSelectedPaths()) {
      if (path !== modelPath) model.getItem(path)?.deselect();
    }
    let ancestor = "";
    for (const segment of modelPath.split("/").slice(0, -1)) {
      ancestor += `${segment}/`;
      const directory = model.getItem(ancestor);
      if (directory !== null && "expand" in directory) directory.expand();
    }
    item.select();
    model.scrollToPath(modelPath, { offset: "nearest" });
    queueMicrotask(() => {
      syncingSelectionRef.current = false;
    });
  }, [model, presented, revealRequestId, selectedPath]);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col bg-background", className)}>
      <div
        className="flex h-10 min-h-10 shrink-0 items-center gap-1 border-b border-border/60 bg-background px-2 text-xs text-muted-foreground in-data-[preview-panel-mode=inline]:mb-3 in-data-[preview-panel-mode=inline]:h-7 in-data-[preview-panel-mode=inline]:min-h-7 in-data-[preview-panel-mode=inline]:border-b-transparent"
        data-surface-subheader
      >
        <span className="px-1 font-medium text-foreground">
          <T>Files</T>
        </span>
        {viewedProgress !== null ? (
          <span className="ml-auto text-2xs tabular-nums text-muted-foreground">
            <T>
              <Var>{viewedProgress.viewed}</Var> / <Var>{viewedProgress.total}</Var> viewed
            </T>
          </span>
        ) : (
          <span className="ml-auto tabular-nums">{entries.length}</span>
        )}
        {headerAccessory}
        {triageEnabled ? (
          <SharedTooltipTrigger
            render={
              <Toggle
                size="xs"
                variant="ghost"
                pressed={activeViewMode === "triage"}
                aria-label={
                  activeViewMode === "triage"
                    ? gt`Switch to folder tree view`
                    : gt`Group by risk and intent`
                }
                onPressedChange={(pressed) => setViewMode(pressed ? "triage" : "tree")}
              />
            }
            label={
              activeViewMode === "triage"
                ? gt`Switch to folder tree view`
                : gt`Group by risk and intent`
            }
          >
            {activeViewMode === "triage" ? (
              <FolderTreeIcon className="size-3.5" />
            ) : (
              <LayersIcon className="size-3.5" />
            )}
          </SharedTooltipTrigger>
        ) : null}
        {activeViewMode === "tree" && directoryPaths.length > 0 ? (
          <SharedTooltipTrigger
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={
                  allDirectoriesExpanded ? gt`Collapse all folders` : gt`Expand all folders`
                }
                onClick={() =>
                  setAllDirectoriesExpanded(model, directoryPaths, !allDirectoriesExpanded)
                }
              />
            }
            label={allDirectoriesExpanded ? gt`Collapse all folders` : gt`Expand all folders`}
          >
            {allDirectoriesExpanded ? (
              <ChevronsDownUpIcon className="size-3.5" />
            ) : (
              <ChevronsUpDownIcon className="size-3.5" />
            )}
          </SharedTooltipTrigger>
        ) : null}
      </div>
      {activeViewMode === "triage" ? (
        <div
          aria-label={ariaLabel}
          className="min-h-0 flex-1 space-y-2.5 overflow-y-auto px-1.5 py-2"
        >
          {triageGroups.map((group) => (
            <section key={group.intent} className="space-y-1">
              <div className="flex items-center justify-between px-1.5 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
                <span>{intentLabel(group.intent, gt)}</span>
                <span className="tabular-nums">{group.entries.length}</span>
              </div>
              <div className="space-y-0.5">
                {group.entries.map((entry) => {
                  const slashIndex = entry.path.lastIndexOf("/");
                  const fileName = slashIndex >= 0 ? entry.path.slice(slashIndex + 1) : entry.path;
                  const dirPath = slashIndex >= 0 ? entry.path.slice(0, slashIndex) : "";
                  const isSelected = selectedPath === entry.path;
                  const isViewed = viewedPaths?.has(entry.path) ?? false;
                  return (
                    <div
                      key={entry.path}
                      className={cn(
                        "flex items-center gap-1.5 rounded-sm px-1.5 py-1 text-xs transition-colors hover:bg-accent/60",
                        isSelected && "bg-accent text-accent-foreground",
                        isViewed && "opacity-65",
                      )}
                    >
                      {onToggleViewed ? (
                        <Checkbox
                          checked={isViewed}
                          aria-label={gt`Mark ${{ path: entry.path }} as viewed`}
                          onCheckedChange={() => onToggleViewed(entry.path)}
                        />
                      ) : null}
                      <span
                        aria-hidden="true"
                        className={cn("size-1.5 shrink-0 rounded-full", riskDotClass(entry.risk))}
                      />
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 flex-col text-left outline-none"
                        onClick={() => onSelectFile(entry.path)}
                      >
                        <span className="truncate font-medium text-foreground">{fileName}</span>
                        {dirPath ? (
                          <span className="truncate text-3xs text-muted-foreground">{dirPath}</span>
                        ) : null}
                      </button>
                      <Badge size="sm" variant={riskBadgeVariant(entry.risk)}>
                        {riskLabel(entry.risk, gt)}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      ) : (
        <FileTree
          model={model}
          aria-label={ariaLabel}
          onClickCapture={(event) => {
            if (
              event.defaultPrevented ||
              event.button !== 0 ||
              event.ctrlKey ||
              event.metaKey ||
              event.shiftKey ||
              event.altKey
            ) {
              return;
            }
            // Pierre emits no change for its sole selected row; read before the click to avoid double reveals.
            const selected = model.getSelectedPaths();
            const path = selected.length === 1 ? selected[0] : undefined;
            if (!path || !modelPaths.includes(path)) return;
            const clickedSelectedRow = event.nativeEvent
              .composedPath()
              .some(
                (node) =>
                  node instanceof HTMLElement && node.getAttribute("data-item-path") === path,
              );
            if (clickedSelectedRow) onSelectFile(presented.selectionPath(path));
          }}
          className="min-h-0 flex-1 overflow-hidden"
          style={pierreTreeStyle(resolvedTheme)}
          onPointerOver={titleClippedPierreTreeRow}
        />
      )}
      {footer}
    </div>
  );
}
