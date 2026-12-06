import { ProviderInstanceId } from "@t3tools/contracts";
import {
  DEFAULT_SERVER_SETTINGS,
  MAX_VERIFICATION_GATE_COMMANDS,
  type ServerSettings,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  HARNESS_SETUP_PROFILES,
  buildHarnessOnboardingPatch,
  detectHarnessSetupReadiness,
} from "./harnessOnboarding.ts";
import { STARTER_HTTP_ASSERTION_GATE, STARTER_VERIFICATION_GATES } from "./verificationGates.ts";

function makeSettings(overrides: Partial<ServerSettings> = {}): ServerSettings {
  return {
    ...DEFAULT_SERVER_SETTINGS,
    ...overrides,
  };
}

describe("HARNESS_SETUP_PROFILES", () => {
  it("defines the three starter profiles with expected defaults", () => {
    expect(HARNESS_SETUP_PROFILES.map((profile) => profile.id)).toEqual([
      "solo-fast",
      "fullstack-verified",
      "autopilot-safe",
    ]);

    const solo = HARNESS_SETUP_PROFILES.find((p) => p.id === "solo-fast");
    expect(solo).toMatchObject({
      verificationGatesEnabled: true,
      autoRunAfterBuild: false,
      enableCostBudget: false,
      monthlySoftLimitUsd: null,
      monthlyHardLimitUsd: null,
      requireConfirmForHighRisk: true,
    });

    const fullstack = HARNESS_SETUP_PROFILES.find((p) => p.id === "fullstack-verified");
    expect(fullstack).toMatchObject({
      verificationGatesEnabled: true,
      autoRunAfterBuild: true,
      includeHttpHealthGate: true,
      enableCostBudget: true,
      monthlySoftLimitUsd: 50,
      monthlyHardLimitUsd: 100,
      enforceHardLimit: false,
      requireConfirmForHighRisk: true,
    });

    const autopilot = HARNESS_SETUP_PROFILES.find((p) => p.id === "autopilot-safe");
    expect(autopilot).toMatchObject({
      verificationGatesEnabled: true,
      autoRunAfterBuild: true,
      maxAutoFixRetries: 3,
      includeHttpHealthGate: true,
      enableCostBudget: true,
      monthlySoftLimitUsd: 40,
      monthlyHardLimitUsd: 80,
      enforceHardLimit: true,
      requireConfirmForHighRisk: true,
    });
  });
});

