import { useAtomValue } from "@effect/atom-react";
import type {
  AnnotationSide,
  CodeViewDiffItem,
  CodeViewItem,
  DiffLineAnnotation,
  FileDiffMetadata,
  Hunk,
  SelectedLineRange,
} from "@pierre/diffs";
import type { CodeViewHandle, CodeViewProps } from "@pierre/diffs/react";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { buildSingleHunkPatch } from "@t3tools/shared/diffReviewTriage";
import { T, useGT } from "gt-react";
import { CheckIcon, ShieldAlertIcon, Undo2Icon } from "lucide-react";
import { useState, type ReactNode, type Ref } from "react";

import { type DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { connectionAtomRuntime } from "~/connection/runtime";
import { fnv1a32, resolveFileDiffPath, resolveFileDiffPreviousPath } from "~/lib/diffRendering";
import {
  buildDiffReviewComment,
  formatReviewCommentFence,
  restoreDiffReviewCommentRange,
  type ReviewCommentContext,
} from "~/reviewCommentContext";
import { useAtomCommand } from "~/state/use-atom-command";

import { nextFileCommentId } from "../files/fileCommentAnnotations";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { AiDiffAuditFinding, AiDiffAuditSeverity } from "./aiDiffAudit.logic";
import { DiffCommentAnnotation } from "./DiffCommentAnnotation";
import { StyledDiffCodeView, type StyledDiffCodeViewOptions } from "./StyledDiffCodeView";

const applyGitHunkCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:git:apply-hunk",
  tag: WS_METHODS.gitApplyHunk,
});

interface DiffCommentAnnotationEntry {
  id: string;
  kind: "draft" | "comment";
  range: SelectedLineRange;
  rangeLabel: string;
  text: string;
  diffExcerpt?: string;
  fenceLanguage?: string;
}

interface HunkActionAnnotation {
  readonly id: string;
  readonly patch: string;
  readonly rangeLabel: string;
}

interface DiffCommentAnnotationGroup {
  entries: DiffCommentAnnotationEntry[];
  imagePath?: string;
  hunkAction?: HunkActionAnnotation;
  auditFindings?: ReadonlyArray<AiDiffAuditFinding>;
}

type DiffCommentLineAnnotation = DiffLineAnnotation<DiffCommentAnnotationGroup>;
export type AnnotatableCodeViewHandle = CodeViewHandle<DiffCommentAnnotationGroup, undefined>;
const EMPTY_REVIEW_COMMENTS: ReadonlyArray<ReviewCommentContext> = [];
const NO_NEWLINE_MARKER = "\\ No newline at end of file";

function stripTrailingNewline(value: string): string {
  return value.endsWith("\n") ? value.slice(0, -1) : value;
}

function extractSingleHunkPatch(fileDiff: FileDiffMetadata, hunk: Hunk): string | null {
  const lines: string[] = [];
  const lastContentIndex = hunk.hunkContent.length - 1;
  for (let contentIndex = 0; contentIndex < hunk.hunkContent.length; contentIndex += 1) {
    const segment = hunk.hunkContent[contentIndex]!;
    const isLastSegment = contentIndex === lastContentIndex;
    if (segment.type === "context") {
      for (let offset = 0; offset < segment.lines; offset += 1) {
        const line =
          fileDiff.additionLines[segment.additionLineIndex + offset] ??
          fileDiff.deletionLines[segment.deletionLineIndex + offset] ??
          "";
        lines.push(` ${stripTrailingNewline(line)}`);
      }
      if (isLastSegment && (hunk.noEOFCRAdditions || hunk.noEOFCRDeletions)) {
        lines.push(NO_NEWLINE_MARKER);
      }
      continue;
    }

    for (let offset = 0; offset < segment.deletions; offset += 1) {
      const line = fileDiff.deletionLines[segment.deletionLineIndex + offset] ?? "";
      lines.push(`-${stripTrailingNewline(line)}`);
    }
    if (isLastSegment && hunk.noEOFCRDeletions) {
      lines.push(NO_NEWLINE_MARKER);
    }
    for (let offset = 0; offset < segment.additions; offset += 1) {
      const line = fileDiff.additionLines[segment.additionLineIndex + offset] ?? "";
      lines.push(`+${stripTrailingNewline(line)}`);
    }
    if (isLastSegment && hunk.noEOFCRAdditions) {
      lines.push(NO_NEWLINE_MARKER);
    }
  }

  try {
    return buildSingleHunkPatch(
      {
        oldPath: resolveFileDiffPreviousPath(fileDiff),
        newPath: resolveFileDiffPath(fileDiff),
        changeType: fileDiff.type,
        mode: fileDiff.mode,
        prevMode: fileDiff.prevMode,
      },
      {
        deletionStart: hunk.deletionStart,
        deletionCount: hunk.deletionCount,
        additionStart: hunk.additionStart,
        additionCount: hunk.additionCount,
        hunkContext: hunk.hunkContext,
        lines,
      },
    );
  } catch {
    return null;
  }
}

