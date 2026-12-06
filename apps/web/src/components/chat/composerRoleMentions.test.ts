import { describe, expect, it } from "vite-plus/test";
import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import {
  DEFAULT_AGENT_ROLES,
  DEFAULT_PROJECT_MEMORY,
  DEFAULT_VERIFICATION_GATES,
  type AgentRoleConfig,
} from "@t3tools/contracts/settings";

import { applySelectedRoleToSubmission } from "./composerRoleMentions";

const customSelection: ModelSelection = {
  instanceId: ProviderInstanceId.make("claude-main"),
  model: "claude-sonnet-4-6",
};

const configuredRoles: ReadonlyArray<AgentRoleConfig> = DEFAULT_AGENT_ROLES.map((role) =>
  role.id === "ui-ux" ? { ...role, modelSelection: customSelection } : role,
);

describe("applySelectedRoleToSubmission", () => {
  it("applies an explicit picker role selection with its model and interaction mode", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "Refine the composer pill spacing",
      selectedRoleId: "ui-ux",
      selectedPipelineId: null,
      roles: configuredRoles,
    });

    expect(result.resolvedKind).toBe("role");
    expect(result.resolvedLabel).toBe("UI/UX Designer");
    expect(result.targetModelSelection).toEqual(customSelection);
    expect(result.targetInteractionMode).toBe("default");
    expect(result.finalPrompt).toContain("[Assigned Role: UI/UX Designer (@ui-ux)]");
    expect(result.finalPrompt).toContain("Refine the composer pill spacing");
  });

  it("applies an explicit picker pipeline selection", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "Add keyboard navigation to the role menu",
      selectedRoleId: null,
      selectedPipelineId: "feature",
      roles: configuredRoles,
    });

    expect(result.resolvedKind).toBe("pipeline");
    expect(result.resolvedLabel).toBe("Feature Delivery");
    expect(result.targetModelSelection).toBeNull();
    expect(result.targetInteractionMode).toBeNull();
    expect(result.finalPrompt).toContain("[Team Pipeline: Feature Delivery (/pipeline feature)]");
    expect(result.finalPrompt).toContain("Add keyboard navigation to the role menu");
  });

  it("lets a leading /role or @role directive override picker selection and strips the directive", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "/role security audit session token storage",
      selectedRoleId: "coder",
      selectedPipelineId: null,
      roles: configuredRoles,
    });

    expect(result.resolvedKind).toBe("role");
    expect(result.resolvedLabel).toBe("Security Auditor");
    expect(result.targetModelSelection).toBeNull();
    expect(result.targetInteractionMode).toBe("plan");
    expect(result.finalPrompt).toContain("[Assigned Role: Security Auditor (@security)]");
    expect(result.finalPrompt).toContain("audit session token storage");
    expect(result.finalPrompt).not.toContain("/role security");

    const mentionResult = applySelectedRoleToSubmission({
      prompt: "@ui-ux align button baseline",
      selectedRoleId: null,
      selectedPipelineId: "feature",
      roles: configuredRoles,
    });
    expect(mentionResult.resolvedKind).toBe("role");
    expect(mentionResult.resolvedLabel).toBe("UI/UX Designer");
    expect(mentionResult.targetModelSelection).toEqual(customSelection);
    expect(mentionResult.finalPrompt).not.toContain("@ui-ux align");
  });

  it("lets a leading /pipeline directive override picker selection", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "/pipeline bugfix fix menu focus trap",
      selectedRoleId: "coder",
      selectedPipelineId: null,
      roles: configuredRoles,
    });

    expect(result.resolvedKind).toBe("pipeline");
    expect(result.resolvedLabel).toBe("Bug Investigation & Fix");
    expect(result.targetModelSelection).toBeNull();
    expect(result.targetInteractionMode).toBeNull();
    expect(result.finalPrompt).toContain(
      "[Team Pipeline: Bug Investigation & Fix (/pipeline bugfix)]",
    );
    expect(result.finalPrompt).toContain("Task:\nfix menu focus trap");
    expect(result.finalPrompt).not.toContain("/pipeline bugfix fix menu focus trap");
  });

  it("passes through unchanged when no role, pipeline, or valid directive is active", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "Check @file.ts for unused imports",
      selectedRoleId: null,
      selectedPipelineId: null,
      roles: configuredRoles,
    });

    expect(result).toEqual({
      finalPrompt: "Check @file.ts for unused imports",
      targetModelSelection: null,
      targetInteractionMode: null,
      resolvedKind: null,
      resolvedLabel: null,
    });
  });

  it("returns null interactionMode when the configured role inherits parent mode", () => {
    const inheritRoles: ReadonlyArray<AgentRoleConfig> = configuredRoles.map((role) =>
      role.id === "coder" ? { ...role, interactionMode: "inherit" } : role,
    );
    const result = applySelectedRoleToSubmission({
      prompt: "Refactor helper",
      selectedRoleId: "coder",
      selectedPipelineId: null,
      roles: inheritRoles,
    });

    expect(result.resolvedKind).toBe("role");
    expect(result.targetInteractionMode).toBeNull();
  });

  it("expands a leading /goal directive with project memory and verification gates", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "/goal --worktree --max-retries=3 Harden the auth session flow",
      selectedRoleId: "architect",
      selectedPipelineId: null,
      roles: configuredRoles,
      projectName: "Orbis",
      projectMemory: {
        ...DEFAULT_PROJECT_MEMORY,
        enabled: true,
        instructionFiles: ["AGENTS.md"],
      },
      verificationGates: {
        ...DEFAULT_VERIFICATION_GATES,
        enabled: true,
        commands: [{ id: "tc", label: "Typecheck", command: "vp run typecheck", enabled: true }],
      },
    });

    expect(result.resolvedKind).toBe("goal");
    expect(result.resolvedLabel).toBe("Goal Autopilot");
    expect(result.targetModelSelection).toBeNull();
    expect(result.targetInteractionMode).toBe("default");
    expect(result.finalPrompt).toContain("<goal_autopilot>");
    expect(result.finalPrompt).toContain("Harden the auth session flow");
    expect(result.finalPrompt).toContain("AGENTS.md");
    expect(result.finalPrompt).toContain("vp run typecheck");
    expect(result.finalPrompt).toContain("Worktree isolation:");
    expect(result.finalPrompt).toContain("up to 3 fix-and-verify cycles");
  });

  it("omits verification gates when /goal --no-verify is passed", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "/goal --no-verify Draft architecture notes",
      selectedRoleId: null,
      selectedPipelineId: null,
      roles: configuredRoles,
      verificationGates: {
        ...DEFAULT_VERIFICATION_GATES,
        enabled: true,
        commands: [{ id: "tc", label: "Typecheck", command: "vp run typecheck", enabled: true }],
      },
    });

    expect(result.resolvedKind).toBe("goal");
    expect(result.targetInteractionMode).toBe("default");
    expect(result.finalPrompt).not.toContain("vp run typecheck");
  });

  it("expands /goal --dispatch and passes linkedEnvironmentNames into distributed prompt", () => {
    const result = applySelectedRoleToSubmission({
      prompt: "/goal --dispatch=mac-studio,vps-1 Run server tests; Run web tests",
      selectedRoleId: null,
      selectedPipelineId: null,
      roles: configuredRoles,
      linkedEnvironmentNames: ["mac-studio", "vps-1", "arm-runner"],
    });

    expect(result.resolvedKind).toBe("goal");
    expect(result.targetInteractionMode).toBe("default");
    expect(result.finalPrompt).toContain("Worktree isolation:");
    expect(result.finalPrompt).toContain("Distributed worktree dispatch:");
    expect(result.finalPrompt).toContain("t3_environment_links");
    expect(result.finalPrompt).toContain("mac-studio, vps-1");
    expect(result.finalPrompt).toContain(
      "Known linked environments: mac-studio, vps-1, arm-runner",
    );
    expect(result.finalPrompt).toContain("1. [mac-studio] Run server tests");
    expect(result.finalPrompt).toContain("2. [vps-1] Run web tests");
  });
});
