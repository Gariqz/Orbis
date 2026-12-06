import { describe, expect, it } from "vite-plus/test";

import {
  buildDistributedWorktreeDispatchPrompt,
  DISTRIBUTED_GOAL_SCHEDULED_PRESET,
  type DistributedGoalDispatchPlan,
  type DistributedGoalMilestone,
  type DistributedGoalTarget,
  parseDistributedGoalTargets,
  splitGoalIntoMilestones,
} from "./distributedGoal.ts";
import { parseGoalAutopilotDirective } from "./goalAutopilot.ts";

describe("parseDistributedGoalTargets", () => {
  it("trims whitespace, drops empties, deduplicates case-insensitively keeping first casing, and caps at 8", () => {
    expect(parseDistributedGoalTargets("")).toEqual([]);
    expect(parseDistributedGoalTargets(" ,  , \n ")).toEqual([]);

    expect(
      parseDistributedGoalTargets(
        " Mac-Studio , mac-studio , VPS-East , vps-east , Build-Box-01, Worker-2, Worker-3, Worker-4, Worker-5, Worker-6, Worker-7 ",
      ),
    ).toEqual([
      "Mac-Studio",
      "VPS-East",
      "Build-Box-01",
      "Worker-2",
      "Worker-3",
      "Worker-4",
      "Worker-5",
      "Worker-6",
    ]);
  });
});

describe("splitGoalIntoMilestones", () => {
  it("extracts semicolon, bullet, and numbered clauses when at least 2 meaningful parts exist", () => {
    expect(splitGoalIntoMilestones("Audit auth; add unit tests; update docs")).toEqual([
      "Audit auth",
      "add unit tests",
      "update docs",
    ]);

    expect(
      splitGoalIntoMilestones(
        "- Refactor server routes\n- Harden web form\n- Add regression tests",
      ),
    ).toEqual(["Refactor server routes", "Harden web form", "Add regression tests"]);

    expect(splitGoalIntoMilestones("1. Fix parser 2. Wire UI 3. Run typecheck and tests")).toEqual([
      "Fix parser",
      "Wire UI",
      "Run typecheck and tests",
    ]);

    expect(splitGoalIntoMilestones("Goals:\n1) Build API\n2) Build UI\n3) Verify CI")).toEqual([
      "Build API",
      "Build UI",
      "Verify CI",
    ]);
  });

  it("caps extracted milestones and falls back cleanly for single objectives", () => {
    expect(splitGoalIntoMilestones("A; B; C; D", 2)).toEqual(["A", "B"]);
    expect(splitGoalIntoMilestones("  Fix step 2. Verify results  ")).toEqual([
      "Fix step 2. Verify results",
    ]);
    expect(splitGoalIntoMilestones("   ")).toEqual([]);
  });
});

describe("buildDistributedWorktreeDispatchPrompt", () => {
  it("includes discovery, target matching, isolated worktrees, reactive completion, and unified aggregation", () => {
    const target: DistributedGoalTarget = { name: "mac-studio" };
    const milestone: DistributedGoalMilestone = {
      index: 0,
      objective: "Run server suite",
      target: target.name,
    };
    const plan: DistributedGoalDispatchPlan = {
      targets: [target.name, "vps-linux"],
      milestones: [milestone],
      useWorktree: true,
    };

    const prompt = buildDistributedWorktreeDispatchPrompt({
      objective: "Run server suite; Run web suite; Verify mobile build",
      targets: plan.targets,
      availableEnvironmentNames: ["mac-studio", "vps-linux", "ci-arm64"],
      useWorktree: plan.useWorktree,
    });

    expect(prompt).toContain("t3_environment_links");
    expect(prompt).toContain("environmentId");
    expect(prompt).toContain("Never fabricate");
    expect(prompt).toContain("mac-studio, vps-linux");
    expect(prompt).toContain("Known linked environments: mac-studio, vps-linux, ci-arm64");
    expect(prompt).toContain("workspaceStrategy");
    expect(prompt).toContain('isolation: "worktree"');
    expect(prompt).toContain("reactively");
    expect(prompt).toContain("never use `sleep`, polling loops");
    expect(prompt).toContain("worktree branch, commit SHA, diff summary, and verification check");
    expect(prompt).toContain("1. [mac-studio] Run server suite");
    expect(prompt).toContain("2. [vps-linux] Run web suite");
    expect(prompt).toContain("3. [mac-studio] Verify mobile build");
    expect(prompt).not.toContain("—");
  });

  it("instructs spreading across available linked environments when explicit targets are omitted", () => {
    const prompt = buildDistributedWorktreeDispatchPrompt({
      objective: "Audit packages",
      targets: [],
      availableEnvironmentNames: ["node-a", "node-b"],
    });

    expect(prompt).toContain(
      "Fan independent sub-milestones across the available linked environments",
    );
    expect(prompt).toContain("1. [node-a] Audit packages");
  });
});

describe("DISTRIBUTED_GOAL_SCHEDULED_PRESET", () => {
  it("defines the expected preset metadata and parses cleanly as a distributed /goal directive", () => {
    expect(DISTRIBUTED_GOAL_SCHEDULED_PRESET.id).toBe("distributed-worktree-dispatch");
    expect(DISTRIBUTED_GOAL_SCHEDULED_PRESET.title).toBe("Distributed Worktree Fleet");
    expect(DISTRIBUTED_GOAL_SCHEDULED_PRESET.recommendedWorktree).toBe(true);
    expect(DISTRIBUTED_GOAL_SCHEDULED_PRESET.title).not.toContain("—");
    expect(DISTRIBUTED_GOAL_SCHEDULED_PRESET.description).not.toContain("—");
    expect(DISTRIBUTED_GOAL_SCHEDULED_PRESET.prompt).not.toContain("—");

    const parsed = parseGoalAutopilotDirective(DISTRIBUTED_GOAL_SCHEDULED_PRESET.prompt);
    expect(parsed).not.toBeNull();
    expect(parsed?.useWorktree).toBe(true);
    expect(parsed?.distributed).toBe(true);
    expect(parsed?.dispatchTargets).toEqual([]);
  });
});
