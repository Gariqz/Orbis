import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import {
  CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
  formatClaudeResumeCompactionQuestion,
} from "@t3tools/shared/claudeCompaction";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import {
  classifyContextRotRisk,
  compactBeforeSendTokens,
  computeCacheHitPercent,
  deriveContextSourceBreakdown,
  deriveLatestContextWindowSnapshot,
} from "./contextWindow.ts";
import type { ThreadStructure } from "./models.ts";
import { v2Projection } from "./orchestrationV2TestFixtures.ts";

const claude = ProviderInstanceId.make("claudeAgent");
const claudeWork = ProviderInstanceId.make("claude_work");
const claudeOtherHome = ProviderInstanceId.make("claude_other_home");
const codex = ProviderInstanceId.make("codex");
const lastTurnAt = "2026-10-30T14:23:02.000Z";
const returnedAt = "2026-10-30T23:03:21.000Z";

function sendInput(
  overrides: {
    readonly usedTokens?: number;
    readonly promptCacheTtlMs?: number;
    readonly now?: string;
    readonly settings?: Partial<ServerSettings>;
    readonly source?: ProviderInstanceId;
    readonly selected?: ProviderInstanceId;
    readonly onlyEarlierConversationUsage?: boolean;
    readonly unstartedFork?: boolean;
    readonly slashCommands?: ReadonlyArray<string>;
    readonly dismissed?: boolean;
    readonly heldQueue?: boolean;
    readonly pendingRequest?: boolean;
    readonly onlyCompactMessages?: boolean;
    readonly promptOutsideWindow?: boolean;
    readonly text?: string;
    readonly threadIdle?: boolean;
  } = {},
) {
  const source = overrides.source ?? claude;
  const sourceSelection = {
    instanceId: source,
    model: source === codex ? "gpt-5.4" : "claude-opus-4-6",
  };
  const providers = [
    { instanceId: claude, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeWork, driver: "claudeAgent", groupKey: "claude:~/.claude" },
    { instanceId: claudeOtherHome, driver: "claudeAgent", groupKey: "claude:~/.claude-other" },
    { instanceId: codex, driver: "codex", groupKey: "codex:~/.codex" },
  ].map(({ instanceId, driver, groupKey }) => ({
    instanceId,
    driver: ProviderDriverKind.make(driver),
    continuation: { groupKey },
    slashCommands: (overrides.slashCommands ?? ["compact"]).map((name) => ({ name })),
  })) as unknown as ReadonlyArray<ServerProvider>;
  const providerThread = (id: string) => ({
    id: ProviderThreadId.make(id),
    driver: providers.find((provider) => provider.instanceId === source)!.driver,
    providerInstanceId: source,
    contextUsage: null,
    updatedAt: DateTime.makeUnsafe(lastTurnAt),
  });
  const visibleTurnItems =
    overrides.promptOutsideWindow === true
      ? [{ item: { type: "assistant_message", text: "Build fixed" } }]
      : [
          {
            item: {
              type: "user_message",
              runId: RunId.make("run-1"),
              text: overrides.onlyCompactMessages === true ? "/compact" : "Fix the build",
              attachments: [],
            },
          },
        ];
  const projection = {
    ...v2Projection,
    thread: {
      ...v2Projection.thread,
      providerInstanceId: source,
      modelSelection: sourceSelection,
      activeProviderThreadId: ProviderThreadId.make("provider-thread-current"),
    },
    providerThreads: [
      providerThread("provider-thread-earlier"),
      providerThread("provider-thread-current"),
    ],
    providerTurns: [
      {
        providerThreadId: ProviderThreadId.make(
          overrides.onlyEarlierConversationUsage === true
            ? "provider-thread-earlier"
            : "provider-thread-current",
        ),
        tokenUsage: {
          usedTokens: overrides.usedTokens ?? 293_611,
          updatedAt: lastTurnAt,
          ...(overrides.promptCacheTtlMs === undefined
            ? {}
            : { promptCacheTtlMs: overrides.promptCacheTtlMs }),
        },
      },
    ],
    runs: [
      {
        id: RunId.make("run-1"),
        ordinal: 1,
        providerInstanceId: source,
        modelSelection: sourceSelection,
        status: "completed",
        startedAt: "2026-10-30T14:20:00.000Z",
        contextHandoffId: null,
      },
      ...(overrides.heldQueue === true
        ? [{ id: RunId.make("queued-run"), status: "queued", queueHeld: true, startedAt: null }]
        : []),
    ],
    runtimeRequests: [
      ...(overrides.dismissed === true
        ? [
            {
              kind: "user_input",
              status: "resolved",
              answers: {
                [formatClaudeResumeCompactionQuestion({
                  ageMinutes: 90,
                  estimatedTokens: 250_000,
                })]: CLAUDE_RESUME_COMPACTION_NEVER_ANSWER,
              },
            },
          ]
        : []),
      ...(overrides.pendingRequest === true ? [{ kind: "approval", status: "pending" }] : []),
    ],
    visibleTurnItems,
  } as unknown as ThreadStructure;
  if (overrides.unstartedFork === true) {
    Object.assign(projection, {
      thread: {
        ...projection.thread,
        activeProviderThreadId: null,
        forkedFrom: { type: "run", threadId: "source-thread", runId: "source-run" },
      },
      runs: [],
      providerThreads: [],
      providerTurns: [],
      contextTransfers: [
        {
          type: "fork",
          targetThreadId: projection.thread.id,
          sourceThreadId: "source-thread",
          sourcePoint: { runId: "source-run" },
          sourceProviderInstanceId: source,
          status: "pending",
          sourceTokenUsage: { usedTokens: 293_611, updatedAt: lastTurnAt },
        },
      ],
    });
  }
  const selected = overrides.selected ?? claude;
  return {
    projection,
    visibleTurnItems: visibleTurnItems as never,
    selection: {
      instanceId: selected,
      model: selected === codex ? "gpt-5.4" : "claude-opus-4-6",
    },
    providers,
    settings: { ...DEFAULT_SERVER_SETTINGS, ...overrides.settings },
    text: overrides.text ?? "back again",
    threadIdle: overrides.threadIdle ?? true,
    now: overrides.now ?? returnedAt,
  };
}

