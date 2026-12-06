import {
  type ProjectMemoryConfig,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";

import {
  buildDistributedWorktreeDispatchPrompt,
  deduplicateDistributedTargets,
  parseDistributedGoalTargets,
} from "./distributedGoal.ts";
import { buildProjectMemoryInjectionPrefix } from "./projectMemory.ts";
import { buildVerificationGatePrompt, getEnabledVerificationGates } from "./verificationGates.ts";

const MAX_GOAL_AUTOPILOT_RETRIES = 5;

export interface GoalAutopilotPreset {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly prompt: string;
  readonly recommendedWorktree: boolean;
}

export const GOAL_AUTOPILOT_PRESETS: ReadonlyArray<GoalAutopilotPreset> = [
  {
    id: "overnight-feature",
    title: "Overnight Feature Ship",
    description: "Plan, implement, and verify an end-to-end feature in an isolated worktree.",
    prompt:
      "/goal --worktree Implement the queued feature end-to-end with tests, typechecks, and a concise summary of verified changes and open edge cases.",
    recommendedWorktree: true,
  },
  {
    id: "test-coverage-sweep",
    title: "Test Coverage Sweep",
    description: "Audit untested paths, add deterministic tests, and fix uncovered bugs.",
    prompt:
      "/goal --worktree Audit critical modules for missing unit and integration tests, add deterministic coverage for edge cases, and verify the suite passes.",
    recommendedWorktree: true,
  },
  {
    id: "refactor-and-verify",
    title: "Refactor & Verify",
    description: "Simplify complex modules, remove duplication, and keep all checks green.",
    prompt:
      "/goal --worktree Identify duplicated or overly complex logic in the target area, refactor into clean helpers without changing behavior, and verify all checks pass.",
    recommendedWorktree: true,
  },
  {
    id: "security-hardening",
    title: "Security Hardening Audit",
    description: "Inspect auth, validation, and boundary checks and report or patch risks.",
    prompt:
      "/goal Audit input validation, authentication, authorization, and secret-handling boundaries, patch verified vulnerabilities safely, and summarize findings.",
    recommendedWorktree: false,
  },
];

export interface ParsedGoalAutopilotDirective {
  readonly objective: string;
  readonly useWorktree: boolean;
  readonly skipVerification: boolean;
  readonly maxRetriesOverride: number | null;
  readonly distributed: boolean;
  readonly dispatchTargets: ReadonlyArray<string>;
}

function clampMaxRetries(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(MAX_GOAL_AUTOPILOT_RETRIES, Math.trunc(value)));
}

function skipLeadingWhitespace(text: string, start: number): number {
  let cursor = start;
  while (cursor < text.length && /\s/.test(text[cursor]!)) {
    cursor += 1;
  }
  return cursor;
}

/**
 * Parses a leading `/goal` autopilot directive and optional flags (`--worktree`,
 * `--no-verify`, `--max-retries=<n>`, `--max-retries <n>`, `--distribute`,
 * `--dispatch=<a,b>`, or `--dispatch <a,b>`). Returns `null` when the prompt
 * does not start with `/goal` followed by whitespace or has no objective.
 */
