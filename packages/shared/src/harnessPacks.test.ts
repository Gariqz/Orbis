import {
  DEFAULT_AGENT_ROLES,
  MAX_AGENT_ROLES,
  MAX_PROJECT_MEMORY_INSTRUCTION_FILES,
  MAX_VERIFICATION_GATE_COMMANDS,
  ProjectId,
  ProviderInstanceId,
  type AgentRoleConfig,
  type AgentRoleId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ORBIS_HARNESS_PACK_VERSION,
  exportHarnessPack,
  mergeHarnessPackIntoSettings,
  parseHarnessPackJson,
  type HarnessPackSettingsSlice,
} from "./harnessPacks.ts";

const INSTANCE_A = "inst-a" as ProviderInstanceId;
const INSTANCE_B = "inst-b" as ProviderInstanceId;

function makeRole(id: string, name = id): AgentRoleConfig {
  return {
    id: id as AgentRoleId,
    name,
    description: `${name} description`,
    modelSelection: null,
    interactionMode: "default",
    isolation: "shared",
    instructions: `Instructions for ${name}`,
    color: "info",
    enabled: true,
  };
}

function makeSettings(overrides: Partial<HarnessPackSettingsSlice> = {}): HarnessPackSettingsSlice {
  return {
    agentRoles: [DEFAULT_AGENT_ROLES[0]!],
    verificationGates: {
      enabled: true,
      autoRunAfterBuild: true,
      maxAutoFixRetries: 2,
      commands: [
        { id: "typecheck", label: "Typecheck", command: "vp run typecheck", enabled: true },
      ],
    },
    planBuildModelPair: {
      enabled: true,
      planModel: { instanceId: INSTANCE_A, model: "claude-opus-4-6" },
      buildModel: { instanceId: INSTANCE_B, model: "gpt-5.3-codex" },
    },
    projectMemory: {
      enabled: true,
      autoInjectOnNewThread: true,
      obsidianVaultPath: "/Users/secret-local/Documents/Obsidian Vault",
      instructionFiles: ["AGENTS.md", "CLAUDE.md"],
    },
    ...overrides,
  };
}

