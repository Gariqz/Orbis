import type {
  AgentRoleConfig,
  OrchestratorMcpAgentRole,
  OrchestratorMcpDelegateTaskInput,
  OrchestratorMcpInteractionMode,
  OrchestratorMcpTarget,
} from "@t3tools/contracts";
import { findConfiguredAgentRole, formatSubagentTitleWithRole } from "@t3tools/shared/agentRoles";

export interface DelegatedAgentRoleResolution {
  readonly matchedRole: AgentRoleConfig | undefined;
  readonly target: OrchestratorMcpTarget | undefined;
  readonly isolation: "shared" | "worktree" | undefined;
  readonly interactionMode: OrchestratorMcpInteractionMode | undefined;
  readonly title: string | undefined;
}

/** Exposes enabled user-configured specialist roles through `orchestrator_capabilities`. */
export function toCapabilityAgentRoles(
  roles: ReadonlyArray<AgentRoleConfig>,
): ReadonlyArray<OrchestratorMcpAgentRole> {
  return roles
    .filter((role) => role.enabled)
    .map((role) => ({
      id: role.id,
      name: role.name,
      description: role.description,
      providerInstanceId: role.modelSelection?.instanceId ?? null,
      model: role.modelSelection?.model ?? null,
      ...(role.modelSelection?.options === undefined || role.modelSelection.options.length === 0
        ? {}
        : { options: [...role.modelSelection.options] }),
      interactionMode: role.interactionMode,
      isolation: role.isolation,
    }));
}

/**
 * Resolves a delegated task against user-configured roles while keeping explicit caller target
 * selections authoritative and deferring mode ceiling checks to `resolveInteractionMode`.
 */
export function resolveDelegatedAgentRole(
  input: OrchestratorMcpDelegateTaskInput,
  roles: ReadonlyArray<AgentRoleConfig>,
): DelegatedAgentRoleResolution {
  const matchedRole = findConfiguredAgentRole(roles, input.role);
  if (matchedRole === undefined) {
    return {
      matchedRole: undefined,
      target: input.target,
      isolation: input.isolation,
      interactionMode: input.interactionMode,
      title: input.title,
    };
  }

  const callerPickedModelOrProvider =
    input.target?.providerInstanceId !== undefined ||
    input.target?.driverKind !== undefined ||
    input.target?.model !== undefined;

  const target: OrchestratorMcpTarget | undefined =
    !callerPickedModelOrProvider && matchedRole.modelSelection !== null
      ? {
          providerInstanceId: matchedRole.modelSelection.instanceId,
          model: matchedRole.modelSelection.model,
          ...(matchedRole.modelSelection.options !== undefined &&
          matchedRole.modelSelection.options.length > 0
            ? { options: matchedRole.modelSelection.options }
            : {}),
          ...input.target,
        }
      : input.target;

  const interactionMode: OrchestratorMcpInteractionMode | undefined =
    input.interactionMode ??
    (matchedRole.interactionMode === "inherit" ? undefined : matchedRole.interactionMode);

  return {
    matchedRole,
    target,
    isolation: input.isolation ?? matchedRole.isolation,
    interactionMode,
    title: formatSubagentTitleWithRole(matchedRole.name, input.title, input.task),
  };
}
