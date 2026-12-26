import {
  resolveIdleCompaction,
  type ModelSelection,
  type OrchestrationV2ProviderTurn,
  type OrchestrationV2ProviderTurnTokenUsage,
  type OrchestrationV2ProviderThread,
  type ServerProvider,
  type ServerSettings,
  type ThreadTokenUsageSnapshot,
} from "@t3tools/contracts";
import {
  CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
  COMPACTION_SUGGESTION_MIN_TOKENS,
  isClaudeResumeCompactionQuestion,
} from "@t3tools/shared/claudeCompaction";
import * as DateTime from "effect/DateTime";

import { resolvePendingHandoff } from "../handoff.ts";
import type { ThreadStructure, ThreadStructureTurnItem } from "./models.ts";

// Fallback TTL: Claude's 1h cache plus slack.
const CLAUDE_RESUME_COMPACTION_FALLBACK_MS = 70 * 60_000;

const textEncoder = new TextEncoder();

export interface ContextSourceBreakdown {
  readonly instructions: number;
  readonly memoryAndSkills: number;
  readonly handoff: number;
  readonly toolOutputs: number;
  readonly conversation: number;
}

export type ContextRotRisk = "low" | "elevated" | "high";

export interface ClassifyContextRotRiskInput {
  readonly sourceBreakdown?: ContextSourceBreakdown | null | undefined;
  readonly cacheHitPercent?: number | null | undefined;
  readonly previousCacheHitPercent?: number | null | undefined;
  readonly isActiveSession?: boolean | undefined;
  readonly failedRetryCount?: number | undefined;
}

export interface DeriveContextWindowOptions {
  readonly previousUsage?: OrchestrationV2ProviderTurnTokenUsage | null | undefined;
  readonly previousCacheHitPercent?: number | null | undefined;
  readonly sourceBreakdown?: ContextSourceBreakdown | undefined;
  readonly isActiveSession?: boolean | undefined;
  readonly failedRetryCount?: number | undefined;
}

// A typed `/compact`, with or without instructions, is already the compaction. Queueing a
// bare one ahead of it would run an uninstructed compaction first and charge for two.
export const COMPACT_COMMAND_PATTERN = /^\/compact(?:\s|$)/i;

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function computeCacheHitPercent(
  cachedInputTokens: number | null | undefined,
  inputTokens: number | null | undefined,
): number | null {
  if (
    typeof cachedInputTokens !== "number" ||
    !Number.isFinite(cachedInputTokens) ||
    typeof inputTokens !== "number" ||
    !Number.isFinite(inputTokens) ||
    inputTokens <= 0 ||
    cachedInputTokens < 0
  ) {
    return null;
  }
  return Math.round(Math.min(100, Math.max(0, (cachedInputTokens / inputTokens) * 100)));
}

export function classifyContextRotRisk(input: ClassifyContextRotRiskInput): ContextRotRisk {
  const breakdown = input.sourceBreakdown;
  const totalBreakdown =
    breakdown == null
      ? 0
      : breakdown.instructions +
        breakdown.memoryAndSkills +
        breakdown.handoff +
        breakdown.toolOutputs +
        breakdown.conversation;
  const toolOutputShare =
    totalBreakdown > 0 && breakdown != null ? breakdown.toolOutputs / totalBreakdown : 0;
  const isActive = input.isActiveSession ?? true;
  const cacheDropPts =
    isActive &&
    typeof input.cacheHitPercent === "number" &&
    Number.isFinite(input.cacheHitPercent) &&
    typeof input.previousCacheHitPercent === "number" &&
    Number.isFinite(input.previousCacheHitPercent)
      ? input.previousCacheHitPercent - input.cacheHitPercent
      : 0;
  const failedRetries =
    typeof input.failedRetryCount === "number" && Number.isFinite(input.failedRetryCount)
      ? input.failedRetryCount
      : 0;

  if (toolOutputShare > 0.6 || cacheDropPts > 35 || failedRetries >= 4) {
    return "high";
  }
  if (toolOutputShare > 0.5 || cacheDropPts > 25 || failedRetries >= 3) {
    return "elevated";
  }
  return "low";
}

function byteLength(text: string | null | undefined): number {
  if (!text) return 0;
  return textEncoder.encode(text).byteLength;
}

function safeJsonByteLength(value: unknown): number {
  if (value === undefined || value === null) return 0;
  if (typeof value === "string") return byteLength(value);
  try {
    return byteLength(JSON.stringify(value));
  } catch {
    return 0;
  }
}

