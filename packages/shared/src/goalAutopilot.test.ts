import {
  DEFAULT_PROJECT_MEMORY,
  DEFAULT_VERIFICATION_GATES,
  type ProjectMemoryConfig,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildGoalAutopilotPrompt,
  GOAL_AUTOPILOT_PRESETS,
  parseGoalAutopilotDirective,
} from "./goalAutopilot.ts";

describe("GOAL_AUTOPILOT_PRESETS", () => {
  it("provides the 4 expected presets without em dashes", () => {
    expect(GOAL_AUTOPILOT_PRESETS.map((preset) => preset.id)).toEqual([
      "overnight-feature",
      "test-coverage-sweep",
      "refactor-and-verify",
      "security-hardening",
    ]);

    expect(GOAL_AUTOPILOT_PRESETS.map((preset) => preset.recommendedWorktree)).toEqual([
      true,
      true,
      true,
      false,
    ]);

    for (const preset of GOAL_AUTOPILOT_PRESETS) {
      expect(preset.title.trim().length).toBeGreaterThan(0);
      expect(preset.description.trim().length).toBeGreaterThan(0);
      expect(preset.prompt).not.toContain("—");
      expect(preset.title).not.toContain("—");
      expect(preset.description).not.toContain("—");
      expect(parseGoalAutopilotDirective(preset.prompt)).not.toBeNull();
    }
  });
});

describe("parseGoalAutopilotDirective", () => {
  it("parses a plain /goal directive with default flags", () => {
    expect(parseGoalAutopilotDirective("/goal Implement retry backoff")).toEqual({
      objective: "Implement retry backoff",
      useWorktree: false,
      skipVerification: false,
      maxRetriesOverride: null,
      distributed: false,
      dispatchTargets: [],
    });
  });

  it("parses --worktree, --no-verify, and --max-retries <n> flags cleanly", () => {
    expect(
      parseGoalAutopilotDirective(
        "  /goal --worktree --no-verify --max-retries 3 Ship phase 5 autopilot  ",
      ),
    ).toEqual({
      objective: "Ship phase 5 autopilot",
      useWorktree: true,
      skipVerification: true,
      maxRetriesOverride: 3,
      distributed: false,
      dispatchTargets: [],
    });
  });

  it("parses --max-retries=<n> and clamps values into 0..5", () => {
    expect(parseGoalAutopilotDirective("/goal --max-retries=12 Fix flaky suite")).toEqual({
      objective: "Fix flaky suite",
      useWorktree: false,
      skipVerification: false,
      maxRetriesOverride: 5,
      distributed: false,
      dispatchTargets: [],
    });

    expect(parseGoalAutopilotDirective("/goal --max-retries -4 Fix flaky suite")).toEqual({
      objective: "Fix flaky suite",
      useWorktree: false,
      skipVerification: false,
      maxRetriesOverride: 0,
      distributed: false,
      dispatchTargets: [],
    });
  });

  it("preserves flags that appear inside the objective after flag prefix ends", () => {
    expect(
      parseGoalAutopilotDirective(
        "/goal --worktree Verify --no-verify flag docs\nand keep second line",
      ),
    ).toEqual({
      objective: "Verify --no-verify flag docs\nand keep second line",
      useWorktree: true,
      skipVerification: false,
      maxRetriesOverride: null,
      distributed: false,
      dispatchTargets: [],
    });
  });

  it("parses --distribute, --dispatch=<a,b>, and --dispatch <a,b> in any leading flag position", () => {
    expect(parseGoalAutopilotDirective("/goal --distribute Split work across nodes")).toEqual({
      objective: "Split work across nodes",
      useWorktree: true,
      skipVerification: false,
      maxRetriesOverride: null,
      distributed: true,
      dispatchTargets: [],
    });

    expect(
      parseGoalAutopilotDirective(
        "/goal --no-verify --dispatch=Mac-Studio,mac-studio,VPS-1 --max-retries=2 Run checks",
      ),
    ).toEqual({
      objective: "Run checks",
      useWorktree: true,
      skipVerification: true,
      maxRetriesOverride: 2,
      distributed: true,
      dispatchTargets: ["Mac-Studio", "VPS-1"],
    });

    expect(
      parseGoalAutopilotDirective("/goal --max-retries 1 --dispatch alpha,beta Build apps"),
    ).toEqual({
      objective: "Build apps",
      useWorktree: true,
      skipVerification: false,
      maxRetriesOverride: 1,
      distributed: true,
      dispatchTargets: ["alpha", "beta"],
    });
  });

  it("ignores mid-sentence /goal, /goalfoo, and empty /goal prompts", () => {
    expect(parseGoalAutopilotDirective("Please run /goal build feature")).toBeNull();
    expect(parseGoalAutopilotDirective("/goalfoo build feature")).toBeNull();
    expect(parseGoalAutopilotDirective("/goal")).toBeNull();
    expect(parseGoalAutopilotDirective("/goal   \n  ")).toBeNull();
    expect(parseGoalAutopilotDirective("/goal --worktree --no-verify --max-retries 2")).toBeNull();
    expect(parseGoalAutopilotDirective("/goal --distribute")).toBeNull();
    expect(parseGoalAutopilotDirective("/goal --dispatch mac,vps")).toBeNull();
  });
});

