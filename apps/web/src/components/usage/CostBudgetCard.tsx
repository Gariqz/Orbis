import type { EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_COST_BUDGET, type CostBudgetConfig } from "@t3tools/contracts/settings";
import { evaluateCostBudget, type CostBudgetStatus } from "@t3tools/shared/costBudgets";
import { formatPercent, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT, useLocale, Var } from "gt-react";
import { useId, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { cn } from "~/lib/utils";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";

function parseLimitInput(raw: string): {
  readonly valid: boolean;
  readonly value: number | null;
} {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { valid: true, value: null };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return { valid: false, value: null };
  }
  return { valid: true, value: parsed };
}

function parseWarningPercentInput(
  raw: string,
  fallback: number,
): {
  readonly valid: boolean;
  readonly value: number;
} {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return { valid: false, value: fallback };
  }
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) {
    return { valid: false, value: fallback };
  }
  const rounded = Math.round(parsed);
  if (rounded < 10 || rounded > 100) {
    return { valid: false, value: fallback };
  }
  return { valid: true, value: rounded };
}

function badgeVariantForStatus(status: CostBudgetStatus) {
  switch (status) {
    case "disabled":
      return "secondary";
    case "ok":
      return "success";
    case "warning":
      return "warning";
    case "exceeded":
      return "error";
  }
}

function progressBarClassForStatus(status: CostBudgetStatus): string {
  switch (status) {
    case "disabled":
      return "bg-muted-foreground/30";
    case "ok":
      return "bg-primary";
    case "warning":
      return "bg-warning";
    case "exceeded":
      return "bg-destructive";
  }
}