describe("compactBeforeSendTokens", () => {
  it.each([
    { name: "a stale Claude thread over 200K", expected: true },
    {
      name: "when the original prompt is outside the loaded window",
      promptOutsideWindow: true,
      expected: true,
    },
    {
      name: "when the environment compacts before the cache expires",
      settings: { idleCompaction: "beforeCacheExpires" },
      expected: true,
    },
    {
      name: "past a reported TTL shorter than the fallback",
      promptCacheTtlMs: 5 * 60_000,
      now: "2026-10-30T14:30:00.000Z",
      expected: true,
    },
    { name: "within the fallback TTL", now: "2026-10-30T15:23:02.000Z", expected: false },
    { name: "under 200K", usedTokens: 150_000, expected: false },
    { name: "with idle compaction off", settings: { idleCompaction: "off" }, expected: false },
    {
      name: "with the Claude instance overriding idle compaction to off",
      settings: {
        idleCompaction: "onReturn",
        providerInstances: {
          [claude]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            config: { idleCompaction: "off" },
          },
        },
      },
      expected: false,
    },
    { name: "on a Codex thread", source: codex, selected: codex, expected: false },
    {
      name: "after switching a stale Codex thread to Claude",
      source: codex,
      selected: claude,
      expected: false,
    },
    {
      name: "after switching to a Claude instance that continues the conversation",
      selected: claudeWork,
      expected: true,
    },
    {
      name: "after switching to a Claude instance with another home",
      selected: claudeOtherHome,
      expected: false,
    },
    {
      name: "when only an earlier conversation reported usage",
      onlyEarlierConversationUsage: true,
      expected: false,
    },
    { name: "an unstarted fork resuming its source instance", unstartedFork: true, expected: true },
    {
      name: "an unstarted fork selecting another Claude home",
      unstartedFork: true,
      selected: claudeOtherHome,
      expected: false,
    },
    { name: "for a provider without /compact", slashCommands: [], expected: false },
    {
      name: "after Claude's resume dialog was answered Don't ask again",
      dismissed: true,
      expected: false,
    },
    { name: "while the queue is held", heldQueue: true, expected: false },
    { name: "while a request waits for an answer", pendingRequest: true, expected: false },
    { name: "while the thread is working", threadIdle: false, expected: false },
    { name: "with no conversation but /compact", onlyCompactMessages: true, expected: false },
    { name: "for a typed /compact", text: "/compact keep the plan", expected: false },
  ] as const)("$name", ({ name: _name, expected, ...overrides }) => {
    expect(compactBeforeSendTokens(sendInput(overrides as Parameters<typeof sendInput>[0]))).toBe(
      expected ? 293_611 : null,
    );
  });
});

