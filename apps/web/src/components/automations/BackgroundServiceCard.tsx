import { T, useGT } from "gt-react";
import { MonitorIcon, ServerIcon, TerminalIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { CommandBlock } from "../CommandBlock";
import { Badge } from "../ui/badge";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";

type TauriTraySleepMode = "pause" | "unload-webview" | "auto-unload";

interface TauriPowerSettingsState {
  readonly traySleepMode: TauriTraySleepMode;
  readonly launchAtLogin: boolean;
  readonly closeToTray: boolean;
  readonly automationsPaused: boolean;
}

interface TauriPowerBridge {
  readonly getPowerSettings?: () => Promise<Partial<TauriPowerSettingsState>>;
  readonly setLaunchAtLogin?: (
    enabled: boolean,
  ) => Promise<Partial<TauriPowerSettingsState> | void>;
  readonly setCloseToTray?: (enabled: boolean) => Promise<Partial<TauriPowerSettingsState> | void>;
  readonly setTraySleepMode?: (
    mode: TauriTraySleepMode,
  ) => Promise<Partial<TauriPowerSettingsState> | void>;
}

const DEFAULT_TAURI_POWER_SETTINGS: TauriPowerSettingsState = {
  traySleepMode: "pause",
  launchAtLogin: false,
  closeToTray: true,
  automationsPaused: false,
};

function getTauriPowerBridge(): TauriPowerBridge | undefined {
  if (typeof window === "undefined") return undefined;
  return (window as Window & { readonly __ORBIS_TAURI_POWER__?: Partial<TauriPowerBridge> })
    .__ORBIS_TAURI_POWER__;
}

function normalizeTauriPowerSettings(
  raw: Partial<TauriPowerSettingsState> | null | undefined,
): TauriPowerSettingsState {
  const mode = raw?.traySleepMode;
  return {
    traySleepMode: mode === "unload-webview" || mode === "auto-unload" ? mode : "pause",
    launchAtLogin: Boolean(raw?.launchAtLogin),
    closeToTray: raw?.closeToTray ?? true,
    automationsPaused: Boolean(raw?.automationsPaused),
  };
}

export function BackgroundServiceCard() {
  const gt = useGT();
  const [powerSettings, setPowerSettings] = useState<TauriPowerSettingsState>(
    DEFAULT_TAURI_POWER_SETTINGS,
  );
  const [pending, setPending] = useState(false);

  const powerBridge = getTauriPowerBridge();
  const isTauriDesktop = typeof powerBridge?.getPowerSettings === "function";
  const canToggleLaunchAtLogin = typeof powerBridge?.setLaunchAtLogin === "function";
  const canToggleCloseToTray = typeof powerBridge?.setCloseToTray === "function";
  const canToggleUnloadWebview = typeof powerBridge?.setTraySleepMode === "function";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads Tauri desktop startup and tray preferences once on mount without polling.
  useEffect(() => {
    const getPowerSettings = getTauriPowerBridge()?.getPowerSettings;
    if (typeof getPowerSettings !== "function") return;
    let cancelled = false;
    void getPowerSettings()
      .then((result) => {
        if (!cancelled) {
          setPowerSettings(normalizeTauriPowerSettings(result));
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const handleLaunchAtLoginChange = (enabled: boolean) => {
    const setLaunchAtLogin = getTauriPowerBridge()?.setLaunchAtLogin;
    if (typeof setLaunchAtLogin !== "function" || pending) return;
    setPending(true);
    void setLaunchAtLogin(enabled)
      .then((updated) => {
        setPowerSettings((current) =>
          updated ? normalizeTauriPowerSettings(updated) : { ...current, launchAtLogin: enabled },
        );
      })
      .catch(() => {})
      .finally(() => setPending(false));
  };

  const handleCloseToTrayChange = (enabled: boolean) => {
    const setCloseToTray = getTauriPowerBridge()?.setCloseToTray;
    if (typeof setCloseToTray !== "function" || pending) return;
    setPending(true);
    void setCloseToTray(enabled)
      .then((updated) => {
        setPowerSettings((current) =>
          updated ? normalizeTauriPowerSettings(updated) : { ...current, closeToTray: enabled },
        );
      })
      .catch(() => {})
      .finally(() => setPending(false));
  };

  const handleTraySleepModeChange = (nextMode: TauriTraySleepMode) => {
    const setTraySleepMode = getTauriPowerBridge()?.setTraySleepMode;
    if (typeof setTraySleepMode !== "function" || pending) return;
    setPending(true);
    void setTraySleepMode(nextMode)
      .then((updated) => {
        setPowerSettings((current) =>
          updated ? normalizeTauriPowerSettings(updated) : { ...current, traySleepMode: nextMode },
        );
      })
      .catch(() => {})
      .finally(() => setPending(false));
  };

  return (
    <section
      aria-labelledby="background-service-heading"
      className="rounded-xl border border-border/70 bg-card/60 p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <ServerIcon className="size-4 text-muted-foreground" aria-hidden />
            <h2 id="background-service-heading" className="text-sm font-semibold text-foreground">
              <T>Background service</T>
            </h2>
            <Badge variant={isTauriDesktop ? "secondary" : "outline"} size="sm">
              {isTauriDesktop ? gt`Desktop tray` : gt`Headless CLI`}
            </Badge>
          </div>
          <p className="text-xs leading-relaxed text-muted-foreground">
            <T>
              Keep schedules and event hooks running 24/7 in the background without an open window.
            </T>
          </p>
        </div>
      </div>

      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {isTauriDesktop ? (
          <div className="space-y-3 rounded-lg border border-border/60 bg-background/60 p-3.5">
            <div className="flex items-center gap-2">
              <MonitorIcon className="size-3.5 text-muted-foreground" aria-hidden />
              <span className="text-xs font-medium text-foreground">
                <T>Desktop startup and tray</T>
              </span>
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>Launch at login</T>
                  </span>
                  <Badge variant={powerSettings.launchAtLogin ? "success" : "secondary"} size="sm">
                    {powerSettings.launchAtLogin ? gt`Enabled` : gt`Off`}
                  </Badge>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>Start minimized to the system tray when you sign in.</T>
                </p>
              </div>
              <Switch
                size="sm"
                checked={powerSettings.launchAtLogin}
                disabled={pending || !canToggleLaunchAtLogin}
                onCheckedChange={(checked) => handleLaunchAtLoginChange(Boolean(checked))}
                aria-label={gt`Launch at login`}
              />
            </div>

            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-medium text-foreground">
                    <T>Close to tray</T>
                  </span>
                  <Badge variant={powerSettings.closeToTray ? "success" : "secondary"} size="sm">
                    {powerSettings.closeToTray ? gt`Active` : gt`Off`}
                  </Badge>
                </div>
                <p className="text-2xs text-muted-foreground">
                  {powerSettings.traySleepMode === "unload-webview" ? (
                    <T>Closing the window unloads the WebView while the service stays active.</T>
                  ) : powerSettings.traySleepMode === "auto-unload" ? (
                    <T>Auto-unload after 3 min in tray</T>
                  ) : (
                    <T>Closing the window hides it to the tray for instant reopen.</T>
                  )}
                </p>
              </div>
              {canToggleCloseToTray ? (
                <Switch
                  size="sm"
                  checked={powerSettings.closeToTray}
                  disabled={pending}
                  onCheckedChange={(checked) => handleCloseToTrayChange(Boolean(checked))}
                  aria-label={gt`Close to tray`}
                />
              ) : canToggleUnloadWebview ? (
                <Select
                  value={powerSettings.traySleepMode}
                  onValueChange={(value) => {
                    if (
                      value === "pause" ||
                      value === "unload-webview" ||
                      value === "auto-unload"
                    ) {
                      handleTraySleepModeChange(value);
                    }
                  }}
                >
                  <SelectTrigger
                    size="xs"
                    className="w-44 shrink-0"
                    aria-label={gt`Tray sleep mode`}
                    disabled={pending}
                  >
                    <SelectValue>
                      {powerSettings.traySleepMode === "unload-webview"
                        ? gt`Unload WebView`
                        : powerSettings.traySleepMode === "auto-unload"
                          ? gt`Auto-unload (3 min)`
                          : gt`Pause`}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup align="end" alignItemWithTrigger={false}>
                    <SelectItem hideIndicator value="pause">
                      <T>Pause (Recommended, instant reopen)</T>
                    </SelectItem>
                    <SelectItem hideIndicator value="auto-unload">
                      <T>Auto-unload after 3 min in tray</T>
                    </SelectItem>
                    <SelectItem hideIndicator value="unload-webview">
                      <T>Unload WebView (Ultra-low RAM ~95–135 MB)</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              ) : null}
            </div>
          </div>
        ) : null}

        <div
          className={
            isTauriDesktop
              ? "space-y-2.5 rounded-lg border border-border/60 bg-background/60 p-3.5"
              : "space-y-2.5 rounded-lg border border-border/60 bg-background/60 p-3.5 md:col-span-2"
          }
        >
          <div className="flex items-center gap-2">
            <TerminalIcon className="size-3.5 text-muted-foreground" aria-hidden />
            <span className="text-xs font-medium text-foreground">
              <T>24/7 headless daemon</T>
            </span>
          </div>
          <p className="text-2xs text-muted-foreground">
            <T>
              Install the user background service (launchd, systemd, or Task Scheduler) and check
              its health:
            </T>
          </p>
          <div className="space-y-2">
            <CommandBlock command="t3 daemon install" />
            <CommandBlock command="t3 daemon status" />
          </div>
        </div>
      </div>
    </section>
  );
}
