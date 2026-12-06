import {
  DEFAULT_PROJECT_MEMORY,
  MAX_VERIFICATION_AUTO_FIX_RETRIES,
  MAX_VERIFICATION_GATE_COMMANDS,
  type ServerSettings,
  type ServerSettingsPatch,
  type VerificationGateCommand,
} from "@t3tools/contracts/settings";

import { STARTER_HTTP_ASSERTION_GATE, STARTER_VERIFICATION_GATES } from "./verificationGates.ts";

export type HarnessSetupProfileId = "solo-fast" | "fullstack-verified" | "autopilot-safe";

export interface HarnessSetupProfile {
  readonly id: HarnessSetupProfileId;
  readonly name: string;
  readonly summary: string;
  readonly includeStarterGates: boolean;
  readonly includeHttpHealthGate: boolean;
  readonly verificationGatesEnabled: boolean;
  readonly autoRunAfterBuild: boolean;
  readonly maxAutoFixRetries: number;
  readonly enableCostBudget: boolean;
  readonly monthlySoftLimitUsd: number | null;
  readonly monthlyHardLimitUsd: number | null;
  readonly suggestedSoftLimitUsd: number;
  readonly warningThresholdPercent: number;
  readonly enforceHardLimit: boolean;
  readonly requireConfirmForHighRisk: boolean;
}

export const HARNESS_SETUP_PROFILES: ReadonlyArray<HarnessSetupProfile> = [
  {
    id: "solo-fast",
    name: "Solo fast",
    summary: "Lightweight starter gates on, manual verification, and no spend cap.",
    includeStarterGates: true,
    includeHttpHealthGate: false,
    verificationGatesEnabled: true,
    autoRunAfterBuild: false,
    maxAutoFixRetries: 2,
    enableCostBudget: false,
    monthlySoftLimitUsd: null,
    monthlyHardLimitUsd: null,
    suggestedSoftLimitUsd: 25,
    warningThresholdPercent: 80,
    enforceHardLimit: false,
    requireConfirmForHighRisk: true,
  },
  {
    id: "fullstack-verified",
    name: "Fullstack verified",
    summary:
      "Starter gates, auto-verify after build, HTTP health check, and soft/hard budget alerts.",
    includeStarterGates: true,
    includeHttpHealthGate: true,
    verificationGatesEnabled: true,
    autoRunAfterBuild: true,
    maxAutoFixRetries: 2,
    enableCostBudget: true,
    monthlySoftLimitUsd: 50,
    monthlyHardLimitUsd: 100,
    suggestedSoftLimitUsd: 50,
    warningThresholdPercent: 80,
    enforceHardLimit: false,
    requireConfirmForHighRisk: true,
  },
  {
    id: "autopilot-safe",
    name: "Autopilot safe",
    summary:
      "Full verification with 3 auto-fix retries, enforced hard cost cap, and high-risk guardrails.",
    includeStarterGates: true,
    includeHttpHealthGate: true,
    verificationGatesEnabled: true,
    autoRunAfterBuild: true,
    maxAutoFixRetries: 3,
    enableCostBudget: true,
    monthlySoftLimitUsd: 40,
    monthlyHardLimitUsd: 80,
    suggestedSoftLimitUsd: 40,
    warningThresholdPercent: 80,
    enforceHardLimit: true,
    requireConfirmForHighRisk: true,
  },
];

export type HarnessReadinessPillarId =
  | "agentRoles"
  | "planBuildModelPair"
  | "verificationGates"
  | "costBudget"
  | "projectMemory"
  | "approvalGateway";

export interface HarnessReadinessPillar {
  readonly id: HarnessReadinessPillarId;
  readonly label: string;
  readonly configured: boolean;
}

export interface HarnessReadinessReport {
  readonly pillars: ReadonlyArray<HarnessReadinessPillar>;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly percent: number;
}

export function detectHarnessSetupReadiness(
  settings: Pick<
    ServerSettings,
    | "agentRoles"
    | "planBuildModelPair"
    | "verificationGates"
    | "costBudget"
    | "projectMemory"
    | "approvalGateway"
  >,
): HarnessReadinessReport {
  const pillars: ReadonlyArray<HarnessReadinessPillar> = [
    {
      id: "agentRoles",
      label: "Agent roles",
      configured: settings.agentRoles.some((role) => role.enabled),
    },
    {
      id: "planBuildModelPair",
      label: "Plan / Build pair",
      configured: settings.planBuildModelPair.enabled === true,
    },
    {
      id: "verificationGates",
      label: "Verification gates",
      configured:
        settings.verificationGates.enabled === true &&
        settings.verificationGates.commands.some((gate) => gate.enabled),
    },
    {
      id: "costBudget",
      label: "Cost budget",
      configured: settings.costBudget.enabled === true,
    },
    {
      id: "projectMemory",
      label: "Project memory",
      configured:
        settings.projectMemory.enabled === true &&
        (settings.projectMemory.obsidianVaultPath.trim().length > 0 ||
          settings.projectMemory.instructionFiles.length > 0),
    },
    {
      id: "approvalGateway",
      label: "Approval safety",
      configured:
        settings.approvalGateway.enabled === true ||
        settings.approvalGateway.requireConfirmForHighRisk === true,
    },
  ];

  const completedCount = pillars.filter((pillar) => pillar.configured).length;
  const totalCount = pillars.length;
  const percent = totalCount === 0 ? 0 : Math.round((completedCount / totalCount) * 100);

  return {
    pillars,
    completedCount,
    totalCount,
    percent,
  };
}