function formatSteerPrompt(
  filePath: string,
  rangeLabel: string,
  commentText: string,
  diffExcerpt: string,
  fenceLanguage: string,
): string {
  const header = `Review comment on \`${filePath}\` (${rangeLabel}):`;
  const trimmedDiff = diffExcerpt.trim();
  if (trimmedDiff.length === 0) {
    return `${header}\n${commentText}`;
  }
  return `${header}\n${commentText}\n\n${formatReviewCommentFence(fenceLanguage, trimmedDiff)}`;
}

function isAuditLineInFileDiff(fileDiff: FileDiffMetadata, line: number): boolean {
  if (fileDiff.hunks.length === 0 || line < 1) return false;
  if (!fileDiff.isPartial) {
    return line <= fileDiff.additionLines.length;
  }
  return fileDiff.hunks.some(
    (hunk) =>
      line >= hunk.additionStart && line < hunk.additionStart + Math.max(1, hunk.additionCount),
  );
}

function auditSeverityVariant(
  severity: AiDiffAuditSeverity,
): "error" | "warning" | "info" | "secondary" {
  switch (severity) {
    case "critical":
    case "high":
      return "error";
    case "medium":
      return "warning";
    case "low":
      return "info";
    case "info":
      return "secondary";
  }
}

function auditSeverityLabel(severity: AiDiffAuditSeverity, gt: ReturnType<typeof useGT>): string {
  switch (severity) {
    case "critical":
      return gt({ context: "AI audit severity" })`Critical`;
    case "high":
      return gt({ context: "AI audit severity" })`High`;
    case "medium":
      return gt({ context: "AI audit severity" })`Medium`;
    case "low":
      return gt({ context: "AI audit severity" })`Low`;
    case "info":
      return gt({ context: "AI audit severity" })`Info`;
  }
}

function annotationSide(range: SelectedLineRange): AnnotationSide {
  return (range.endSide ?? range.side) === "deletions" ? "deletions" : "additions";
}

function upsertAnnotationAt(
  annotations: ReadonlyArray<DiffCommentLineAnnotation>,
  side: AnnotationSide,
  lineNumber: number,
  update: (existing: DiffCommentAnnotationGroup) => DiffCommentAnnotationGroup,
): DiffCommentLineAnnotation[] {
  const index = annotations.findIndex(
    (annotation) => annotation.side === side && annotation.lineNumber === lineNumber,
  );
  if (index < 0) {
    return [
      ...annotations,
      {
        side,
        lineNumber,
        metadata: update({ entries: [] }),
      },
    ];
  }
  return annotations.map((annotation, idx) =>
    idx === index ? { ...annotation, metadata: update(annotation.metadata) } : annotation,
  );
}

function appendAnnotationEntry(
  annotations: ReadonlyArray<DiffCommentLineAnnotation>,
  range: SelectedLineRange,
  entry: DiffCommentAnnotationEntry,
): DiffCommentLineAnnotation[] {
  return upsertAnnotationAt(annotations, annotationSide(range), range.end, (existing) => ({
    ...existing,
    entries: [...existing.entries, entry],
  }));
}