const MEMORY_AND_SKILLS_BLOCK_PATTERNS = [
  /<recalled_obsidian_memory>[\s\S]*?<\/recalled_obsidian_memory>/gi,
  /<project_memory_context>[\s\S]*?<\/project_memory_context>/gi,
  /<progressive_skills>[\s\S]*?<\/progressive_skills>/gi,
  /<turn_context>[\s\S]*?<\/turn_context>/gi,
];

const INSTRUCTIONS_BLOCK_PATTERNS = [
  /<role_instructions>[\s\S]*?<\/role_instructions>/gi,
  /<pipeline_orchestration>[\s\S]*?<\/pipeline_orchestration>/gi,
  /<goal_autopilot>[\s\S]*?<\/goal_autopilot>/gi,
];

function extractMatchedByteLength(
  text: string,
  patterns: ReadonlyArray<RegExp>,
): { readonly matchedBytes: number; readonly remainder: string } {
  let matchedBytes = 0;
  let remainder = text;
  for (const pattern of patterns) {
    remainder = remainder.replace(pattern, (match) => {
      matchedBytes += byteLength(match);
      return "";
    });
  }
  return { matchedBytes, remainder };
}

function activeWindowStartIndex(
  entries: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
  providerThread: Pick<OrchestrationV2ProviderThread, "id"> | null | undefined,
): number {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const item = entries[index]?.item;
    if (
      item?.type === "compaction" &&
      item.status === "completed" &&
      !isRetiredProviderThreadItem(item, providerThread)
    ) {
      return index + 1;
    }
  }
  return 0;
}

function isItemForActiveProviderThread(
  item: ThreadStructureTurnItem,
  providerThread: Pick<OrchestrationV2ProviderThread, "id"> | null | undefined,
): boolean {
  return (
    providerThread == null ||
    item.providerThreadId == null ||
    item.providerThreadId === providerThread.id
  );
}

export function deriveContextSourceBreakdown(
  entries: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
  providerThread?: Pick<OrchestrationV2ProviderThread, "id"> | null,
): ContextSourceBreakdown | undefined {
  let instructionsBytes = 0;
  let memoryAndSkillsBytes = 0;
  let handoffBytes = 0;
  let toolOutputsBytes = 0;
  let conversationBytes = 0;

  const startIndex = activeWindowStartIndex(entries, providerThread);
  for (let index = startIndex; index < entries.length; index += 1) {
    const item = entries[index]?.item;
    if (item === undefined || !isItemForActiveProviderThread(item, providerThread)) continue;

    switch (item.type) {
      case "user_message": {
        const memExtracted = extractMatchedByteLength(item.text, MEMORY_AND_SKILLS_BLOCK_PATTERNS);
        const instrExtracted = extractMatchedByteLength(
          memExtracted.remainder,
          INSTRUCTIONS_BLOCK_PATTERNS,
        );
        memoryAndSkillsBytes +=
          memExtracted.matchedBytes + safeJsonByteLength(item.context?.records);
        instructionsBytes += instrExtracted.matchedBytes;
        conversationBytes += byteLength(instrExtracted.remainder.trim());
        break;
      }
      case "assistant_message":
      case "reasoning": {
        const text = "text" in item && typeof item.text === "string" ? item.text : "";
        conversationBytes += byteLength(text);
        break;
      }
      case "proposed_plan":
        conversationBytes += byteLength(item.markdown);
        break;
      case "todo_list":
        conversationBytes +=
          byteLength(item.explanation) +
          item.steps.reduce((sum, step) => sum + byteLength(step.text), 0);
        break;
      case "system_notice":
        instructionsBytes += byteLength(item.message);
        break;
      case "handoff":
      case "compaction":
        handoffBytes += byteLength(item.summary);
        break;
      case "subagent":
        handoffBytes +=
          byteLength(item.prompt) + byteLength(item.result) + byteLength(item.progress);
        break;
      case "command_execution":
        toolOutputsBytes += byteLength(item.input) + byteLength(item.output);
        break;
      case "file_change":
        toolOutputsBytes +=
          byteLength(item.fileName) +
          byteLength(item.diffStr) +
          byteLength(item.oldStr) +
          byteLength(item.newStr) +
          safeJsonByteLength(item.changes);
        break;
      case "file_search":
        toolOutputsBytes += byteLength(item.pattern) + safeJsonByteLength(item.results);
        break;
      case "web_search":
        toolOutputsBytes +=
          (item.patterns?.reduce((sum, pattern) => sum + byteLength(pattern), 0) ?? 0) +
          safeJsonByteLength(item.results);
        break;
      case "dynamic_tool":
        toolOutputsBytes +=
          byteLength(item.toolName) +
          safeJsonByteLength(item.input) +
          safeJsonByteLength(item.output);
        break;
      case "error":
        conversationBytes += byteLength(item.title) + byteLength(item.failure.message);
        break;
      default:
        break;
    }
  }

  const breakdown: ContextSourceBreakdown = {
    instructions: Math.round(instructionsBytes / 4),
    memoryAndSkills: Math.round(memoryAndSkillsBytes / 4),
    handoff: Math.round(handoffBytes / 4),
    toolOutputs: Math.round(toolOutputsBytes / 4),
    conversation: Math.round(conversationBytes / 4),
  };
  const total =
    breakdown.instructions +
    breakdown.memoryAndSkills +
    breakdown.handoff +
    breakdown.toolOutputs +
    breakdown.conversation;
  return total > 0 ? breakdown : undefined;
}