describe("computeCacheHitPercent", () => {
  it("returns null when inputTokens is zero, negative, or missing", () => {
    expect(computeCacheHitPercent(100, 0)).toBeNull();
    expect(computeCacheHitPercent(100, -10)).toBeNull();
    expect(computeCacheHitPercent(100, null)).toBeNull();
    expect(computeCacheHitPercent(null, 100)).toBeNull();
    expect(computeCacheHitPercent(-1, 100)).toBeNull();
  });

  it("computes rounded percentages clamped between 0 and 100", () => {
    expect(computeCacheHitPercent(0, 1_000)).toBe(0);
    expect(computeCacheHitPercent(845, 1_000)).toBe(85);
    expect(computeCacheHitPercent(1_200, 1_000)).toBe(100);
  });
});

describe("classifyContextRotRisk", () => {
  it("returns low when all signals are within healthy thresholds", () => {
    expect(
      classifyContextRotRisk({
        sourceBreakdown: {
          instructions: 200,
          memoryAndSkills: 100,
          handoff: 50,
          toolOutputs: 400,
          conversation: 250,
        },
        cacheHitPercent: 75,
        previousCacheHitPercent: 90,
        isActiveSession: true,
        failedRetryCount: 2,
      }),
    ).toBe("low");
  });

  it("flags elevated and high based on tool-output share thresholds", () => {
    expect(
      classifyContextRotRisk({
        sourceBreakdown: {
          instructions: 100,
          memoryAndSkills: 0,
          handoff: 0,
          toolOutputs: 50,
          conversation: 50,
        },
      }),
    ).toBe("low");

    expect(
      classifyContextRotRisk({
        sourceBreakdown: {
          instructions: 10,
          memoryAndSkills: 0,
          handoff: 0,
          toolOutputs: 55,
          conversation: 35,
        },
      }),
    ).toBe("elevated");

    expect(
      classifyContextRotRisk({
        sourceBreakdown: {
          instructions: 10,
          memoryAndSkills: 0,
          handoff: 0,
          toolOutputs: 61,
          conversation: 29,
        },
      }),
    ).toBe("high");
  });

  it("flags elevated and high on cache hit drops for active sessions", () => {
    expect(
      classifyContextRotRisk({
        cacheHitPercent: 60,
        previousCacheHitPercent: 85,
        isActiveSession: true,
      }),
    ).toBe("low");

    expect(
      classifyContextRotRisk({
        cacheHitPercent: 59,
        previousCacheHitPercent: 85,
        isActiveSession: true,
      }),
    ).toBe("elevated");

    expect(
      classifyContextRotRisk({
        cacheHitPercent: 40,
        previousCacheHitPercent: 80,
        isActiveSession: true,
      }),
    ).toBe("high");

    expect(
      classifyContextRotRisk({
        cacheHitPercent: 20,
        previousCacheHitPercent: 80,
        isActiveSession: false,
      }),
    ).toBe("low");
  });

  it("flags elevated and high based on failed retry counts", () => {
    expect(classifyContextRotRisk({ failedRetryCount: 2 })).toBe("low");
    expect(classifyContextRotRisk({ failedRetryCount: 3 })).toBe("elevated");
    expect(classifyContextRotRisk({ failedRetryCount: 4 })).toBe("high");
  });
});