export function CostBudgetCard({
  spentUsd,
  environmentId,
}: {
  readonly spentUsd: number;
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const targetEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (targetEnvironmentId === null) {
    return (
      <section className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-sm font-medium text-foreground">
            <T>Cost budget</T>
          </h3>
          <Badge size="sm" variant="secondary">
            <T>Unavailable</T>
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">
          <T>Connect an environment to configure monthly cost budgets.</T>
        </p>
      </section>
    );
  }

  return <CostBudgetCardContent spentUsd={spentUsd} environmentId={targetEnvironmentId} />;
}

function CostBudgetCardContent({
  spentUsd,
  environmentId,
}: {
  readonly spentUsd: number;
  readonly environmentId: EnvironmentId;
}) {
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const config = settings.costBudget ?? DEFAULT_COST_BUDGET;
  const configKey = `${config.enabled}:${config.monthlySoftLimitUsd ?? ""}:${config.monthlyHardLimitUsd ?? ""}:${config.warningThresholdPercent}:${config.enforceHardLimit}`;

  return (
    <CostBudgetCardForm
      key={configKey}
      spentUsd={spentUsd}
      config={config}
      onSave={(nextBudget) => updateSettings({ costBudget: nextBudget })}
    />
  );
}

function CostBudgetCardForm({
  spentUsd,
  config,
  onSave,
}: {
  readonly spentUsd: number;
  readonly config: CostBudgetConfig;
  readonly onSave: (costBudget: CostBudgetConfig) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const softLimitId = useId();
  const hardLimitId = useId();
  const warningPercentId = useId();
  const enforceHardLimitId = useId();

  const [draftEnabled, setDraftEnabled] = useState(config.enabled);
  const [draftEnforceHardLimit, setDraftEnforceHardLimit] = useState(config.enforceHardLimit);
  const [softLimitInput, setSoftLimitInput] = useState(
    config.monthlySoftLimitUsd === null ? "" : String(config.monthlySoftLimitUsd),
  );
  const [hardLimitInput, setHardLimitInput] = useState(
    config.monthlyHardLimitUsd === null ? "" : String(config.monthlyHardLimitUsd),
  );
  const [warningPercentInput, setWarningPercentInput] = useState(
    String(config.warningThresholdPercent),
  );

  const parsedSoft = parseLimitInput(softLimitInput);
  const parsedHard = parseLimitInput(hardLimitInput);
  const parsedWarning = parseWarningPercentInput(
    warningPercentInput,
    config.warningThresholdPercent,
  );
  const isValid = parsedSoft.valid && parsedHard.valid && parsedWarning.valid;

  const draftConfig: CostBudgetConfig = {
    enabled: draftEnabled,
    monthlySoftLimitUsd: parsedSoft.valid ? parsedSoft.value : config.monthlySoftLimitUsd,
    monthlyHardLimitUsd: parsedHard.valid ? parsedHard.value : config.monthlyHardLimitUsd,
    warningThresholdPercent: parsedWarning.value,
    enforceHardLimit: draftEnforceHardLimit,
  };

  const isDirty =
    draftConfig.enabled !== config.enabled ||
    draftConfig.monthlySoftLimitUsd !== config.monthlySoftLimitUsd ||
    draftConfig.monthlyHardLimitUsd !== config.monthlyHardLimitUsd ||
    draftConfig.warningThresholdPercent !== config.warningThresholdPercent ||
    draftConfig.enforceHardLimit !== config.enforceHardLimit;

  const evaluation = evaluateCostBudget({
    spentUsd,
    config: draftConfig,
  });

  const cappedPercent =
    evaluation.utilizationPercent === null
      ? 0
      : Math.min(100, Math.max(0, evaluation.utilizationPercent));

  const statusLabel = (() => {
    switch (evaluation.status) {
      case "disabled":
        return gt`Off`;
      case "ok":
        return gt`On track`;
      case "warning":
        return gt`Approaching limit`;
      case "exceeded":
        return gt`Budget exceeded`;
    }
  })();

  const handleSave = () => {
    if (!isValid || !isDirty) return;
    onSave(draftConfig);
  };

  return (
    <section className="flex flex-col gap-3 rounded-lg border border-border px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h3 className="text-sm font-medium text-foreground">
            <T>Cost budget</T>
          </h3>
          <Badge size="sm" variant={badgeVariantForStatus(evaluation.status)}>
            {statusLabel}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            <T>Enabled</T>
          </span>
          <Switch
            size="sm"
            checked={draftEnabled}
            onCheckedChange={(checked) => setDraftEnabled(Boolean(checked))}
            aria-label={gt`Enable monthly cost budget`}
          />
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-2 text-xs tabular-nums">
          <span className="text-foreground">
            {evaluation.hardLimitUsd !== null ? (
              evaluation.softLimitUsd !== null ? (
                <T>
                  <Var>{formatUsd(evaluation.spentUsd, locale)}</Var> spent of{" "}
                  <Var>{formatUsd(evaluation.hardLimitUsd, locale)}</Var> hard cap (
                  <Var>{formatUsd(evaluation.softLimitUsd, locale)}</Var> soft)
                </T>
              ) : (
                <T>
                  <Var>{formatUsd(evaluation.spentUsd, locale)}</Var> spent of{" "}
                  <Var>{formatUsd(evaluation.hardLimitUsd, locale)}</Var> hard cap
                </T>
              )
            ) : evaluation.softLimitUsd !== null ? (
              <T>
                <Var>{formatUsd(evaluation.spentUsd, locale)}</Var> spent of{" "}
                <Var>{formatUsd(evaluation.softLimitUsd, locale)}</Var> soft limit
              </T>
            ) : (
              <T>
                <Var>{formatUsd(evaluation.spentUsd, locale)}</Var> spent (no limit set)
              </T>
            )}
          </span>
          {evaluation.utilizationPercent !== null ? (
            <span className="text-muted-foreground">
              {formatPercent(evaluation.utilizationPercent / 100)}
            </span>
          ) : null}
        </div>
        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
          <div
            className={cn(
              "h-full rounded-full transition-[width]",
              progressBarClassForStatus(evaluation.status),
            )}
            style={{ width: `${cappedPercent}%` }}
          />
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-2.5">
        <div className="flex min-w-28 flex-1 flex-col gap-1">
          <label htmlFor={softLimitId} className="text-xs text-muted-foreground">
            <T>Soft limit ($)</T>
          </label>
          <Input
            id={softLimitId}
            size="compact"
            font="mono"
            type="number"
            min={0}
            step="0.01"
            placeholder={gt`None`}
            aria-invalid={!parsedSoft.valid}
            value={softLimitInput}
            onChange={(event) => setSoftLimitInput(event.target.value)}
          />
        </div>

        <div className="flex min-w-28 flex-1 flex-col gap-1">
          <label htmlFor={hardLimitId} className="text-xs text-muted-foreground">
            <T>Hard cap ($)</T>
          </label>
          <Input
            id={hardLimitId}
            size="compact"
            font="mono"
            type="number"
            min={0}
            step="0.01"
            placeholder={gt`None`}
            aria-invalid={!parsedHard.valid}
            value={hardLimitInput}
            onChange={(event) => setHardLimitInput(event.target.value)}
          />
        </div>

        <div className="flex w-24 flex-col gap-1">
          <label htmlFor={warningPercentId} className="text-xs text-muted-foreground">
            <T>Warn at (%)</T>
          </label>
          <Input
            id={warningPercentId}
            size="compact"
            font="mono"
            type="number"
            min={10}
            max={100}
            step={1}
            aria-invalid={!parsedWarning.valid}
            value={warningPercentInput}
            onChange={(event) => setWarningPercentInput(event.target.value)}
          />
        </div>

        <Button size="xs" disabled={!isValid || !isDirty} onClick={handleSave}>
          <T>Save budget</T>
        </Button>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border/60 pt-2.5">
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <label htmlFor={enforceHardLimitId} className="text-xs font-medium text-foreground">
            <T>Block new runs at hard cap</T>
          </label>
          <p className="text-xs text-muted-foreground">
            <T>
              Enforced on the server when monthly spend hits the hard cap; raise the cap or override
              on retry to resume.
            </T>
          </p>
        </div>
        <Switch
          id={enforceHardLimitId}
          size="sm"
          checked={draftEnforceHardLimit}
          disabled={!draftEnabled || draftConfig.monthlyHardLimitUsd === null}
          onCheckedChange={(checked) => setDraftEnforceHardLimit(Boolean(checked))}
          aria-label={gt`Block new runs at hard cap`}
        />
      </div>
    </section>
  );
}
