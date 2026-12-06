import { type GoalAutopilotPreset } from "./goalAutopilot.ts";

const MAX_DISTRIBUTED_GOAL_TARGETS = 8;
const DEFAULT_MAX_MILESTONES = 8;
const LEADING_ITEM_MARKER_RE = /^(?:[-*•]|\(\d+\)|\d+[.)])\s+/;
const INLINE_NUMBER_MARKER_RE = /(?:^|\s)(?:\(\d+\)|\d+[.)])\s+/g;

export interface DistributedGoalTarget {
  readonly name: string;
}

export interface DistributedGoalMilestone {
  readonly index: number;
  readonly objective: string;
  readonly target: string | null;
}

export interface DistributedGoalDispatchPlan {
  readonly targets: ReadonlyArray<string>;
  readonly milestones: ReadonlyArray<DistributedGoalMilestone>;
  readonly useWorktree: boolean;
}

export const DISTRIBUTED_GOAL_SCHEDULED_PRESET: GoalAutopilotPreset = {
  id: "distributed-worktree-dispatch",
  title: "Distributed Worktree Fleet",
  description: "Fan sub-milestones across paired remote environments in isolated worktrees.",
  prompt:
    "/goal --worktree --distribute Partition independent subtasks across linked environments in isolated worktrees, verify each machine's checks, and aggregate results.",
  recommendedWorktree: true,
};

export function deduplicateDistributedTargets(
  candidates: ReadonlyArray<string>,
  maxTargets = MAX_DISTRIBUTED_GOAL_TARGETS,
): ReadonlyArray<string> {
  const cap = Number.isFinite(maxTargets)
    ? Math.max(0, Math.trunc(maxTargets))
    : MAX_DISTRIBUTED_GOAL_TARGETS;
  if (cap === 0) {
    return [];
  }

  const seen = new Set<string>();
  const targets: Array<string> = [];

  for (const candidate of candidates) {
    const trimmed = candidate.trim();
    if (trimmed.length === 0) {
      continue;
    }
    const normalizedKey = trimmed.toLowerCase();
    if (seen.has(normalizedKey)) {
      continue;
    }
    seen.add(normalizedKey);
    targets.push(trimmed);
    if (targets.length >= cap) {
      break;
    }
  }

  return targets;
}

/**
 * Parses comma-separated target environment names or IDs, trimming whitespace,
 * dropping empty items, deduplicating case-insensitively while preserving first
 * casing, and capping at 8 entries.
 */
export function parseDistributedGoalTargets(raw: string): ReadonlyArray<string> {
  if (raw.trim().length === 0) {
    return [];
  }
  return deduplicateDistributedTargets(raw.split(","));
}

function extractInlineNumberedMilestones(text: string): ReadonlyArray<string> {
  const introStripped = text.replace(/^[^:\n]+:\s+(?=(?:\(\d+\)|\d+[.)])\s+)/, "");
  if (!/^(?:\(\d+\)|\d+[.)])\s+/.test(introStripped)) {
    return [];
  }

  const matches = Array.from(introStripped.matchAll(INLINE_NUMBER_MARKER_RE));
  if (matches.length < 2) {
    return [];
  }

  const items: Array<string> = [];
  for (let index = 0; index < matches.length; index += 1) {
    const current = matches[index]!;
    const next = matches[index + 1];
    const start = (current.index ?? 0) + current[0].length;
    const end = next?.index ?? introStripped.length;
    const item = introStripped.slice(start, end).trim();
    if (item.length > 0) {
      items.push(item);
    }
  }

  return items.length >= 2 ? items : [];
}

/**
 * Splits an objective into discrete milestone clauses when it contains at least
 * two bullet, semicolon, or numbered items; otherwise returns `[objective.trim()]`.
 */
