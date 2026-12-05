import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import type { PlanBuildModelPairConfig } from "@t3tools/contracts/settings";
import { describe, expect, it } from "vite-plus/test";

import {
  buildPlanExecutionPrompt,
  resolvePlanBuildTargetModel,
  shouldShowPlanHandoffBar,
} from "./planHandoff.logic";

const codexId = ProviderInstanceId.make("codex");
const claudeId = ProviderInstanceId.make("claudeAgent");

const planModel: ModelSelection = {
  instanceId: claudeId,
  model: "claude-opus-4-6",
  options: [{ id: "effort", value: "high" }],
};

const buildModel: ModelSelection = {
  instanceId: codexId,
  model: "gpt-5.3-codex",
  options: [{ id: "reasoningEffort", value: "medium" }],
};

describe("shouldShowPlanHandoffBar", () => {
  it("returns true only when in plan mode with a completed plan, idle, and no pending approval", () => {
    expect(
      shouldShowPlanHandoffBar({
        interactionMode: "plan",
        isWorking: false,
        hasCompletedAssistantPlan: true,
        hasPendingApproval: false,
      }),
    ).toBe(true);
  });

  it("returns false when not in plan mode", () => {
    expect(
      shouldShowPlanHandoffBar({
        interactionMode: "default",
        isWorking: false,
        hasCompletedAssistantPlan: true,
        hasPendingApproval: false,
      }),
    ).toBe(false);
  });

  it("returns false while work is still running", () => {
    expect(
      shouldShowPlanHandoffBar({
        interactionMode: "plan",
        isWorking: true,
        hasCompletedAssistantPlan: true,
        hasPendingApproval: false,
      }),
    ).toBe(false);
  });

  it("returns false when no assistant plan has completed", () => {
    expect(
      shouldShowPlanHandoffBar({
        interactionMode: "plan",
        isWorking: false,
        hasCompletedAssistantPlan: false,
        hasPendingApproval: false,
      }),
    ).toBe(false);
  });

  it("returns false when an approval request is pending", () => {
    expect(
      shouldShowPlanHandoffBar({
        interactionMode: "plan",
        isWorking: false,
        hasCompletedAssistantPlan: true,
        hasPendingApproval: true,
      }),
    ).toBe(false);
  });
});

describe("resolvePlanBuildTargetModel", () => {
  it("returns null when pair config is disabled", () => {
    const pairConfig: PlanBuildModelPairConfig = {
      enabled: false,
      planModel,
      buildModel,
    };
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "default",
        pairConfig,
        currentSelection: planModel,
      }),
    ).toBeNull();
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "plan",
        pairConfig,
        currentSelection: buildModel,
      }),
    ).toBeNull();
  });

  it("returns buildModel when enabled, nextMode is default, and target differs", () => {
    const pairConfig: PlanBuildModelPairConfig = {
      enabled: true,
      planModel,
      buildModel,
    };
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "default",
        pairConfig,
        currentSelection: planModel,
      }),
    ).toEqual(buildModel);
  });

  it("returns planModel when enabled, nextMode is plan, and target differs", () => {
    const pairConfig: PlanBuildModelPairConfig = {
      enabled: true,
      planModel,
      buildModel,
    };
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "plan",
        pairConfig,
        currentSelection: buildModel,
      }),
    ).toEqual(planModel);
  });

  it("returns null when target model for the next mode is null", () => {
    const pairConfig: PlanBuildModelPairConfig = {
      enabled: true,
      planModel: null,
      buildModel: null,
    };
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "default",
        pairConfig,
        currentSelection: planModel,
      }),
    ).toBeNull();
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "plan",
        pairConfig,
        currentSelection: buildModel,
      }),
    ).toBeNull();
  });

  it("returns null when target matches currentSelection including canonical options", () => {
    const pairConfig: PlanBuildModelPairConfig = {
      enabled: true,
      planModel: {
        instanceId: claudeId,
        model: "claude-opus-4-6",
        options: [
          { id: "fastMode", value: false },
          { id: "effort", value: "high" },
        ],
      },
      buildModel: {
        instanceId: codexId,
        model: "gpt-5.3-codex",
      },
    };
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "plan",
        pairConfig,
        currentSelection: {
          instanceId: claudeId,
          model: "claude-opus-4-6",
          options: [
            { id: "effort", value: "high" },
            { id: "fastMode", value: false },
          ],
        },
      }),
    ).toBeNull();
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "default",
        pairConfig,
        currentSelection: {
          instanceId: codexId,
          model: "gpt-5.3-codex",
          options: [],
        },
      }),
    ).toBeNull();
  });

  it("returns target when only options differ", () => {
    const pairConfig: PlanBuildModelPairConfig = {
      enabled: true,
      planModel,
      buildModel,
    };
    expect(
      resolvePlanBuildTargetModel({
        nextMode: "default",
        pairConfig,
        currentSelection: {
          instanceId: codexId,
          model: "gpt-5.3-codex",
          options: [{ id: "reasoningEffort", value: "high" }],
        },
      }),
    ).toEqual(buildModel);
  });
});

describe("buildPlanExecutionPrompt", () => {
  it("builds a prompt for build mode", () => {
    const prompt = buildPlanExecutionPrompt({ mode: "build" });
    expect(prompt).toContain("implement");
    expect(prompt).not.toContain("worktree");
  });

  it("builds a prompt for worktree mode", () => {
    const prompt = buildPlanExecutionPrompt({ mode: "worktree" });
    expect(prompt).toContain("implement");
    expect(prompt).toContain("worktree");
  });

  it("appends trimmed customNote and ignores blank notes", () => {
    const withNote = buildPlanExecutionPrompt({
      mode: "build",
      customNote: "  Focus on tests first.  ",
    });
    expect(withNote).toBe(
      `${buildPlanExecutionPrompt({ mode: "build" })}\n\nFocus on tests first.`,
    );

    const blankNote = buildPlanExecutionPrompt({
      mode: "worktree",
      customNote: "   \n  ",
    });
    expect(blankNote).toBe(buildPlanExecutionPrompt({ mode: "worktree" }));
  });
});
