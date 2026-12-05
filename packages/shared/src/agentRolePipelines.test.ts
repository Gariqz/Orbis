import { describe, expect, it } from "vite-plus/test";
import { DEFAULT_AGENT_ROLES, type AgentRoleConfig } from "@t3tools/contracts/settings";

import {
  buildPipelineOrchestrationPrompt,
  buildRoleScopedPrompt,
  DEFAULT_ROLE_PIPELINES,
  findRolePipeline,
  parseLeadingRoleOrPipelineDirective,
} from "./agentRolePipelines.ts";

describe("findRolePipeline", () => {
  it("matches pipelines by id or name case-insensitively", () => {
    expect(findRolePipeline(DEFAULT_ROLE_PIPELINES, "feature")?.id).toBe("feature");
    expect(findRolePipeline(DEFAULT_ROLE_PIPELINES, "BUGFIX")?.id).toBe("bugfix");
    expect(findRolePipeline(DEFAULT_ROLE_PIPELINES, "Security & Code Audit")?.id).toBe("audit");
  });

  it("returns undefined for empty or unknown queries", () => {
    expect(findRolePipeline(DEFAULT_ROLE_PIPELINES, undefined)).toBeUndefined();
    expect(findRolePipeline(DEFAULT_ROLE_PIPELINES, "   ")).toBeUndefined();
    expect(findRolePipeline(DEFAULT_ROLE_PIPELINES, "deploy")).toBeUndefined();
  });
});

describe("parseLeadingRoleOrPipelineDirective", () => {
  it("parses leading /role <id> directives", () => {
    expect(
      parseLeadingRoleOrPipelineDirective(
        "/role ui-ux tighten spacing in the composer footer",
        DEFAULT_AGENT_ROLES,
      ),
    ).toEqual({
      kind: "role",
      id: "ui-ux",
      cleanedPrompt: "tighten spacing in the composer footer",
    });
  });

  it("parses leading @<role-id> directives", () => {
    expect(
      parseLeadingRoleOrPipelineDirective(
        "  @security audit token validation in auth routes",
        DEFAULT_AGENT_ROLES,
      ),
    ).toEqual({
      kind: "role",
      id: "security",
      cleanedPrompt: "audit token validation in auth routes",
    });
  });

  it("parses leading /pipeline <id> directives", () => {
    expect(
      parseLeadingRoleOrPipelineDirective(
        "/pipeline feature add role picker to the composer",
        DEFAULT_AGENT_ROLES,
      ),
    ).toEqual({
      kind: "pipeline",
      id: "feature",
      cleanedPrompt: "add role picker to the composer",
    });
  });

  it("returns null for unknown ids or disabled roles", () => {
    expect(
      parseLeadingRoleOrPipelineDirective("/role nonexistent do something", DEFAULT_AGENT_ROLES),
    ).toBeNull();
    expect(
      parseLeadingRoleOrPipelineDirective("@unknown inspect this", DEFAULT_AGENT_ROLES),
    ).toBeNull();
    expect(
      parseLeadingRoleOrPipelineDirective("/pipeline unknown build it", DEFAULT_AGENT_ROLES),
    ).toBeNull();

    const rolesWithDisabled: ReadonlyArray<AgentRoleConfig> = DEFAULT_AGENT_ROLES.map((role) =>
      role.id === "security" ? { ...role, enabled: false } : role,
    );
    expect(
      parseLeadingRoleOrPipelineDirective("@security audit auth", rolesWithDisabled),
    ).toBeNull();
  });

  it("ignores middle-of-sentence @mentions and leading file-like @tokens", () => {
    expect(
      parseLeadingRoleOrPipelineDirective(
        "Please check @file and @security before merging",
        DEFAULT_AGENT_ROLES,
      ),
    ).toBeNull();
    expect(
      parseLeadingRoleOrPipelineDirective("@coder.ts needs a quick type fix", DEFAULT_AGENT_ROLES),
    ).toBeNull();
    expect(
      parseLeadingRoleOrPipelineDirective(
        "@apps/web/src/App.tsx check imports",
        DEFAULT_AGENT_ROLES,
      ),
    ).toBeNull();
  });

  it("handles directives with trailing punctuation or no body", () => {
    expect(parseLeadingRoleOrPipelineDirective("@security", DEFAULT_AGENT_ROLES)).toEqual({
      kind: "role",
      id: "security",
      cleanedPrompt: "",
    });
    expect(
      parseLeadingRoleOrPipelineDirective("/role coder: implement helper", DEFAULT_AGENT_ROLES),
    ).toEqual({
      kind: "role",
      id: "coder",
      cleanedPrompt: "implement helper",
    });
  });
});

describe("prompt builders", () => {
  it("wraps prompts with role scope and instructions", () => {
    const securityRole = DEFAULT_AGENT_ROLES.find((role) => role.id === "security")!;
    const wrapped = buildRoleScopedPrompt("Review session cookie flags", {
      ...securityRole,
      isolation: "worktree",
    });

    expect(wrapped).toContain("[Assigned Role: Security Auditor (@security)]");
    expect(wrapped).toContain("Role focus:");
    expect(wrapped).toContain("Role instructions:");
    expect(wrapped).toContain("Workspace isolation:");
    expect(wrapped).toContain("Review session cookie flags");
  });

  it("wraps prompts with pipeline stages, roles, modes, and task", () => {
    const featurePipeline = findRolePipeline(DEFAULT_ROLE_PIPELINES, "feature")!;
    const wrapped = buildPipelineOrchestrationPrompt(
      "Build composer role picker",
      featurePipeline,
      DEFAULT_AGENT_ROLES,
    );

    expect(wrapped).toContain("[Team Pipeline: Feature Delivery (/pipeline feature)]");
    expect(wrapped).toContain("1. Architect (@architect) [plan / read-only]");
    expect(wrapped).toContain("2. Coder (@coder) + UI/UX Designer (@ui-ux) [build / execution]");
    expect(wrapped).toContain("3. Reviewer (@reviewer) + Tester (@tester) [build / execution]");
    expect(wrapped).toContain("Task:\nBuild composer role picker");
  });
});
