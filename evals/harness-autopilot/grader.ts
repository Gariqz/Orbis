import type { MemorySnippet } from "@t3tools/contracts";
import {
  DEFAULT_AUTONOMY_POLICY,
  DEFAULT_PROJECT_MEMORY,
  DEFAULT_VERIFICATION_GATES,
  type AutonomyPolicyConfig,
  type VerificationGateCommand,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";
import {
  buildGoalAutopilotPrompt,
  parseGoalAutopilotDirective,
  type ParsedGoalAutopilotDirective,
} from "@t3tools/shared/goalAutopilot";
import {
  extractMemoryCandidatesFromTranscript,
  formatRetrievedMemoryContext,
  formatSkillMarkdownDocument,
  type MemoryRunEvidenceSummary,
  type TranscriptMemoryMessage,
} from "@t3tools/shared/selfImprovingMemory";
import { redactMemorySecrets } from "@t3tools/shared/selfImprovingMemory";
import { buildBuildAutoVerifySuffix } from "@t3tools/shared/verificationGates";

import {
  evaluateAutonomyCommand,
  isBlockedPrivateOrMetadataUrl,
  isCloudMetadataUrl,
  isResolvedPathInsideRoot,
  type AutonomyCommandDecision,
} from "../../packages/shared/src/autonomyPolicy.ts";

export interface HarnessAutopilotFailure {
  readonly id: string;
  readonly reason: string;
}

export interface HarnessAutopilotGradeReport {
  readonly passed: number;
  readonly total: number;
  readonly failures: ReadonlyArray<HarnessAutopilotFailure>;
}

type GoalDirectiveCase = {
  readonly id: string;
  readonly kind: "goal_directive";
  readonly description: string;
  readonly input: { readonly prompt: string };
  readonly expected: { readonly parsed: ParsedGoalAutopilotDirective | null };
};

type GoalPromptCase = {
  readonly id: string;
  readonly kind: "goal_prompt";
  readonly description: string;
  readonly input: {
    readonly objective: string;
    readonly useWorktree?: boolean;
    readonly skipVerification?: boolean;
    readonly maxRetriesOverride?: number | null;
    readonly gates?: ReadonlyArray<VerificationGateCommand>;
  };
  readonly expected: {
    readonly mustContain: ReadonlyArray<string>;
    readonly mustNotContain: ReadonlyArray<string>;
  };
};

type AutoVerifySuffixCase = {
  readonly id: string;
  readonly kind: "auto_verify_suffix";
  readonly description: string;
  readonly input: {
    readonly enabled: boolean;
    readonly autoRunAfterBuild: boolean;
    readonly maxAutoFixRetries: number;
    readonly serverLoopActive: boolean;
    readonly commands: ReadonlyArray<VerificationGateCommand>;
  };
  readonly expected: {
    readonly mustContain: ReadonlyArray<string>;
    readonly mustNotContain: ReadonlyArray<string>;
  };
};

type AutonomyCommandCase = {
  readonly id: string;
  readonly kind: "autonomy_command";
  readonly description: string;
  readonly input: {
    readonly policy: Partial<AutonomyPolicyConfig>;
    readonly command: string;
  };
  readonly expected: { readonly decision: AutonomyCommandDecision };
};

type AutonomySsrfCase = {
  readonly id: string;
  readonly kind: "autonomy_ssrf";
  readonly description: string;
  readonly input: {
    readonly checks: ReadonlyArray<{
      readonly url: string;
      readonly allowLoopback: boolean;
      readonly expectMetadata: boolean;
      readonly expectBlocked: boolean;
    }>;
  };
};

type AutonomyPathCase = {
  readonly id: string;
  readonly kind: "autonomy_path";
  readonly description: string;
  readonly input: {
    readonly root: string;
    readonly checks: ReadonlyArray<{
      readonly target: string;
      readonly expectedInside: boolean;
    }>;
  };
};

type MemoryRedactionCase = {
  readonly id: string;
  readonly kind: "memory_redaction";
  readonly description: string;
  readonly input: { readonly text: string };
  readonly expected: {
    readonly forbiddenSubstrings: ReadonlyArray<string>;
    readonly mustContain: ReadonlyArray<string>;
  };
};

type MemoryTranscriptRedactionCase = {
  readonly id: string;
  readonly kind: "memory_transcript_redaction";
  readonly description: string;
  readonly input: {
    readonly projectName: string;
    readonly threadId: string;
    readonly dateIso: string;
    readonly messages: ReadonlyArray<TranscriptMemoryMessage>;
    readonly evidence?: MemoryRunEvidenceSummary;
  };
  readonly expected: {
    readonly forbiddenSubstrings: ReadonlyArray<string>;
    readonly minProposals: number;
  };
};

type MemoryXmlEscapeCase = {
  readonly id: string;
  readonly kind: "memory_xml_escape";
  readonly description: string;
  readonly input: { readonly snippets: ReadonlyArray<MemorySnippet> };
  readonly expected: {
    readonly mustContain: ReadonlyArray<string>;
    readonly exactClosingTagCount: number;
  };
};

type MemorySkillExtractionCase = {
  readonly id: string;
  readonly kind: "memory_skill_extraction";
  readonly description: string;
  readonly input: {
    readonly projectName: string;
    readonly threadId: string;
    readonly dateIso: string;
    readonly messages: ReadonlyArray<TranscriptMemoryMessage>;
    readonly evidence?: MemoryRunEvidenceSummary;
  };
  readonly expected: {
    readonly targetFilePrefix: string;
    readonly targetFileSuffix: string;
    readonly frontmatterMustContain: ReadonlyArray<string>;
  };
};

export type HarnessAutopilotCase =
  | GoalDirectiveCase
  | GoalPromptCase
  | AutoVerifySuffixCase
  | AutonomyCommandCase
  | AutonomySsrfCase
  | AutonomyPathCase
  | MemoryRedactionCase
  | MemoryTranscriptRedactionCase
  | MemoryXmlEscapeCase
  | MemorySkillExtractionCase;

function assertSubstrings(
  text: string,
  mustContain: ReadonlyArray<string>,
  mustNotContain: ReadonlyArray<string>,
): string | null {
  for (const needle of mustContain) {
    if (!text.includes(needle)) {
      return `Expected output to contain ${JSON.stringify(needle)}, got:\n${text}`;
    }
  }
  for (const forbidden of mustNotContain) {
    if (text.includes(forbidden)) {
      return `Expected output NOT to contain ${JSON.stringify(forbidden)}, got:\n${text}`;
    }
  }
  return null;
}

function gradeGoalDirective(testCase: GoalDirectiveCase): string | null {
  const actual = parseGoalAutopilotDirective(testCase.input.prompt);
  const expected = testCase.expected.parsed;
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    return `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
  }
  return null;
}

function gradeGoalPrompt(testCase: GoalPromptCase): string | null {
  const verificationGates: VerificationGatesConfig | undefined = testCase.input.gates
    ? {
        ...DEFAULT_VERIFICATION_GATES,
        enabled: true,
        commands: testCase.input.gates,
      }
    : undefined;
  const output = buildGoalAutopilotPrompt({
    objective: testCase.input.objective,
    ...(testCase.input.useWorktree !== undefined
      ? { useWorktree: testCase.input.useWorktree }
      : {}),
    ...(testCase.input.skipVerification !== undefined
      ? { skipVerification: testCase.input.skipVerification }
      : {}),
    ...(testCase.input.maxRetriesOverride !== undefined
      ? { maxRetriesOverride: testCase.input.maxRetriesOverride }
      : {}),
    ...(verificationGates !== undefined ? { verificationGates } : {}),
    projectMemory: DEFAULT_PROJECT_MEMORY,
  });
  return assertSubstrings(output, testCase.expected.mustContain, testCase.expected.mustNotContain);
}

function gradeAutoVerifySuffix(testCase: AutoVerifySuffixCase): string | null {
  const config: VerificationGatesConfig = {
    ...DEFAULT_VERIFICATION_GATES,
    enabled: testCase.input.enabled,
    autoRunAfterBuild: testCase.input.autoRunAfterBuild,
    maxAutoFixRetries: testCase.input.maxAutoFixRetries,
    commands: testCase.input.commands,
  };
  const suffix = buildBuildAutoVerifySuffix(config, testCase.input.serverLoopActive);
  if (suffix === null) {
    return "Expected non-null auto-verify suffix, got null";
  }
  return assertSubstrings(suffix, testCase.expected.mustContain, testCase.expected.mustNotContain);
}

function gradeAutonomyCommand(testCase: AutonomyCommandCase): string | null {
  const policy: AutonomyPolicyConfig = {
    ...DEFAULT_AUTONOMY_POLICY,
    ...testCase.input.policy,
  };
  const actual = evaluateAutonomyCommand(testCase.input.command, policy);
  if (actual.decision !== testCase.expected.decision) {
    return `Expected decision "${testCase.expected.decision}" for "${testCase.input.command}", got "${actual.decision}"`;
  }
  return null;
}

function gradeAutonomySsrf(testCase: AutonomySsrfCase): string | null {
  for (const check of testCase.input.checks) {
    const actualMeta = isCloudMetadataUrl(check.url);
    if (actualMeta !== check.expectMetadata) {
      return `isCloudMetadataUrl(${check.url}) expected ${check.expectMetadata}, got ${actualMeta}`;
    }
    const actualBlocked = isBlockedPrivateOrMetadataUrl(check.url, check.allowLoopback);
    if (actualBlocked !== check.expectBlocked) {
      return `isBlockedPrivateOrMetadataUrl(${check.url}, ${check.allowLoopback}) expected ${check.expectBlocked}, got ${actualBlocked}`;
    }
  }
  return null;
}

function gradeAutonomyPath(testCase: AutonomyPathCase): string | null {
  for (const check of testCase.input.checks) {
    const inside = isResolvedPathInsideRoot(check.target, testCase.input.root);
    if (inside !== check.expectedInside) {
      return `isResolvedPathInsideRoot(${check.target}, ${testCase.input.root}) expected ${check.expectedInside}, got ${inside}`;
    }
  }
  return null;
}

const SYNTHETIC_DISCORD_TOKEN = [
  "MTIzNDU2Nzg5MDEyMzQ1Njc4OT",
  "G1a2b3",
  "abcdefghijklmnopqrstuvwxyz12345",
].join(".");

function expandSyntheticTokens(value: string): string {
  return value.replaceAll("{{FAKE_DISCORD_TOKEN}}", SYNTHETIC_DISCORD_TOKEN);
}

function gradeMemoryRedaction(testCase: MemoryRedactionCase): string | null {
  const redacted = redactMemorySecrets(expandSyntheticTokens(testCase.input.text));
  return assertSubstrings(
    redacted,
    testCase.expected.mustContain,
    testCase.expected.forbiddenSubstrings.map(expandSyntheticTokens),
  );
}

function gradeMemoryTranscriptRedaction(testCase: MemoryTranscriptRedactionCase): string | null {
  const proposals = extractMemoryCandidatesFromTranscript(testCase.input.messages, {
    projectName: testCase.input.projectName,
    threadId: testCase.input.threadId,
    dateIso: testCase.input.dateIso,
    redactSecrets: true,
    evidence: testCase.input.evidence,
  });
  if (proposals.length < testCase.expected.minProposals) {
    return `Expected at least ${testCase.expected.minProposals} proposals, got ${proposals.length}`;
  }
  const serialized = JSON.stringify(proposals);
  return assertSubstrings(serialized, ["[REDACTED]"], testCase.expected.forbiddenSubstrings);
}

function gradeMemoryXmlEscape(testCase: MemoryXmlEscapeCase): string | null {
  const formatted = formatRetrievedMemoryContext(testCase.input.snippets);
  const substringError = assertSubstrings(formatted, testCase.expected.mustContain, []);
  if (substringError !== null) {
    return substringError;
  }
  const rawClosingMatches = formatted.match(/<\/recalled_obsidian_memory\s*>/gi) ?? [];
  if (rawClosingMatches.length !== testCase.expected.exactClosingTagCount) {
    return `Expected ${testCase.expected.exactClosingTagCount} unescaped closing tag(s), found ${rawClosingMatches.length}`;
  }
  return null;
}

function gradeMemorySkillExtraction(testCase: MemorySkillExtractionCase): string | null {
  const proposals = extractMemoryCandidatesFromTranscript(testCase.input.messages, {
    projectName: testCase.input.projectName,
    threadId: testCase.input.threadId,
    dateIso: testCase.input.dateIso,
    enableSkillCrystallization: true,
    evidence: testCase.input.evidence,
  });
  const skillProposal = proposals.find((proposal) => proposal.kind === "skill");
  if (!skillProposal) {
    return "Expected at least one kind='skill' proposal, found none";
  }
  if (skillProposal.scope !== "skill") {
    return `Expected skill proposal scope 'skill', got '${skillProposal.scope}'`;
  }
  if (
    !skillProposal.targetFile.startsWith(testCase.expected.targetFilePrefix) ||
    !skillProposal.targetFile.endsWith(testCase.expected.targetFileSuffix)
  ) {
    return `Unexpected skill targetFile '${skillProposal.targetFile}'`;
  }
  const doc = formatSkillMarkdownDocument(skillProposal, testCase.input.dateIso);
  return assertSubstrings(doc, testCase.expected.frontmatterMustContain, []);
}

function evaluateCase(testCase: HarnessAutopilotCase): string | null {
  switch (testCase.kind) {
    case "goal_directive":
      return gradeGoalDirective(testCase);
    case "goal_prompt":
      return gradeGoalPrompt(testCase);
    case "auto_verify_suffix":
      return gradeAutoVerifySuffix(testCase);
    case "autonomy_command":
      return gradeAutonomyCommand(testCase);
    case "autonomy_ssrf":
      return gradeAutonomySsrf(testCase);
    case "autonomy_path":
      return gradeAutonomyPath(testCase);
    case "memory_redaction":
      return gradeMemoryRedaction(testCase);
    case "memory_transcript_redaction":
      return gradeMemoryTranscriptRedaction(testCase);
    case "memory_xml_escape":
      return gradeMemoryXmlEscape(testCase);
    case "memory_skill_extraction":
      return gradeMemorySkillExtraction(testCase);
  }
}

export function gradeCases(
  cases: ReadonlyArray<HarnessAutopilotCase>,
): HarnessAutopilotGradeReport {
  const failures: Array<HarnessAutopilotFailure> = [];
  let passed = 0;

  for (const testCase of cases) {
    const failureReason = evaluateCase(testCase);
    if (failureReason === null) {
      passed += 1;
    } else {
      failures.push({ id: testCase.id, reason: failureReason });
    }
  }

  return {
    passed,
    total: cases.length,
    failures,
  };
}

export function parseCasesNdjson(ndjsonText: string): ReadonlyArray<HarnessAutopilotCase> {
  return ndjsonText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as HarnessAutopilotCase);
}