function countFailedRetries(
  entries: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>,
  providerThread: Pick<OrchestrationV2ProviderThread, "id"> | null | undefined,
): number {
  const startIndex = activeWindowStartIndex(entries, providerThread);
  let count = 0;
  for (let index = startIndex; index < entries.length; index += 1) {
    const item = entries[index]?.item;
    if (item === undefined || !isItemForActiveProviderThread(item, providerThread)) continue;
    if (item.type === "error" || item.status === "failed") {
      count += 1;
    }
  }
  return count;
}

type NullableContextWindowUsage = {
  readonly [Key in keyof ThreadTokenUsageSnapshot]: undefined extends ThreadTokenUsageSnapshot[Key]
    ? Exclude<ThreadTokenUsageSnapshot[Key], undefined> | null
    : ThreadTokenUsageSnapshot[Key];
};

export type ContextWindowSnapshot = NullableContextWindowUsage & {
  readonly remainingTokens: number | null;
  readonly usedPercentage: number | null;
  readonly remainingPercentage: number | null;
  readonly cacheHitPercent: number | null;
  readonly previousCacheHitPercent?: number | null;
  readonly sourceBreakdown?: ContextSourceBreakdown | undefined;
  readonly rotRisk: ContextRotRisk;
  readonly updatedAt: string;
};

/**
 * Newest report by timestamp among the active provider thread's turns, since a provider switch leaves
 * the previous provider's report behind. Without an active provider thread, every turn is a candidate.
 */
export function latestProviderTurnTokenUsage(
  turns: ReadonlyArray<Pick<OrchestrationV2ProviderTurn, "providerThreadId" | "tokenUsage">>,
  projection?: Pick<ThreadStructure, "thread" | "contextTransfers"> | null,
  providerThread?: Pick<OrchestrationV2ProviderThread, "id" | "contextUsage"> | null,
): OrchestrationV2ProviderTurnTokenUsage | null {
  let latest: OrchestrationV2ProviderTurnTokenUsage | null = null;
  for (const { providerThreadId, tokenUsage } of turns) {
    if (tokenUsage === undefined) continue;
    if (providerThread != null && providerThreadId !== providerThread.id) continue;
    // Ties go to the later entry, since live upserts append.
    if (latest === null || Date.parse(tokenUsage.updatedAt) >= Date.parse(latest.updatedAt)) {
      latest = tokenUsage;
    }
  }
  if (latest !== null || projection == null || providerThread?.contextUsage != null) return latest;
  const forkedFrom = projection.thread.forkedFrom;
  if (forkedFrom?.type !== "run") return null;
  return (
    projection.contextTransfers.find(
      (transfer) =>
        transfer.type === "fork" &&
        transfer.targetThreadId === projection.thread.id &&
        transfer.sourceThreadId === forkedFrom.threadId &&
        transfer.sourcePoint.runId === forkedFrom.runId &&
        transfer.sourceProviderInstanceId === projection.thread.modelSelection.instanceId &&
        (transfer.status === "pending" || transfer.resolution?.strategy === "native_fork"),
    )?.sourceTokenUsage ?? null
  );
}

type CompactionItem = Extract<ThreadStructureTurnItem, { readonly type: "compaction" }>;

// A retired provider thread's items say nothing about the active conversation.
function isRetiredProviderThreadItem(
  item: CompactionItem,
  providerThread: Pick<OrchestrationV2ProviderThread, "id"> | null | undefined,
): boolean {
  return (
    providerThread != null &&
    item.providerThreadId != null &&
    item.providerThreadId !== providerThread.id
  );
}

