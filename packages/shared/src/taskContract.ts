import type {
  AcceptanceCriterion,
  AcceptanceCriterionStatus,
  TaskContract,
  VerificationTier,
} from "@t3tools/contracts";
import type { VerificationGateCommand } from "@t3tools/contracts/settings";

export interface AcceptanceCriteriaSummary {
  readonly passed: number;
  readonly failed: number;
  readonly pending: number;
  readonly total: number;
  readonly allPassed: boolean;
}

const TIER_ORDER: Readonly<Record<VerificationTier, number>> = {
  fast_lint: 0,
  targeted_test: 1,
  full_build: 2,
};

const EXPLICIT_TIER_TAG_PATTERN = /\[(fast[_-]lint|targeted[_-]test|full[_-]build)\]/gi;
const CHECKLIST_LINE_PATTERN = /^\s*(?:[-*+]|\d+\.)\s+\[([ xX])\]\s+(.+?)\s*$/;
const FENCE_LINE_PATTERN = /^\s*(```+|~~~+)/;
const HEADING_LINE_PATTERN = /^\s*#{1,6}\s+(.+?)\s*#*\s*$/;

const FULL_BUILD_PATTERN =
  /\b(?:build|bundle|compile|dist|pack|package|dmg|nsis|docker|release|e2e|playwright|cypress|visual|deploy|scenarios)\b|tsc\s+-b\b/i;
const FAST_LINT_PATTERN =
  /\b(?:lint|oxlint|eslint|biome|prettier|fmt|format|typecheck|type-check|tsc|tsgo|knip|stylelint|clippy|ruff|mypy|flake8|rubocop|gofmt|vet)\b|check:types|check-types|i18n:check/i;

function normalizeExplicitTierTag(rawTag: string): VerificationTier {
  const normalized = rawTag.toLowerCase().replaceAll("-", "_");
  if (normalized === "fast_lint" || normalized === "full_build") {
    return normalized;
  }
  return "targeted_test";
}

function inferTierFromText(text: string): VerificationTier {
  if (FULL_BUILD_PATTERN.test(text)) {
    return "full_build";
  }
  if (FAST_LINT_PATTERN.test(text)) {
    return "fast_lint";
  }
  return "targeted_test";
}

function extractExplicitTierAndCleanText(rawText: string): {
  readonly tier: VerificationTier | null;
  readonly text: string;
} {
  let matchedTier: VerificationTier | null = null;
  const cleaned = rawText
    .replace(EXPLICIT_TIER_TAG_PATTERN, (_fullMatch, tag: string) => {
      if (matchedTier === null) {
        matchedTier = normalizeExplicitTierTag(tag);
      }
      return " ";
    })
    .replace(/\s{2,}/g, " ")
    .trim();

  return { tier: matchedTier, text: cleaned };
}

export function parseAcceptanceCriteria(markdown: string): ReadonlyArray<AcceptanceCriterion> {
  if (markdown.trim().length === 0) {
    return [];
  }

  const lines = markdown.split(/\r?\n/);
  const criteria: Array<AcceptanceCriterion> = [];
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  for (const line of lines) {
    const fenceMatch = FENCE_LINE_PATTERN.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      const fenceChar = marker[0]!;
      if (activeFenceChar === null) {
        activeFenceChar = fenceChar;
        activeFenceLen = marker.length;
        continue;
      }
      if (fenceChar === activeFenceChar && marker.length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
        continue;
      }
    }

    if (activeFenceChar !== null) {
      continue;
    }

    const match = CHECKLIST_LINE_PATTERN.exec(line);
    if (match === null) {
      continue;
    }

    const checkboxState = match[1]!;
    const rawBody = match[2]!;
    const { tier: explicitTier, text } = extractExplicitTierAndCleanText(rawBody);
    if (text.length === 0) {
      continue;
    }

    const status: AcceptanceCriterionStatus =
      checkboxState === "x" || checkboxState === "X" ? "passed" : "pending";
    const tier = explicitTier ?? inferTierFromText(text);
    criteria.push({
      id: `ac-${criteria.length + 1}`,
      text,
      status,
      tier,
    });
  }

  return criteria;
}

function extractMarkdownTitle(markdown: string): string | undefined {
  let activeFenceChar: string | null = null;
  let activeFenceLen = 0;

  for (const line of markdown.split(/\r?\n/)) {
    const fenceMatch = FENCE_LINE_PATTERN.exec(line);
    if (fenceMatch !== null) {
      const marker = fenceMatch[1]!;
      const fenceChar = marker[0]!;
      if (activeFenceChar === null) {
        activeFenceChar = fenceChar;
        activeFenceLen = marker.length;
        continue;
      }
      if (fenceChar === activeFenceChar && marker.length >= activeFenceLen) {
        activeFenceChar = null;
        activeFenceLen = 0;
        continue;
      }
    }

    if (activeFenceChar !== null) {
      continue;
    }

    const headingMatch = HEADING_LINE_PATTERN.exec(line);
    if (headingMatch !== null) {
      const heading = headingMatch[1]?.trim();
      if (heading && heading.length > 0) {
        return heading;
      }
    }
  }

  return undefined;
}

export function parseTaskContractFromPlan(
  markdown: string,
  options?: {
    readonly id?: string | undefined;
    readonly title?: string | undefined;
  },
): TaskContract {
  const id = options?.id?.trim();
  const title = options?.title?.trim() || extractMarkdownTitle(markdown);
  const criteria = parseAcceptanceCriteria(markdown);

  return {
    id: id && id.length > 0 ? id : "plan-contract",
    ...(title !== undefined && title.length > 0 ? { title } : {}),
    criteria: [...criteria],
  };
}

export function updateAcceptanceCriterionStatus(
  criteria: ReadonlyArray<AcceptanceCriterion>,
  criterionId: string,
  status: AcceptanceCriterionStatus,
  evidence?: string,
): ReadonlyArray<AcceptanceCriterion> {
  let changed = false;
  const trimmedEvidence = evidence !== undefined ? evidence.trim() : undefined;

  const next = criteria.map((criterion) => {
    if (criterion.id !== criterionId) {
      return criterion;
    }
    const nextEvidence = trimmedEvidence !== undefined ? trimmedEvidence : criterion.evidence;
    if (criterion.status === status && criterion.evidence === nextEvidence) {
      return criterion;
    }
    changed = true;
    return {
      ...criterion,
      status,
      ...(nextEvidence !== undefined ? { evidence: nextEvidence } : {}),
    };
  });

  return changed ? next : criteria;
}

export function summarizeAcceptanceCriteria(
  criteria: ReadonlyArray<AcceptanceCriterion>,
): AcceptanceCriteriaSummary {
  let passed = 0;
  let failed = 0;
  let pending = 0;

  for (const criterion of criteria) {
    if (criterion.status === "passed") {
      passed += 1;
    } else if (criterion.status === "failed") {
      failed += 1;
    } else {
      pending += 1;
    }
  }

  const total = criteria.length;
  return {
    passed,
    failed,
    pending,
    total,
    allPassed: total > 0 && passed === total,
  };
}

export function classifyVerificationGateTier(
  gate: Pick<VerificationGateCommand, "id" | "label" | "command" | "kind">,
): VerificationTier {
  if (gate.kind === "http" || gate.kind === "visual") {
    return "full_build";
  }

  const signature = `${gate.id} ${gate.label} ${gate.command}`.toLowerCase();
  if (FULL_BUILD_PATTERN.test(signature)) {
    return "full_build";
  }
  if (FAST_LINT_PATTERN.test(signature)) {
    return "fast_lint";
  }
  return "targeted_test";
}

export function orderVerificationGatesByTier<
  T extends Pick<VerificationGateCommand, "id" | "label" | "command" | "kind">,
>(gates: ReadonlyArray<T>, tiers?: ReadonlyArray<VerificationTier>): ReadonlyArray<T> {
  const allowedTiers = tiers !== undefined ? new Set(tiers) : null;
  const filtered =
    allowedTiers === null
      ? [...gates]
      : gates.filter((gate) => allowedTiers.has(classifyVerificationGateTier(gate)));

  return filtered.sort(
    (left, right) =>
      TIER_ORDER[classifyVerificationGateTier(left)] -
      TIER_ORDER[classifyVerificationGateTier(right)],
  );
}
