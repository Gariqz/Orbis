import type { EnvironmentId } from "@t3tools/contracts";
import {
  DEFAULT_APPROVAL_GATEWAY,
  DEFAULT_COST_BUDGET,
  DEFAULT_PLAN_BUILD_MODEL_PAIR,
  DEFAULT_PROJECT_MEMORY,
  DEFAULT_VERIFICATION_GATES,
} from "@t3tools/contracts/settings";
import {
  HARNESS_SETUP_PROFILES,
  buildHarnessOnboardingPatch,
  detectHarnessSetupReadiness,
  type HarnessReadinessPillarId,
  type HarnessSetupProfile,
  type HarnessSetupProfileId,
} from "@t3tools/shared/harnessOnboarding";
import { msg, T, useGT, useMessages, Var, type Msg } from "gt-react";
import { CheckCircle2Icon, CircleDashedIcon, SlidersHorizontalIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "../../lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const PILLAR_LABELS: Readonly<Record<HarnessReadinessPillarId, Msg | string>> = {
  agentRoles: msg("Agent roles"),
  planBuildModelPair: msg("Plan / Build pair"),
  verificationGates: msg("Verification gates"),
  costBudget: msg("Cost budget"),
  projectMemory: msg("Project memory"),
  approvalGateway: msg("Approval safety"),
};

const PROFILE_COPY: Readonly<
  Record<HarnessSetupProfileId, { readonly name: Msg | string; readonly summary: Msg | string }>
> = {
  "solo-fast": {
    name: msg("Solo fast"),
    summary: msg("Starter gates on, manual verification, and no spend cap."),
  },
  "fullstack-verified": {
    name: msg("Fullstack verified"),
    summary: msg(
      "Starter gates, auto-verify after build, HTTP health check, and soft/hard budget alerts.",
    ),
  },
  "autopilot-safe": {
    name: msg("Autopilot safe"),
    summary: msg(
      "Full verification with 3 auto-fix retries, enforced hard cap, and high-risk confirmation.",
    ),
  },
};

const DEFAULT_PROFILE_ID: HarnessSetupProfileId = "fullstack-verified";

function getProfileById(profileId: HarnessSetupProfileId): HarnessSetupProfile {
  return (
    HARNESS_SETUP_PROFILES.find((profile) => profile.id === profileId) ?? HARNESS_SETUP_PROFILES[0]!
  );
}

function parseUsdLimitInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return null;
  return Math.round(parsed * 100) / 100;
}

function formatUsdPreview(limit: number | null, offLabel: string): string {
  if (limit === null) return offLabel;
  return `$${Number.isInteger(limit) ? String(limit) : limit.toFixed(2)}`;
}

export function HarnessSetupWizard({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null;
} = {}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (targetEnvironmentId === null) {
    return (
      <SettingsSection
        id="harness-setup-wizard"
        title={gt`Harness quick setup`}
        icon={<SlidersHorizontalIcon className="size-4 text-muted-foreground" aria-hidden />}
      >
        <SettingsRow
          title={gt`Harness quick setup unavailable`}
          description={gt`Connect an environment to review readiness and apply a starter harness profile.`}
        />
      </SettingsSection>
    );
  }

  return <HarnessSetupWizardContent environmentId={targetEnvironmentId} />;
}

function HarnessSetupWizardContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const messages = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);

  const verificationGates = settings.verificationGates ?? DEFAULT_VERIFICATION_GATES;
  const planBuildModelPair = settings.planBuildModelPair ?? DEFAULT_PLAN_BUILD_MODEL_PAIR;
  const costBudget = settings.costBudget ?? DEFAULT_COST_BUDGET;
  const projectMemory = settings.projectMemory ?? DEFAULT_PROJECT_MEMORY;
  const approvalGateway = settings.approvalGateway ?? DEFAULT_APPROVAL_GATEWAY;

  const readiness = detectHarnessSetupReadiness({
    agentRoles: settings.agentRoles,
    planBuildModelPair,
    verificationGates,
    costBudget,
    projectMemory,
    approvalGateway,
  });

  const initialProfile = getProfileById(DEFAULT_PROFILE_ID);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [selectedProfileId, setSelectedProfileId] =
    useState<HarnessSetupProfileId>(DEFAULT_PROFILE_ID);
  const [includeStarterGates, setIncludeStarterGates] = useState(
    initialProfile.includeStarterGates,
  );
  const [enableAutoVerify, setEnableAutoVerify] = useState(initialProfile.autoRunAfterBuild);
  const [enableCostBudget, setEnableCostBudget] = useState(initialProfile.enableCostBudget);
  const [softLimitInput, setSoftLimitInput] = useState(
    initialProfile.monthlySoftLimitUsd !== null ? String(initialProfile.monthlySoftLimitUsd) : "",
  );
  const [hardLimitInput, setHardLimitInput] = useState(
    initialProfile.monthlyHardLimitUsd !== null ? String(initialProfile.monthlyHardLimitUsd) : "",
  );
  const [enforceHardLimit, setEnforceHardLimit] = useState(initialProfile.enforceHardLimit);
  const [requireConfirmForHighRisk, setRequireConfirmForHighRisk] = useState(
    initialProfile.requireConfirmForHighRisk,
  );

  const applyProfileDefaults = (profile: HarnessSetupProfile) => {
    setSelectedProfileId(profile.id);
    setIncludeStarterGates(profile.includeStarterGates);
    setEnableAutoVerify(profile.autoRunAfterBuild);
    setEnableCostBudget(profile.enableCostBudget);
    setSoftLimitInput(
      profile.monthlySoftLimitUsd !== null ? String(profile.monthlySoftLimitUsd) : "",
    );
    setHardLimitInput(
      profile.monthlyHardLimitUsd !== null ? String(profile.monthlyHardLimitUsd) : "",
    );
    setEnforceHardLimit(profile.enforceHardLimit);
    setRequireConfirmForHighRisk(profile.requireConfirmForHighRisk);
  };

  const handleOpenDialog = () => {
    applyProfileDefaults(getProfileById(selectedProfileId));
    setDialogOpen(true);
  };

  const handleToggleCostBudget = (checked: boolean) => {
    setEnableCostBudget(checked);
    if (!checked) {
      setEnforceHardLimit(false);
      return;
    }
    if (softLimitInput.trim().length === 0 && hardLimitInput.trim().length === 0) {
      const profile = getProfileById(selectedProfileId);
      setSoftLimitInput(String(profile.suggestedSoftLimitUsd));
    }
  };

  const parsedSoftLimit = enableCostBudget ? parseUsdLimitInput(softLimitInput) : null;
  const parsedHardLimit = enableCostBudget ? parseUsdLimitInput(hardLimitInput) : null;
  const activeProfile = getProfileById(selectedProfileId);

  const handleApplySetup = () => {
    const patch = buildHarnessOnboardingPatch({
      profileId: selectedProfileId,
      currentSettings: {
        verificationGates,
        costBudget,
        projectMemory,
        approvalGateway,
      },
      includeStarterGates,
      enableAutoVerify,
      enableCostBudget,
      monthlySoftLimitUsd: parsedSoftLimit,
      monthlyHardLimitUsd: parsedHardLimit,
      enforceHardLimit,
      requireConfirmForHighRisk,
    });

    const profileLabel = messages(PROFILE_COPY[selectedProfileId].name);
    updateSettings(patch, {
      onSaved: () => {
        setDialogOpen(false);
        toastManager.add({
          type: "success",
          title: gt`Applied "${{ profile: profileLabel }}" harness setup`,
          description: gt`Verification gates, budget defaults, and approval safety updated without changing your local vault path or webhook URL.`,
        });
      },
    });
  };

  return (
    <SettingsSection
      id="harness-setup-wizard"
      title={gt`Harness quick setup`}
      icon={<SlidersHorizontalIcon className="size-4 text-muted-foreground" aria-hidden />}
      headerAction={
        <Badge variant="secondary">
          <T>
            <Var>{readiness.completedCount}</Var>/<Var>{readiness.totalCount}</Var> ready
          </T>
        </Badge>
      }
    >
      <SettingsRow
        serverScoped
        settingKeys={["verificationGates", "costBudget", "projectMemory", "approvalGateway"]}
        title={gt`Readiness checklist`}
        description={gt`Configure starter verification gates, spend guardrails, project memory, and high-risk confirmation in one guided step.`}
        control={
          <Button size="sm" variant="default" onClick={handleOpenDialog}>
            <SlidersHorizontalIcon className="size-3.5" aria-hidden />
            <T>Quick setup</T>
          </Button>
        }
      >
        <div className="mt-2.5 flex flex-wrap gap-1.5 pb-2">
          {readiness.pillars.map((pillar) => (
            <Badge
              key={pillar.id}
              variant={pillar.configured ? "success" : "outline"}
              size="default"
            >
              {pillar.configured ? (
                <CheckCircle2Icon aria-hidden />
              ) : (
                <CircleDashedIcon aria-hidden />
              )}
              <span>{messages(PILLAR_LABELS[pillar.id])}</span>
            </Badge>
          ))}
        </div>
      </SettingsRow>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogPopup className="max-w-xl">
          <DialogHeader>
            <DialogTitle>
              <T>Harness quick setup</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Pick a starter profile and tune verification, budget, and approval guardrails. Your
                existing Obsidian vault path and webhook URL stay untouched.
              </T>
            </DialogDescription>
          </DialogHeader>

          <DialogPanel>
            <div className="space-y-4">
              <div className="space-y-2">
                <Label>
                  <T>Starter profile</T>
                </Label>
                <div className="grid gap-2">
                  {HARNESS_SETUP_PROFILES.map((profile) => {
                    const isSelected = selectedProfileId === profile.id;
                    const copy = PROFILE_COPY[profile.id];
                    return (
                      <button
                        key={profile.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() => applyProfileDefaults(profile)}
                        className={cn(
                          "flex w-full cursor-pointer flex-col gap-1 rounded-lg border px-3 py-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isSelected
                            ? "border-primary bg-accent/60 text-foreground"
                            : "border-border bg-background text-foreground hover:bg-accent/40",
                        )}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-sm font-medium">{messages(copy.name)}</span>
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant="outline" size="sm">
                              {profile.autoRunAfterBuild ? (
                                <T>
                                  Auto-verify (<Var>{profile.maxAutoFixRetries}</Var> retries)
                                </T>
                              ) : (
                                <T>Manual verify</T>
                              )}
                            </Badge>
                            <Badge variant="outline" size="sm">
                              {profile.enableCostBudget ? (
                                <T>
                                  <Var>
                                    {formatUsdPreview(profile.monthlySoftLimitUsd, gt`None`)}
                                  </Var>{" "}
                                  /{" "}
                                  <Var>
                                    {formatUsdPreview(profile.monthlyHardLimitUsd, gt`None`)}
                                  </Var>
                                </T>
                              ) : (
                                <T>Budget off</T>
                              )}
                            </Badge>
                          </div>
                        </div>
                        <p className="text-xs text-muted-foreground">{messages(copy.summary)}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      <T>Include starter verification gates</T>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {activeProfile.includeHttpHealthGate ? (
                        <T>Adds missing typecheck, lint, test, build, and HTTP health gates.</T>
                      ) : (
                        <T>Adds missing typecheck, lint, test, and build gates.</T>
                      )}
                    </p>
                  </div>
                  <Switch
                    checked={includeStarterGates}
                    onCheckedChange={(checked) => setIncludeStarterGates(Boolean(checked))}
                    aria-label={gt`Include starter verification gates`}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      <T>Auto-verify after build</T>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <T>Run enabled verification gates automatically after build turns.</T>
                    </p>
                  </div>
                  <Switch
                    checked={enableAutoVerify}
                    onCheckedChange={(checked) => setEnableAutoVerify(Boolean(checked))}
                    aria-label={gt`Auto-verify after build`}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      <T>Enable monthly cost budget</T>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <T>Track monthly spend against soft warning and hard cap thresholds.</T>
                    </p>
                  </div>
                  <Switch
                    checked={enableCostBudget}
                    onCheckedChange={(checked) => handleToggleCostBudget(Boolean(checked))}
                    aria-label={gt`Enable monthly cost budget`}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      <T>Enforce hard budget cap</T>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <T>Pause new agent runs once monthly spend crosses the hard limit.</T>
                    </p>
                  </div>
                  <Switch
                    checked={enforceHardLimit}
                    disabled={!enableCostBudget}
                    onCheckedChange={(checked) => setEnforceHardLimit(Boolean(checked))}
                    aria-label={gt`Enforce hard budget cap`}
                  />
                </div>

                <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground">
                      <T>Confirm high-risk approvals</T>
                    </p>
                    <p className="text-xs text-muted-foreground">
                      <T>Require a second confirmation before approving destructive actions.</T>
                    </p>
                  </div>
                  <Switch
                    checked={requireConfirmForHighRisk}
                    onCheckedChange={(checked) => setRequireConfirmForHighRisk(Boolean(checked))}
                    aria-label={gt`Confirm high-risk approvals`}
                  />
                </div>
              </div>

              <div className="space-y-2.5 rounded-lg border border-border bg-muted/20 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>Monthly USD limits preview</T>
                  </span>
                  <span className="font-mono text-xs text-muted-foreground">
                    {enableCostBudget ? (
                      <T>
                        Soft <Var>{formatUsdPreview(parsedSoftLimit, gt`None`)}</Var> · Hard{" "}
                        <Var>{formatUsdPreview(parsedHardLimit, gt`None`)}</Var>
                      </T>
                    ) : (
                      <T>Cost budget disabled (Soft None · Hard None)</T>
                    )}
                  </span>
                </div>
                {enableCostBudget ? (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="harness-setup-soft-usd">
                        <T>Soft limit (USD)</T>
                      </Label>
                      <Input
                        id="harness-setup-soft-usd"
                        size="sm"
                        type="number"
                        min={0}
                        step="1"
                        placeholder={String(activeProfile.suggestedSoftLimitUsd)}
                        value={softLimitInput}
                        onChange={(event) => setSoftLimitInput(event.currentTarget.value)}
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="harness-setup-hard-usd">
                        <T>Hard limit (USD)</T>
                      </Label>
                      <Input
                        id="harness-setup-hard-usd"
                        size="sm"
                        type="number"
                        min={0}
                        step="1"
                        placeholder={gt`Optional`}
                        value={hardLimitInput}
                        onChange={(event) => setHardLimitInput(event.currentTarget.value)}
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
              <T>Cancel</T>
            </Button>
            <Button type="button" onClick={handleApplySetup}>
              <T>Apply setup</T>
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </SettingsSection>
  );
}