describe("detectHarnessSetupReadiness", () => {
  it("evaluates all six pillars on fresh default settings", () => {
    const report = detectHarnessSetupReadiness(makeSettings());

    expect(report.totalCount).toBe(6);
    // Default settings ship with enabled agentRoles and requireConfirmForHighRisk: true.
    expect(report.completedCount).toBe(2);
    expect(report.percent).toBe(33);
    expect(report.pillars).toEqual([
      { id: "agentRoles", label: "Agent roles", configured: true },
      { id: "planBuildModelPair", label: "Plan / Build pair", configured: false },
      { id: "verificationGates", label: "Verification gates", configured: false },
      { id: "costBudget", label: "Cost budget", configured: false },
      { id: "projectMemory", label: "Project memory", configured: false },
      { id: "approvalGateway", label: "Approval safety", configured: true },
    ]);
  });

  it("reports 0/6 when all roles and high-risk confirmation are disabled", () => {
    const report = detectHarnessSetupReadiness(
      makeSettings({
        agentRoles: DEFAULT_SERVER_SETTINGS.agentRoles.map((role) => ({
          ...role,
          enabled: false,
        })),
        approvalGateway: {
          ...DEFAULT_SERVER_SETTINGS.approvalGateway,
          enabled: false,
          requireConfirmForHighRisk: false,
        },
      }),
    );

    expect(report.completedCount).toBe(0);
    expect(report.totalCount).toBe(6);
    expect(report.percent).toBe(0);
    expect(report.pillars.every((pillar) => !pillar.configured)).toBe(true);
  });

  it("requires at least one enabled gate for verificationGates and vault or instruction files for projectMemory", () => {
    const incomplete = detectHarnessSetupReadiness(
      makeSettings({
        verificationGates: {
          enabled: true,
          autoRunAfterBuild: true,
          maxAutoFixRetries: 2,
          commands: [{ id: "lint", label: "Lint", command: "npm run lint", enabled: false }],
        },
        projectMemory: {
          enabled: true,
          autoInjectOnNewThread: false,
          obsidianVaultPath: "   ",
          instructionFiles: [],
        },
      }),
    );

    expect(incomplete.pillars.find((p) => p.id === "verificationGates")?.configured).toBe(false);
    expect(incomplete.pillars.find((p) => p.id === "projectMemory")?.configured).toBe(false);

    const withVaultOnly = detectHarnessSetupReadiness(
      makeSettings({
        projectMemory: {
          enabled: true,
          autoInjectOnNewThread: false,
          obsidianVaultPath: "/Users/me/Obsidian Vault",
          instructionFiles: [],
        },
      }),
    );
    expect(withVaultOnly.pillars.find((p) => p.id === "projectMemory")?.configured).toBe(true);
  });

  it("reports 6/6 (100%) when all pillars are configured", () => {
    const full = detectHarnessSetupReadiness(
      makeSettings({
        planBuildModelPair: {
          enabled: true,
          planModel: { instanceId: "codex" as ProviderInstanceId, model: "gpt-5.3-codex" },
          buildModel: null,
        },
        verificationGates: {
          enabled: true,
          autoRunAfterBuild: true,
          maxAutoFixRetries: 2,
          commands: [...STARTER_VERIFICATION_GATES],
        },
        costBudget: {
          enabled: true,
          monthlySoftLimitUsd: 50,
          monthlyHardLimitUsd: 100,
          warningThresholdPercent: 80,
          enforceHardLimit: false,
        },
        projectMemory: {
          enabled: true,
          autoInjectOnNewThread: true,
          obsidianVaultPath: "",
          instructionFiles: ["AGENTS.md"],
        },
      }),
    );

    expect(full.completedCount).toBe(6);
    expect(full.totalCount).toBe(6);
    expect(full.percent).toBe(100);
  });
});

