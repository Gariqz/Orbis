import { type EnvironmentId } from "@t3tools/contracts";
import {
  MAX_VERIFICATION_AUTO_FIX_RETRIES,
  MAX_VERIFICATION_GATE_COMMANDS,
  type VerificationGateCommand,
  type VerificationGateKind,
  type VerificationGatesConfig,
} from "@t3tools/contracts/settings";
import {
  STARTER_HTTP_ASSERTION_GATE,
  STARTER_VERIFICATION_GATES,
  STARTER_VISUAL_DIFF_GATE,
} from "@t3tools/shared/verificationGates";
import { T, useGT, Var } from "gt-react";
import {
  GlobeIcon,
  ImageIcon,
  ListChecksIcon,
  PlusIcon,
  ShieldCheckIcon,
  Trash2Icon,
} from "lucide-react";
import { useId, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const RETRY_OPTIONS = Array.from(
  { length: MAX_VERIFICATION_AUTO_FIX_RETRIES + 1 },
  (_, index) => index,
);

function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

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
  const [kind, setKind] = useState<VerificationGateKind>("shell");
  const [label, setLabel] = useState("");
  const [command, setCommand] = useState("");
  const [expectedStatus, setExpectedStatus] = useState("");
  const [forbidText, setForbidText] = useState("");
  const [baselinePath, setBaselinePath] = useState("");
  const [maxDiffPercent, setMaxDiffPercent] = useState("1");
  const [captureUrl, setCaptureUrl] = useState("");
  const [viewportWidth, setViewportWidth] = useState("");
  const [viewportHeight, setViewportHeight] = useState("");

  const config = settings.verificationGates;
  const commands = config.commands;
  const atCommandLimit = commands.length >= MAX_VERIFICATION_GATE_COMMANDS;
  const existingIds = new Set(commands.map((gate) => gate.id));
  const missingStarterGates = STARTER_VERIFICATION_GATES.filter(
    (preset) => !existingIds.has(preset.id),
  );
  const canLoadStarterPresets = !atCommandLimit && missingStarterGates.length > 0;
  const canAddHttpStarterGate = !atCommandLimit && !existingIds.has(STARTER_HTTP_ASSERTION_GATE.id);
  const canAddVisualStarterGate = !atCommandLimit && !existingIds.has(STARTER_VISUAL_DIFF_GATE.id);
  const trimmedLabel = label.trim();
  const trimmedCommand = command.trim();
  const trimmedExpectedStatus = expectedStatus.trim();
  const parsedExpectedStatus =
    kind === "http" && trimmedExpectedStatus.length > 0 ? Number(trimmedExpectedStatus) : undefined;
  const isExpectedStatusValid =
    parsedExpectedStatus === undefined ||
    (Number.isInteger(parsedExpectedStatus) &&
      parsedExpectedStatus >= 100 &&
      parsedExpectedStatus <= 599);
  const trimmedForbidText = forbidText.trim();
  const trimmedBaselinePath = baselinePath.trim();
  const trimmedMaxDiffPercent = maxDiffPercent.trim();
  const parsedMaxDiffPercent =
    kind === "visual" && trimmedMaxDiffPercent.length > 0
      ? Number(trimmedMaxDiffPercent)
      : undefined;
  const isBaselinePathValid = kind !== "visual" || trimmedBaselinePath.length > 0;
  const isMaxDiffPercentValid =
    parsedMaxDiffPercent === undefined ||
    (Number.isFinite(parsedMaxDiffPercent) &&
      parsedMaxDiffPercent >= 0 &&
      parsedMaxDiffPercent <= 100);
  const trimmedCaptureUrl = captureUrl.trim();
  const isCaptureUrlValid =
    kind !== "visual" ||
    trimmedCaptureUrl.length === 0 ||
    (trimmedCaptureUrl.length <= 2048 && isValidHttpUrl(trimmedCaptureUrl));
  const trimmedViewportWidth = viewportWidth.trim();
  const parsedViewportWidth =
    kind === "visual" && trimmedViewportWidth.length > 0 ? Number(trimmedViewportWidth) : undefined;
  const isViewportWidthValid =
    parsedViewportWidth === undefined ||
    (Number.isInteger(parsedViewportWidth) &&
      parsedViewportWidth >= 320 &&
      parsedViewportWidth <= 3840);
  const trimmedViewportHeight = viewportHeight.trim();
  const parsedViewportHeight =
    kind === "visual" && trimmedViewportHeight.length > 0
      ? Number(trimmedViewportHeight)
      : undefined;
  const isViewportHeightValid =
    parsedViewportHeight === undefined ||
    (Number.isInteger(parsedViewportHeight) &&
      parsedViewportHeight >= 240 &&
      parsedViewportHeight <= 2160);
  const canAddGate =
    !atCommandLimit &&
    trimmedLabel.length > 0 &&
    trimmedCommand.length > 0 &&
    isExpectedStatusValid &&
    isBaselinePathValid &&
    isMaxDiffPercentValid &&
    isCaptureUrlValid &&
    isViewportWidthValid &&
    isViewportHeightValid;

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

  const handleAddHttpStarterGate = () => {
    if (!canAddHttpStarterGate) return;
    updateGates({
      commands: [...commands, STARTER_HTTP_ASSERTION_GATE],
    });
  };

  const handleAddVisualStarterGate = () => {
    if (!canAddVisualStarterGate) return;
    updateGates({
      commands: [...commands, STARTER_VISUAL_DIFF_GATE],
    });
  };

  const handleAddGate = (event: React.FormEvent) => {
    event.preventDefault();
    if (!canAddGate) return;
    const nextGate: VerificationGateCommand =
      kind === "http"
        ? {
            id: buildUniqueGateId(trimmedLabel, commands),
            label: trimmedLabel,
            command: trimmedCommand,
            enabled: true,
            kind: "http",
            ...(parsedExpectedStatus !== undefined ? { expectedStatus: parsedExpectedStatus } : {}),
            ...(trimmedForbidText.length > 0
              ? { forbidText: trimmedForbidText.slice(0, 200) }
              : {}),
          }
        : kind === "visual"
          ? {
              id: buildUniqueGateId(trimmedLabel, commands),
              label: trimmedLabel,
              command: trimmedCommand,
              enabled: true,
              kind: "visual",
              baselinePath: trimmedBaselinePath.slice(0, 500),
              maxDiffPercent: parsedMaxDiffPercent ?? 1,
              ...(trimmedCaptureUrl.length > 0
                ? { captureUrl: trimmedCaptureUrl.slice(0, 2048) }
                : {}),
              ...(parsedViewportWidth !== undefined ? { viewportWidth: parsedViewportWidth } : {}),
              ...(parsedViewportHeight !== undefined
                ? { viewportHeight: parsedViewportHeight }
                : {}),
            }
          : {
              id: buildUniqueGateId(trimmedLabel, commands),
              label: trimmedLabel,
              command: trimmedCommand,
              enabled: true,
              kind: "shell",
            };
    updateGates({
      commands: [...commands, nextGate],
    });
    setLabel("");
    setCommand("");
    setExpectedStatus("");
    setForbidText("");
    setBaselinePath("");
    setMaxDiffPercent("1");
    setCaptureUrl("");
    setViewportWidth("");
    setViewportHeight("");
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
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={!canAddVisualStarterGate}
            onClick={handleAddVisualStarterGate}
          >
            <ImageIcon aria-hidden />
            <T>Add visual check</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!canAddHttpStarterGate}
            onClick={handleAddHttpStarterGate}
          >
            <GlobeIcon aria-hidden />
            <T>Add HTTP check</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={!canLoadStarterPresets}
            onClick={handleLoadStarterPresets}
          >
            <ListChecksIcon aria-hidden />
            <T>Load starter presets</T>
          </Button>
        </div>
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
            title={
              gate.kind === "http" ? (
                <span className="inline-flex items-center gap-2">
                  <span>{gate.label}</span>
                  <Badge variant="info" size="sm">
                    <T>HTTP</T>
                  </Badge>
                </span>
              ) : gate.kind === "visual" ? (
                <span className="inline-flex items-center gap-2">
                  <span>{gate.label}</span>
                  <Badge variant="secondary" size="sm">
                    <T>Visual</T>
                  </Badge>
                </span>
              ) : (
                gate.label
              )
            }
            description={
              <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <code className="font-mono text-xs text-muted-foreground">{gate.command}</code>
                {gate.kind === "http" && gate.expectedStatus !== undefined ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Status <Var>{gate.expectedStatus}</Var>
                    </T>
                  </span>
                ) : null}
                {gate.kind === "http" && gate.forbidText ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Forbid <Var>{`"${gate.forbidText}"`}</Var>
                    </T>
                  </span>
                ) : null}
                {gate.kind === "visual" && gate.baselinePath ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Baseline <Var>{gate.baselinePath}</Var>
                    </T>
                  </span>
                ) : null}
                {gate.kind === "visual" ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Max diff <Var>{`${gate.maxDiffPercent ?? 1}%`}</Var>
                    </T>
                  </span>
                ) : null}
                {gate.kind === "visual" && gate.captureUrl ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      Capture <Var>{gate.captureUrl}</Var>
                    </T>
                  </span>
                ) : null}
                {gate.kind === "visual" &&
                (gate.captureUrl ||
                  gate.viewportWidth !== undefined ||
                  gate.viewportHeight !== undefined) ? (
                  <Badge variant="outline" size="sm">
                    {`${gate.viewportWidth ?? 1280}x${gate.viewportHeight ?? 800}`}
                  </Badge>
                ) : null}
              </span>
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
            : kind === "http"
              ? gt`Define a short label and HTTP URL to verify during verification.`
              : kind === "visual"
                ? gt`Compare a rendered PNG screenshot against a workspace baseline PNG.`
                : gt`Define a short label and shell command to run during verification.`
        }
      >
        <form onSubmit={handleAddGate} className="mt-3 space-y-2.5 pb-3">
          <ToggleGroup
            aria-label={gt`Gate kind`}
            variant="segmented"
            value={[kind]}
            onValueChange={(next) => {
              const chosen = next[0];
              if (chosen === "shell" || chosen === "http" || chosen === "visual") {
                setKind(chosen);
              }
            }}
          >
            <Toggle value="shell" disabled={atCommandLimit}>
              <T>Shell command</T>
            </Toggle>
            <Toggle value="http" disabled={atCommandLimit}>
              <T>HTTP assertion</T>
            </Toggle>
            <Toggle value="visual" disabled={atCommandLimit}>
              <T>Visual diff</T>
            </Toggle>
          </ToggleGroup>

          <div className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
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
                placeholder={
                  kind === "http"
                    ? gt`App health`
                    : kind === "visual"
                      ? gt`Visual home diff`
                      : gt`Typecheck`
                }
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor={`${formId}-command`}>
                {kind === "http" ? (
                  <T>URL</T>
                ) : kind === "visual" ? (
                  <T>Actual PNG path</T>
                ) : (
                  <T>Command</T>
                )}
              </Label>
              <Input
                id={`${formId}-command`}
                size="sm"
                font="mono"
                value={command}
                disabled={atCommandLimit}
                onChange={(event) => setCommand(event.currentTarget.value)}
                placeholder={
                  kind === "http"
                    ? gt`http://localhost:5733`
                    : kind === "visual"
                      ? gt`.orbis/actual/home.png`
                      : gt`vp run typecheck`
                }
              />
            </div>
            <Button type="submit" size="sm" variant="outline" disabled={!canAddGate}>
              <PlusIcon aria-hidden />
              <T>Add gate</T>
            </Button>
          </div>

          {kind === "http" ? (
            <div className="grid gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
              <div className="space-y-1">
                <Label htmlFor={`${formId}-expected-status`}>
                  <T>Expected status (optional)</T>
                </Label>
                <Input
                  id={`${formId}-expected-status`}
                  type="number"
                  min={100}
                  max={599}
                  step={1}
                  size="sm"
                  font="mono"
                  value={expectedStatus}
                  disabled={atCommandLimit}
                  onChange={(event) => setExpectedStatus(event.currentTarget.value)}
                  placeholder={gt`200`}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor={`${formId}-forbid-text`}>
                  <T>Forbidden text (optional)</T>
                </Label>
                <Input
                  id={`${formId}-forbid-text`}
                  size="sm"
                  maxLength={200}
                  value={forbidText}
                  disabled={atCommandLimit}
                  onChange={(event) => setForbidText(event.currentTarget.value)}
                  placeholder={gt`Application error`}
                />
              </div>
            </div>
          ) : null}

          {kind === "visual" ? (
            <div className="space-y-2">
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,12rem)]">
                <div className="space-y-1">
                  <Label htmlFor={`${formId}-baseline-path`}>
                    <T>Baseline PNG path</T>
                  </Label>
                  <Input
                    id={`${formId}-baseline-path`}
                    size="sm"
                    font="mono"
                    maxLength={500}
                    value={baselinePath}
                    disabled={atCommandLimit}
                    onChange={(event) => setBaselinePath(event.currentTarget.value)}
                    placeholder={gt`.orbis/baselines/home.png`}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${formId}-max-diff-percent`}>
                    <T>Max pixel diff (%)</T>
                  </Label>
                  <Input
                    id={`${formId}-max-diff-percent`}
                    type="number"
                    min={0}
                    max={100}
                    step="0.1"
                    size="sm"
                    font="mono"
                    value={maxDiffPercent}
                    disabled={atCommandLimit}
                    onChange={(event) => setMaxDiffPercent(event.currentTarget.value)}
                    placeholder={gt`1`}
                  />
                </div>
              </div>

              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,8rem)_minmax(0,8rem)]">
                <div className="space-y-1">
                  <Label htmlFor={`${formId}-capture-url`}>
                    <T>Capture URL (optional)</T>
                  </Label>
                  <Input
                    id={`${formId}-capture-url`}
                    size="sm"
                    font="mono"
                    maxLength={2048}
                    value={captureUrl}
                    disabled={atCommandLimit}
                    onChange={(event) => setCaptureUrl(event.currentTarget.value)}
                    placeholder={gt`http://localhost:5733/usage`}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${formId}-viewport-width`}>
                    <T>Viewport width</T>
                  </Label>
                  <Input
                    id={`${formId}-viewport-width`}
                    type="number"
                    min={320}
                    max={3840}
                    step={1}
                    size="sm"
                    font="mono"
                    value={viewportWidth}
                    disabled={atCommandLimit}
                    onChange={(event) => setViewportWidth(event.currentTarget.value)}
                    placeholder={gt`1280`}
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={`${formId}-viewport-height`}>
                    <T>Viewport height</T>
                  </Label>
                  <Input
                    id={`${formId}-viewport-height`}
                    type="number"
                    min={240}
                    max={2160}
                    step={1}
                    size="sm"
                    font="mono"
                    value={viewportHeight}
                    disabled={atCommandLimit}
                    onChange={(event) => setViewportHeight(event.currentTarget.value)}
                    placeholder={gt`800`}
                  />
                </div>
              </div>
            </div>
          ) : null}
        </form>
      </SettingsRow>
    </SettingsSection>
  );
}
