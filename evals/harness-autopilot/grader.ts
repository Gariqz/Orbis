import type {
  AutomationQuietHours,
  MemorySnippet,
  MessagingGatewayChannel,
  ScheduledTaskSchedule,
} from "@t3tools/contracts";
import {
  EventHookKind,
  MilestoneId,
  ProjectId,
  RunId,
  ScheduledTaskId,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  DEFAULT_AGENT_ROLES,
  DEFAULT_AUTONOMY_POLICY,
  DEFAULT_PLAN_BUILD_MODEL_PAIR,
  DEFAULT_PROJECT_MEMORY,
  DEFAULT_VERIFICATION_GATES,
  type AutonomyPolicyConfig,
  type VerificationGateCommand,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";
import {
  describeCronExpression,
  nextCronOccurrence,
  parseCronExpression,
  previewNextCronRuns,
  validateCronExpression,
} from "@t3tools/shared/cron";
import {
  buildGoalAutopilotPrompt,
  parseGoalAutopilotDirective,
  type ParsedGoalAutopilotDirective,
} from "@t3tools/shared/goalAutopilot";
import {
  exportHarnessPack,
  sanitizeAutomationRecipeForExport,
  type AutomationRecipe,
} from "@t3tools/shared/harnessPacks";
import {
  parseGatewayIncomingCommand,
  parseReminderSpec,
  type GatewayIncomingCommand,
  type ParsedReminderSpec,
} from "@t3tools/shared/messagingGateways";
import {
  extractMemoryCandidatesFromTranscript,
  formatRetrievedMemoryContext,
  formatSkillMarkdownDocument,
  redactMemorySecrets,
  type MemoryRunEvidenceSummary,
  type TranscriptMemoryMessage,
} from "@t3tools/shared/selfImprovingMemory";
import { buildBuildAutoVerifySuffix } from "@t3tools/shared/verificationGates";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../../apps/server/src/persistence/Sqlite.ts";
import * as AutomationDeliveryService from "../../apps/server/src/scheduledTasks/AutomationDeliveryService.ts";
import * as EventHookService from "../../apps/server/src/scheduledTasks/EventHookService.ts";
import {
  isInQuietHours,
  nextScheduledRunAt,
} from "../../apps/server/src/scheduledTasks/Schedule.ts";
import * as TaskBacklogService from "../../apps/server/src/scheduledTasks/TaskBacklogService.ts";
import { validateChannelOutboundUrl } from "../../apps/server/src/workspace/ChannelGatewayService.ts";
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

type CronParseCase = {
  readonly id: string;
  readonly kind: "cron_parse";
  readonly description: string;
  readonly input: {
    readonly expressions: ReadonlyArray<{
      readonly expression: string;
      readonly expectValid: boolean;
      readonly expectedNormalized?: string;
      readonly expectedDescription?: string;
      readonly expectedMinutes?: ReadonlyArray<number>;
      readonly expectedHours?: ReadonlyArray<number>;
      readonly expectedMonths?: ReadonlyArray<number>;
      readonly expectedDaysOfWeek?: ReadonlyArray<number>;
    }>;
  };
};

type CronNextCase = {
  readonly id: string;
  readonly kind: "cron_next";
  readonly description: string;
  readonly input: {
    readonly expression: string;
    readonly fromIso: string;
    readonly timeZone?: string;
    readonly count?: number;
  };
  readonly expected: {
    readonly nextIsos: ReadonlyArray<string | null>;
  };
};

type ScheduleQuietHoursCase = {
  readonly id: string;
  readonly kind: "schedule_quiet_hours";
  readonly description: string;
  readonly input: {
    readonly schedule: ScheduledTaskSchedule;
    readonly fromIso: string;
    readonly quietHours: AutomationQuietHours;
  };
  readonly expected: {
    readonly fromInQuietHours: boolean;
    readonly nextIso: string | null;
  };
};

type AutomationDeliveryHashCase = {
  readonly id: string;
  readonly kind: "automation_delivery_hash";
  readonly description: string;
  readonly input: {
    readonly summaryA: string;
    readonly summaryB: string;
  };
  readonly expected: {
    readonly expectEqual: boolean;
    readonly normalizedMustContain?: ReadonlyArray<string>;
  };
};

type AutomationDeliveryPolicyCase = {
  readonly id: string;
  readonly kind: "automation_delivery_policy";
  readonly description: string;
  readonly input: {
    readonly runs: ReadonlyArray<{
      readonly title: string;
      readonly status: "succeeded" | "failed";
      readonly summaryText: string;
      readonly notifyOnlyOnAction?: boolean;
      readonly suppressIfUnchanged?: boolean;
      readonly usePreviousHash?: boolean;
      readonly lastRunStatus?: string | null;
      readonly expectedSuppressedReason: string | null;
      readonly expectedDeliveredTargets: ReadonlyArray<string>;
    }>;
  };
};

type ChannelOutboundUrlCase = {
  readonly id: string;
  readonly kind: "channel_outbound_url";
  readonly description: string;
  readonly input: {
    readonly checks: ReadonlyArray<{
      readonly url: string;
      readonly channel: MessagingGatewayChannel;
      readonly expectedUrl: string | null;
    }>;
  };
};

type EventHookSecurityCase = {
  readonly id: string;
  readonly kind: "event_hook_security";
  readonly description: string;
  readonly input: {
    readonly promptTemplate: string;
    readonly injectedSummary: string;
  };
  readonly expected: {
    readonly mustContain: ReadonlyArray<string>;
    readonly mustNotContain: ReadonlyArray<string>;
    readonly exactClosingTagCount: number;
    readonly recursiveSuppressedCount: number;
    readonly normalDispatchedCount: number;
  };
};

type GatewayCommandCase = {
  readonly id: string;
  readonly kind: "gateway_command";
  readonly description: string;
  readonly input: {
    readonly checks: ReadonlyArray<{
      readonly text: string;
      readonly expectedCommand: GatewayIncomingCommand | null;
      readonly nowIso?: string;
      readonly expectedReminder?: ParsedReminderSpec;
    }>;
  };
};

type HarnessPackRecipeSanitizeCase = {
  readonly id: string;
  readonly kind: "harness_pack_recipe_sanitize";
  readonly description: string;
  readonly input: {
    readonly recipe: AutomationRecipe;
    readonly forbiddenSubstrings: ReadonlyArray<string>;
  };
  readonly expected: {
    readonly mustContain: ReadonlyArray<string>;
    readonly expectedUrl?: string;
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
  | MemorySkillExtractionCase
  | CronParseCase
  | CronNextCase
  | ScheduleQuietHoursCase
  | AutomationDeliveryHashCase
  | AutomationDeliveryPolicyCase
  | ChannelOutboundUrlCase
  | EventHookSecurityCase
  | GatewayCommandCase
  | HarnessPackRecipeSanitizeCase;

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
const SYNTHETIC_SLACK_TOKEN = ["xo", "xb-1234567890-1234567890123-abcDEF1234567890"].join("");
const SYNTHETIC_OPENAI_TOKEN = ["s", "k-proj1234567890abcdef123456"].join("");
const SYNTHETIC_GITHUB_TOKEN = ["gh", "p_1234567890abcdef1234567890abcdef1234"].join("");

function expandSyntheticTokens(value: string): string {
  return value
    .replaceAll("{{FAKE_DISCORD_TOKEN}}", SYNTHETIC_DISCORD_TOKEN)
    .replaceAll("{{FAKE_SLACK_TOKEN}}", SYNTHETIC_SLACK_TOKEN)
    .replaceAll("{{FAKE_OPENAI_TOKEN}}", SYNTHETIC_OPENAI_TOKEN)
    .replaceAll("{{FAKE_GITHUB_TOKEN}}", SYNTHETIC_GITHUB_TOKEN);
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

function gradeCronParse(testCase: CronParseCase): string | null {
  for (const item of testCase.input.expressions) {
    const parsed = parseCronExpression(item.expression);
    const validationError = validateCronExpression(item.expression);
    if (parsed.ok !== item.expectValid) {
      return `parseCronExpression(${JSON.stringify(item.expression)}) expected ok=${item.expectValid}, got ok=${parsed.ok}`;
    }
    if ((validationError === null) !== item.expectValid) {
      return `validateCronExpression(${JSON.stringify(item.expression)}) mismatch with expectValid=${item.expectValid}: ${validationError}`;
    }
    if (!parsed.ok) continue;

    if (
      item.expectedNormalized !== undefined &&
      parsed.value.normalized !== item.expectedNormalized
    ) {
      return `Expected normalized ${JSON.stringify(item.expectedNormalized)}, got ${JSON.stringify(parsed.value.normalized)}`;
    }
    if (item.expectedDescription !== undefined) {
      const desc = describeCronExpression(item.expression);
      if (desc !== item.expectedDescription) {
        return `Expected description ${JSON.stringify(item.expectedDescription)}, got ${JSON.stringify(desc)}`;
      }
    }
    if (item.expectedMinutes !== undefined) {
      const actual = [...parsed.value.minutes].toSorted((a, b) => a - b);
      if (JSON.stringify(actual) !== JSON.stringify(item.expectedMinutes)) {
        return `Expected minutes ${JSON.stringify(item.expectedMinutes)}, got ${JSON.stringify(actual)}`;
      }
    }
    if (item.expectedHours !== undefined) {
      const actual = [...parsed.value.hours].toSorted((a, b) => a - b);
      if (JSON.stringify(actual) !== JSON.stringify(item.expectedHours)) {
        return `Expected hours ${JSON.stringify(item.expectedHours)}, got ${JSON.stringify(actual)}`;
      }
    }
    if (item.expectedMonths !== undefined) {
      const actual = [...parsed.value.months].toSorted((a, b) => a - b);
      if (JSON.stringify(actual) !== JSON.stringify(item.expectedMonths)) {
        return `Expected months ${JSON.stringify(item.expectedMonths)}, got ${JSON.stringify(actual)}`;
      }
    }
    if (item.expectedDaysOfWeek !== undefined) {
      const actual = [...parsed.value.daysOfWeek].toSorted((a, b) => a - b);
      if (JSON.stringify(actual) !== JSON.stringify(item.expectedDaysOfWeek)) {
        return `Expected daysOfWeek ${JSON.stringify(item.expectedDaysOfWeek)}, got ${JSON.stringify(actual)}`;
      }
    }
  }
  return null;
}

function gradeCronNext(testCase: CronNextCase): string | null {
  const fromMs = Date.parse(testCase.input.fromIso);
  const count = testCase.input.count ?? 1;
  const actualIsos: Array<string | null> =
    count > 1
      ? previewNextCronRuns(testCase.input.expression, count, fromMs, testCase.input.timeZone).map(
          (ms) => DateTime.formatIso(DateTime.makeUnsafe(ms)),
        )
      : [
          (() => {
            const ms = nextCronOccurrence(
              testCase.input.expression,
              fromMs,
              testCase.input.timeZone,
            );
            return ms === null ? null : DateTime.formatIso(DateTime.makeUnsafe(ms));
          })(),
        ];

  if (JSON.stringify(actualIsos) !== JSON.stringify(testCase.expected.nextIsos)) {
    return `Expected ${JSON.stringify(testCase.expected.nextIsos)}, got ${JSON.stringify(actualIsos)}`;
  }
  return null;
}

function gradeScheduleQuietHours(testCase: ScheduleQuietHoursCase): string | null {
  const from = DateTime.makeUnsafe(testCase.input.fromIso);
  const inQuiet = isInQuietHours(from, testCase.input.quietHours);
  if (inQuiet !== testCase.expected.fromInQuietHours) {
    return `isInQuietHours expected ${testCase.expected.fromInQuietHours}, got ${inQuiet}`;
  }
  const next = nextScheduledRunAt(testCase.input.schedule, from, testCase.input.quietHours);
  const nextIso = next === null ? null : DateTime.formatIso(DateTime.toUtc(next));
  if (nextIso !== testCase.expected.nextIso) {
    return `nextScheduledRunAt expected ${JSON.stringify(testCase.expected.nextIso)}, got ${JSON.stringify(nextIso)}`;
  }
  return null;
}

function gradeAutomationDeliveryHash(testCase: AutomationDeliveryHashCase): string | null {
  const normA = AutomationDeliveryService.normalizeSummaryForDeliveryHash(testCase.input.summaryA);
  const hashA = AutomationDeliveryService.computeDeliveryHash(testCase.input.summaryA);
  const hashB = AutomationDeliveryService.computeDeliveryHash(testCase.input.summaryB);
  const actualEqual = hashA === hashB;
  if (actualEqual !== testCase.expected.expectEqual) {
    return `Expected hash equality=${testCase.expected.expectEqual}, got ${actualEqual} (${hashA} vs ${hashB})`;
  }
  if (testCase.expected.normalizedMustContain) {
    return assertSubstrings(normA, testCase.expected.normalizedMustContain, []);
  }
  return null;
}

const gradeAutomationDeliveryPolicy = Effect.fn(
  "HarnessAutopilotGrader.gradeAutomationDeliveryPolicy",
)(function* (testCase: AutomationDeliveryPolicyCase) {
  const layer = AutomationDeliveryService.makeLayerForTest({
    deliverChannelMessage: () => Effect.succeed({ delivered: true }),
  });

  return yield* Effect.gen(function* () {
    const svc = yield* AutomationDeliveryService.AutomationDeliveryService;
    let previousHash: string | null = null;
    for (let i = 0; i < testCase.input.runs.length; i += 1) {
      const run = testCase.input.runs[i]!;
      const result: AutomationDeliveryService.DeliverRunOutcomeResult =
        yield* svc.deliverRunOutcome({
          taskId: ScheduledTaskId.make(`eval-delivery-${i}`),
          title: run.title,
          status: run.status,
          summaryText: run.summaryText,
          delivery: {
            targets: [{ kind: "channel", channel: "slack", conversationId: "C123" }],
            ...(run.notifyOnlyOnAction !== undefined
              ? { notifyOnlyOnAction: run.notifyOnlyOnAction }
              : {}),
            ...(run.suppressIfUnchanged !== undefined
              ? { suppressIfUnchanged: run.suppressIfUnchanged }
              : {}),
          },
          lastDeliveryHash: run.usePreviousHash ? previousHash : null,
          ...(run.lastRunStatus !== undefined ? { lastRunStatus: run.lastRunStatus } : {}),
        });
      previousHash = result.nextHash;
      const actualSuppressed = result.suppressedReason ?? null;
      if (actualSuppressed !== run.expectedSuppressedReason) {
        return `Run ${i} (${run.title}) expected suppressedReason=${String(run.expectedSuppressedReason)}, got ${String(actualSuppressed)}`;
      }
      const actualTargets = result.deliveredTargets.join(",");
      const expectedTargets = run.expectedDeliveredTargets.join(",");
      if (actualTargets !== expectedTargets) {
        return `Run ${i} (${run.title}) expected deliveredTargets=[${expectedTargets}], got [${actualTargets}]`;
      }
    }
    return null;
  }).pipe(Effect.provide(layer));
});

function gradeChannelOutboundUrl(testCase: ChannelOutboundUrlCase): string | null {
  for (const check of testCase.input.checks) {
    const actual = validateChannelOutboundUrl(check.url, check.channel);
    if (actual !== check.expectedUrl) {
      return `validateChannelOutboundUrl(${check.url}, ${check.channel}) expected ${JSON.stringify(check.expectedUrl)}, got ${JSON.stringify(actual)}`;
    }
  }
  return null;
}

const gradeEventHookSecurity = Effect.fn("HarnessAutopilotGrader.gradeEventHookSecurity")(
  function* (testCase: EventHookSecurityCase) {
    const sqlLayer = SqlitePersistence.layerMemory;
    const backlogLayer = TaskBacklogService.makeLayerForTest().pipe(Layer.provideMerge(sqlLayer));
    const serviceLayer = EventHookService.layer.pipe(
      Layer.provideMerge(Layer.mergeAll(sqlLayer, backlogLayer)),
    );

    return yield* Effect.gen(function* () {
      const hooks = yield* EventHookService.EventHookService;
      const sql = yield* SqlClient.SqlClient;
      const projectId = ProjectId.make("proj-eval-hook-sec");

      yield* hooks.upsert({
        projectId,
        kind: EventHookKind.make("issue.assigned"),
        enabled: true,
        promptTemplate: TrimmedNonEmptyString.make(testCase.input.promptTemplate),
      });
      yield* hooks.upsert({
        projectId,
        kind: EventHookKind.make("pr.ci_failed"),
        enabled: true,
        promptTemplate: TrimmedNonEmptyString.make("Fix CI #{{prNumber}}"),
      });
      yield* hooks.upsert({
        projectId,
        kind: EventHookKind.make("run.settled"),
        enabled: true,
        promptTemplate: TrimmedNonEmptyString.make("Follow up {{threadId}}"),
      });

      const escapedItems = yield* hooks.handleEvent({
        kind: "issue.assigned",
        projectId,
        eventId: "eval-escape-1",
        summary: testCase.input.injectedSummary,
      });
      if (escapedItems.length !== 1) {
        return `Expected 1 escaped hook item, got ${escapedItems.length}`;
      }
      const prompt = escapedItems[0]!.prompt;
      const substringError = assertSubstrings(
        prompt,
        testCase.expected.mustContain,
        testCase.expected.mustNotContain,
      );
      if (substringError !== null) {
        return substringError;
      }
      const rawClosingMatches = prompt.match(/<\/untrusted_event\s*>/gi) ?? [];
      if (rawClosingMatches.length !== testCase.expected.exactClosingTagCount) {
        return `Expected ${testCase.expected.exactClosingTagCount} unescaped closing tag(s), found ${rawClosingMatches.length}`;
      }

      const launched = yield* hooks.handleEvent({
        kind: "pr.ci_failed",
        projectId,
        eventId: "eval-ci-1",
        prNumber: 101,
      });
      if (launched.length !== 1) {
        return `Expected 1 launched pr.ci_failed item, got ${launched.length}`;
      }
      const hookThreadId = ThreadId.make("thread-eval-hook-child");
      yield* sql`
        UPDATE task_backlog_items
        SET thread_id = ${hookThreadId}
        WHERE id = ${launched[0]!.id}
      `;

      const suppressedThread = yield* hooks.handleEvent({
        id: MilestoneId.make("eval-m-rec-1"),
        type: "thread.run_settled",
        occurredAt: "2026-12-20T03:00:00.000Z",
        projectId,
        threadId: hookThreadId,
        parentThreadId: null,
        actor: { type: "agent" },
        isSubagentChild: false,
        runId: RunId.make("eval-run-rec-1"),
        outcome: "completed",
      });
      const suppressedDepth = yield* hooks.handleEvent({
        kind: "run.settled",
        projectId,
        eventId: "eval-depth-1",
        threadId: ThreadId.make("thread-eval-depth"),
        hookChainDepth: 1,
      });
      const suppressedMetaDepth = yield* hooks.handleEvent({
        kind: "run.settled",
        projectId,
        eventId: "eval-depth-2",
        threadId: ThreadId.make("thread-eval-meta-depth"),
        metadata: { hookChainDepth: 2 },
      });
      const totalSuppressed =
        suppressedThread.length + suppressedDepth.length + suppressedMetaDepth.length;
      if (totalSuppressed !== testCase.expected.recursiveSuppressedCount) {
        return `Expected ${testCase.expected.recursiveSuppressedCount} recursive dispatches, got ${totalSuppressed}`;
      }

      const normalRun = yield* hooks.handleEvent({
        id: MilestoneId.make("eval-m-normal-1"),
        type: "thread.run_settled",
        occurredAt: "2026-12-20T03:01:00.000Z",
        projectId,
        threadId: ThreadId.make("thread-eval-normal"),
        parentThreadId: null,
        actor: { type: "agent" },
        isSubagentChild: false,
        runId: RunId.make("eval-run-normal-1"),
        outcome: "completed",
      });
      if (normalRun.length !== testCase.expected.normalDispatchedCount) {
        return `Expected ${testCase.expected.normalDispatchedCount} normal dispatch(es), got ${normalRun.length}`;
      }
      return null;
    }).pipe(
      Effect.provide(serviceLayer),
      Effect.catch((cause) => Effect.succeed(`EventHookService failed: ${String(cause)}`)),
    );
  },
);

function gradeGatewayCommand(testCase: GatewayCommandCase): string | null {
  for (const check of testCase.input.checks) {
    const actualCmd = parseGatewayIncomingCommand(check.text);
    if (JSON.stringify(actualCmd) !== JSON.stringify(check.expectedCommand)) {
      return `parseGatewayIncomingCommand(${JSON.stringify(check.text)}) expected ${JSON.stringify(check.expectedCommand)}, got ${JSON.stringify(actualCmd)}`;
    }
    if (check.expectedReminder !== undefined) {
      const nowMs = Date.parse(check.nowIso ?? "2026-12-20T06:00:00.000Z");
      const actualReminder = parseReminderSpec(check.text, nowMs);
      if (JSON.stringify(actualReminder) !== JSON.stringify(check.expectedReminder)) {
        return `parseReminderSpec(${JSON.stringify(check.text)}) expected ${JSON.stringify(check.expectedReminder)}, got ${JSON.stringify(actualReminder)}`;
      }
    }
  }
  return null;
}

function expandRecipeTokens(recipe: AutomationRecipe): AutomationRecipe {
  const expandedSchedule =
    recipe.schedule?.type === "url_watch"
      ? {
          ...recipe.schedule,
          url: expandSyntheticTokens(recipe.schedule.url),
          ...(recipe.schedule.extractPath !== undefined
            ? { extractPath: expandSyntheticTokens(recipe.schedule.extractPath) }
            : {}),
          ...(recipe.schedule.extractRegex !== undefined
            ? { extractRegex: expandSyntheticTokens(recipe.schedule.extractRegex) }
            : {}),
        }
      : recipe.schedule;

  return {
    ...recipe,
    id: TrimmedNonEmptyString.make(expandSyntheticTokens(recipe.id)),
    name: TrimmedNonEmptyString.make(expandSyntheticTokens(recipe.name)),
    description: expandSyntheticTokens(recipe.description),
    promptTemplate: TrimmedNonEmptyString.make(expandSyntheticTokens(recipe.promptTemplate)),
    ...(expandedSchedule !== undefined ? { schedule: expandedSchedule } : {}),
    ...(recipe.preCheck !== undefined
      ? {
          preCheck: {
            ...recipe.preCheck,
            ...(recipe.preCheck.command !== undefined
              ? { command: expandSyntheticTokens(recipe.preCheck.command) }
              : {}),
          },
        }
      : {}),
  };
}

function gradeHarnessPackRecipeSanitize(testCase: HarnessPackRecipeSanitizeCase): string | null {
  const rawRecipe = expandRecipeTokens(testCase.input.recipe);
  const sanitized = sanitizeAutomationRecipeForExport(rawRecipe);
  const pack = exportHarnessPack({
    name: "Eval Automation Pack",
    settings: {
      agentRoles: [...DEFAULT_AGENT_ROLES],
      verificationGates: DEFAULT_VERIFICATION_GATES,
      planBuildModelPair: DEFAULT_PLAN_BUILD_MODEL_PAIR,
      projectMemory: DEFAULT_PROJECT_MEMORY,
    },
    automationRecipes: [rawRecipe],
    nowIso: "2026-12-20T00:00:00.000Z",
  });

  if (testCase.expected.expectedUrl !== undefined) {
    if (sanitized.schedule?.type !== "url_watch") {
      return `Expected sanitized url_watch schedule, got ${sanitized.schedule?.type}`;
    }
    if (sanitized.schedule.url !== testCase.expected.expectedUrl) {
      return `Expected sanitized url ${JSON.stringify(testCase.expected.expectedUrl)}, got ${JSON.stringify(sanitized.schedule.url)}`;
    }
  }

  const serialized = JSON.stringify({ sanitized, exported: pack.automationRecipes?.[0] });
  return assertSubstrings(
    serialized,
    testCase.expected.mustContain,
    testCase.input.forbiddenSubstrings.map(expandSyntheticTokens),
  );
}

const evaluateCaseEffect = Effect.fn("HarnessAutopilotGrader.evaluateCaseEffect")(function* (
  testCase: HarnessAutopilotCase,
) {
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
    case "cron_parse":
      return gradeCronParse(testCase);
    case "cron_next":
      return gradeCronNext(testCase);
    case "schedule_quiet_hours":
      return gradeScheduleQuietHours(testCase);
    case "automation_delivery_hash":
      return gradeAutomationDeliveryHash(testCase);
    case "automation_delivery_policy":
      return yield* gradeAutomationDeliveryPolicy(testCase);
    case "channel_outbound_url":
      return gradeChannelOutboundUrl(testCase);
    case "event_hook_security":
      return yield* gradeEventHookSecurity(testCase);
    case "gateway_command":
      return gradeGatewayCommand(testCase);
    case "harness_pack_recipe_sanitize":
      return gradeHarnessPackRecipeSanitize(testCase);
  }
});

export const gradeCasesEffect = Effect.fn("HarnessAutopilotGrader.gradeCasesEffect")(function* (
  cases: ReadonlyArray<HarnessAutopilotCase>,
) {
  const failures: Array<HarnessAutopilotFailure> = [];
  let passed = 0;

  for (const testCase of cases) {
    const failureReason = yield* evaluateCaseEffect(testCase);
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
  } satisfies HarnessAutopilotGradeReport;
});

export function parseCasesNdjson(ndjsonText: string): ReadonlyArray<HarnessAutopilotCase> {
  return ndjsonText
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as HarnessAutopilotCase);
}