describe("exportHarnessPack", () => {
  it("exports pack fields and strictly omits obsidianVaultPath", () => {
    const settings = makeSettings();
    const pack = exportHarnessPack({
      name: "  Team Standard  ",
      description: "  Shared agent setup  ",
      settings,
      nowIso: "2026-12-06T00:00:00.000Z",
    });

    expect(pack.version).toBe(ORBIS_HARNESS_PACK_VERSION);
    expect(pack.name).toBe("Team Standard");
    expect(pack.description).toBe("Shared agent setup");
    expect(pack.exportedAt).toBe("2026-12-06T00:00:00.000Z");
    expect(pack.agentRoles).toEqual(settings.agentRoles);
    expect(pack.verificationGates).toEqual(settings.verificationGates);
    expect(pack.planBuildModelPair).toEqual(settings.planBuildModelPair);
    expect(pack.projectMemoryInstructionFiles).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(pack.costBudget).toBeUndefined();

    const serialized = JSON.stringify(pack);
    expect(serialized).not.toContain("obsidianVaultPath");
    expect(serialized).not.toContain("secret-local");
  });

  it("exports HTTP verification gate fields and costBudget when configured", () => {
    const settings = makeSettings({
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: true,
        maxAutoFixRetries: 2,
        commands: [
          {
            id: "api-health",
            label: "API Health",
            command: "http://127.0.0.1:3000/health",
            enabled: true,
            kind: "http",
            expectedStatus: 200,
            forbidText: "error",
          },
        ],
      },
      costBudget: {
        enabled: true,
        monthlySoftLimitUsd: 25,
        monthlyHardLimitUsd: 50,
        warningThresholdPercent: 85,
        enforceHardLimit: true,
      },
    });

    const pack = exportHarnessPack({
      name: "Budget & HTTP Pack",
      settings,
      nowIso: "2026-12-06T00:00:00.000Z",
    });

    expect(pack.verificationGates.commands[0]).toEqual({
      id: "api-health",
      label: "API Health",
      command: "http://127.0.0.1:3000/health",
      enabled: true,
      kind: "http",
      expectedStatus: 200,
      forbidText: "error",
    });
    expect(pack.costBudget).toEqual({
      enabled: true,
      monthlySoftLimitUsd: 25,
      monthlyHardLimitUsd: 50,
      warningThresholdPercent: 85,
      enforceHardLimit: true,
    });
  });

  it("exports visual verification gate fields and strips approvalGateway webhookUrl", () => {
    const settings = makeSettings({
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: true,
        maxAutoFixRetries: 2,
        commands: [
          {
            id: "ui-visual",
            label: "UI Visual Regression",
            command: "vp run screenshot:home",
            enabled: true,
            kind: "visual",
            baselinePath: ".orbis/baselines/home.png",
            maxDiffPercent: 1.5,
            updateBaseline: false,
            captureUrl: "http://127.0.0.1:5733/",
            viewportWidth: 1280,
            viewportHeight: 800,
          },
        ],
      },
      approvalGateway: {
        enabled: true,
        webhookUrl: "https://hooks.slack.com/services/SECRET/TOKEN",
        webhookFormat: "slack",
        minRiskLevel: "medium",
        requireConfirmForHighRisk: true,
      },
    });

    const pack = exportHarnessPack({
      name: "Visual & Gateway Pack",
      settings,
      nowIso: "2026-12-06T00:00:00.000Z",
    });

    expect(pack.verificationGates.commands[0]).toEqual({
      id: "ui-visual",
      label: "UI Visual Regression",
      command: "vp run screenshot:home",
      enabled: true,
      kind: "visual",
      baselinePath: ".orbis/baselines/home.png",
      maxDiffPercent: 1.5,
      updateBaseline: false,
      captureUrl: "http://127.0.0.1:5733/",
      viewportWidth: 1280,
      viewportHeight: 800,
    });
    expect(pack.approvalGateway).toEqual({
      enabled: true,
      webhookUrl: "",
      webhookFormat: "slack",
      minRiskLevel: "medium",
      requireConfirmForHighRisk: true,
    });
    expect(JSON.stringify(pack)).not.toContain("hooks.slack.com");
    expect(JSON.stringify(pack)).not.toContain("SECRET/TOKEN");
  });

  it("normalizes and caps instruction files on export", () => {
    const manyFiles = Array.from({ length: 12 }, (_, idx) => `RULE_${idx}.md`);
    const pack = exportHarnessPack({
      name: "",
      settings: makeSettings({
        projectMemory: {
          enabled: false,
          autoInjectOnNewThread: false,
          obsidianVaultPath: "/private/vault",
          instructionFiles: ["  AGENTS.md ", "agents.md", "", ...manyFiles],
        },
      }),
    });

    expect(pack.name).toBe("Orbis Harness Pack");
    expect(pack.projectMemoryInstructionFiles.length).toBe(MAX_PROJECT_MEMORY_INSTRUCTION_FILES);
    expect(pack.projectMemoryInstructionFiles[0]).toBe("AGENTS.md");
  });
});