describe("buildGoalAutopilotPrompt", () => {
  const activeGates: VerificationGatesConfig = {
    ...DEFAULT_VERIFICATION_GATES,
    enabled: true,
    maxAutoFixRetries: 2,
    commands: [
      { id: "typecheck", label: "Typecheck", command: "vp run typecheck", enabled: true },
      { id: "lint", label: "Lint", command: "vp lint", enabled: false },
    ],
  };

  const activeMemory: ProjectMemoryConfig = {
    ...DEFAULT_PROJECT_MEMORY,
    enabled: true,
    obsidianVaultPath: "/Users/me/Obsidian Vault",
    instructionFiles: ["AGENTS.md"],
  };

  it("includes objective, milestone rule, worktree guidance, verification gates, memory, and blocker rule", () => {
    const prompt = buildGoalAutopilotPrompt({
      objective: "Implement scheduled worktree autopilot",
      useWorktree: true,
      skipVerification: false,
      maxRetriesOverride: 4,
      verificationGates: activeGates,
      projectMemory: activeMemory,
      projectName: "t3code",
    });

    expect(prompt).toContain("<project_memory_context>");
    expect(prompt).toContain("/Users/me/Obsidian Vault/Projects/t3code");
    expect(prompt).toContain("Implement scheduled worktree autopilot");
    expect(prompt).toContain("Milestone breakdown");
    expect(prompt).toContain("Worktree isolation");
    expect(prompt).toContain("Strict blocker rule");
    expect(prompt).toContain("vp run typecheck");
    expect(prompt).not.toContain("vp lint");
    expect(prompt).toContain("4 fix-and-verify cycles");
  });

  it("omits worktree guidance when false and skips verification gates when skipVerification is true", () => {
    const prompt = buildGoalAutopilotPrompt({
      objective: "Audit auth boundaries",
      useWorktree: false,
      skipVerification: true,
      verificationGates: activeGates,
    });

    expect(prompt).toContain("Audit auth boundaries");
    expect(prompt).toContain("Milestone breakdown");
    expect(prompt).toContain("Strict blocker rule");
    expect(prompt).not.toContain("Worktree isolation");
    expect(prompt).not.toContain("vp run typecheck");
    expect(prompt).not.toContain("<project_memory_context>");
  });

  it("omits verification gates when verificationGates is disabled", () => {
    const prompt = buildGoalAutopilotPrompt({
      objective: "Run security sweep",
      verificationGates: { ...activeGates, enabled: false },
    });

    expect(prompt).not.toContain("vp run typecheck");
  });

  it("appends distributed worktree dispatch orchestration block when distributed or dispatchTargets are set", () => {
    const prompt = buildGoalAutopilotPrompt({
      objective: "Run server checks; Run web checks",
      useWorktree: true,
      distributed: true,
      dispatchTargets: ["mac-studio", "vps-build"],
      availableEnvironmentNames: ["mac-studio", "vps-build", "pi-runner"],
    });

    expect(prompt).toContain("Distributed worktree dispatch:");
    expect(prompt).toContain("t3_environment_links");
    expect(prompt).toContain("mac-studio, vps-build");
    expect(prompt).toContain("Known linked environments: mac-studio, vps-build, pi-runner");
    expect(prompt).toContain("1. [mac-studio] Run server checks");
    expect(prompt).toContain("2. [vps-build] Run web checks");

    const targetsOnlyPrompt = buildGoalAutopilotPrompt({
      objective: "Run smoke tests",
      dispatchTargets: ["vps-build"],
    });
    expect(targetsOnlyPrompt).toContain("Distributed worktree dispatch:");
    expect(targetsOnlyPrompt).toContain("vps-build");
  });
});
