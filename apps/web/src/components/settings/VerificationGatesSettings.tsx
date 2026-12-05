import { type EnvironmentId } from "@t3tools/contracts";
import {
  MAX_VERIFICATION_AUTO_FIX_RETRIES,
  MAX_VERIFICATION_GATE_COMMANDS,
  type VerificationGateCommand,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";
import { STARTER_VERIFICATION_GATES } from "@t3tools/shared/verificationGates";
import { T, useGT } from "gt-react";
import { ListChecksIcon, PlusIcon, ShieldCheckIcon, Trash2Icon } from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const RETRY_OPTIONS = Array.from(
  { length: MAX_VERIFICATION_AUTO_FIX_RETRIES + 1 },
  (_, index) => index,
);

function buildUniqueGateId(
  label: string,
  existingCommands: ReadonlyArray<VerificationGateCommand>,
): string {
  const existingIds = new Set(existingCommands.map((gate) => gate.id));
  const baseSlug = label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/g, "")
    .slice(0, 32);
  const root = baseSlug.length > 0 ? baseSlug : "gate";
  if (!existingIds.has(root)) {
    return root;
  }
  let suffix = 2;
  while (existingIds.has(`${root}-${suffix}`)) {
    suffix += 1;
  }
  return `${root}-${suffix}`;
}

export function VerificationGatesSettings({
  environmentId,
}: {
  readonly environmentId?: EnvironmentId | null | undefined;
}) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const resolvedEnvironmentId = environmentId ?? primaryEnvironmentId;

  if (resolvedEnvironmentId === null) {
    return (
      <SettingsSection
        id="verification-gates"
        title={gt`Verification gates`}
        icon={<ShieldCheckIcon className="size-4" aria-hidden />}
      >
        <SettingsRow
          title={gt`Verification gates unavailable`}
          description={gt`Connect an environment to configure verification gate commands.`}
        />
      </SettingsSection>
    );
  }

  return <VerificationGatesSettingsContent environmentId={resolvedEnvironmentId} />;
}

