import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type HarnessCrossModelReviewResult,
  type ModelSelection,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";
import { T, part, plural, useGT } from "gt-react";
import {
  ChevronDownIcon,
  FileSearchIcon,
  ScaleIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
} from "lucide-react";
import { useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useAtomCommand } from "~/state/use-atom-command";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { buildAiDiffAuditPrompt, type AiDiffAuditFocus } from "./aiDiffAudit.logic";

const crossModelReviewCommand = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:harness:run-cross-model-review",
  tag: WS_METHODS.harnessRunCrossModelReview,
});

export interface AiDiffAuditButtonProps {
  readonly files: ReadonlyArray<string>;
  readonly additions?: number;
  readonly deletions?: number;
  readonly commitSha?: string | null;
  readonly findingCount?: number;
  readonly disabled?: boolean;
  readonly onTriggerAudit: (prompt: string) => void;
  readonly environmentId?: EnvironmentId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly parentThreadId?: ThreadId | null | undefined;
  readonly cwd?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly baseRef?: string | null | undefined;
  readonly diff?: string | undefined;
  readonly authorModelSelection?: ModelSelection | null | undefined;
  readonly onCrossModelReviewResult?: ((result: HarnessCrossModelReviewResult) => void) | undefined;
}

export function AiDiffAuditButton({
  files,
  additions,
  deletions,
  commitSha,
  findingCount,
  disabled = false,
  onTriggerAudit,
  environmentId,
  projectId,
  parentThreadId,
  cwd,
  worktreePath,
  baseRef,
  diff,
  authorModelSelection,
  onCrossModelReviewResult,
}: AiDiffAuditButtonProps) {
  const gt = useGT();
  const isDisabled = disabled || files.length === 0;
  const canRunCrossModelReview = useAtomValue(
    crossModelReviewCommand.permissionAtom(environmentId ?? null),
  );
  const runCrossModelReview = useAtomCommand(crossModelReviewCommand);
  const [isRunningSecondOpinion, setIsRunningSecondOpinion] = useState(false);
  const [secondOpinionFindingCount, setSecondOpinionFindingCount] = useState<number | null>(null);

  const triggerAudit = (focus: AiDiffAuditFocus) => {
    if (isDisabled) return;
    onTriggerAudit(
      buildAiDiffAuditPrompt({
        files,
        ...(additions !== undefined ? { additions } : {}),
        ...(deletions !== undefined ? { deletions } : {}),
        ...(commitSha !== undefined ? { commitSha } : {}),
        focus,
      }),
    );
  };

  const canTriggerSecondOpinion =
    environmentId != null &&
    projectId != null &&
    canRunCrossModelReview &&
    !isDisabled &&
    !isRunningSecondOpinion;

  const triggerSecondOpinion = async () => {
    if (!canTriggerSecondOpinion || !environmentId || !projectId) return;
    const trimmedCwd = cwd?.trim() ?? "";
    const trimmedWorktreePath = worktreePath?.trim() ?? "";
    const trimmedBaseRef = baseRef?.trim() ?? "";
    const trimmedDiff = diff?.trim() ?? "";

    setIsRunningSecondOpinion(true);
    let result: Awaited<ReturnType<typeof runCrossModelReview>>;
    try {
      result = await runCrossModelReview({
        environmentId,
        input: {
          projectId,
          ...(parentThreadId !== undefined ? { parentThreadId } : {}),
          ...(trimmedWorktreePath.length > 0 ? { worktreePath: trimmedWorktreePath } : {}),
          ...(trimmedCwd.length > 0 ? { cwd: trimmedCwd } : {}),
          ...(trimmedBaseRef.length > 0 ? { baseRef: trimmedBaseRef } : {}),
          ...(trimmedDiff.length > 0 ? { diff: diff! } : {}),
          ...(authorModelSelection != null ? { authorModelSelection } : {}),
        },
      });
    } catch (error) {
      setIsRunningSecondOpinion(false);
      toastManager.add({
        type: "error",
        title: gt`2nd Opinion failed`,
        description: error instanceof Error ? error.message : gt`Cross-model review failed.`,
      });
      return;
    }
    setIsRunningSecondOpinion(false);

    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`2nd Opinion failed`,
          description: error instanceof Error ? error.message : gt`Cross-model review failed.`,
        });
      }
      return;
    }

    const review = result.value;
    setSecondOpinionFindingCount(review.findings.length);
    onCrossModelReviewResult?.(review);

    const reviewerModel = review.reviewerModelSelection.model;
    if (review.findings.length > 0) {
      const visibleFindings = review.findings.slice(0, 8);
      toastManager.add({
        type: review.verdict === "reject" ? "warning" : "info",
        title:
          review.verdict === "reject"
            ? gt`2nd Opinion: Changes requested`
            : gt`2nd Opinion: Approved with notes`,
        description: gt`${plural(
          { count: review.findings.length },
          {
            one: part`${{ count: review.findings.length }} finding from ${{ model: reviewerModel }}`,
            other: part`${{ count: review.findings.length }} findings from ${{ model: reviewerModel }}`,
          },
        )}`,
        data: {
          expandableContent: (
            <ul className="space-y-1.5 text-2xs">
              {visibleFindings.map((finding) => (
                <li
                  key={`${finding.file}:${finding.line ?? "none"}:${finding.severity}:${finding.evidence}`}
                  className="rounded border border-border/50 bg-muted/30 px-2 py-1"
                >
                  <div className="flex items-center gap-1.5 font-mono text-foreground">
                    <span className="uppercase text-3xs text-muted-foreground">
                      {finding.severity}
                    </span>
                    <span className="truncate">
                      {finding.line !== undefined
                        ? `${finding.file}:${finding.line}`
                        : finding.file}
                    </span>
                  </div>
                  <p className="mt-0.5 text-muted-foreground">{finding.evidence}</p>
                </li>
              ))}
              {review.findings.length > visibleFindings.length ? (
                <li className="text-3xs text-muted-foreground">
                  {gt`+ ${{ count: review.findings.length - visibleFindings.length }} more findings`}
                </li>
              ) : null}
            </ul>
          ),
        },
      });
      return;
    }

    toastManager.add({
      type: review.verdict === "approve" ? "success" : "warning",
      title:
        review.verdict === "approve"
          ? gt`2nd Opinion: Approved`
          : gt`2nd Opinion: Changes requested`,
      description: review.parseFallback
        ? gt`Reviewed by ${{ model: reviewerModel }} (unstructured response).`
        : gt`Reviewed by ${{ model: reviewerModel }}. No findings reported.`,
      ...(review.parseFallback && review.rawOutput.trim().length > 0
        ? {
            data: {
              expandableContent: (
                <pre className="whitespace-pre-wrap wrap-break-word font-mono text-3xs text-muted-foreground">
                  {review.rawOutput.trim()}
                </pre>
              ),
            },
          }
        : {}),
    });
  };

  return (
    <div className="inline-flex items-center gap-1">
      <Menu>
        <MenuTrigger
          render={<Button size="xs" variant="ghost" disabled={isDisabled} />}
          aria-label={gt`Run AI diff audit`}
        >
          <ShieldCheckIcon className="size-3.5 text-muted-foreground" aria-hidden />
          <span>
            <T>AI Audit</T>
          </span>
          {findingCount !== undefined && findingCount > 0 ? (
            <Badge size="sm" variant="warning">
              {findingCount}
            </Badge>
          ) : null}
          <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => triggerAudit("full")}>
            <ShieldCheckIcon aria-hidden />
            <span>
              <T>Full audit (Review + Security)</T>
            </span>
          </MenuItem>
          <MenuItem onClick={() => triggerAudit("security")}>
            <ShieldAlertIcon aria-hidden />
            <span>
              <T>Security audit</T>
            </span>
          </MenuItem>
          <MenuItem onClick={() => triggerAudit("review")}>
            <FileSearchIcon aria-hidden />
            <span>
              <T>Code review audit</T>
            </span>
          </MenuItem>
        </MenuPopup>
      </Menu>
      {environmentId != null && projectId != null ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={!canTriggerSecondOpinion}
          aria-label={gt`Run cross-model 2nd opinion review`}
          onClick={() => {
            void triggerSecondOpinion();
          }}
        >
          {isRunningSecondOpinion ? (
            <Spinner className="size-3.5" aria-hidden />
          ) : (
            <ScaleIcon className="size-3.5 text-muted-foreground" aria-hidden />
          )}
          <span>
            <T>2nd Opinion</T>
          </span>
          {secondOpinionFindingCount !== null && secondOpinionFindingCount > 0 ? (
            <Badge size="sm" variant="warning">
              {secondOpinionFindingCount}
            </Badge>
          ) : null}
        </Button>
      ) : null}
    </div>
  );
}