describe("buildHarnessOnboardingPatch", () => {
  it("builds solo-fast patch without HTTP starter gate or cost budget enabled", () => {
    const currentSettings = makeSettings();
    const patch = buildHarnessOnboardingPatch({
      profileId: "solo-fast",
      currentSettings,
    });

    expect(patch.verificationGates?.enabled).toBe(true);
    expect(patch.verificationGates?.autoRunAfterBuild).toBe(false);
    expect(patch.verificationGates?.commands.map((gate) => gate.id)).toEqual(
      STARTER_VERIFICATION_GATES.map((gate) => gate.id),
    );
    expect(patch.costBudget).toEqual({
      enabled: false,
      monthlySoftLimitUsd: null,
      monthlyHardLimitUsd: null,
      warningThresholdPercent: 80,
      enforceHardLimit: false,
    });
    expect(patch.approvalGateway?.requireConfirmForHighRisk).toBe(true);
  });

  it("builds fullstack-verified patch with auto-verify and HTTP health starter gate", () => {
    const patch = buildHarnessOnboardingPatch({
      profileId: "fullstack-verified",
      currentSettings: makeSettings(),
    });

    expect(patch.verificationGates?.enabled).toBe(true);
    expect(patch.verificationGates?.autoRunAfterBuild).toBe(true);
    expect(patch.verificationGates?.commands.map((gate) => gate.id)).toEqual([
      ...STARTER_VERIFICATION_GATES.map((gate) => gate.id),
      STARTER_HTTP_ASSERTION_GATE.id,
    ]);
    expect(patch.costBudget).toEqual({
      enabled: true,
      monthlySoftLimitUsd: 50,
      monthlyHardLimitUsd: 100,
      warningThresholdPercent: 80,
      enforceHardLimit: false,
    });
  });

  it("builds autopilot-safe patch with 3 retries and enforced hard budget limit", () => {
    const patch = buildHarnessOnboardingPatch({
      profileId: "autopilot-safe",
      currentSettings: makeSettings(),
    });

    expect(patch.verificationGates?.enabled).toBe(true);
    expect(patch.verificationGates?.autoRunAfterBuild).toBe(true);
    expect(patch.verificationGates?.maxAutoFixRetries).toBe(3);
    expect(
      patch.verificationGates?.commands.some((g) => g.id === STARTER_HTTP_ASSERTION_GATE.id),
    ).toBe(true);
    expect(patch.costBudget).toEqual({
      enabled: true,
      monthlySoftLimitUsd: 40,
      monthlyHardLimitUsd: 80,
      warningThresholdPercent: 80,
      enforceHardLimit: true,
    });
    expect(patch.approvalGateway?.requireConfirmForHighRisk).toBe(true);
  });

  it("merges starter gates without duplicating existing gate IDs and preserves obsidianVaultPath and webhookUrl", () => {
    const currentSettings = makeSettings({
      verificationGates: {
        enabled: false,
        autoRunAfterBuild: false,
        maxAutoFixRetries: 1,
        commands: [
          {
            id: "typecheck",
            label: "Custom Typecheck",
            command: "vp run typecheck",
            enabled: true,
          },
          {
            id: "app-health",
            label: "Existing Health",
            command: "http://127.0.0.1:4000/healthz",
            enabled: true,
            kind: "http",
            expectedStatus: 204,
          },
        ],
      },
      projectMemory: {
        enabled: false,
        autoInjectOnNewThread: false,
        obsidianVaultPath: "/Users/private/My Vault",
        instructionFiles: ["AGENTS.md", "CLAUDE.md"],
      },
      approvalGateway: {
        enabled: true,
        webhookUrl: "https://hooks.slack.com/services/KEEP/THIS/SECRET",
        webhookFormat: "slack",
        minRiskLevel: "medium",
        requireConfirmForHighRisk: false,
      },
    });

    const patch = buildHarnessOnboardingPatch({
      profileId: "fullstack-verified",
      currentSettings,
    });

    const gateIds = patch.verificationGates?.commands.map((g) => g.id);
    expect(gateIds).toEqual(["typecheck", "app-health", "lint", "test", "build"]);
    expect(patch.verificationGates?.commands[0]?.command).toBe("vp run typecheck");
    expect(patch.verificationGates?.commands[1]?.command).toBe("http://127.0.0.1:4000/healthz");

    expect(patch.projectMemory?.obsidianVaultPath).toBe("/Users/private/My Vault");
    expect(patch.projectMemory?.enabled).toBe(true);
    expect(patch.approvalGateway).toEqual({
      enabled: true,
      webhookUrl: "https://hooks.slack.com/services/KEEP/THIS/SECRET",
      webhookFormat: "slack",
      minRiskLevel: "medium",
      requireConfirmForHighRisk: true,
    });
  });

  it("respects MAX_VERIFICATION_GATE_COMMANDS cap and explicit overrides", () => {
    const existingGates = Array.from({ length: MAX_VERIFICATION_GATE_COMMANDS - 1 }, (_, i) => ({
      id: `custom-${i}`,
      label: `Custom ${i}`,
      command: `echo ${i}`,
      enabled: true,
    }));

    const patch = buildHarnessOnboardingPatch({
      profileId: "solo-fast",
      currentSettings: makeSettings({
        verificationGates: {
          enabled: false,
          autoRunAfterBuild: false,
          maxAutoFixRetries: 0,
          commands: existingGates,
        },
      }),
      includeStarterGates: true,
      enableAutoVerify: true,
      enableCostBudget: true,
      monthlySoftLimitUsd: 25,
      monthlyHardLimitUsd: 60,
      enforceHardLimit: true,
      requireConfirmForHighRisk: false,
    });

    expect(patch.verificationGates?.commands.length).toBe(MAX_VERIFICATION_GATE_COMMANDS);
    expect(patch.verificationGates?.autoRunAfterBuild).toBe(true);
    expect(patch.costBudget).toEqual({
      enabled: true,
      monthlySoftLimitUsd: 25,
      monthlyHardLimitUsd: 60,
      warningThresholdPercent: 80,
      enforceHardLimit: true,
    });
    expect(patch.approvalGateway?.requireConfirmForHighRisk).toBe(false);
  });

  it("skips starter gates when includeStarterGates is false", () => {
    const patch = buildHarnessOnboardingPatch({
      profileId: "fullstack-verified",
      currentSettings: makeSettings(),
      includeStarterGates: false,
    });

    expect(patch.verificationGates?.commands).toEqual([]);
  });
});