describe("deriveContextSourceBreakdown and deriveLatestContextWindowSnapshot", () => {
  it("estimates byte-based source breakdown from active window items", () => {
    const providerThreadId = ProviderThreadId.make("pt-active");
    const retiredThreadId = ProviderThreadId.make("pt-retired");
    const entries = [
      {
        item: {
          type: "command_execution",
          providerThreadId: retiredThreadId,
          input: "cat huge.log",
          output: "x".repeat(4_000),
          status: "completed",
        },
      },
      {
        item: {
          type: "user_message",
          providerThreadId,
          text: [
            "<role_instructions>Role rules here</role_instructions>",
            "Fix the cache bug",
            "<turn_context><recalled_obsidian_memory>Note snippet</recalled_obsidian_memory></turn_context>",
          ].join("\n"),
          attachments: [],
          status: "completed",
        },
      },
      {
        item: {
          type: "handoff",
          providerThreadId,
          summary: "Earlier thread summary",
          status: "completed",
        },
      },
      {
        item: {
          type: "command_execution",
          providerThreadId,
          input: "vp test",
          output: "y".repeat(400),
          status: "completed",
        },
      },
    ] as unknown as Parameters<typeof deriveContextSourceBreakdown>[0];

    const breakdown = deriveContextSourceBreakdown(entries, { id: providerThreadId });
    expect(breakdown).toBeDefined();
    expect(breakdown!.instructions).toBeGreaterThan(0);
    expect(breakdown!.memoryAndSkills).toBeGreaterThan(0);
    expect(breakdown!.handoff).toBeGreaterThan(0);
    expect(breakdown!.toolOutputs).toBeGreaterThan(95);
    expect(breakdown!.conversation).toBeGreaterThan(0);

    const snapshot = deriveLatestContextWindowSnapshot(
      entries,
      {
        usedTokens: 12_000,
        maxTokens: 200_000,
        inputTokens: 10_000,
        cachedInputTokens: 2_000,
        updatedAt: lastTurnAt,
      },
      {
        id: providerThreadId,
        contextUsage: {
          usedTokens: 8_000,
          lastInputTokens: 8_000,
          lastCachedInputTokens: 6_400,
        },
        updatedAt: DateTime.makeUnsafe(lastTurnAt),
        status: "active",
      },
    );

    expect(snapshot).toMatchObject({
      cacheHitPercent: 20,
      previousCacheHitPercent: 80,
      sourceBreakdown: breakdown,
      rotRisk: "high",
    });
  });

  it("resets breakdown and failed retry counts after completed compaction", () => {
    const providerThreadId = ProviderThreadId.make("pt-1");
    const entries = [
      {
        item: {
          type: "error",
          providerThreadId,
          title: "Fail",
          failure: { message: "boom" },
          status: "failed",
        },
      },
      {
        item: {
          type: "command_execution",
          providerThreadId,
          input: "cmd",
          output: "z".repeat(4_000),
          status: "failed",
        },
      },
      {
        item: {
          type: "compaction",
          providerThreadId,
          status: "completed",
          beforeTokenCount: 50_000,
          afterTokenCount: 4_000,
          updatedAt: DateTime.makeUnsafe("2026-10-30T15:00:00.000Z"),
        },
      },
    ] as unknown as Parameters<typeof deriveLatestContextWindowSnapshot>[0];

    const snapshot = deriveLatestContextWindowSnapshot(entries, null, {
      id: providerThreadId,
      contextUsage: null,
      updatedAt: DateTime.makeUnsafe("2026-10-30T15:00:00.000Z"),
      status: "idle",
    });

    expect(snapshot).toMatchObject({
      usedTokens: 4_000,
      cacheHitPercent: null,
      previousCacheHitPercent: null,
      rotRisk: "low",
    });
    expect(snapshot?.sourceBreakdown).toBeUndefined();
  });
});
