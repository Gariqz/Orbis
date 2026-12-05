import { describe, expect, it } from "vite-plus/test";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import type { QuotaFailoverConfig } from "@t3tools/contracts/settings";

import { formatContextBudgetSummary, resolveNextQuotaFallback } from "./quotaFailover.ts";

const CODEX_ID = ProviderInstanceId.make("codex");
const CLAUDE_ID = ProviderInstanceId.make("claudeAgent");
const CLAUDE_WORK_ID = ProviderInstanceId.make("claude-work");
const OPENCODE_ID = ProviderInstanceId.make("opencode");

function makeProvider(
  overrides: Partial<ServerProvider> & Pick<ServerProvider, "instanceId" | "driver">,
): ServerProvider {
  return {
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-08-23T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

function makeModel(slug: string, name = slug, extra?: Partial<ServerProvider["models"][number]>) {
  return {
    slug,
    name,
    isCustom: false,
    capabilities: null,
    ...extra,
  };
}

const providers: ReadonlyArray<ServerProvider> = [
  makeProvider({
    instanceId: CODEX_ID,
    driver: ProviderDriverKind.make("codex"),
    models: [makeModel("gpt-5.4", "GPT-5.4"), makeModel("gpt-5.3-codex", "GPT-5.3 Codex")],
  }),
  makeProvider({
    instanceId: CLAUDE_ID,
    driver: ProviderDriverKind.make("claudeAgent"),
    models: [
      makeModel("claude-sonnet-4-5", "Claude Sonnet 4.5"),
      makeModel("claude-opus-4-6", "Claude Opus 4.6"),
    ],
  }),
  makeProvider({
    instanceId: CLAUDE_WORK_ID,
    driver: ProviderDriverKind.make("claudeAgent"),
    displayName: "Claude Work",
    models: [makeModel("claude-sonnet-4-5", "Claude Sonnet 4.5")],
  }),
  makeProvider({
    instanceId: OPENCODE_ID,
    driver: ProviderDriverKind.make("opencode"),
    enabled: false,
    status: "disabled",
    models: [makeModel("gemini-2.5-pro", "Gemini 2.5 Pro")],
  }),
];

describe("resolveNextQuotaFallback", () => {
  it("returns null when quota failover is disabled", () => {
    const config: QuotaFailoverConfig = {
      enabled: false,
      autoResumeOnFailover: true,
      chain: [{ instanceId: CLAUDE_ID, model: "claude-sonnet-4-5", enabled: true }],
    };

    expect(
      resolveNextQuotaFallback({
        currentInstanceId: CODEX_ID,
        currentModel: "gpt-5.4",
        config,
        providers,
      }),
    ).toBeNull();
  });

  it("picks the first enabled, ready candidate with an available model", () => {
    const config: QuotaFailoverConfig = {
      enabled: true,
      autoResumeOnFailover: true,
      chain: [
        { instanceId: CLAUDE_ID, model: "claude-sonnet-4-5", enabled: true },
        { instanceId: CLAUDE_WORK_ID, model: "claude-sonnet-4-5", enabled: true },
      ],
    };

    expect(
      resolveNextQuotaFallback({
        currentInstanceId: CODEX_ID,
        currentModel: "gpt-5.4",
        config,
        providers,
      }),
    ).toEqual({
      instanceId: CLAUDE_ID,
      model: "claude-sonnet-4-5",
      providerLabel: "Claude",
      driverKind: ProviderDriverKind.make("claudeAgent"),
    });
  });

  it("skips disabled chain entries, disabled/unready providers, unavailable models, and the current selection", () => {
    const customProviders: ReadonlyArray<ServerProvider> = [
      ...providers,
      makeProvider({
        instanceId: ProviderInstanceId.make("codex-error"),
        driver: ProviderDriverKind.make("codex"),
        status: "error",
        models: [makeModel("gpt-5.4", "GPT-5.4")],
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("codex-unavailable"),
        driver: ProviderDriverKind.make("codex"),
        availability: "unavailable",
        models: [makeModel("gpt-5.4", "GPT-5.4")],
      }),
      makeProvider({
        instanceId: ProviderInstanceId.make("fx"),
        driver: ProviderDriverKind.make("fx"),
        subProviders: [{ name: "Blocked", unavailableReason: "Signed out" }, { name: "OpenAI" }],
        models: [
          makeModel("blocked-model", "Blocked Model", { subProvider: "Blocked" }),
          makeModel("gpt-5", "GPT-5", { subProvider: "OpenAI" }),
        ],
      }),
    ];

    const config: QuotaFailoverConfig = {
      enabled: true,
      autoResumeOnFailover: false,
      chain: [
        // Disabled entry
        { instanceId: CLAUDE_ID, model: "claude-opus-4-6", enabled: false },
        // Same as current (instanceId + model)
        { instanceId: CODEX_ID, model: "gpt-5.4", enabled: true },
        // Disabled provider
        { instanceId: OPENCODE_ID, model: "gemini-2.5-pro", enabled: true },
        // Errored provider
        { instanceId: ProviderInstanceId.make("codex-error"), model: "gpt-5.4", enabled: true },
        // Unavailable provider
        {
          instanceId: ProviderInstanceId.make("codex-unavailable"),
          model: "gpt-5.4",
          enabled: true,
        },
        // Missing model on ready provider
        { instanceId: CLAUDE_ID, model: "nonexistent-model", enabled: true },
        // Model whose sub-provider is unavailable
        { instanceId: ProviderInstanceId.make("fx"), model: "blocked-model", enabled: true },
        // Valid fallback
        { instanceId: CLAUDE_WORK_ID, model: "claude-sonnet-4-5", enabled: true },
      ],
    };

    expect(
      resolveNextQuotaFallback({
        currentInstanceId: CODEX_ID,
        currentModel: "gpt-5.4",
        config,
        providers: customProviders,
      }),
    ).toEqual({
      instanceId: CLAUDE_WORK_ID,
      model: "claude-sonnet-4-5",
      providerLabel: "Claude Work",
      driverKind: ProviderDriverKind.make("claudeAgent"),
    });
  });

  it("allows falling back to a different model on the same provider instance", () => {
    const config: QuotaFailoverConfig = {
      enabled: true,
      autoResumeOnFailover: false,
      chain: [
        { instanceId: CODEX_ID, model: "gpt-5.4", enabled: true },
        { instanceId: CODEX_ID, model: "gpt-5.3-codex", enabled: true },
      ],
    };

    expect(
      resolveNextQuotaFallback({
        currentInstanceId: CODEX_ID,
        currentModel: "gpt-5.4",
        config,
        providers,
      }),
    ).toEqual({
      instanceId: CODEX_ID,
      model: "gpt-5.3-codex",
      providerLabel: "Codex",
      driverKind: ProviderDriverKind.make("codex"),
    });
  });

  it("returns null when no eligible fallback exists in the chain", () => {
    const config: QuotaFailoverConfig = {
      enabled: true,
      autoResumeOnFailover: false,
      chain: [{ instanceId: CODEX_ID, model: "gpt-5.4", enabled: true }],
    };

    expect(
      resolveNextQuotaFallback({
        currentInstanceId: CODEX_ID,
        currentModel: "gpt-5.4",
        config,
        providers,
      }),
    ).toBeNull();
  });
});

describe("formatContextBudgetSummary", () => {
  it("returns null for missing or invalid token counts", () => {
    expect(formatContextBudgetSummary({ usedTokens: null, maxTokens: 200_000 })).toBeNull();
    expect(formatContextBudgetSummary({ usedTokens: 1_000, maxTokens: null })).toBeNull();
    expect(formatContextBudgetSummary({ usedTokens: 1_000, maxTokens: 0 })).toBeNull();
    expect(formatContextBudgetSummary({ usedTokens: -1, maxTokens: 100_000 })).toBeNull();
    expect(formatContextBudgetSummary({ usedTokens: Number.NaN, maxTokens: 100_000 })).toBeNull();
  });

  it("computes normal, warning, and critical tones at 75% and 90% thresholds", () => {
    expect(formatContextBudgetSummary({ usedTokens: 0, maxTokens: 200_000 })).toEqual({
      usedTokens: 0,
      maxTokens: 200_000,
      percentUsed: 0,
      tone: "normal",
    });

    expect(formatContextBudgetSummary({ usedTokens: 74_000, maxTokens: 100_000 })).toEqual({
      usedTokens: 74_000,
      maxTokens: 100_000,
      percentUsed: 74,
      tone: "normal",
    });

    expect(formatContextBudgetSummary({ usedTokens: 75_000, maxTokens: 100_000 })).toEqual({
      usedTokens: 75_000,
      maxTokens: 100_000,
      percentUsed: 75,
      tone: "warning",
    });

    expect(formatContextBudgetSummary({ usedTokens: 89_000, maxTokens: 100_000 })).toEqual({
      usedTokens: 89_000,
      maxTokens: 100_000,
      percentUsed: 89,
      tone: "warning",
    });

    expect(formatContextBudgetSummary({ usedTokens: 90_000, maxTokens: 100_000 })).toEqual({
      usedTokens: 90_000,
      maxTokens: 100_000,
      percentUsed: 90,
      tone: "critical",
    });

    expect(formatContextBudgetSummary({ usedTokens: 120_000, maxTokens: 100_000 })).toEqual({
      usedTokens: 120_000,
      maxTokens: 100_000,
      percentUsed: 100,
      tone: "critical",
    });
  });
});