export function parseGoalAutopilotDirective(
  rawPrompt: string,
): ParsedGoalAutopilotDirective | null {
  const trimmed = rawPrompt.trim();
  if (!/^\/goal\s/.test(trimmed)) {
    return null;
  }

  let cursor = skipLeadingWhitespace(trimmed, 5);
  let useWorktree = false;
  let skipVerification = false;
  let maxRetriesOverride: number | null = null;
  let distributed = false;
  let dispatchTargets: ReadonlyArray<string> = [];

  while (cursor < trimmed.length) {
    const remaining = trimmed.slice(cursor);
    const tokenMatch = /^(\S+)/.exec(remaining);
    if (!tokenMatch) {
      break;
    }

    const token = tokenMatch[1]!;
    if (token === "--worktree") {
      useWorktree = true;
      cursor = skipLeadingWhitespace(trimmed, cursor + token.length);
      continue;
    }

    if (token === "--no-verify") {
      skipVerification = true;
      cursor = skipLeadingWhitespace(trimmed, cursor + token.length);
      continue;
    }

    if (token === "--distribute") {
      distributed = true;
      useWorktree = true;
      cursor = skipLeadingWhitespace(trimmed, cursor + token.length);
      continue;
    }

    const equalsDispatchMatch = /^--dispatch=(.*)$/.exec(token);
    if (equalsDispatchMatch) {
      distributed = true;
      useWorktree = true;
      dispatchTargets = deduplicateDistributedTargets([
        ...dispatchTargets,
        ...parseDistributedGoalTargets(equalsDispatchMatch[1]!),
      ]);
      cursor = skipLeadingWhitespace(trimmed, cursor + token.length);
      continue;
    }

    if (token === "--dispatch") {
      const afterFlag = remaining.slice(token.length);
      const nextTokenMatch = /^(\s+)(\S+)/.exec(afterFlag);
      if (nextTokenMatch && !nextTokenMatch[2]!.startsWith("--")) {
        distributed = true;
        useWorktree = true;
        dispatchTargets = deduplicateDistributedTargets([
          ...dispatchTargets,
          ...parseDistributedGoalTargets(nextTokenMatch[2]!),
        ]);
        cursor = skipLeadingWhitespace(
          trimmed,
          cursor + token.length + nextTokenMatch[1]!.length + nextTokenMatch[2]!.length,
        );
        continue;
      }
    }

    const equalsRetryMatch = /^--max-retries=(-?\d+)$/.exec(token);
    if (equalsRetryMatch) {
      maxRetriesOverride = clampMaxRetries(Number.parseInt(equalsRetryMatch[1]!, 10));
      cursor = skipLeadingWhitespace(trimmed, cursor + token.length);
      continue;
    }

    if (token === "--max-retries") {
      const afterFlag = remaining.slice(token.length);
      const nextTokenMatch = /^(\s+)(-?\d+)(?=\s|$)/.exec(afterFlag);
      if (nextTokenMatch) {
        maxRetriesOverride = clampMaxRetries(Number.parseInt(nextTokenMatch[2]!, 10));
        cursor = skipLeadingWhitespace(
          trimmed,
          cursor + token.length + nextTokenMatch[1]!.length + nextTokenMatch[2]!.length,
        );
        continue;
      }
    }

    break;
  }

  const objective = trimmed.slice(cursor).trim();
  if (objective.length === 0) {
    return null;
  }

  return {
    objective,
    useWorktree,
    skipVerification,
    maxRetriesOverride,
    distributed,
    dispatchTargets,
  };
}

export function buildGoalAutopilotPrompt(input: {
  readonly objective: string;
  readonly useWorktree?: boolean;
  readonly skipVerification?: boolean;
  readonly maxRetriesOverride?: number | null;
  readonly distributed?: boolean;
  readonly dispatchTargets?: ReadonlyArray<string> | undefined;
  readonly availableEnvironmentNames?: ReadonlyArray<string> | undefined;
  readonly verificationGates?: VerificationGatesConfig | undefined;
  readonly projectMemory?: ProjectMemoryConfig | undefined;
  readonly projectName?: string | null | undefined;
}): string {
  const sections: string[] = [];

  if (input.projectMemory) {
    const memoryPrefix = buildProjectMemoryInjectionPrefix({
      config: input.projectMemory,
      projectName: input.projectName?.trim() || "Project",
    });
    if (memoryPrefix) {
      sections.push(memoryPrefix);
    }
  }

  const rules: string[] = [
    "Milestone breakdown: Decompose the objective into small, verifiable milestones before editing files and complete each milestone sequentially without skipping steps.",
  ];

  if (input.useWorktree) {
    rules.push(
      "Worktree isolation: Perform all edits strictly inside this isolated worktree checkout. Do not modify the primary checkout, push branches, or merge unless explicitly instructed.",
    );
  }

  rules.push(
    "Strict blocker rule: Never fabricate passing checks, silence errors with stubs, or claim completion while blocked. If a hard blocker cannot be resolved autonomously, stop and report the exact blocker and failing output.",
  );

  sections.push(
    "<goal_autopilot>",
    `Objective:\n${input.objective.trim()}`,
    `Execution rules:\n${rules.map((rule) => `- ${rule}`).join("\n")}`,
  );

  if (!input.skipVerification && input.verificationGates?.enabled) {
    const enabledGates = getEnabledVerificationGates(input.verificationGates.commands);
    if (enabledGates.length > 0) {
      const maxRetries = clampMaxRetries(
        input.maxRetriesOverride ?? input.verificationGates.maxAutoFixRetries,
      );
      const gatePrompt = buildVerificationGatePrompt({
        gates: enabledGates,
        maxRetries,
      });
      if (gatePrompt.length > 0) {
        sections.push(`Verification gates:\n${gatePrompt}`);
      }
    }
  }

  const dispatchTargets = input.dispatchTargets ?? [];
  if (input.distributed || dispatchTargets.length > 0) {
    sections.push(
      buildDistributedWorktreeDispatchPrompt({
        objective: input.objective,
        targets: dispatchTargets,
        availableEnvironmentNames: input.availableEnvironmentNames,
        useWorktree: input.useWorktree ?? true,
      }),
    );
  }

  sections.push("</goal_autopilot>");

  return sections.join("\n\n");
}