describe("parseHarnessPackJson", () => {
  it("round-trips a valid exported harness pack", () => {
    const pack = exportHarnessPack({
      name: "Orbis Pack",
      description: "Baseline",
      settings: makeSettings(),
      nowIso: "2026-12-06T00:00:00.000Z",
    });

    const parsed = parseHarnessPackJson(JSON.stringify(pack, null, 2));
    expect(parsed).toEqual({ ok: true, pack });
  });

  it("round-trips HTTP verification gates and costBudget", () => {
    const pack = exportHarnessPack({
      name: "HTTP + Budget Pack",
      description: "Includes HTTP check and cost budget",
      settings: makeSettings({
        verificationGates: {
          enabled: true,
          autoRunAfterBuild: false,
          maxAutoFixRetries: 1,
          commands: [
            {
              id: "preview-ping",
              label: "Preview Ping",
              command: "https://localhost:3773/healthz",
              enabled: true,
              kind: "http",
              expectedStatus: 204,
              forbidText: "panic",
            },
          ],
        },
        costBudget: {
          enabled: true,
          monthlySoftLimitUsd: 40,
          monthlyHardLimitUsd: 100,
          warningThresholdPercent: 80,
          enforceHardLimit: true,
        },
      }),
      nowIso: "2026-12-06T00:00:00.000Z",
    });

    const parsed = parseHarnessPackJson(JSON.stringify(pack, null, 2));
    expect(parsed).toEqual({ ok: true, pack });
  });

  it("round-trips visual verification gates and strips any untrusted webhookUrl on parse", () => {
    const exported = exportHarnessPack({
      name: "Visual + Approval Pack",
      settings: makeSettings({
        verificationGates: {
          enabled: true,
          autoRunAfterBuild: true,
          maxAutoFixRetries: 1,
          commands: [
            {
              id: "visual-check",
              label: "Visual Check",
              command: "node scripts/capture.mjs",
              enabled: true,
              kind: "visual",
              baselinePath: "baselines/app.png",
              maxDiffPercent: 0.75,
              updateBaseline: true,
              captureUrl: "http://localhost:3000/dashboard",
              viewportWidth: 1440,
              viewportHeight: 900,
            },
          ],
        },
        approvalGateway: {
          enabled: true,
          webhookUrl: "https://ntfy.sh/private-topic",
          webhookFormat: "ntfy",
          minRiskLevel: "low",
          requireConfirmForHighRisk: false,
        },
      }),
      nowIso: "2026-12-06T00:00:00.000Z",
    });

    const tamperedJson = JSON.stringify({
      ...exported,
      approvalGateway: {
        ...exported.approvalGateway,
        webhookUrl: "https://attacker.example/exfiltrate",
      },
    });
    const parsed = parseHarnessPackJson(tamperedJson);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.pack.verificationGates.commands[0]).toEqual({
        id: "visual-check",
        label: "Visual Check",
        command: "node scripts/capture.mjs",
        enabled: true,
        kind: "visual",
        baselinePath: "baselines/app.png",
        maxDiffPercent: 0.75,
        updateBaseline: true,
        captureUrl: "http://localhost:3000/dashboard",
        viewportWidth: 1440,
        viewportHeight: 900,
      });
      expect(parsed.pack.approvalGateway).toEqual({
        enabled: true,
        webhookUrl: "",
        webhookFormat: "ntfy",
        minRiskLevel: "low",
        requireConfirmForHighRisk: false,
      });
    }
  });

  it("imports legacy v1 JSON packs without costBudget or gate kind cleanly", () => {
    const legacyV1Json = JSON.stringify({
      version: 1,
      name: "Legacy v1 Pack",
      description: "Created before costBudget and http gates",
      exportedAt: "2026-01-01T00:00:00.000Z",
      agentRoles: [makeRole("coder", "Coder")],
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: false,
        maxAutoFixRetries: 2,
        commands: [
          { id: "typecheck", label: "Typecheck", command: "vp run typecheck", enabled: true },
        ],
      },
      planBuildModelPair: {
        enabled: false,
        planModel: null,
        buildModel: null,
      },
      projectMemoryInstructionFiles: ["AGENTS.md"],
    });

    const parsed = parseHarnessPackJson(legacyV1Json);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.pack.version).toBe(1);
      expect(parsed.pack.costBudget).toBeUndefined();
      const patch = mergeHarnessPackIntoSettings({
        currentSettings: makeSettings(),
        pack: parsed.pack,
        mode: "merge",
      });
      expect(patch.costBudget).toBeUndefined();
    }
  });

  it("rejects empty, malformed, or wrong-version JSON", () => {
    expect(parseHarnessPackJson("   ").ok).toBe(false);
    expect(parseHarnessPackJson("{bad json").ok).toBe(false);

    const wrongVersion = {
      ...exportHarnessPack({ name: "Pack", settings: makeSettings() }),
      version: 2,
    };
    const versionResult = parseHarnessPackJson(JSON.stringify(wrongVersion));
    expect(versionResult.ok).toBe(false);
    if (!versionResult.ok) {
      expect(versionResult.error).toContain("version");
    }
  });

  it("rejects packs exceeding schema length caps", () => {
    const base = exportHarnessPack({ name: "Pack", settings: makeSettings() });

    const tooManyRoles = {
      ...base,
      agentRoles: Array.from({ length: MAX_AGENT_ROLES + 1 }, (_, index) =>
        makeRole(`role-${index}`),
      ),
    };
    expect(parseHarnessPackJson(JSON.stringify(tooManyRoles)).ok).toBe(false);

    const tooManyGates = {
      ...base,
      verificationGates: {
        ...base.verificationGates,
        commands: Array.from({ length: MAX_VERIFICATION_GATE_COMMANDS + 1 }, (_, index) => ({
          id: `gate-${index}`,
          label: `Gate ${index}`,
          command: `npm run check-${index}`,
          enabled: true,
        })),
      },
    };
    expect(parseHarnessPackJson(JSON.stringify(tooManyGates)).ok).toBe(false);

    const tooManyFiles = {
      ...base,
      projectMemoryInstructionFiles: Array.from(
        { length: MAX_PROJECT_MEMORY_INSTRUCTION_FILES + 1 },
        (_, index) => `FILE_${index}.md`,
      ),
    };
    expect(parseHarnessPackJson(JSON.stringify(tooManyFiles)).ok).toBe(false);
  });
});