interface AnnotatableCodeViewProps {
  environmentId?: EnvironmentId | undefined;
  projectId?: ProjectId | null | undefined;
  codeViewKey: string;
  files: ReadonlyArray<{
    fileDiff: FileDiffMetadata;
    filePath: string;
    fileKey: string;
    fileVersion: number;
    collapsed: boolean;
  }>;
  pendingFiles: ReadonlyArray<FileDiffMetadata>;
  sectionId: string;
  sectionTitle: string;
  composerDraftTarget: ScopedThreadRef | DraftId;
  options: StyledDiffCodeViewOptions<DiffCommentAnnotationGroup>;
  viewerRef?: Ref<AnnotatableCodeViewHandle>;
  onScroll?: CodeViewProps<DiffCommentAnnotationGroup, undefined>["onScroll"];
  className?: string;
  renderCodeViewFooter?: () => ReactNode;
  unsafeCSSExtra?: string;
  renderHeaderMetadata?: (fileDiff: FileDiffMetadata) => ReactNode;
  renderHeaderFilenameSuffix: (fileDiff: FileDiffMetadata) => ReactNode;
  renderHeaderPrefix: (
    fileDiff: FileDiffMetadata,
    fileKey: string,
    collapsed: boolean,
  ) => ReactNode;
  onFileCollapsedChange: (fileKey: string, collapsed: boolean) => void;
  /** Git sends no patch for an image, so its row can show the file at this path instead. */
  imagePreviewPath?: (fileDiff: FileDiffMetadata) => string | null;
  renderImagePreview?: (path: string) => ReactNode;
  hunkApplyCwd?: string | undefined;
  onHunkApplied?: (() => void) | undefined;
  auditFindings?: ReadonlyArray<AiDiffAuditFinding> | undefined;
  onSendPrompt?: ((prompt: string) => void) | undefined;
}

interface DiffCommentDraft {
  readonly id: string;
  readonly fileKey: string;
  readonly filePath: string;
  readonly previousFilePath: string;
  readonly annotation: DiffCommentLineAnnotation;
  readonly text: string;
}

interface DiffSelectionContext {
  item: CodeViewItem<DiffCommentAnnotationGroup>;
}

