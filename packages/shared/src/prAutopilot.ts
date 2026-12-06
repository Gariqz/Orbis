import { type VerificationGatesConfig } from "@t3tools/contracts/settings";

import { type GoalAutopilotPreset } from "./goalAutopilot.ts";
import { buildVerificationGatePrompt, getEnabledVerificationGates } from "./verificationGates.ts";

export type PrAutopilotMode = "fix-ci" | "triage-reviews" | "merge-readiness";

export interface PrAutopilotCheckSummary {
  readonly name: string;
  readonly state?: string | null | undefined;
  readonly conclusion?: string | null | undefined;
}

export interface PrAutopilotReviewThreadSummary {
  readonly path?: string | null | undefined;
  readonly line?: number | null | undefined;
  readonly author?: string | null | undefined;
  readonly body?: string | null | undefined;
}

export interface PrAutopilotSummary {
  readonly failingChecks: number;
  readonly pendingChecks: number;
  readonly unresolvedThreads: number;
  readonly mergeable: boolean | null;
  readonly recommendedMode: PrAutopilotMode;
}

export const PR_AUTOPILOT_SCHEDULED_PRESET: GoalAutopilotPreset = {
  id: "pr-ci-autopilot",
  title: "PR CI & Review Triage",
  description:
    "Inspect open pull requests with failing CI checks or unresolved review comments and prepare clean fixes.",
  prompt:
    "/goal Inspect open pull requests with failing checks or unresolved review comments, fix verified issues cleanly without force-pushing or merging unasked, and report check status.",
  recommendedWorktree: true,
};

const MAX_FAILING_CHECKS_IN_PROMPT = 12;
const MAX_UNRESOLVED_THREADS_IN_PROMPT = 10;
const MAX_THREAD_BODY_CHARS = 240;

const FAILED_CHECK_STATUSES = new Set([
  "failure",
  "failed",
  "error",
  "timed_out",
  "action_required",
  "cancelled",
]);

const PENDING_CHECK_STATUSES = new Set(["pending", "queued", "in_progress", "waiting", "expected"]);

function normalizeCheckStatus(check: PrAutopilotCheckSummary): string {
  const raw = check.conclusion?.trim() || check.state?.trim() || "";
  return raw.toLowerCase();
}

function resolveMergeability(mergeability: string | null | undefined): boolean | null {
  const normalized = mergeability?.trim().toLowerCase();
  if (normalized === "mergeable" || normalized === "clean") {
    return true;
  }
  if (normalized === "conflicting" || normalized === "dirty" || normalized === "blocked") {
    return false;
  }
  return null;
}

function truncateCodePointSafe(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length === 0) {
    return "(no comment text)";
  }
  const codePoints = Array.from(normalized);
  if (codePoints.length <= maxChars) {
    return normalized;
  }
  return `${codePoints.slice(0, Math.max(0, maxChars - 3)).join("")}...`;
}

export function summarizePrAutopilotReadiness(input: {
  readonly checks: ReadonlyArray<PrAutopilotCheckSummary>;
  readonly unresolvedThreads: ReadonlyArray<PrAutopilotReviewThreadSummary>;
  readonly mergeability?: string | null | undefined;
}): PrAutopilotSummary {
  let failingChecks = 0;
  let pendingChecks = 0;

  for (const check of input.checks) {
    const status = normalizeCheckStatus(check);
    if (FAILED_CHECK_STATUSES.has(status)) {
      failingChecks += 1;
    } else if (PENDING_CHECK_STATUSES.has(status)) {
      pendingChecks += 1;
    }
  }

  const unresolvedThreads = input.unresolvedThreads.length;
  const recommendedMode: PrAutopilotMode =
    failingChecks > 0 ? "fix-ci" : unresolvedThreads > 0 ? "triage-reviews" : "merge-readiness";

  return {
    failingChecks,
    pendingChecks,
    unresolvedThreads,
    mergeable: resolveMergeability(input.mergeability),
    recommendedMode,
  };
}

function getModeInstructions(mode: PrAutopilotMode): {
  readonly objective: string;
  readonly workflow: ReadonlyArray<string>;
} {
  switch (mode) {
    case "fix-ci":
      return {
        objective:
          "Diagnose and fix the failing CI checks on this pull request with minimal, root-cause changes.",
        workflow: [
          "Inspect each failing check listed below and reproduce the failure locally.",
          "Fix the underlying code, configuration, or test defect without weakening assertions or skipping checks.",
          "Re-run the relevant local checks after your final edit and report exact pass/fail outcomes.",
        ],
      };
    case "triage-reviews":
      return {
        objective:
          "Triage and resolve the open review comments on this pull request cleanly and accurately.",
        workflow: [
          "Inspect each referenced file, line, and comment excerpt before deciding on edits.",
          "Apply targeted fixes for valid defects or improvements; if a comment is inapplicable or already addressed, record a clear justification.",
          "Run relevant verification checks after edits and summarize addressed vs. declined threads.",
        ],
      };
    case "merge-readiness":
      return {
        objective:
          "Audit this pull request for full merge readiness across CI status, review feedback, branch state, and diff quality.",
        workflow: [
          "Verify whether any CI checks are failing or still pending, and inspect any remaining unresolved review threads.",
          "Check for merge conflicts, base-branch drift, missing tests, or unintended changes in the diff.",
          "Fix verified blockers safely or report exact remaining blockers preventing merge.",
        ],
      };
  }
}