function VerificationGatesSettingsContent({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const formId = useId();
  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [label, setLabel] = useState("");
  const [command, setCommand] = useState("");

  const config = settings.verificationGates;
  const commands = config.commands;
  const atCommandLimit = commands.length >= MAX_VERIFICATION_GATE_COMMANDS;
  const existingIds = new Set(commands.map((gate) => gate.id));
  const missingStarterGates = STARTER_VERIFICATION_GATES.filter(
    (preset) => !existingIds.has(preset.id),
  );
  const canLoadStarterPresets = !atCommandLimit && missingStarterGates.length > 0;
  const trimmedLabel = label.trim();
  const trimmedCommand = command.trim();
  const canAddGate = !atCommandLimit && trimmedLabel.length > 0 && trimmedCommand.length > 0;

  const updateGates = (patch: Partial<VerificationGatesConfig>) => {
    updateSettings({
      verificationGates: {
        ...config,
        ...patch,
      },
    });
  };

  const handleLoadStarterPresets = () => {
    if (!canLoadStarterPresets) return;
    const remainingSlots = MAX_VERIFICATION_GATE_COMMANDS - commands.length;
    const toAppend = missingStarterGates.slice(0, remainingSlots);
    updateGates({
      commands: [...commands, ...toAppend],
    });
  };

  const handleAddGate = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canAddGate) return;
    const nextGate: VerificationGateCommand = {
      id: buildUniqueGateId(trimmedLabel, commands),
      label: trimmedLabel,
      command: trimmedCommand,
      enabled: true,
    };
    updateGates({
      commands: [...commands, nextGate],
    });
    setLabel("");
    setCommand("");
  };

  const handleToggleGate = (id: string, enabled: boolean) => {
    updateGates({
      commands: commands.map((gate) => (gate.id === id ? { ...gate, enabled } : gate)),
    });
  };

  const handleRemoveGate = (id: string) => {
    updateGates({
      commands: commands.filter((gate) => gate.id !== id),
    });
  };

  return (
    <SettingsSection
      id="verification-gates"
      title={gt`Verification gates`}
      icon={<ShieldCheckIcon className="size-4" aria-hidden />}
      headerAction={
        <Button
          size="xs"
          variant="outline"
          disabled={!canLoadStarterPresets}
          onClick={handleLoadStarterPresets}
        >
          <ListChecksIcon aria-hidden />
          <T>Load starter presets</T>
        </Button>
      }
    >
      <SettingsRow
        title={gt`Enable verification gates`}
        description={gt`Require enabled check commands to pass before coding work is considered done.`}
        control={
          <Switch
            checked={config.enabled}
            onCheckedChange={(enabled) => updateGates({ enabled: Boolean(enabled) })}
            aria-label={gt`Enable verification gates`}
          />
        }
      />

      <SettingsRow
        title={gt`Auto-verify after build`}
        description={gt`Append verification gate instructions automatically when running build tasks.`}
        control={
          <Switch
            checked={config.autoRunAfterBuild}
            onCheckedChange={(autoRunAfterBuild) =>
              updateGates({ autoRunAfterBuild: Boolean(autoRunAfterBuild) })
            }
            aria-label={gt`Auto-verify after build`}
          />
        }
      />

      <SettingsRow
        title={gt`Max auto-fix retries`}
        description={gt`Maximum fix-and-recheck cycles to attempt if any verification gate fails.`}
        control={
          <div className="w-36 shrink-0">
            <Select
              value={String(config.maxAutoFixRetries)}
              onValueChange={(next) => {
                if (typeof next !== "string") return;
                const parsed = Number(next);
                if (
                  Number.isInteger(parsed) &&
                  parsed >= 0 &&
                  parsed <= MAX_VERIFICATION_AUTO_FIX_RETRIES
                ) {
                  updateGates({ maxAutoFixRetries: parsed });
                }
              }}
            >
              <SelectTrigger size="sm" aria-label={gt`Max auto-fix retries`}>
                <SelectValue>{String(config.maxAutoFixRetries)}</SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                {RETRY_OPTIONS.map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {String(count)}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        }
      />

      {commands.length === 0 ? (
        <SettingsRow
          title={gt`No verification gates configured`}
          description={gt`Load starter presets or add a custom command such as typecheck, lint, test, or build below.`}
        />
      ) : (
        commands.map((gate) => (
          <SettingsRow
            key={gate.id}
            title={gate.label}
            description={
              <code className="font-mono text-xs text-muted-foreground">{gate.command}</code>
            }
            control={
              <div className="flex items-center gap-2">
                <Switch
                  size="sm"
                  checked={gate.enabled}
                  onCheckedChange={(enabled) => handleToggleGate(gate.id, Boolean(enabled))}
                  aria-label={gt`Enable ${{ label: gate.label }}`}
                />
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  onClick={() => handleRemoveGate(gate.id)}
                  aria-label={gt`Remove ${{ label: gate.label }}`}
                >
                  <Trash2Icon aria-hidden />
                </Button>
              </div>
            }
          />
        ))
      )}

      <SettingsRow
        title={gt`Add verification gate`}
        description={
          atCommandLimit
            ? gt`Maximum of ${{ max: MAX_VERIFICATION_GATE_COMMANDS }} verification gates reached.`
            : gt`Define a short label and shell command to run during verification.`
        }
      >
        <form
          onSubmit={handleAddGate}
          className="mt-3 grid gap-2 pb-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end"
        >
          <div className="space-y-1">
            <Label htmlFor={`${formId}-label`}>
              <T>Label</T>
            </Label>
            <Input
              id={`${formId}-label`}
              size="sm"
              value={label}
              disabled={atCommandLimit}
              onChange={(event) => setLabel(event.currentTarget.value)}
              placeholder={gt`Typecheck`}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${formId}-command`}>
              <T>Command</T>
            </Label>
            <Input
              id={`${formId}-command`}
              size="sm"
              font="mono"
              value={command}
              disabled={atCommandLimit}
              onChange={(event) => setCommand(event.currentTarget.value)}
              placeholder={gt`vp run typecheck`}
            />
          </div>
          <Button type="submit" size="sm" variant="outline" disabled={!canAddGate}>
            <PlusIcon aria-hidden />
            <T>Add gate</T>
          </Button>
        </form>
      </SettingsRow>
    </SettingsSection>
  );
}