export function splitGoalIntoMilestones(
  objective: string,
  maxMilestones = DEFAULT_MAX_MILESTONES,
): ReadonlyArray<string> {
  const trimmed = objective.trim();
  if (trimmed.length === 0) {
    return [];
  }

  const cap = Number.isFinite(maxMilestones)
    ? Math.max(1, Math.trunc(maxMilestones))
    : DEFAULT_MAX_MILESTONES;

  const nonEmptyLines = trimmed
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (nonEmptyLines.length >= 2) {
    const bulletLines = nonEmptyLines
      .filter((line) => LEADING_ITEM_MARKER_RE.test(line))
      .map((line) => line.replace(LEADING_ITEM_MARKER_RE, "").trim())
      .filter((item) => item.length > 0);
    if (bulletLines.length >= 2) {
      return bulletLines.slice(0, cap);
    }
  }

  const semicolonClauses = trimmed
    .split(";")
    .map((clause) => clause.trim().replace(LEADING_ITEM_MARKER_RE, "").trim())
    .filter((clause) => clause.length > 0);
  if (semicolonClauses.length >= 2) {
    return semicolonClauses.slice(0, cap);
  }

  const inlineNumbered = extractInlineNumberedMilestones(trimmed);
  if (inlineNumbered.length >= 2) {
    return inlineNumbered.slice(0, cap);
  }

  return [trimmed];
}

export function buildDistributedWorktreeDispatchPrompt(input: {
  readonly objective: string;
  readonly targets: ReadonlyArray<string>;
  readonly availableEnvironmentNames?: ReadonlyArray<string> | undefined;
  readonly useWorktree?: boolean | undefined;
}): string {
  const requestedTargets = deduplicateDistributedTargets(input.targets);
  const availableEnvironments = deduplicateDistributedTargets(
    input.availableEnvironmentNames ?? [],
    MAX_DISTRIBUTED_GOAL_TARGETS,
  );
  const useWorktree = input.useWorktree ?? true;
  const milestones = splitGoalIntoMilestones(input.objective);
  const assignmentPool = requestedTargets.length > 0 ? requestedTargets : availableEnvironments;

  const lines: Array<string> = [
    "Distributed worktree dispatch:",
    "- Environment discovery: Call `t3_environment_links` first to discover paired remote machines and their `environmentId` values. Never fabricate, guess, or target unlinked machines; if a requested target is absent or offline, stop dispatching to it and report the exact gap.",
    requestedTargets.length > 0
      ? `- Target matching: Match the requested targets (${requestedTargets.join(", ")}) against live \`t3_environment_links\` entries and assign sub-milestones across them.`
      : "- Target spread: Fan independent sub-milestones across the available linked environments returned by `t3_environment_links`.",
  ];

  if (availableEnvironments.length > 0) {
    lines.push(
      `- Known linked environments: ${availableEnvironments.join(", ")} (verify live \`environmentId\` bindings with \`t3_environment_links\` before launching).`,
    );
  }

  lines.push(
    useWorktree
      ? '- Isolated worktrees: Run each dispatched child in its own isolated git worktree (`workspaceStrategy` for remote/top-level threads, `isolation: "worktree"` for `delegate_task`) so concurrent changes never collide.'
      : '- Worktree setting: `useWorktree` is false; if multiple machines or sub-tasks modify the same repository concurrently, still use isolated git worktrees (`workspaceStrategy` / `isolation: "worktree"`) to prevent checkout collisions.',
    "- Reactive orchestration: Await child completion notifications reactively after dispatching; never use `sleep`, polling loops, or `task_status` timers.",
    "- Unified aggregation: Combine every environment's result into a single summary reporting machine/environment name, worktree branch, commit SHA, diff summary, and verification check outcomes.",
  );

  if (milestones.length > 0) {
    lines.push(
      "Sub-milestone dispatch plan:",
      ...milestones.map((milestone, index) => {
        const assignedTarget =
          assignmentPool.length > 0
            ? assignmentPool[index % assignmentPool.length]!
            : "auto-select linked environment";
        return `  ${index + 1}. [${assignedTarget}] ${milestone}`;
      }),
    );
  }

  return lines.join("\n");
}