export function buildPrAutopilotPrompt(input: {
  readonly mode: PrAutopilotMode;
  readonly number: number;
  readonly title?: string | null | undefined;
  readonly url: string;
  readonly headBranch?: string | null | undefined;
  readonly baseBranch?: string | null | undefined;
  readonly failingChecks?: ReadonlyArray<PrAutopilotCheckSummary>;
  readonly unresolvedThreads?: ReadonlyArray<PrAutopilotReviewThreadSummary>;
  readonly verificationGates?: VerificationGatesConfig | undefined;
}): string {
  const prTitle = input.title?.trim();
  const headBranch = input.headBranch?.trim();
  const baseBranch = input.baseBranch?.trim();
  const contextLines = [
    prTitle ? `Pull Request: #${input.number} ${prTitle}` : `Pull Request: #${input.number}`,
    `URL: ${input.url.trim()}`,
  ];
  if (headBranch && baseBranch) {
    contextLines.push(`Branches: ${headBranch} -> ${baseBranch}`);
  } else if (headBranch) {
    contextLines.push(`Head branch: ${headBranch}`);
  } else if (baseBranch) {
    contextLines.push(`Base branch: ${baseBranch}`);
  }

  const { objective, workflow } = getModeInstructions(input.mode);

  const sections: string[] = [
    `<pr_autopilot mode="${input.mode}">`,
    contextLines.join("\n"),
    `Objective:\n${objective}`,
    `Workflow:\n${workflow.map((step) => `- ${step}`).join("\n")}`,
  ];

  const failingChecks = input.failingChecks ?? [];
  if (failingChecks.length > 0) {
    const boundedChecks = failingChecks.slice(0, MAX_FAILING_CHECKS_IN_PROMPT);
    const checkLines = boundedChecks.map((check) => {
      const name = check.name.trim() || "(unnamed check)";
      const status = normalizeCheckStatus(check);
      return status ? `- ${name} (${status})` : `- ${name}`;
    });
    if (failingChecks.length > MAX_FAILING_CHECKS_IN_PROMPT) {
      checkLines.push(
        `- ...and ${failingChecks.length - MAX_FAILING_CHECKS_IN_PROMPT} more failing checks.`,
      );
    }
    sections.push(`Failing checks (${failingChecks.length}):\n${checkLines.join("\n")}`);
  }

  const unresolvedThreads = input.unresolvedThreads ?? [];
  if (unresolvedThreads.length > 0) {
    const boundedThreads = unresolvedThreads.slice(0, MAX_UNRESOLVED_THREADS_IN_PROMPT);
    const threadLines = boundedThreads.map((thread) => {
      const path = thread.path?.trim();
      const location = path
        ? thread.line != null
          ? `${path}:${thread.line}`
          : path
        : "(general comment)";
      const author = thread.author?.trim();
      const prefix = author ? `${location} (@${author})` : location;
      const excerpt = truncateCodePointSafe(thread.body ?? "", MAX_THREAD_BODY_CHARS);
      return `- ${prefix}: ${excerpt}`;
    });
    if (unresolvedThreads.length > MAX_UNRESOLVED_THREADS_IN_PROMPT) {
      threadLines.push(
        `- ...and ${unresolvedThreads.length - MAX_UNRESOLVED_THREADS_IN_PROMPT} more unresolved threads.`,
      );
    }
    sections.push(
      `Unresolved review threads (${unresolvedThreads.length}):\n${threadLines.join("\n")}`,
    );
  }

  if (input.verificationGates?.enabled) {
    const enabledGates = getEnabledVerificationGates(input.verificationGates.commands);
    if (enabledGates.length > 0) {
      const gatePrompt = buildVerificationGatePrompt({
        gates: enabledGates,
        maxRetries: input.verificationGates.maxAutoFixRetries,
      });
      if (gatePrompt.length > 0) {
        sections.push(`Verification gates:\n${gatePrompt}`);
      }
    }
  }

  sections.push(
    [
      "Safety guardrails:",
      "- Never run `git push --force` (or `--force-with-lease`) or rewrite published PR history.",
      "- Never merge or close the PR automatically.",
      "- Never push destructive changes without explicit user approval.",
      "- Never fabricate passing checks or claim completion while blocked.",
    ].join("\n"),
    "</pr_autopilot>",
  );

  return sections.join("\n\n");
}
