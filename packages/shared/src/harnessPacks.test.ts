import {
  DEFAULT_AGENT_ROLES,
  MAX_AGENT_ROLES,
  MAX_PROJECT_MEMORY_INSTRUCTION_FILES,
  MAX_VERIFICATION_GATE_COMMANDS,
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

    const serialized = JSON.stringify(pack);
    expect(serialized).not.toContain("obsidianVaultPath");
    expect(serialized).not.toContain("secret-local");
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
  });
});
