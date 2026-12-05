import type { ModelSelection, ProviderInteractionMode } from "@t3tools/contracts";
import type { PlanBuildModelPairConfig } from "@t3tools/contracts/settings";
import { modelSelectionsEqual } from "@t3tools/shared/model";

export function shouldShowPlanHandoffBar(input: {
  readonly interactionMode: ProviderInteractionMode;
  readonly isWorking: boolean;
  readonly hasCompletedAssistantPlan: boolean;
  readonly hasPendingApproval: boolean;
}): boolean {
  return (
    input.interactionMode === "plan" &&
    !input.isWorking &&
    input.hasCompletedAssistantPlan &&
    !input.hasPendingApproval
  );
}

export function resolvePlanBuildTargetModel(input: {
  readonly nextMode: ProviderInteractionMode;
  readonly pairConfig: PlanBuildModelPairConfig;
  readonly currentSelection: ModelSelection;
}): ModelSelection | null {
  if (!input.pairConfig.enabled) {
    return null;
  }
  const target =
    input.nextMode === "default" ? input.pairConfig.buildModel : input.pairConfig.planModel;
  if (target === null) {
    return null;
  }
  return modelSelectionsEqual(target, input.currentSelection) ? null : target;
}

export function buildPlanExecutionPrompt(input: {
  readonly mode: "build" | "worktree";
  readonly customNote?: string | undefined;
}): string {
  const base =
    input.mode === "worktree"
      ? "Approve and implement the proposed plan above in an isolated worktree."
      : "Approve and implement the proposed plan above.";
  const trimmedNote = input.customNote?.trim();
  return trimmedNote ? `${base}\n\n${trimmedNote}` : base;
}
