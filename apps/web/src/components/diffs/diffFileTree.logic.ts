import type { FileDiffMetadata } from "@pierre/diffs";
import type {
  FileTreeBatchOperation,
  FileTreeIconConfig,
  FileTreeSortComparator,
  GitStatus,
} from "@pierre/trees";

import {
  classifyDiffFileIntent,
  classifyDiffFileRisk,
  DIFF_FILE_INTENT_ORDER,
  DIFF_FILE_RISK_ORDER,
  type DiffFileIntent,
  type DiffFileRisk,
} from "@t3tools/shared/diffReviewTriage";

import { resolveFileDiffPath } from "~/lib/diffRendering";
import { basenameOfPath, resolvePierreIconForEntry, T3_PIERRE_ICONS } from "~/pierre-icons";

export interface DiffFileTreeEntry {
  readonly path: string;
  readonly status: GitStatus;
}

export interface DiffFileTriageEntry {
  readonly path: string;
  readonly status: GitStatus;
  readonly additions: number;
  readonly deletions: number;
  readonly risk: DiffFileRisk;
  readonly intent: DiffFileIntent;
}

export interface DiffFileIntentGroup {
  readonly intent: DiffFileIntent;
  readonly entries: ReadonlyArray<DiffFileTriageEntry>;
}

function toGitStatus(file: FileDiffMetadata): GitStatus {
  switch (file.type) {
    case "new":
      return "added";
    case "deleted":
      return "deleted";
    case "rename-pure":
    case "rename-changed":
      return "renamed";
    case "change":
      return "modified";
  }
}

export function diffFileTreeEntries(
  files: ReadonlyArray<FileDiffMetadata>,
): ReadonlyArray<DiffFileTreeEntry> {
  const statusByPath = new Map<string, GitStatus>();
  for (const file of files) {
    const path = resolveFileDiffPath(file);
    const status = toGitStatus(file);
    const previous = statusByPath.get(path);
    statusByPath.set(path, previous === undefined || previous === status ? status : "modified");
  }
  return [...statusByPath].map(([path, status]) => ({ path, status }));
}

export function diffFileTriageEntries(
  files: ReadonlyArray<FileDiffMetadata>,
  statsByPath?: ReadonlyMap<string, { readonly additions: number; readonly deletions: number }>,
): ReadonlyArray<DiffFileTriageEntry> {
  const byPath = new Map<string, { status: GitStatus; additions: number; deletions: number }>();
  for (const file of files) {
    const path = resolveFileDiffPath(file);
    const status = toGitStatus(file);
    let additions = 0;
    let deletions = 0;
    if (file.hunks.length > 0) {
      for (const hunk of file.hunks) {
        additions += hunk.additionLines;
        deletions += hunk.deletionLines;
      }
    } else {
      const stat = statsByPath?.get(path);
      if (stat) {
        additions = stat.additions;
        deletions = stat.deletions;
      }
    }
    const previous = byPath.get(path);
    if (previous === undefined) {
      byPath.set(path, { status, additions, deletions });
    } else {
      byPath.set(path, {
        status: previous.status === status ? status : "modified",
        additions: previous.additions + additions,
        deletions: previous.deletions + deletions,
      });
    }
  }
  return [...byPath].map(([path, info]) => ({
    path,
    status: info.status,
    additions: info.additions,
    deletions: info.deletions,
    risk: classifyDiffFileRisk({
      path,
      status: info.status,
      additions: info.additions,
      deletions: info.deletions,
    }),
    intent: classifyDiffFileIntent(path),
  }));
}

const RISK_PRIORITY = new Map<DiffFileRisk, number>(
  DIFF_FILE_RISK_ORDER.map((risk, index) => [risk, index]),
);

export function groupDiffFilesByIntent(
  entries: ReadonlyArray<DiffFileTriageEntry>,
): ReadonlyArray<DiffFileIntentGroup> {
  const grouped = new Map<DiffFileIntent, DiffFileTriageEntry[]>();
  for (const entry of entries) {
    const list = grouped.get(entry.intent);
    if (list) {
      list.push(entry);
    } else {
      grouped.set(entry.intent, [entry]);
    }
  }

  const groups: DiffFileIntentGroup[] = [];
  for (const intent of DIFF_FILE_INTENT_ORDER) {
    const list = grouped.get(intent);
    if (!list || list.length === 0) continue;
    const sorted = list.toSorted((left, right) => {
      const riskDiff = (RISK_PRIORITY.get(left.risk) ?? 99) - (RISK_PRIORITY.get(right.risk) ?? 99);
      return riskDiff !== 0 ? riskDiff : left.path.localeCompare(right.path);
    });
    groups.push({ intent, entries: sorted });
  }
  return groups;
}

export function flattenTriageOrderPaths(
  entries: ReadonlyArray<DiffFileTriageEntry>,
): ReadonlyArray<string> {
  return groupDiffFilesByIntent(entries).flatMap((group) =>
    group.entries.map((entry) => entry.path),
  );
}