function compactionSnapshot(
  item: CompactionItem,
  maxTokens: number | null,
  updatedAt: string,
  sourceBreakdown?: ContextSourceBreakdown,
): ContextWindowSnapshot | null {
  const usedTokens = asFiniteNumber(item.afterTokenCount);
  if (usedTokens === null || usedTokens < 0) return null;
  const usedPercentage =
    maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
  return {
    usedTokens,
    totalProcessedTokens: asFiniteNumber(item.beforeTokenCount),
    maxTokens,
    remainingTokens: maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null,
    usedPercentage,
    remainingPercentage: usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null,
    cacheHitPercent: null,
    previousCacheHitPercent: null,
    ...(sourceBreakdown === undefined ? {} : { sourceBreakdown }),
    rotRisk: "low",
    inputTokens: null,
    cachedInputTokens: null,
    outputTokens: null,
    reasoningOutputTokens: null,
    lastUsedTokens: null,
    lastInputTokens: null,
    lastCachedInputTokens: null,
    lastOutputTokens: null,
    lastReasoningOutputTokens: null,
    toolUses: null,
    durationMs: null,
    compactsAutomatically: true,
    autoCompactThreshold: null,
    cost: null,
    updatedAt,
  };
}

export function deriveLatestContextWindowSnapshot(
  entries: ReadonlyArray<{
    readonly item: ThreadStructureTurnItem;
  }>,
  liveUsage?: OrchestrationV2ProviderTurnTokenUsage | null,
  providerThread?:
    | (Pick<OrchestrationV2ProviderThread, "id" | "contextUsage" | "updatedAt"> & {
        readonly status?: OrchestrationV2ProviderThread["status"] | undefined;
      })
    | null,
  options?: DeriveContextWindowOptions,
): ContextWindowSnapshot | null {
  const sourceBreakdown =
    options?.sourceBreakdown ?? deriveContextSourceBreakdown(entries, providerThread);
  const failedRetryCount = options?.failedRetryCount ?? countFailedRetries(entries, providerThread);
  const isActiveSession =
    options?.isActiveSession ?? (providerThread == null || providerThread.status !== "not_loaded");
  const previousCacheHitPercent =
    options?.previousCacheHitPercent !== undefined
      ? options.previousCacheHitPercent
      : options?.previousUsage !== undefined
        ? computeCacheHitPercent(
            options.previousUsage?.cachedInputTokens,
            options.previousUsage?.inputTokens,
          )
        : computeCacheHitPercent(
            providerThread?.contextUsage?.lastCachedInputTokens,
            providerThread?.contextUsage?.lastInputTokens,
          );

  const latestCompletedCompaction = entries.findLast(
    (entry): entry is { readonly item: CompactionItem } =>
      entry.item.type === "compaction" &&
      entry.item.status === "completed" &&
      !isRetiredProviderThreadItem(entry.item, providerThread),
  )?.item;
  const usageUpdatedAt =
    liveUsage?.updatedAt ??
    (providerThread?.contextUsage != null ? DateTime.formatIso(providerThread.updatedAt) : null);
  if (latestCompletedCompaction !== undefined) {
    const compactedAt = DateTime.formatIso(
      latestCompletedCompaction.completedAt ?? latestCompletedCompaction.updatedAt,
    );
    // Usage reported before the compaction describes the context it just discarded; usage at
    // the same instant is the provider's own post-compaction report.
    if (usageUpdatedAt === null || Date.parse(compactedAt) > Date.parse(usageUpdatedAt)) {
      return compactionSnapshot(
        latestCompletedCompaction,
        liveUsage?.maxTokens ?? asFiniteNumber(providerThread?.contextUsage?.maxTokens),
        compactedAt,
        sourceBreakdown,
      );
    }
  }

  if (liveUsage != null) {
    const usedTokens = Math.max(0, liveUsage.usedTokens);
    const maxTokens = liveUsage.maxTokens ?? null;
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    const remainingTokens =
      maxTokens !== null ? Math.max(0, Math.round(maxTokens - usedTokens)) : null;
    const remainingPercentage = usedPercentage !== null ? Math.max(0, 100 - usedPercentage) : null;
    const cacheHitPercent = computeCacheHitPercent(
      liveUsage.cachedInputTokens,
      liveUsage.inputTokens,
    );
    const rotRisk = classifyContextRotRisk({
      sourceBreakdown,
      cacheHitPercent,
      previousCacheHitPercent,
      isActiveSession,
      failedRetryCount,
    });
    return {
      usedTokens,
      totalProcessedTokens: null,
      maxTokens,
      remainingTokens,
      usedPercentage,
      remainingPercentage,
      cacheHitPercent,
      previousCacheHitPercent,
      ...(sourceBreakdown === undefined ? {} : { sourceBreakdown }),
      rotRisk,
      inputTokens: liveUsage.inputTokens ?? null,
      cachedInputTokens: liveUsage.cachedInputTokens ?? null,
      outputTokens: liveUsage.outputTokens ?? null,
      reasoningOutputTokens: liveUsage.reasoningOutputTokens ?? null,
      lastUsedTokens: null,
      lastInputTokens: null,
      lastCachedInputTokens: null,
      lastOutputTokens: null,
      lastReasoningOutputTokens: null,
      toolUses: null,
      durationMs: null,
      compactsAutomatically: true,
      autoCompactThreshold: liveUsage.autoCompactThreshold ?? null,
      cost: null,
      updatedAt: liveUsage.updatedAt,
    };
  }
  const providerUsage = providerThread?.contextUsage;
  const providerUsageUpdatedAt = providerThread?.updatedAt;
  if (
    providerUsage !== null &&
    providerUsage !== undefined &&
    providerUsageUpdatedAt !== undefined
  ) {
    const maxTokens = asFiniteNumber(providerUsage.maxTokens);
    const usedTokens = providerUsage.usedTokens;
    const usedPercentage =
      maxTokens !== null && maxTokens > 0 ? Math.min(100, (usedTokens / maxTokens) * 100) : null;
    const inputTokens = asFiniteNumber(providerUsage.inputTokens);
    const cachedInputTokens = asFiniteNumber(providerUsage.cachedInputTokens);
    const cacheHitPercent = computeCacheHitPercent(cachedInputTokens, inputTokens);
    const rotRisk = classifyContextRotRisk({
      sourceBreakdown,
      cacheHitPercent,
      previousCacheHitPercent,
      isActiveSession,
      failedRetryCount,
    });
    return {
      usedTokens,
      totalProcessedTokens: asFiniteNumber(providerUsage.totalProcessedTokens),
      maxTokens,
      remainingTokens: maxTokens === null ? null : Math.max(0, Math.round(maxTokens - usedTokens)),
      usedPercentage,
      remainingPercentage: usedPercentage === null ? null : Math.max(0, 100 - usedPercentage),
      cacheHitPercent,
      previousCacheHitPercent,
      ...(sourceBreakdown === undefined ? {} : { sourceBreakdown }),
      rotRisk,
      inputTokens,
      cachedInputTokens,
      outputTokens: asFiniteNumber(providerUsage.outputTokens),
      reasoningOutputTokens: asFiniteNumber(providerUsage.reasoningOutputTokens),
      lastUsedTokens: asFiniteNumber(providerUsage.lastUsedTokens),
      lastInputTokens: asFiniteNumber(providerUsage.lastInputTokens),
      lastCachedInputTokens: asFiniteNumber(providerUsage.lastCachedInputTokens),
      lastOutputTokens: asFiniteNumber(providerUsage.lastOutputTokens),
      lastReasoningOutputTokens: asFiniteNumber(providerUsage.lastReasoningOutputTokens),
      toolUses: asFiniteNumber(providerUsage.toolUses),
      durationMs: asFiniteNumber(providerUsage.durationMs),
      compactsAutomatically: providerUsage.compactsAutomatically ?? null,
      cost: providerUsage.cost ?? null,
      autoCompactThreshold: providerUsage.autoCompactThreshold ?? null,
      updatedAt: DateTime.formatIso(providerUsageUpdatedAt),
    };
  }
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const item = entries[index]?.item;
    if (item?.type !== "compaction" || isRetiredProviderThreadItem(item, providerThread)) {
      continue;
    }
    const snapshot = compactionSnapshot(
      item,
      null,
      DateTime.formatIso(item.startedAt ?? item.updatedAt),
      sourceBreakdown,
    );
    if (snapshot !== null) return snapshot;
  }

  return null;
}

