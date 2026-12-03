import { expect, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  type AgentRoleConfig,
  type AgentRoleId,
  type OrchestratorMcpDelegateTaskInput,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";

import { resolveDelegatedAgentRole, toCapabilityAgentRoles } from "./agentRoleResolution.ts";
import { resolveInteractionMode, taskPrompt } from "./delegatedTaskModes.ts";

const roles: ReadonlyArray<AgentRoleConfig> = [
  {
    id: "reviewer" as AgentRoleId,
    name: "Reviewer",
    description: "Audit diffs critically",
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
      options: [{ id: "effort", value: "high" }],
    },
    interactionMode: "plan",
    isolation: "worktree",
    instructions: "Check for edge cases and missing tests.",
    color: "guest",
    enabled: true,
  },
  {
    id: "coder" as AgentRoleId,
    name: "Coder",
    description: "Implement edits",
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.3-codex",
    },
    interactionMode: "default",
    isolation: "shared",
    instructions: "Keep changes minimal.",
    color: "info",
    enabled: true,
  },
  {
    id: "disabled-role" as AgentRoleId,
    name: "Disabled",
    description: "Should be hidden",
    modelSelection: null,
    interactionMode: "inherit",
    isolation: "shared",
    instructions: "Never used",
    color: "error",
    enabled: false,
  },
];

it("exposes only enabled roles in capabilities", () => {
  const listed = toCapabilityAgentRoles(roles);
  expect(listed).toHaveLength(2);
  expect(listed.map((role) => role.id)).toEqual(["reviewer", "coder"]);
  expect(listed[0]?.providerInstanceId).toBe("claudeAgent");
  expect(listed[0]?.model).toBe("claude-sonnet-4-6");
});

it("fills target, isolation, interaction mode, title prefix, and prompt instructions for custom roles", () => {
  const input: OrchestratorMcpDelegateTaskInput = {
    task: "Inspect auth.ts for token leaks.",
    role: "reviewer",
  };
  const resolved = resolveDelegatedAgentRole(input, roles);

  expect(resolved.matchedRole?.id).toBe("reviewer");
  expect(resolved.target).toEqual({
    providerInstanceId: "claudeAgent",
    model: "claude-sonnet-4-6",
    options: [{ id: "effort", value: "high" }],
  });
  expect(resolved.isolation).toBe("worktree");
  expect(resolved.interactionMode).toBe("plan");
  expect(resolved.title).toBe("[Reviewer] Inspect auth.ts for token leaks.");

  const prompt = taskPrompt(input, resolved.matchedRole);
  expect(prompt).toContain("Act as the Reviewer (reviewer) sub-agent for this task.");
  expect(prompt).toContain("Role instructions:\nCheck for edge cases and missing tests.");
  expect(prompt).toContain("Inspect auth.ts for token leaks.");
});

it("respects explicit caller target overrides while still applying role instructions", () => {
  const input: OrchestratorMcpDelegateTaskInput = {
    task: "Inspect auth.ts",
    role: "reviewer",
    title: "Auth review",
    isolation: "shared",
    target: {
      providerInstanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.3-codex",
    },
  };
  const resolved = resolveDelegatedAgentRole(input, roles);

  expect(resolved.target).toEqual({
    providerInstanceId: "codex",
    model: "gpt-5.3-codex",
  });
  expect(resolved.isolation).toBe("shared");
  expect(resolved.title).toBe("[Reviewer] Auth review");
});

it.effect(
  "never escalates a Plan-mode parent even if the matched role defaults to Build mode",
  () =>
    Effect.gen(function* () {
      const resolved = resolveDelegatedAgentRole({ task: "Implement fix", role: "coder" }, roles);
      expect(resolved.interactionMode).toBe("default");

      const result = yield* Effect.exit(resolveInteractionMode("plan", resolved.interactionMode));
      expect(Exit.isFailure(result)).toBe(true);
    }),
);
