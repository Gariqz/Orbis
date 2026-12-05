import type { ModelSelection, ProviderInteractionMode } from "@t3tools/contracts";
import type { AgentRoleConfig } from "@t3tools/contracts/settings";
import { findConfiguredAgentRole } from "@t3tools/shared/agentRoles";
import {
  type AgentRolePipeline,
  buildPipelineOrchestrationPrompt,
  buildRoleScopedPrompt,
  DEFAULT_ROLE_PIPELINES,
  findRolePipeline,
  parseLeadingRoleOrPipelineDirective,
} from "@t3tools/shared/agentRolePipelines";

export interface ApplySelectedRoleToSubmissionInput {
  readonly prompt: string;
  readonly selectedRoleId: string | null;
  readonly selectedPipelineId: string | null;
  readonly roles: ReadonlyArray<AgentRoleConfig>;
  readonly pipelines?: ReadonlyArray<AgentRolePipeline>;
}

export interface AppliedRoleSubmission {
  readonly finalPrompt: string;
  readonly targetModelSelection: ModelSelection | null;
  readonly targetInteractionMode: ProviderInteractionMode | null;
  readonly resolvedKind: "role" | "pipeline" | null;
  readonly resolvedLabel: string | null;
}

function resolveRoleSubmission(prompt: string, role: AgentRoleConfig): AppliedRoleSubmission {
  return {
    finalPrompt: buildRoleScopedPrompt(prompt, role),
    targetModelSelection: role.modelSelection,
    targetInteractionMode: role.interactionMode === "inherit" ? null : role.interactionMode,
    resolvedKind: "role",
    resolvedLabel: role.name,
  };
}

function resolvePipelineSubmission(
  prompt: string,
  pipeline: AgentRolePipeline,
  roles: ReadonlyArray<AgentRoleConfig>,
): AppliedRoleSubmission {
  return {
    finalPrompt: buildPipelineOrchestrationPrompt(prompt, pipeline, roles),
    targetModelSelection: null,
    targetInteractionMode: null,
    resolvedKind: "pipeline",
    resolvedLabel: pipeline.name,
  };
}

export function applySelectedRoleToSubmission(
  input: ApplySelectedRoleToSubmissionInput,
): AppliedRoleSubmission {
  const pipelines = input.pipelines ?? DEFAULT_ROLE_PIPELINES;
  const directive = parseLeadingRoleOrPipelineDirective(input.prompt, input.roles, pipelines);

  if (directive?.kind === "role") {
    const role = findConfiguredAgentRole(input.roles, directive.id);
    if (role) {
      return resolveRoleSubmission(directive.cleanedPrompt, role);
    }
  }

  if (directive?.kind === "pipeline") {
    const pipeline = findRolePipeline(pipelines, directive.id);
    if (pipeline) {
      return resolvePipelineSubmission(directive.cleanedPrompt, pipeline, input.roles);
    }
  }

  const selectedRole = findConfiguredAgentRole(input.roles, input.selectedRoleId ?? undefined);
  if (selectedRole) {
    return resolveRoleSubmission(input.prompt, selectedRole);
  }

  const selectedPipeline = findRolePipeline(pipelines, input.selectedPipelineId ?? undefined);
  if (selectedPipeline) {
    return resolvePipelineSubmission(input.prompt, selectedPipeline, input.roles);
  }

  return {
    finalPrompt: input.prompt,
    targetModelSelection: null,
    targetInteractionMode: null,
    resolvedKind: null,
    resolvedLabel: null,
  };
}