export function hasDismissedResumeCompaction(
  activities: ReadonlyArray<{ readonly kind: string; readonly payload: unknown }>,
): boolean {
  return activities.some((activity) => {
    if (activity.kind !== "user-input.resolved") return false;
    const payload = activity.payload;
    if (!payload || typeof payload !== "object") return false;
    const answers = (payload as { readonly answers?: unknown }).answers;
    if (!answers || typeof answers !== "object" || Array.isArray(answers)) return false;

    return Object.entries(answers).some(
      ([question, answer]) =>
        isClaudeResumeCompactionQuestion(question) &&
        answer === CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
    );
  });
}

export function shouldOfferResumeCompaction(input: {
  readonly provider: string | null | undefined;
  readonly usedTokens: number | null | undefined;
  readonly updatedAt: string | null | undefined;
  readonly promptCacheTtlMs?: number | undefined;
  readonly now: string;
}): boolean {
  if (
    input.provider !== "claudeAgent" ||
    (input.usedTokens ?? 0) < COMPACTION_SUGGESTION_MIN_TOKENS
  ) {
    return false;
  }

  const updatedAt = Date.parse(input.updatedAt ?? "");
  const now = Date.parse(input.now);
  return (
    Number.isFinite(updatedAt) &&
    Number.isFinite(now) &&
    now - updatedAt >= (input.promptCacheTtlMs ?? CLAUDE_RESUME_COMPACTION_FALLBACK_MS)
  );
}

