import { useAtomValue } from "@effect/atom-react";
import { type DesktopOsControlStatus, type EnvironmentId } from "@t3tools/contracts";
import { DEFAULT_OS_CONTROL, type OsControlConfig } from "@t3tools/contracts/settings";
import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ExternalLinkIcon,
  MonitorIcon,
  OctagonXIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { useOptionalSettingsScope } from "./SettingsScopeContext";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";

const MIN_STEPS_PER_RUN = 1;
const MAX_STEPS_PER_RUN = 30;
const MAX_BLOCKED_APPS = 64;
const MAX_VISION_ENDPOINT_LENGTH = 512;

type PermissionPane = "accessibility" | "screen-recording" | "microphone";

function clampInt(raw: string, fallback: number, min: number, max: number): number {
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

function parseBlockedApps(raw: string): string[] {
  const seen = new Set<string>();
  const apps: string[] = [];
  for (const token of raw.split(/[,\n]+/)) {
    const trimmed = token.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    apps.push(trimmed);
    if (apps.length >= MAX_BLOCKED_APPS) break;
  }
  return apps;
}

function stringArraysEqual(left: ReadonlyArray<string>, right: ReadonlyArray<string>): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

function isValidVisionEndpoint(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

function isDefaultOsControl(config: OsControlConfig): boolean {
  return (
    config.enabled === DEFAULT_OS_CONTROL.enabled &&
    config.allowScreenCapture === DEFAULT_OS_CONTROL.allowScreenCapture &&
    config.allowRemoteTrigger === DEFAULT_OS_CONTROL.allowRemoteTrigger &&
    config.autoApproveSafeMutations === DEFAULT_OS_CONTROL.autoApproveSafeMutations &&
    config.allowPowerActions === DEFAULT_OS_CONTROL.allowPowerActions &&
    config.maxStepsPerRun === DEFAULT_OS_CONTROL.maxStepsPerRun &&
    config.visionEndpoint === DEFAULT_OS_CONTROL.visionEndpoint &&
    stringArraysEqual(config.blockedApps, DEFAULT_OS_CONTROL.blockedApps)
  );
}

export function OsControlSettings({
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
        id="os-control"
        title={gt`OS & Computer Control`}
        icon={<MonitorIcon className="size-4" aria-hidden />}
      >
        <SettingsRow
          title={gt`OS & Computer Control unavailable`}
          description={gt`Connect an environment to configure 3-tier OS control permissions and safety guardrails.`}
        />
      </SettingsSection>
    );
  }

  return <OsControlSettingsContent environmentId={resolvedEnvironmentId} />;
}

function OsControlSettingsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const maxStepsInputId = useId();
  const blockedAppsInputId = useId();
  const visionEndpointInputId = useId();

  const settings = useEnvironmentSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const scopeContext = useOptionalSettingsScope();
  const isProjectScope =
    scopeContext !== null &&
    (scopeContext.scope.kind === "project" || scopeContext.scope.kind === "checkout");
  const isReadOnly = !canUpdateSettings || isProjectScope;

  const config: OsControlConfig = settings.osControl ?? DEFAULT_OS_CONTROL;

  const [maxStepsDraft, setMaxStepsDraft] = useState<string | null>(null);
  const [blockedAppsDraft, setBlockedAppsDraft] = useState<string | null>(null);
  const [visionEndpointDraft, setVisionEndpointDraft] = useState<string | null>(null);
  const [visionEndpointError, setVisionEndpointError] = useState(false);

  const hasDesktopOsControlBridge =
    typeof window !== "undefined" && typeof window.desktopBridge?.getOsControlStatus === "function";
  const [desktopStatus, setDesktopStatus] = useState<DesktopOsControlStatus | null>(null);
  const [desktopLoading, setDesktopLoading] = useState(hasDesktopOsControlBridge);
  const [desktopLoadFailed, setDesktopLoadFailed] = useState(false);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopActionError, setDesktopActionError] = useState("");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads desktop Tauri OS control TCC permissions and abort state from desktopBridge
  useEffect(() => {
    const getOsControlStatus = window.desktopBridge?.getOsControlStatus;
    if (!getOsControlStatus) return;
    let cancelled = false;
    void getOsControlStatus().then(
      (status) => {
        if (cancelled) return;
        setDesktopStatus(status);
        setDesktopLoading(false);
        setDesktopLoadFailed(false);
      },
      () => {
        if (cancelled) return;
        setDesktopLoading(false);
        setDesktopLoadFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const patchOsControl = (patch: Partial<OsControlConfig>) => {
    if (isReadOnly) return;
    void updateSettings({
      osControl: {
        ...config,
        ...patch,
      },
    });
  };

  const resetOsControl = () => {
    if (isReadOnly) return;
    setMaxStepsDraft(null);
    setBlockedAppsDraft(null);
    setVisionEndpointDraft(null);
    setVisionEndpointError(false);
    void updateSettings({ osControl: DEFAULT_OS_CONTROL });
  };

  const refreshDesktopStatus = async () => {
    const getOsControlStatus = window.desktopBridge?.getOsControlStatus;
    if (!getOsControlStatus || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");
    try {
      const next = await getOsControlStatus();
      setDesktopStatus(next);
      setDesktopLoadFailed(false);
    } catch (error) {
      setDesktopLoadFailed(true);
      setDesktopActionError(
        error instanceof Error ? error.message : gt`Could not read desktop OS control status.`,
      );
    }
    setDesktopBusy(false);
  };

  const handleOpenPermissionPane = async (pane: PermissionPane) => {
    const openOsPermissionPane = window.desktopBridge?.openOsPermissionPane;
    if (!openOsPermissionPane || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");
    try {
      const opened = await openOsPermissionPane(pane);
      if (!opened) {
        setDesktopActionError(gt`Could not open System Settings for this permission.`);
      }
    } catch (error) {
      setDesktopActionError(
        error instanceof Error ? error.message : gt`Could not open System Settings.`,
      );
    }
    setDesktopBusy(false);
  };

  const handleAbortOsControl = async () => {
    const abortOsControl = window.desktopBridge?.abortOsControl;
    if (!abortOsControl || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");
    try {
      const next = await abortOsControl();
      setDesktopStatus(next);
    } catch (error) {
      setDesktopActionError(
        error instanceof Error ? error.message : gt`Could not trigger emergency stop.`,
      );
    }
    setDesktopBusy(false);
  };

  const isDirty = !isDefaultOsControl(config);
  const maxStepsValue = maxStepsDraft ?? String(config.maxStepsPerRun);
  const blockedAppsValue = blockedAppsDraft ?? config.blockedApps.join("\n");
  const visionEndpointValue = visionEndpointDraft ?? config.visionEndpoint;
  const parsedBlockedAppsCount = parseBlockedApps(blockedAppsValue).length;

  const tccPermissions: ReadonlyArray<{
    readonly pane: PermissionPane;
    readonly label: string;
    readonly granted: boolean | null;
  }> = [
    {
      pane: "accessibility",
      label: gt`Accessibility`,
      granted: desktopStatus ? desktopStatus.accessibilityGranted : null,
    },
    {
      pane: "screen-recording",
      label: gt`Screen Recording`,
      granted: desktopStatus ? desktopStatus.screenRecordingGranted : null,
    },
    {
      pane: "microphone",
      label: gt`Microphone`,
      granted: desktopStatus ? desktopStatus.microphoneGranted : null,
    },
  ];

  return (
    <SettingsSection
      id="os-control"
      title={gt`OS & Computer Control`}
      icon={<MonitorIcon className="size-4" aria-hidden />}
      headerAction={
        isDirty && !isReadOnly ? (
          <Button type="button" size="xs" variant="ghost" onClick={resetOsControl}>
            <T>Reset to default</T>
          </Button>
        ) : null
      }
    >
      <div className="p-3 sm:px-4">
        <Alert variant="warning">
          <ShieldAlertIcon aria-hidden />
          <AlertTitle>
            <T>Opt-in OS & Computer Control</T>
          </AlertTitle>
          <AlertDescription>
            <p>
              <T>
                OS & Computer Control is <strong>OFF by default</strong> and protected by a
                non-overridable sensitive-app blocklist (<Var>{"1Password"}</Var>,{" "}
                <Var>{"Keychain"}</Var>, Banking, and password fields).
              </T>
            </p>
            <p>
              <T>
                Emergency kill-switch: press{" "}
                <code className="rounded bg-muted/70 px-1 py-0.5 font-mono text-xs text-foreground">
                  <Var>{"Cmd/Ctrl+Shift+Escape"}</Var>
                </code>{" "}
                or say{" "}
                <strong>
                  <Var>{'"Stop!"'}</Var>
                </strong>{" "}
                /{" "}
                <strong>
                  <Var>{'"Berhenti!"'}</Var>
                </strong>{" "}
                at any time.
              </T>
            </p>
          </AlertDescription>
        </Alert>
      </div>

      {hasDesktopOsControlBridge ? (
        <SettingsRow
          id="os-control-desktop-status"
          title={gt`Desktop TCC permissions & kill-switch`}
          description={gt`Inspect live desktop OS permissions, jump straight to System Settings, or halt an active computer-use run immediately.`}
          status={
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              {desktopLoading && !desktopStatus ? (
                <Badge variant="outline" size="sm">
                  <T>Checking status…</T>
                </Badge>
              ) : desktopLoadFailed ? (
                <Badge variant="warning" size="sm">
                  <T>Status unavailable</T>
                </Badge>
              ) : desktopStatus ? (
                <>
                  <Badge variant={desktopStatus.aborted ? "destructive" : "success"} size="sm">
                    {desktopStatus.aborted ? (
                      <T>Emergency stop active</T>
                    ) : (
                      <T>Kill-switch armed</T>
                    )}
                  </Badge>
                  {desktopStatus.screenLocked ? (
                    <Badge variant="warning" size="sm">
                      <T>Screen locked</T>
                    </Badge>
                  ) : null}
                  {!desktopStatus.available ? (
                    <Badge variant="outline" size="sm">
                      <T>Bridge inactive</T>
                    </Badge>
                  ) : null}
                </>
              ) : null}
              {desktopActionError ? (
                <span className="text-xs text-destructive" role="status">
                  {desktopActionError}
                </span>
              ) : null}
            </div>
          }
          control={
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={desktopBusy}
                onClick={() => void refreshDesktopStatus()}
              >
                <RefreshCwIcon className="size-3.5" aria-hidden />
                <T>Refresh</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={desktopBusy || typeof window.desktopBridge?.abortOsControl !== "function"}
                onClick={() => void handleAbortOsControl()}
              >
                <OctagonXIcon className="size-3.5" aria-hidden />
                <T>Emergency Stop</T>
              </Button>
            </div>
          }
        >
          <div className="mt-2 grid gap-2 pb-3 sm:grid-cols-3">
            {tccPermissions.map((permission) => (
              <div
                key={permission.pane}
                className="flex flex-col justify-between gap-2 rounded-lg border border-border/70 bg-muted/20 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-foreground">{permission.label}</span>
                  {permission.granted === null ? (
                    <Badge variant="outline" size="sm">
                      {desktopLoading ? <T>Checking…</T> : <T>Unknown</T>}
                    </Badge>
                  ) : permission.granted ? (
                    <Badge variant="success" size="sm">
                      <T>Granted</T>
                    </Badge>
                  ) : (
                    <Badge variant="warning" size="sm">
                      <T>Not granted</T>
                    </Badge>
                  )}
                </div>
                <div>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={
                      desktopBusy ||
                      typeof window.desktopBridge?.openOsPermissionPane !== "function"
                    }
                    onClick={() => void handleOpenPermissionPane(permission.pane)}
                  >
                    <ExternalLinkIcon className="size-3" aria-hidden />
                    <T>Open System Settings</T>
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </SettingsRow>
      ) : null}

      <SettingsRow
        id="os-control-enabled"
        title={gt`Enable OS & Computer Control`}
        description={gt`Allow the 3-tier OS agent to inspect accessibility trees, focus windows, and perform desktop actions on this environment.`}
        serverScoped
        settingKeys={["osControl"]}
        status={
          <Badge variant={config.enabled ? "warning" : "outline"} size="sm">
            {config.enabled ? <T>Enabled</T> : <T>Off by default</T>}
          </Badge>
        }
        control={
          <Switch
            checked={config.enabled}
            disabled={isReadOnly}
            aria-label={gt`Enable OS & Computer Control`}
            onCheckedChange={(checked) => patchOsControl({ enabled: checked })}
          />
        }
      />

      <SettingsRow
        id="os-control-screen-capture"
        title={gt`Allow screen capture (Tier 3 Vision)`}
        description={gt`Opt in to capturing desktop screenshots when UI accessibility inspection cannot resolve an element.`}
        serverScoped
        settingKeys={["osControl"]}
        control={
          <Switch
            checked={config.allowScreenCapture}
            disabled={isReadOnly}
            aria-label={gt`Allow screen capture (Tier 3 Vision)`}
            onCheckedChange={(checked) => patchOsControl({ allowScreenCapture: checked })}
          />
        }
      />

      <SettingsRow
        id="os-control-remote-trigger"
        title={gt`Allow remote triggers`}
        description={gt`Permit OS control actions initiated remotely from WhatsApp, Telegram, or phone shortcuts while away from your desk.`}
        serverScoped
        settingKeys={["osControl"]}
        control={
          <Switch
            checked={config.allowRemoteTrigger}
            disabled={isReadOnly}
            aria-label={gt`Allow remote triggers`}
            onCheckedChange={(checked) => patchOsControl({ allowRemoteTrigger: checked })}
          />
        }
      />

      <SettingsRow
        id="os-control-auto-approve"
        title={gt`Auto-approve safe UI mutations`}
        description={gt`Skip approval prompts for low-risk UI clicks, scrolls, and typing in non-sensitive apps. Terminal commands and remote triggers still require explicit approval.`}
        serverScoped
        settingKeys={["osControl"]}
        status={
          <span className="inline-flex items-center gap-1.5 text-warning-foreground">
            <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
            <T>Terminals and remote triggers always require explicit approval.</T>
          </span>
        }
        control={
          <Switch
            checked={config.autoApproveSafeMutations}
            disabled={isReadOnly}
            aria-label={gt`Auto-approve safe UI mutations`}
            onCheckedChange={(checked) => patchOsControl({ autoApproveSafeMutations: checked })}
          />
        }
      />

      <SettingsRow
        id="os-control-power-actions"
        title={gt`Allow device power actions (lock, sleep, restart, shutdown)`}
        description={gt`Permit Orbis to trigger system lock, sleep, restart, or shutdown on this environment.`}
        serverScoped
        settingKeys={["osControl"]}
        status={
          <span className="inline-flex items-center gap-1.5 text-warning-foreground">
            <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
            <T>
              Shutdown and restart always require explicit confirmation and a cancellable countdown.
            </T>
          </span>
        }
        control={
          <Switch
            checked={config.allowPowerActions}
            disabled={!config.enabled || isReadOnly}
            aria-label={gt`Allow device power actions (lock, sleep, restart, shutdown)`}
            onCheckedChange={(checked) => patchOsControl({ allowPowerActions: checked })}
          />
        }
      />

      <SettingsRow
        id="os-control-max-steps"
        title={gt`Max steps per run`}
        description={gt`Maximum OS actions an agent can execute in a single computer-use run (1–30, default 15).`}
        serverScoped
        settingKeys={["osControl"]}
        resetAction={
          config.maxStepsPerRun !== DEFAULT_OS_CONTROL.maxStepsPerRun ? (
            <SettingResetButton
              ariaLabel={gt`Reset max steps per run to default`}
              disabled={isReadOnly}
              onClick={() => {
                setMaxStepsDraft(null);
                patchOsControl({ maxStepsPerRun: DEFAULT_OS_CONTROL.maxStepsPerRun });
              }}
            />
          ) : null
        }
        control={
          <div className="w-24">
            <Input
              id={maxStepsInputId}
              size="sm"
              font="mono"
              type="number"
              min={MIN_STEPS_PER_RUN}
              max={MAX_STEPS_PER_RUN}
              value={maxStepsValue}
              disabled={isReadOnly}
              aria-label={gt`Max steps per run`}
              onChange={(event) => setMaxStepsDraft(event.target.value)}
              onBlur={(event) => {
                const next = clampInt(
                  event.target.value,
                  config.maxStepsPerRun,
                  MIN_STEPS_PER_RUN,
                  MAX_STEPS_PER_RUN,
                );
                setMaxStepsDraft(null);
                if (next !== config.maxStepsPerRun) {
                  patchOsControl({ maxStepsPerRun: next });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
          </div>
        }
      />

      <SettingsRow
        id="os-control-blocked-apps"
        title={gt`Blocked applications`}
        description={gt`Apps listed here are strictly off-limits for inspection, capture, or input. Built-in sensitive apps remain enforced automatically.`}
        serverScoped
        settingKeys={["osControl"]}
        resetAction={
          !stringArraysEqual(config.blockedApps, DEFAULT_OS_CONTROL.blockedApps) ? (
            <SettingResetButton
              ariaLabel={gt`Reset blocked applications to default`}
              disabled={isReadOnly}
              onClick={() => {
                setBlockedAppsDraft(null);
                patchOsControl({ blockedApps: [...DEFAULT_OS_CONTROL.blockedApps] });
              }}
            />
          ) : null
        }
      >
        <div className="mt-2 space-y-1.5 pb-3">
          <div className="max-w-xl">
            <Textarea
              id={blockedAppsInputId}
              size="sm"
              rows={4}
              value={blockedAppsValue}
              disabled={isReadOnly}
              placeholder={gt`1Password, Bitwarden, Keychain Access`}
              aria-label={gt`Blocked applications`}
              onChange={(event) => setBlockedAppsDraft(event.target.value)}
              onBlur={(event) => {
                const next = parseBlockedApps(event.target.value);
                setBlockedAppsDraft(null);
                if (!stringArraysEqual(next, config.blockedApps)) {
                  patchOsControl({ blockedApps: next });
                }
              }}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            <T>
              Separate app names with commas or new lines (<Var>{parsedBlockedAppsCount}</Var> /{" "}
              <Var>{MAX_BLOCKED_APPS}</Var> entries).
            </T>
          </p>
        </div>
      </SettingsRow>

      <SettingsRow
        id="os-control-vision-endpoint"
        title={gt`Tier 3 vision endpoint (optional)`}
        description={gt`Local HTTP endpoint for OmniParser or UI-TARS screen parsing when Tier 1/2 accessibility trees are insufficient.`}
        serverScoped
        settingKeys={["osControl"]}
        resetAction={
          config.visionEndpoint !== DEFAULT_OS_CONTROL.visionEndpoint ? (
            <SettingResetButton
              ariaLabel={gt`Clear Tier 3 vision endpoint`}
              disabled={isReadOnly}
              onClick={() => {
                setVisionEndpointDraft(null);
                setVisionEndpointError(false);
                patchOsControl({ visionEndpoint: DEFAULT_OS_CONTROL.visionEndpoint });
              }}
            />
          ) : null
        }
      >
        <div className="mt-2 space-y-1.5 pb-3">
          <div className="max-w-xl">
            <Input
              id={visionEndpointInputId}
              size="sm"
              font="mono"
              type="url"
              autoCapitalize="none"
              spellCheck={false}
              maxLength={MAX_VISION_ENDPOINT_LENGTH}
              value={visionEndpointValue}
              disabled={isReadOnly}
              placeholder="http://127.0.0.1:8765/parse"
              aria-label={gt`Tier 3 vision endpoint URL`}
              aria-invalid={visionEndpointError}
              onChange={(event) => {
                setVisionEndpointDraft(event.target.value);
                setVisionEndpointError(false);
              }}
              onBlur={(event) => {
                const next = event.target.value.trim().slice(0, MAX_VISION_ENDPOINT_LENGTH);
                if (!isValidVisionEndpoint(next)) {
                  setVisionEndpointError(true);
                  return;
                }
                setVisionEndpointError(false);
                setVisionEndpointDraft(null);
                if (next !== config.visionEndpoint) {
                  patchOsControl({ visionEndpoint: next });
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.currentTarget.blur();
                }
              }}
            />
          </div>
          {visionEndpointError ? (
            <p className="text-xs text-destructive" role="status">
              <T>Enter a valid http:// or https:// URL, or leave blank to disable.</T>
            </p>
          ) : null}
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