const VIEWED_FILES_STORAGE_PREFIX = "t3code.diffViewedFiles:";

export function readViewedDiffFiles(threadKey: string | null): ReadonlySet<string> {
  if (!threadKey || typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(`${VIEWED_FILES_STORAGE_PREFIX}${threadKey}`);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

export function writeViewedDiffFiles(
  threadKey: string | null,
  viewedPaths: ReadonlySet<string>,
): void {
  if (!threadKey || typeof window === "undefined") return;
  try {
    const key = `${VIEWED_FILES_STORAGE_PREFIX}${threadKey}`;
    if (viewedPaths.size === 0) {
      window.localStorage.removeItem(key);
    } else {
      window.localStorage.setItem(key, JSON.stringify([...viewedPaths]));
    }
  } catch {
    // Ignore storage quota or private-mode access errors.
  }
}

// Pierre cannot store a file and a directory at the same path. Give only those
// files an invisible suffix, keeping real paths at the diff/viewer boundary.
export function diffFileTreeModel(paths: ReadonlyArray<string>) {
  const directories = new Set(collectDirectoryPaths(paths));
  // Icon overrides match basenames case-insensitively, so aliases must also avoid
  // real names in other directories, including names that already contain the suffix.
  const occupiedNames = new Set(paths.flatMap((path) => path.toLowerCase().split("/")));
  const selectionByModelPath = new Map<string, string>();
  const modelBySelectionPath = new Map<string, string>();
  const byFileName: FileTreeIconConfig["byFileName"] = { ...T3_PIERRE_ICONS.byFileName };
  const modelPaths = paths.map((path) => {
    if (!directories.has(`${path}/`)) return path;
    let modelPath = path;
    do {
      modelPath += "\u200b";
    } while (occupiedNames.has(basenameOfPath(modelPath).toLowerCase()));
    occupiedNames.add(basenameOfPath(modelPath).toLowerCase());
    selectionByModelPath.set(modelPath, path);
    modelBySelectionPath.set(path, modelPath);
    const icon = resolvePierreIconForEntry(path, "file");
    if (icon !== null) byFileName[basenameOfPath(modelPath)] = icon;
    return modelPath;
  });
  return {
    paths: modelBySelectionPath.size === 0 ? paths : modelPaths,
    selectionPath: (modelPath: string) => selectionByModelPath.get(modelPath) ?? modelPath,
    modelPath: (path: string) => modelBySelectionPath.get(path) ?? path,
    icons: modelBySelectionPath.size === 0 ? T3_PIERRE_ICONS : { ...T3_PIERRE_ICONS, byFileName },
  };
}

export function collectDirectoryPaths(paths: ReadonlyArray<string>): ReadonlyArray<string> {
  const directories = new Set<string>();
  for (const path of paths) {
    const segments = path.split("/");
    let directory = "";
    for (const segment of segments.slice(0, -1)) {
      directory += `${segment}/`;
      directories.add(directory);
    }
  }
  return [...directories];
}

export function compareDiffFileTreeEntries(
  getPositions: () => ReadonlyMap<string, number>,
): FileTreeSortComparator {
  return (left, right) => {
    const positions = getPositions();
    return (
      (positions.get(left.path) ?? Number.MAX_SAFE_INTEGER) -
        (positions.get(right.path) ?? Number.MAX_SAFE_INTEGER) ||
      left.depth - right.depth ||
      left.path.localeCompare(right.path)
    );
  };
}

function pathDepth(path: string): number {
  return path.split("/").filter(Boolean).length;
}

export function buildDiffFileTreeUpdates(
  previousPaths: ReadonlyArray<string>,
  nextPaths: ReadonlyArray<string>,
): FileTreeBatchOperation[] {
  const previousDirectories = new Set(collectDirectoryPaths(previousPaths));
  const nextDirectories = new Set(collectDirectoryPaths(nextPaths));
  const previous = new Set(previousPaths);
  const next = new Set(nextPaths);
  const updates: FileTreeBatchOperation[] = [];

  for (const path of previousPaths) {
    if (!next.has(path)) updates.push({ type: "remove", path });
  }
  const removedDirectories = [...previousDirectories]
    .filter((directory) => !nextDirectories.has(directory))
    .toSorted((left, right) => pathDepth(right) - pathDepth(left));
  for (const directory of removedDirectories) {
    updates.push({ type: "remove", path: directory, recursive: true });
  }

  const addedDirectories = [...nextDirectories]
    .filter((directory) => !previousDirectories.has(directory))
    .toSorted((left, right) => pathDepth(left) - pathDepth(right));
  for (const directory of addedDirectories) updates.push({ type: "add", path: directory });
  for (const path of nextPaths) {
    if (!previous.has(path)) updates.push({ type: "add", path });
  }

  return updates;
}