export function AnnotatableCodeView({
  environmentId,
  projectId,
  codeViewKey,
  files,
  pendingFiles,
  sectionId,
  sectionTitle,
  composerDraftTarget,
  options,
  viewerRef,
  onScroll,
  className,
  renderCodeViewFooter,
  unsafeCSSExtra,
  renderHeaderMetadata,
  renderHeaderFilenameSuffix,
  renderHeaderPrefix,
  onFileCollapsedChange,
  imagePreviewPath,
  renderImagePreview,
  hunkApplyCwd,
  onHunkApplied,
  auditFindings,
  onSendPrompt,
}: AnnotatableCodeViewProps) {
  const gt = useGT();
  const canWriteGit = useAtomValue(
    applyGitHunkCommand.permissionAtom(hunkApplyCwd && environmentId ? environmentId : null),
  );
  const runApplyGitHunk = useAtomCommand(applyGitHunkCommand);
  const [pendingHunkId, setPendingHunkId] = useState<string | null>(null);
  const addReviewComment = useComposerDraftStore((store) => store.addReviewComment);
  const removeReviewComment = useComposerDraftStore((store) => store.removeReviewComment);
  const reviewComments = useComposerDraftStore(
    (store) => store.getComposerDraft(composerDraftTarget)?.reviewComments ?? EMPTY_REVIEW_COMMENTS,
  );
  const [selectedLines, setSelectedLines] = useState<{
    id: string;
    range: SelectedLineRange;
  } | null>(null);
  const [drafts, setDrafts] = useState<ReadonlyArray<DiffCommentDraft>>([]);

  const filesByKey = new Map(files.map((file) => [file.fileKey, file]));
  const retainedDrafts = drafts.filter(
    (draft) =>
      filesByKey.has(draft.fileKey) ||
      // Lazy placeholders have provisional change types, so match both paths instead.
      pendingFiles.some(
        (file) =>
          resolveFileDiffPath(file) === draft.filePath &&
          resolveFileDiffPreviousPath(file) === draft.previousFilePath,
      ),
  );
  if (retainedDrafts.length !== drafts.length) {
    setDrafts(retainedDrafts);
    if (retainedDrafts.length === 0) {
      setSelectedLines(null);
    }
  }
  const items: CodeViewDiffItem<DiffCommentAnnotationGroup>[] = files.map(
    ({ fileDiff, filePath, fileKey, fileVersion, collapsed }) => {
      const persisted = reviewComments
        .filter(
          (comment) =>
            comment.sectionId === sectionId &&
            comment.filePath === filePath &&
            (comment.fenceLanguage ?? "diff") === "diff",
        )
        .reduce<DiffCommentLineAnnotation[]>((annotations, comment) => {
          const range = restoreDiffReviewCommentRange(fileDiff, comment);
          if (!range) return annotations;
          return appendAnnotationEntry(annotations, range, {
            id: comment.id,
            kind: "comment",
            range,
            rangeLabel: comment.rangeLabel,
            text: comment.text,
            diffExcerpt: comment.diff,
            ...(comment.fenceLanguage ? { fenceLanguage: comment.fenceLanguage } : {}),
          });
        }, []);

      let annotations: DiffCommentLineAnnotation[] = [...persisted];
      for (const draft of retainedDrafts) {
        if (draft.fileKey !== fileKey) continue;
        annotations.push({
          ...draft.annotation,
          metadata: {
            ...draft.annotation.metadata,
            entries: draft.annotation.metadata.entries.map((entry) => ({
              ...entry,
            })),
          },
        });
      }

      if (hunkApplyCwd !== undefined) {
        for (let hunkIndex = 0; hunkIndex < fileDiff.hunks.length; hunkIndex += 1) {
          const hunk = fileDiff.hunks[hunkIndex]!;
          const patch = extractSingleHunkPatch(fileDiff, hunk);
          if (!patch) continue;
          const side: AnnotationSide = hunk.additionCount > 0 ? "additions" : "deletions";
          const lineNumber =
            hunk.additionCount > 0
              ? Math.max(1, hunk.additionStart)
              : Math.max(1, hunk.deletionStart);
          const hunkAction: HunkActionAnnotation = {
            id: `${fileKey}:hunk:${hunkIndex}`,
            patch,
            rangeLabel: `-${hunk.deletionStart},${hunk.deletionCount} +${hunk.additionStart},${hunk.additionCount}`,
          };
          annotations = upsertAnnotationAt(annotations, side, lineNumber, (existing) => ({
            ...existing,
            hunkAction,
          }));
        }
      }

      if (auditFindings && auditFindings.length > 0) {
        for (const finding of auditFindings) {
          if (finding.filePath !== filePath) continue;
          if (!isAuditLineInFileDiff(fileDiff, finding.line)) continue;
          annotations = upsertAnnotationAt(annotations, "additions", finding.line, (existing) => ({
            ...existing,
            auditFindings: [...(existing.auditFindings ?? []), finding],
          }));
        }
      }

      const imagePath = imagePreviewPath?.(fileDiff) ?? null;
      if (imagePath !== null) {
        annotations = [
          ...annotations,
          { side: "additions" as const, lineNumber: 0, metadata: { entries: [], imagePath } },
        ];
      }

      return {
        id: fileKey,
        type: "diff",
        fileDiff,
        annotations,
        collapsed,
        version: fnv1a32(
          `${fileVersion}:${collapsed ? "1" : "0"}:${imagePath ?? ""}:${canWriteGit ? "w" : "r"}:${pendingHunkId ?? ""}:${annotations
            .flatMap((annotation) => [
              annotation.metadata.hunkAction?.id ?? "",
              ...(annotation.metadata.auditFindings?.map((finding) => finding.id) ?? []),
              ...annotation.metadata.entries.map(
                (entry) => `${entry.id}:${entry.rangeLabel}:${entry.text}`,
              ),
            ])
            .join(":")}`,
        ),
      };
    },
  );

  const removeDraft = (entryId: string) => {
    setDrafts((current) => {
      const next = current.filter(
        (candidate) => !candidate.annotation.metadata.entries.some((entry) => entry.id === entryId),
      );
      if (next.length === 0) {
        setSelectedLines(null);
      }
      return next;
    });
  };

  const removeEntry = (entryId: string) => {
    if (
      retainedDrafts.some((candidate) =>
        candidate.annotation.metadata.entries.some((entry) => entry.id === entryId),
      )
    ) {
      removeDraft(entryId);
    } else {
      setSelectedLines(null);
      removeReviewComment(composerDraftTarget, entryId);
    }
  };

  const submitEntry = (entryId: string, text: string) => {
    const draft = retainedDrafts.find((candidate) =>
      candidate.annotation.metadata.entries.some((entry) => entry.id === entryId),
    );
    const entry = draft?.annotation.metadata.entries.find((candidate) => candidate.id === entryId);
    const file = draft ? filesByKey.get(draft.fileKey) : undefined;
    if (!entry || !file) return;
    const comment = buildDiffReviewComment({
      id: entry.id,
      sectionId,
      sectionTitle,
      filePath: file.filePath,
      fileDiff: file.fileDiff,
      range: entry.range,
      text,
    });
    if (comment) addReviewComment(composerDraftTarget, comment);
    removeDraft(entryId);
  };

  const steerDraftEntry = (entryId: string, text: string) => {
    if (!onSendPrompt) {
      submitEntry(entryId, text);
      return;
    }
    const draft = retainedDrafts.find((candidate) =>
      candidate.annotation.metadata.entries.some((entry) => entry.id === entryId),
    );
    const entry = draft?.annotation.metadata.entries.find((candidate) => candidate.id === entryId);
    const file = draft ? filesByKey.get(draft.fileKey) : undefined;
    if (!entry || !file) return;
    const comment = buildDiffReviewComment({
      id: entry.id,
      sectionId,
      sectionTitle,
      filePath: file.filePath,
      fileDiff: file.fileDiff,
      range: entry.range,
      text,
    });
    if (comment) {
      onSendPrompt(
        formatSteerPrompt(
          comment.filePath,
          comment.rangeLabel,
          comment.text,
          comment.diff,
          comment.fenceLanguage ?? "diff",
        ),
      );
    }
    removeDraft(entryId);
  };

  const steerSavedComment = (filePath: string, entry: DiffCommentAnnotationEntry, text: string) => {
    if (!onSendPrompt) return;
    onSendPrompt(
      formatSteerPrompt(
        filePath,
        entry.rangeLabel,
        text,
        entry.diffExcerpt ?? "",
        entry.fenceLanguage ?? "diff",
      ),
    );
    removeEntry(entry.id);
  };

  const handleApplyHunk = async (hunkId: string, patch: string, mode: "accept" | "revert") => {
    if (!environmentId || !hunkApplyCwd || !canWriteGit || pendingHunkId !== null) return;
    setPendingHunkId(hunkId);
    const result = await runApplyGitHunk({
      environmentId,
      input: { cwd: hunkApplyCwd, patch, mode },
    });
    setPendingHunkId(null);
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: mode === "accept" ? gt`Hunk staged` : gt`Hunk reverted`,
      });
      onHunkApplied?.();
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add({
        type: "error",
        title: mode === "accept" ? gt`Could not stage hunk` : gt`Could not revert hunk`,
        description: error instanceof Error ? error.message : gt`Git apply failed.`,
      });
    }
  };

  const beginComment = (range: SelectedLineRange | null, context: DiffSelectionContext) => {
    if (!range) return;
    const item = context.item;
    if (item.type !== "diff") return;
    const id = nextFileCommentId();
    const filePath = resolveFileDiffPath(item.fileDiff);
    const comment = buildDiffReviewComment({
      id,
      sectionId,
      sectionTitle,
      filePath,
      fileDiff: item.fileDiff,
      range,
      text: "",
    });
    if (!comment) return;
    const selection = comment.selection ?? range;
    const side = annotationSide(selection);
    const lineNumber = selection.end;
    setDrafts((current) => {
      const existing = current.some(
        (candidate) =>
          candidate.fileKey === item.id &&
          candidate.annotation.side === side &&
          candidate.annotation.lineNumber === lineNumber,
      );
      if (existing) return current;
      return [
        ...current,
        {
          id,
          fileKey: item.id,
          filePath,
          previousFilePath: resolveFileDiffPreviousPath(item.fileDiff),
          text: "",
          annotation: {
            side,
            lineNumber,
            metadata: {
              entries: [
                { id, kind: "draft", range: selection, rangeLabel: comment.rangeLabel, text: "" },
              ],
            },
          },
        },
      ];
    });
  };

  return (
    <StyledDiffCodeView<DiffCommentAnnotationGroup>
      key={codeViewKey}
      {...(viewerRef ? { viewerRef } : {})}
      {...(onScroll ? { onScroll } : {})}
      {...(className ? { className } : {})}
      {...(unsafeCSSExtra ? { unsafeCSSExtra } : {})}
      {...(renderHeaderMetadata
        ? {
            renderHeaderMetadata: (item: CodeViewItem<DiffCommentAnnotationGroup>) =>
              item.type === "diff" ? renderHeaderMetadata(item.fileDiff) : null,
          }
        : {})}
      {...(renderCodeViewFooter ? { renderCodeViewFooter } : {})}
      items={items}
      selectedLines={selectedLines}
      onSelectedLinesChange={setSelectedLines}
      options={{
        ...options,
        enableGutterUtility: true,
        enableLineSelection: true,
        onGutterUtilityClick: beginComment,
        onItemCollapsedChange: (_item, nextItem) =>
          onFileCollapsedChange(nextItem.id, nextItem.collapsed === true),
      }}
      renderHeaderFilenameSuffix={(item) =>
        item.type === "diff" ? renderHeaderFilenameSuffix(item.fileDiff) : null
      }
      renderHeaderPrefix={(item) =>
        item.type === "diff"
          ? renderHeaderPrefix(item.fileDiff, item.id, item.collapsed === true)
          : null
      }
      renderAnnotation={(...[annotation, itemFile]) => {
        if (annotation.metadata.imagePath !== undefined) {
          return renderImagePreview?.(annotation.metadata.imagePath) ?? null;
        }
        const { hunkAction, auditFindings: lineFindings, entries } = annotation.metadata;
        const hasDraft = entries.some((entry) => entry.kind === "draft");
        const resolvedFilePath =
          "hunks" in itemFile ? resolveFileDiffPath(itemFile) : itemFile.name;
        return (
          <div className="font-sans">
            {hunkAction ? (
              <div
                data-diff-hunk-actions
                contentEditable={false}
                onPointerDown={(event) => event.stopPropagation()}
                className="flex flex-wrap items-center justify-between gap-2 border-y border-border/40 bg-muted/35 px-3 py-1 text-xs"
              >
                <span className="font-mono text-3xs text-muted-foreground">
                  {hunkAction.rangeLabel}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={!canWriteGit || pendingHunkId !== null}
                    onClick={() => void handleApplyHunk(hunkAction.id, hunkAction.patch, "accept")}
                  >
                    <CheckIcon className="size-3" />
                    <T>Accept hunk</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost-muted"
                    disabled={!canWriteGit || pendingHunkId !== null}
                    onClick={() => void handleApplyHunk(hunkAction.id, hunkAction.patch, "revert")}
                  >
                    <Undo2Icon className="size-3" />
                    <T>Revert hunk</T>
                  </Button>
                </div>
              </div>
            ) : null}
            {lineFindings && lineFindings.length > 0 ? (
              <div
                data-diff-audit-findings
                contentEditable={false}
                onPointerDown={(event) => event.stopPropagation()}
                className="divide-y divide-border/30 border-y border-warning/30 bg-warning/[0.06]"
              >
                {lineFindings.map((finding) => (
                  <div key={finding.id} className="flex items-start gap-2 px-3 py-1.5 text-xs">
                    <ShieldAlertIcon
                      className="mt-0.5 size-3.5 shrink-0 text-warning-foreground"
                      aria-hidden="true"
                    />
                    <Badge size="sm" variant={auditSeverityVariant(finding.severity)}>
                      {auditSeverityLabel(finding.severity, gt)}
                    </Badge>
                    <span className="min-w-0 flex-1 text-foreground">{finding.summary}</span>
                  </div>
                ))}
              </div>
            ) : null}
            {entries.length > 0 ? (
              <div
                className={
                  hasDraft ? "py-1" : "divide-y divide-border/30 border-y border-border/30"
                }
              >
                {entries.map((entry) => (
                  <DiffCommentAnnotation
                    key={entry.id}
                    environmentId={environmentId}
                    projectId={projectId}
                    ownerKey={JSON.stringify([
                      environmentId,
                      composerDraftTarget,
                      codeViewKey,
                      entry.id,
                    ])}
                    kind={entry.kind}
                    rangeLabel={entry.rangeLabel}
                    text={
                      entry.kind === "draft"
                        ? (retainedDrafts.find((candidate) => candidate.id === entry.id)?.text ??
                          "")
                        : entry.text
                    }
                    onTextChange={(nextText) =>
                      setDrafts((current) =>
                        current.map((candidate) =>
                          candidate.id === entry.id ? { ...candidate, text: nextText } : candidate,
                        ),
                      )
                    }
                    onCancel={() => removeEntry(entry.id)}
                    onComment={(text) => submitEntry(entry.id, text)}
                    {...(onSendPrompt
                      ? {
                          onSteerAgent: (text: string) =>
                            entry.kind === "draft"
                              ? steerDraftEntry(entry.id, text)
                              : steerSavedComment(resolvedFilePath, entry, text),
                        }
                      : {})}
                    onDelete={() => removeEntry(entry.id)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        );
      }}
    />
  );
}