/**
 * The tokens a plain send into an idle thread compacts first, as web's composer does under
 * "When you return", or null when it sends as is. Web reads the same state for its "Compact and
 * send" button. A send that hands off to another conversation starts that one fresh, so only the
 * resumed one counts.
 */
export function compactBeforeSendTokens(input: {
  readonly projection: Pick<
    ThreadStructure,
    | "thread"
    | "contextTransfers"
    | "providerThreads"
    | "providerTurns"
    | "runtimeRequests"
    | "runs"
    | "visibleTurnItems"
  >;
  readonly visibleTurnItems: ReadonlyArray<{ readonly item: ThreadStructureTurnItem }>;
  readonly selection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: Pick<
    ServerSettings,
    "providerInstances" | "compactIdleThreads" | "idleCompaction"
  >;
  readonly text: string;
  readonly threadIdle: boolean;
  readonly now: string;
}): number | null {
  const { projection } = input;
  const provider = input.providers.find((entry) => entry.instanceId === input.selection.instanceId);
  if (
    provider === undefined ||
    !input.threadIdle ||
    COMPACT_COMMAND_PATTERN.test(input.text) ||
    resolveIdleCompaction(input.settings, provider.instanceId) === "off" ||
    !provider.slashCommands.some((command) => command.name === "compact") ||
    resolvePendingHandoff(projection, input.selection, input.providers) !== null ||
    projection.runtimeRequests.some((request) => request.status === "pending") ||
    projection.runs.some((run) => run.status === "queued" && run.queueHeld === true) ||
    (!input.visibleTurnItems.some(
      ({ item }) =>
        item.type === "user_message" &&
        (item.text.trim().toLowerCase() !== "/compact" || item.attachments.length > 0),
    ) &&
      !projection.runs.some(
        (run) =>
          run.status !== "rolled_back" &&
          run.startedAt !== null &&
          !input.visibleTurnItems.some(
            ({ item }) => item.type === "user_message" && item.runId === run.id,
          ),
      )) ||
    hasDismissedResumeCompaction(
      projection.runtimeRequests
        .filter((request) => request.kind === "user_input" && request.status === "resolved")
        .map((request) => ({ kind: "user-input.resolved", payload: { answers: request.answers } })),
    )
  ) {
    return null;
  }
  const activeProviderThreadId = projection.thread.activeProviderThreadId;
  const providerThread = projection.providerThreads.find(
    (thread) => thread.id === activeProviderThreadId,
  );
  const liveUsage = latestProviderTurnTokenUsage(
    projection.providerTurns.filter((turn) => turn.providerThreadId === activeProviderThreadId),
    input.selection.instanceId === projection.thread.modelSelection.instanceId ? projection : null,
    providerThread,
  );
  const contextWindow = deriveLatestContextWindowSnapshot(
    input.visibleTurnItems,
    liveUsage,
    providerThread,
  );
  return contextWindow !== null &&
    shouldOfferResumeCompaction({
      provider: provider.driver,
      usedTokens: contextWindow.usedTokens,
      updatedAt: contextWindow.updatedAt,
      promptCacheTtlMs: liveUsage?.promptCacheTtlMs,
      now: input.now,
    })
    ? contextWindow.usedTokens
    : null;
}