function getSetupProfile(profileId: HarnessSetupProfileId): HarnessSetupProfile {
  return (
    HARNESS_SETUP_PROFILES.find((profile) => profile.id === profileId) ?? HARNESS_SETUP_PROFILES[0]!
  );
}

function normalizeGateId(id: string): string {
  return id.trim().toLowerCase();
}

function cloneGate(gate: VerificationGateCommand): VerificationGateCommand {
  return { ...gate };
}

function mergeStarterVerificationGates(
  existingCommands: ReadonlyArray<VerificationGateCommand>,
  starterGates: ReadonlyArray<VerificationGateCommand>,
): ReadonlyArray<VerificationGateCommand> {
  const merged = existingCommands.slice(0, MAX_VERIFICATION_GATE_COMMANDS).map(cloneGate);
  const seenIds = new Set(merged.map((gate) => normalizeGateId(gate.id)));

  for (const starter of starterGates) {
    if (merged.length >= MAX_VERIFICATION_GATE_COMMANDS) break;
    const key = normalizeGateId(starter.id);
    if (seenIds.has(key)) continue;
    seenIds.add(key);
    merged.push(cloneGate(starter));
  }

  return merged;
}

function normalizeUsdLimit(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value < 0) {
    return null;
  }
  return Math.round(value * 100) / 100;
}

export function buildHarnessOnboardingPatch(input: {
  readonly profileId: HarnessSetupProfileId;
  readonly currentSettings: Pick<
    ServerSettings,
    "verificationGates" | "costBudget" | "projectMemory" | "approvalGateway"
  >;
  readonly includeStarterGates?: boolean | undefined;
  readonly enableAutoVerify?: boolean | undefined;
  readonly enableCostBudget?: boolean | undefined;
  readonly monthlySoftLimitUsd?: number | null | undefined;
  readonly monthlyHardLimitUsd?: number | null | undefined;
  readonly enforceHardLimit?: boolean | undefined;
  readonly requireConfirmForHighRisk?: boolean | undefined;
}): ServerSettingsPatch {
  const profile = getSetupProfile(input.profileId);
  const includeStarterGates = input.includeStarterGates ?? profile.includeStarterGates;
  const enableAutoVerify = input.enableAutoVerify ?? profile.autoRunAfterBuild;
  const enableCostBudget = input.enableCostBudget ?? profile.enableCostBudget;

  const starterGates = includeStarterGates
    ? profile.includeHttpHealthGate
      ? [...STARTER_VERIFICATION_GATES, STARTER_HTTP_ASSERTION_GATE]
      : STARTER_VERIFICATION_GATES
    : [];

  const commands = mergeStarterVerificationGates(
    input.currentSettings.verificationGates.commands,
    starterGates,
  );

  const maxAutoFixRetries = Math.max(
    0,
    Math.min(MAX_VERIFICATION_AUTO_FIX_RETRIES, Math.floor(profile.maxAutoFixRetries)),
  );

  const monthlySoftLimitUsd = normalizeUsdLimit(
    input.monthlySoftLimitUsd !== undefined
      ? input.monthlySoftLimitUsd
      : profile.monthlySoftLimitUsd,
  );
  const monthlyHardLimitUsd = normalizeUsdLimit(
    input.monthlyHardLimitUsd !== undefined
      ? input.monthlyHardLimitUsd
      : profile.monthlyHardLimitUsd,
  );
  const enforceHardLimit =
    input.enforceHardLimit !== undefined
      ? input.enforceHardLimit
      : enableCostBudget
        ? profile.enforceHardLimit
        : false;

  const requireConfirmForHighRisk =
    input.requireConfirmForHighRisk ?? profile.requireConfirmForHighRisk;

  return {
    verificationGates: {
      enabled: profile.verificationGatesEnabled,
      autoRunAfterBuild: enableAutoVerify,
      maxAutoFixRetries,
      commands,
    },
    costBudget: {
      enabled: enableCostBudget,
      monthlySoftLimitUsd,
      monthlyHardLimitUsd,
      warningThresholdPercent:
        input.currentSettings.costBudget.warningThresholdPercent ?? profile.warningThresholdPercent,
      enforceHardLimit,
    },
    projectMemory: {
      enabled: true,
      autoInjectOnNewThread:
        input.currentSettings.projectMemory.autoInjectOnNewThread || profile.id !== "solo-fast",
      obsidianVaultPath: input.currentSettings.projectMemory.obsidianVaultPath,
      instructionFiles:
        input.currentSettings.projectMemory.instructionFiles.length > 0
          ? [...input.currentSettings.projectMemory.instructionFiles]
          : [...DEFAULT_PROJECT_MEMORY.instructionFiles],
    },
    approvalGateway: {
      enabled: input.currentSettings.approvalGateway.enabled,
      webhookUrl: input.currentSettings.approvalGateway.webhookUrl,
      webhookFormat: input.currentSettings.approvalGateway.webhookFormat,
      minRiskLevel: input.currentSettings.approvalGateway.minRiskLevel,
      requireConfirmForHighRisk,
    },
  };
}