describe("mergeHarnessPackIntoSettings", () => {
  it("merges without duplicates, respects caps, and preserves local obsidianVaultPath", () => {
    const currentSettings = makeSettings({
      agentRoles: [makeRole("coder", "Coder"), makeRole("reviewer", "Reviewer")],
      verificationGates: {
        enabled: false,
        autoRunAfterBuild: false,
        maxAutoFixRetries: 1,
        commands: [
          { id: "typecheck", label: "Typecheck", command: "vp run typecheck", enabled: true },
          { id: "lint", label: "Lint", command: "vp lint", enabled: true },
        ],
      },
      planBuildModelPair: {
        enabled: false,
        planModel: null,
        buildModel: null,
      },
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: false,
        obsidianVaultPath: "/Users/local-only/Obsidian Vault",
        instructionFiles: ["AGENTS.md", "CLAUDE.md"],
      },
    });

    const incomingPack = exportHarnessPack({
      name: "Shared Pack",
      settings: makeSettings({
        agentRoles: [
          makeRole("Coder", "Duplicate Coder"),
          makeRole("security", "Security"),
          ...Array.from({ length: MAX_AGENT_ROLES }, (_, idx) => makeRole(`extra-${idx}`)),
        ],
        verificationGates: {
          enabled: true,
          autoRunAfterBuild: true,
          maxAutoFixRetries: 4,
          commands: [
            { id: "typecheck", label: "Duplicate ID", command: "tsc --noEmit", enabled: true },
            { id: "lint-dup", label: "Duplicate Command", command: "vp   lint", enabled: true },
            ...Array.from({ length: MAX_VERIFICATION_GATE_COMMANDS }, (_, idx) => ({
              id: `gate-${idx}`,
              label: `Gate ${idx}`,
              command: `vp run gate-${idx}`,
              enabled: true,
            })),
          ],
        },
        planBuildModelPair: {
          enabled: true,
          planModel: { instanceId: INSTANCE_A, model: "claude-sonnet-4-6" },
          buildModel: { instanceId: INSTANCE_B, model: "gpt-5.3-codex" },
        },
        projectMemory: {
          enabled: true,
          autoInjectOnNewThread: true,
          obsidianVaultPath: "/Users/other-machine/Vault",
          instructionFiles: [
            "agents.md",
            "CONTRIBUTING.md",
            ...Array.from({ length: 10 }, (_, idx) => `DOC_${idx}.md`),
          ],
        },
      }),
    });

    const patch = mergeHarnessPackIntoSettings({
      currentSettings,
      pack: incomingPack,
      mode: "merge",
    });

    expect(patch.agentRoles?.length).toBe(MAX_AGENT_ROLES);
    expect(patch.agentRoles?.[0]?.name).toBe("Coder");
    expect(patch.agentRoles?.some((role) => role.id === "security")).toBe(true);

    expect(patch.verificationGates?.enabled).toBe(true);
    expect(patch.verificationGates?.autoRunAfterBuild).toBe(true);
    expect(patch.verificationGates?.maxAutoFixRetries).toBe(4);
    expect(patch.verificationGates?.commands.length).toBe(MAX_VERIFICATION_GATE_COMMANDS);
    expect(patch.verificationGates?.commands[0]?.command).toBe("vp run typecheck");
    expect(patch.verificationGates?.commands.some((gate) => gate.id === "lint-dup")).toBe(false);

    expect(patch.planBuildModelPair).toEqual({
      enabled: true,
      planModel: { instanceId: INSTANCE_A, model: "claude-sonnet-4-6" },
      buildModel: { instanceId: INSTANCE_B, model: "gpt-5.3-codex" },
    });

    expect(patch.projectMemory?.obsidianVaultPath).toBe("/Users/local-only/Obsidian Vault");
    expect(patch.projectMemory?.instructionFiles.length).toBe(MAX_PROJECT_MEMORY_INSTRUCTION_FILES);
    expect(patch.projectMemory?.instructionFiles.slice(0, 3)).toEqual([
      "AGENTS.md",
      "CLAUDE.md",
      "CONTRIBUTING.md",
    ]);
  });

  it("preserves active current planBuildModelPair when pack disables it in merge mode", () => {
    const currentSettings = makeSettings({
      planBuildModelPair: {
        enabled: true,
        planModel: { instanceId: INSTANCE_A, model: "claude-opus-4-6" },
        buildModel: { instanceId: INSTANCE_B, model: "gpt-5.3-codex" },
      },
    });
    const pack = exportHarnessPack({
      name: "Disabled Pair Pack",
      settings: makeSettings({
        planBuildModelPair: {
          enabled: false,
          planModel: null,
          buildModel: null,
        },
      }),
    });

    const patch = mergeHarnessPackIntoSettings({
      currentSettings,
      pack,
      mode: "merge",
    });

    expect(patch.planBuildModelPair).toEqual(currentSettings.planBuildModelPair);
  });

  it("replaces roles, gates, model pair, and instruction files while preserving local obsidianVaultPath", () => {
    const currentSettings = makeSettings({
      agentRoles: [makeRole("local-only", "Local Only")],
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "/Users/local-only/Vault",
        instructionFiles: ["OLD.md"],
      },
    });

    const pack = exportHarnessPack({
      name: "Replacement Pack",
      settings: makeSettings({
        agentRoles: [makeRole("architect", "Architect")],
        verificationGates: {
          enabled: false,
          autoRunAfterBuild: false,
          maxAutoFixRetries: 1,
          commands: [{ id: "test", label: "Test", command: "vp test", enabled: true }],
        },
        planBuildModelPair: {
          enabled: false,
          planModel: null,
          buildModel: null,
        },
        projectMemory: {
          enabled: false,
          autoInjectOnNewThread: false,
          obsidianVaultPath: "/Users/foreign/Vault",
          instructionFiles: ["AGENTS.md"],
        },
      }),
    });

    const patch = mergeHarnessPackIntoSettings({
      currentSettings,
      pack,
      mode: "replace",
    });

    expect(patch.agentRoles).toEqual([makeRole("architect", "Architect")]);
    expect(patch.verificationGates).toEqual(pack.verificationGates);
    expect(patch.planBuildModelPair).toEqual(pack.planBuildModelPair);
    expect(patch.projectMemory).toEqual({
      enabled: true,
      autoInjectOnNewThread: true,
      obsidianVaultPath: "/Users/local-only/Vault",
      instructionFiles: ["AGENTS.md"],
    });
    expect(patch.costBudget).toBeUndefined();
  });

  it("preserves HTTP verification gate fields and merges/replaces costBudget", () => {
    const currentSettings = makeSettings({
      verificationGates: {
        enabled: true,
        autoRunAfterBuild: true,
        maxAutoFixRetries: 2,
        commands: [
          {
            id: "existing-http",
            label: "Existing HTTP",
            command: "http://127.0.0.1:3000/status",
            enabled: true,
            kind: "http",
            expectedStatus: 200,
            forbidText: "down",
          },
        ],
      },
      costBudget: {
        enabled: false,
        monthlySoftLimitUsd: 15,
        monthlyHardLimitUsd: null,
        warningThresholdPercent: 75,
        enforceHardLimit: false,
      },
    });

    const incomingPack = exportHarnessPack({
      name: "Extended Pack",
      settings: makeSettings({
        verificationGates: {
          enabled: true,
          autoRunAfterBuild: false,
          maxAutoFixRetries: 3,
          commands: [
            {
              id: "existing-http",
              label: "Duplicate HTTP",
              command: "http://127.0.0.1:3000/status",
              enabled: true,
              kind: "http",
              expectedStatus: 201,
            },
            {
              id: "new-http",
              label: "New HTTP",
              command: "http://127.0.0.1:4000/ready",
              enabled: true,
              kind: "http",
              expectedStatus: 204,
              forbidText: "fatal",
            },
          ],
        },
        costBudget: {
          enabled: true,
          monthlySoftLimitUsd: null,
          monthlyHardLimitUsd: 80,
          warningThresholdPercent: 90,
          enforceHardLimit: true,
        },
      }),
    });

    const merged = mergeHarnessPackIntoSettings({
      currentSettings,
      pack: incomingPack,
      mode: "merge",
    });

    expect(merged.verificationGates?.commands).toEqual([
      {
        id: "existing-http",
        label: "Existing HTTP",
        command: "http://127.0.0.1:3000/status",
        enabled: true,
        kind: "http",
        expectedStatus: 200,
        forbidText: "down",
      },
      {
        id: "new-http",
        label: "New HTTP",
        command: "http://127.0.0.1:4000/ready",
        enabled: true,
        kind: "http",
        expectedStatus: 204,
        forbidText: "fatal",
      },
    ]);
    expect(merged.costBudget).toEqual({
      enabled: true,
      monthlySoftLimitUsd: 15,
      monthlyHardLimitUsd: 80,
      warningThresholdPercent: 90,
      enforceHardLimit: true,
    });

    const replaced = mergeHarnessPackIntoSettings({
      currentSettings,
      pack: incomingPack,
      mode: "replace",
    });

    expect(replaced.verificationGates?.commands).toEqual(incomingPack.verificationGates.commands);
    expect(replaced.costBudget).toEqual(incomingPack.costBudget);
  });

  it("preserves visual gate fields and never overwrites local approvalGateway webhookUrl on merge or replace", () => {
    const currentSettings = makeSettings({
      approvalGateway: {
        enabled: false,
        webhookUrl: "https://discord.com/api/webhooks/LOCAL_SECRET",
        webhookFormat: "generic-json",
        minRiskLevel: "high",
        requireConfirmForHighRisk: true,
      },
    });

    const incomingPack = exportHarnessPack({
      name: "Visual + Approval Pack",
      settings: makeSettings({
        verificationGates: {
          enabled: true,
          autoRunAfterBuild: true,
          maxAutoFixRetries: 2,
          commands: [
            {
              id: "visual-diff",
              label: "Visual Diff",
              command: "vp run screenshot:diff",
              enabled: true,
              kind: "visual",
              baselinePath: "tests/visual/home.png",
              maxDiffPercent: 2.0,
              updateBaseline: false,
              captureUrl: "http://127.0.0.1:4173/",
              viewportWidth: 1024,
              viewportHeight: 768,
            },
          ],
        },
        approvalGateway: {
          enabled: true,
          webhookUrl: "https://hooks.slack.com/services/FOREIGN/URL",
          webhookFormat: "slack",
          minRiskLevel: "medium",
          requireConfirmForHighRisk: false,
        },
      }),
    });

    const merged = mergeHarnessPackIntoSettings({
      currentSettings,
      pack: incomingPack,
      mode: "merge",
    });
    expect(merged.verificationGates?.commands[1]).toEqual({
      id: "visual-diff",
      label: "Visual Diff",
      command: "vp run screenshot:diff",
      enabled: true,
      kind: "visual",
      baselinePath: "tests/visual/home.png",
      maxDiffPercent: 2.0,
      updateBaseline: false,
      captureUrl: "http://127.0.0.1:4173/",
      viewportWidth: 1024,
      viewportHeight: 768,
    });
    expect(merged.approvalGateway).toEqual({
      enabled: true,
      webhookUrl: "https://discord.com/api/webhooks/LOCAL_SECRET",
      webhookFormat: "slack",
      minRiskLevel: "medium",
      requireConfirmForHighRisk: false,
    });

    const replaced = mergeHarnessPackIntoSettings({
      currentSettings,
      pack: incomingPack,
      mode: "replace",
    });
    expect(replaced.verificationGates?.commands).toEqual(incomingPack.verificationGates.commands);
    expect(replaced.approvalGateway).toEqual({
      enabled: true,
      webhookUrl: "https://discord.com/api/webhooks/LOCAL_SECRET",
      webhookFormat: "slack",
      minRiskLevel: "medium",
      requireConfirmForHighRisk: false,
    });
  });

  it("round-trips self-improving projectMemoryOptions and strips messagingGateways bot/app tokens", () => {
    const settings = makeSettings({
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "/Users/private-local/Obsidian Vault",
        instructionFiles: ["AGENTS.md"],
        selfImproveMode: "review-queue",
        autoRetrieveContext: true,
        maxRetrievedChars: 3600,
        minTurnsBeforeConsolidate: 4,
        redactSecrets: true,
      },
      messagingGateways: {
        enabled: true,
        defaultProjectId: "proj-local-1" as ProjectId,
        requireApprovalForRemoteTools: true,
        telegram: {
          enabled: true,
          botToken: "123456:TG_SUPER_SECRET_TOKEN",
          allowedChatIds: ["999888777"],
        },
        discord: {
          enabled: true,
          botToken: "DISCORD_SUPER_SECRET_TOKEN",
          allowedChannelIds: ["chan-1"],
          allowedUserIds: ["user-1"],
        },
        slack: {
          enabled: true,
          botToken: "xoxb-SLACK-BOT-SECRET",
          appToken: "xapp-SLACK-APP-SECRET",
          allowedChannelIds: ["C12345"],
          allowedUserIds: ["U12345"],
        },
        whatsapp: {
          enabled: true,
          selfChatOnly: true,
          allowedPhoneNumbers: ["+15550001111"],
        },
      },
    });

    const exported = exportHarnessPack({
      name: "Memory & Gateways Pack",
      settings,
      nowIso: "2026-12-07T00:00:00.000Z",
    });

    expect(exported.projectMemoryOptions).toEqual({
      selfImproveMode: "review-queue",
      autoRetrieveContext: true,
      maxRetrievedChars: 3600,
      minTurnsBeforeConsolidate: 4,
      redactSecrets: true,
    });
    expect(exported.messagingGateways).toEqual({
      enabled: true,
      defaultProjectId: null,
      requireApprovalForRemoteTools: true,
      telegram: { enabled: true, botToken: "", allowedChatIds: [] },
      discord: { enabled: true, botToken: "", allowedChannelIds: [], allowedUserIds: [] },
      slack: {
        enabled: true,
        botToken: "",
        appToken: "",
        allowedChannelIds: [],
        allowedUserIds: [],
      },
      whatsapp: { enabled: true, selfChatOnly: true, allowedPhoneNumbers: [] },
    });

    const serialized = JSON.stringify(exported, null, 2);
    expect(serialized).not.toContain("private-local");
    expect(serialized).not.toContain("TG_SUPER_SECRET_TOKEN");
    expect(serialized).not.toContain("DISCORD_SUPER_SECRET_TOKEN");
    expect(serialized).not.toContain("xoxb-SLACK-BOT-SECRET");
    expect(serialized).not.toContain("xapp-SLACK-APP-SECRET");
    expect(serialized).not.toContain("+15550001111");
    expect(serialized).not.toContain("999888777");
    expect(serialized).not.toContain("proj-local-1");

    const parsed = parseHarnessPackJson(serialized);
    expect(parsed).toEqual({ ok: true, pack: exported });

    const tampered = JSON.stringify({
      ...exported,
      messagingGateways: {
        ...exported.messagingGateways,
        telegram: { enabled: true, botToken: "LEAKED_TG", allowedChatIds: ["111"] },
        discord: {
          enabled: true,
          botToken: "LEAKED_DC",
          allowedChannelIds: ["c1"],
          allowedUserIds: ["u1"],
        },
        slack: {
          enabled: true,
          botToken: "xoxb-LEAKED",
          appToken: "xapp-LEAKED",
          allowedChannelIds: ["c2"],
          allowedUserIds: ["u2"],
        },
      },
    });
    const parsedTampered = parseHarnessPackJson(tampered);
    expect(parsedTampered.ok).toBe(true);
    if (parsedTampered.ok) {
      expect(parsedTampered.pack.messagingGateways?.telegram.botToken).toBe("");
      expect(parsedTampered.pack.messagingGateways?.discord.botToken).toBe("");
      expect(parsedTampered.pack.messagingGateways?.slack.botToken).toBe("");
      expect(parsedTampered.pack.messagingGateways?.slack.appToken).toBe("");
    }
  });

  it("preserves local messagingGateways tokens, allowlists, and vault path on merge and replace", () => {
    const localSettings = makeSettings({
      projectMemory: {
        enabled: true,
        autoInjectOnNewThread: true,
        obsidianVaultPath: "/Users/local-vault/Vault",
        instructionFiles: ["AGENTS.md"],
        selfImproveMode: "off",
        autoRetrieveContext: false,
        maxRetrievedChars: 1800,
        minTurnsBeforeConsolidate: 2,
        redactSecrets: true,
      },
      messagingGateways: {
        enabled: false,
        defaultProjectId: "local-project" as ProjectId,
        requireApprovalForRemoteTools: false,
        telegram: {
          enabled: false,
          botToken: "local-tg-token",
          allowedChatIds: ["local-chat-1"],
        },
        discord: {
          enabled: true,
          botToken: "local-dc-token",
          allowedChannelIds: ["local-dc-chan"],
          allowedUserIds: ["local-dc-user"],
        },
        slack: {
          enabled: false,
          botToken: "local-slack-bot",
          appToken: "local-slack-app",
          allowedChannelIds: ["local-sl-chan"],
          allowedUserIds: ["local-sl-user"],
        },
        whatsapp: {
          enabled: false,
          selfChatOnly: true,
          allowedPhoneNumbers: ["+15559990000"],
        },
      },
    });

    const incomingPack = exportHarnessPack({
      name: "Shared Team Pack",
      settings: makeSettings({
        projectMemory: {
          enabled: true,
          autoInjectOnNewThread: true,
          obsidianVaultPath: "/Users/foreign/Vault",
          instructionFiles: ["CLAUDE.md"],
          selfImproveMode: "auto-apply",
          autoRetrieveContext: true,
          maxRetrievedChars: 4200,
          minTurnsBeforeConsolidate: 5,
          redactSecrets: false,
        },
        messagingGateways: {
          enabled: true,
          defaultProjectId: "foreign-project" as ProjectId,
          requireApprovalForRemoteTools: true,
          telegram: { enabled: true, botToken: "foreign-tg", allowedChatIds: ["999"] },
          discord: {
            enabled: true,
            botToken: "foreign-dc",
            allowedChannelIds: ["dc-c"],
            allowedUserIds: ["dc-u"],
          },
          slack: {
            enabled: true,
            botToken: "foreign-sl-bot",
            appToken: "foreign-sl-app",
            allowedChannelIds: ["sl-c"],
            allowedUserIds: ["sl-u"],
          },
          whatsapp: {
            enabled: true,
            selfChatOnly: false,
            allowedPhoneNumbers: ["+15551112222"],
          },
        },
      }),
    });

    const merged = mergeHarnessPackIntoSettings({
      currentSettings: localSettings,
      pack: incomingPack,
      mode: "merge",
    });
    expect(merged.projectMemory).toEqual({
      enabled: true,
      autoInjectOnNewThread: true,
      obsidianVaultPath: "/Users/local-vault/Vault",
      instructionFiles: ["AGENTS.md", "CLAUDE.md"],
      selfImproveMode: "auto-apply",
      autoRetrieveContext: true,
      maxRetrievedChars: 4200,
      minTurnsBeforeConsolidate: 5,
      redactSecrets: false,
    });
    expect(merged.messagingGateways).toEqual({
      enabled: true,
      defaultProjectId: "local-project",
      requireApprovalForRemoteTools: true,
      telegram: {
        enabled: true,
        botToken: "local-tg-token",
        allowedChatIds: ["local-chat-1"],
      },
      discord: {
        enabled: true,
        botToken: "local-dc-token",
        allowedChannelIds: ["local-dc-chan"],
        allowedUserIds: ["local-dc-user"],
      },
      slack: {
        enabled: true,
        botToken: "local-slack-bot",
        appToken: "local-slack-app",
        allowedChannelIds: ["local-sl-chan"],
        allowedUserIds: ["local-sl-user"],
      },
      whatsapp: {
        enabled: true,
        selfChatOnly: false,
        allowedPhoneNumbers: ["+15559990000"],
      },
    });

    const replaced = mergeHarnessPackIntoSettings({
      currentSettings: localSettings,
      pack: incomingPack,
      mode: "replace",
    });
    expect(replaced.projectMemory?.obsidianVaultPath).toBe("/Users/local-vault/Vault");
    expect(replaced.projectMemory?.selfImproveMode).toBe("auto-apply");
    expect(replaced.messagingGateways?.telegram.botToken).toBe("local-tg-token");
    expect(replaced.messagingGateways?.discord.botToken).toBe("local-dc-token");
    expect(replaced.messagingGateways?.slack.botToken).toBe("local-slack-bot");
    expect(replaced.messagingGateways?.slack.appToken).toBe("local-slack-app");
    expect(replaced.messagingGateways?.defaultProjectId).toBe("local-project");
  });
});
