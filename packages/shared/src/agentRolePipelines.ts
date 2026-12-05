import type { AgentRoleConfig } from "@t3tools/contracts/settings";

import { findConfiguredAgentRole } from "./agentRoles.ts";

export interface AgentRolePipelineStage {
  readonly roles: ReadonlyArray<string>;
  readonly interactionMode: "plan" | "default";
  readonly summary: string;
}

export interface AgentRolePipeline {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly stages: ReadonlyArray<AgentRolePipelineStage>;
}

export const DEFAULT_ROLE_PIPELINES: ReadonlyArray<AgentRolePipeline> = [
  {
    id: "feature",
    name: "Feature Delivery",
    description:
      "Plan architecture, implement logic and UI/UX in parallel, then review and verify with tests.",
    stages: [
      {
        roles: ["architect"],
        interactionMode: "plan",
        summary: "Map affected files, interfaces, invariants, and deliver a step-by-step plan.",
      },
      {
        roles: ["coder", "ui-ux"],
        interactionMode: "default",
        summary: "Implement core functionality and UI/UX polish in parallel.",
      },
      {
        roles: ["reviewer", "tester"],
        interactionMode: "default",
        summary: "Audit changes for regressions and run targeted verification tests.",
      },
    ],
  },
  {
    id: "bugfix",
    name: "Bug Investigation & Fix",
    description:
      "Reproduce root cause, apply the minimal targeted fix, and prove it with a regression test.",
    stages: [
      {
        roles: ["debugger"],
        interactionMode: "default",
        summary: "Reproduce the failure and isolate the true root cause.",
      },
      {
        roles: ["coder"],
        interactionMode: "default",
        summary: "Apply the smallest clean fix without unrelated changes.",
      },
      {
        roles: ["tester"],
        interactionMode: "default",
        summary: "Add and run regression tests covering the failure mode.",
      },
    ],
  },
  {
    id: "audit",
    name: "Security & Code Audit",
    description: "Run independent read-only security and code quality audits in parallel.",
    stages: [
      {
        roles: ["security", "reviewer"],
        interactionMode: "plan",
        summary: "Audit trust boundaries, input validation, regressions, and edge cases.",
      },
    ],
  },
  {
    id: "research",
    name: "Research & Architecture",
    description:
      "Trace codebase symbols and call paths first, then synthesize an architectural plan.",
    stages: [
      {
        roles: ["researcher"],
        interactionMode: "plan",
        summary: "Locate relevant symbols, call paths, and existing constraints.",
      },
      {
        roles: ["architect"],
        interactionMode: "plan",
        summary: "Synthesize findings into a concrete, file-by-file architecture plan.",
      },
    ],
  },
];

export function findRolePipeline(
  pipelines: ReadonlyArray<AgentRolePipeline>,
  query: string | undefined,
): AgentRolePipeline | undefined {
  if (!query) return undefined;
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return undefined;
  return pipelines.find(
    (pipeline) =>
      pipeline.id.toLowerCase() === normalized || pipeline.name.trim().toLowerCase() === normalized,
  );
}

export interface ParsedRoleOrPipelineDirective {
  readonly kind: "role" | "pipeline";
  readonly id: string;
  readonly cleanedPrompt: string;
}

const SLASH_DIRECTIVE_PATTERN = /^\s*\/(role|pipeline)\s+([a-zA-Z0-9_-]+)(?=$|\s|[:,])([\s\S]*)$/i;
const MENTION_ROLE_PATTERN = /^\s*@([a-zA-Z0-9_-]+)(?=$|\s|[:,])([\s\S]*)$/;

function stripDirectiveSeparator(rest: string): string {
  return rest.replace(/^[:,]?\s*/, "").trim();
}

export function parseLeadingRoleOrPipelineDirective(
  prompt: string,
  roles: ReadonlyArray<AgentRoleConfig>,
  pipelines: ReadonlyArray<AgentRolePipeline> = DEFAULT_ROLE_PIPELINES,
): ParsedRoleOrPipelineDirective | null {
  const slashMatch = SLASH_DIRECTIVE_PATTERN.exec(prompt);
  if (slashMatch) {
    const command = slashMatch[1]!.toLowerCase();
    const targetId = slashMatch[2]!;
    const cleanedPrompt = stripDirectiveSeparator(slashMatch[3] ?? "");

    if (command === "role") {
      const role = findConfiguredAgentRole(roles, targetId);
      if (!role) return null;
      return { kind: "role", id: role.id, cleanedPrompt };
    }

    const pipeline = findRolePipeline(pipelines, targetId);
    if (!pipeline) return null;
    return { kind: "pipeline", id: pipeline.id, cleanedPrompt };
  }

  const mentionMatch = MENTION_ROLE_PATTERN.exec(prompt);
  if (mentionMatch) {
    const targetId = mentionMatch[1]!;
    const role = findConfiguredAgentRole(roles, targetId);
    if (!role) return null;
    return {
      kind: "role",
      id: role.id,
      cleanedPrompt: stripDirectiveSeparator(mentionMatch[2] ?? ""),
    };
  }

  return null;
}

export function buildRoleScopedPrompt(prompt: string, role: AgentRoleConfig): string {
  const trimmedPrompt = prompt.trim();
  const lines = [
    `[Assigned Role: ${role.name} (@${role.id})]`,
    ...(role.description.trim().length > 0 ? [`Role focus: ${role.description.trim()}`] : []),
    ...(role.instructions.trim().length > 0
      ? [`Role instructions: ${role.instructions.trim()}`]
      : []),
    ...(role.isolation === "worktree"
      ? ["Workspace isolation: Prefer an isolated worktree for write tasks."]
      : []),
  ];

  return trimmedPrompt.length > 0 ? `${lines.join("\n")}\n\n${trimmedPrompt}` : lines.join("\n");
}

export function buildPipelineOrchestrationPrompt(
  prompt: string,
  pipeline: AgentRolePipeline,
  roles: ReadonlyArray<AgentRoleConfig>,
): string {
  const trimmedPrompt = prompt.trim();
  const referencedRoles = new Map<string, AgentRoleConfig>();

  const stageLines = pipeline.stages.map((stage, index) => {
    const roleLabels = stage.roles.map((roleId) => {
      const configured = findConfiguredAgentRole(roles, roleId);
      if (configured) {
        referencedRoles.set(configured.id, configured);
        return `${configured.name} (@${configured.id})`;
      }
      return `@${roleId}`;
    });
    const modeLabel = stage.interactionMode === "plan" ? "plan / read-only" : "build / execution";
    return `${index + 1}. ${roleLabels.join(" + ")} [${modeLabel}]: ${stage.summary}`;
  });

  const roleNotes = Array.from(referencedRoles.values())
    .filter((role) => role.instructions.trim().length > 0)
    .map((role) => `- ${role.name} (@${role.id}): ${role.instructions.trim()}`);

  const sections = [
    `[Team Pipeline: ${pipeline.name} (/pipeline ${pipeline.id})]`,
    ...(pipeline.description.trim().length > 0 ? [pipeline.description.trim()] : []),
    "Execute these stages sequentially, delegating to the named specialist roles in each stage:",
    ...stageLines,
    ...(roleNotes.length > 0 ? ["", "Configured role guidance:", ...roleNotes] : []),
    ...(trimmedPrompt.length > 0 ? ["", "Task:", trimmedPrompt] : []),
  ];

  return sections.join("\n");
}
