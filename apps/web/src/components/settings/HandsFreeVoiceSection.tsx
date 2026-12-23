import type { DesktopVoiceSettingsStatus } from "@t3tools/contracts";
import {
  buildAndroidHttpShortcutsImportJson,
  buildIosShortcutConfig,
  type HandsFreeCaptureMode,
  type IosShortcutConfig,
} from "@t3tools/shared/handsFreeShortcuts";
import { msg, T, useGT, Var } from "gt-react";
import {
  AudioLinesIcon,
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  PlayIcon,
  RadioIcon,
  SmartphoneIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { m } from "~/i18n/messages";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { cn } from "~/lib/utils";
import { openOrbisVoiceOrb } from "../voice/OrbisVoiceOrbOverlay";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type PhonePlatformTab = "ios" | "android";
type CopyTarget = "endpoint" | "headers" | "curl" | "json";
type DesktopVoiceMode = DesktopVoiceSettingsStatus["mode"];

const DEFAULT_GLOBAL_HOTKEY = "CmdOrCtrl+Shift+O";

function readDefaultBaseUrl(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin;
  }
  return "http://localhost:3773";
}

function buildSafeIosConfig(
  baseUrl: string,
  bearerToken: string,
  mode: HandsFreeCaptureMode,
):
  | { readonly ok: true; readonly config: IosShortcutConfig }
  | { readonly ok: false; readonly error: string } {
  try {
    return {
      ok: true,
      config: buildIosShortcutConfig({
        baseUrl,
        bearerToken: bearerToken.trim() || undefined,
        mode,
      }),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : m(msg("Invalid capture base URL.")),
    };
  }
}

function buildSafeAndroidJson(
  baseUrl: string,
  bearerToken: string,
  mode: HandsFreeCaptureMode,
): { readonly ok: true; readonly json: string } | { readonly ok: false; readonly error: string } {
  try {
    return {
      ok: true,
      json: buildAndroidHttpShortcutsImportJson({
        baseUrl,
        bearerToken: bearerToken.trim() || undefined,
        mode,
      }),
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : m(msg("Invalid capture base URL.")),
    };
  }
}

function downloadJsonFile(filename: string, contents: string): void {
  const blob = new Blob([contents], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export function HandsFreeVoiceSection() {
  const gt = useGT();
  const hasDesktopVoiceBridge =
    typeof window !== "undefined" && typeof window.desktopBridge?.getVoiceSettings === "function";

  const [desktopStatus, setDesktopStatus] = useState<DesktopVoiceSettingsStatus | null>(null);
  const [desktopLoadFailed, setDesktopLoadFailed] = useState(false);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopActionError, setDesktopActionError] = useState("");
  const [hotkeyDraft, setHotkeyDraft] = useState<string | null>(null);

  const [platformTab, setPlatformTab] = useState<PhonePlatformTab>("ios");
  const [captureMode, setCaptureMode] = useState<HandsFreeCaptureMode>("text");
  const [baseUrl, setBaseUrl] = useState<string>(readDefaultBaseUrl);
  // Kept strictly in component state so the pasted token is never persisted.
  const [bearerToken, setBearerToken] = useState("");
  const [copiedTarget, setCopiedTarget] = useState<CopyTarget | null>(null);

  const { copyToClipboard, isCopied } = useCopyToClipboard<CopyTarget>({
    onCopy: (target) => setCopiedTarget(target),
  });
  const activeCopied = isCopied ? copiedTarget : null;

  const hotkeyInputId = useId();
  const baseUrlInputId = useId();
  const tokenInputId = useId();
  const iosTabId = useId();
  const androidTabId = useId();
  const iosPanelId = useId();
  const androidPanelId = useId();
  const iosTabRef = useRef<HTMLButtonElement>(null);
  const androidTabRef = useRef<HTMLButtonElement>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads desktop Tauri hands-free hotkey and KWS status from desktopBridge
  useEffect(() => {
    const getVoiceSettings = window.desktopBridge?.getVoiceSettings;
    if (!getVoiceSettings) return;
    let cancelled = false;
    void getVoiceSettings().then(
      (status) => {
        if (!cancelled) {
          setDesktopStatus(status);
          setDesktopLoadFailed(false);
        }
      },
      () => {
        if (!cancelled) setDesktopLoadFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  const currentMode: DesktopVoiceMode = desktopStatus?.mode ?? "ptt";
  const currentHotkey = hotkeyDraft ?? desktopStatus?.hotkey ?? DEFAULT_GLOBAL_HOTKEY;
  const hotkeyDirty =
    desktopStatus !== null &&
    currentHotkey.trim().length > 0 &&
    currentHotkey.trim() !== desktopStatus.hotkey;

  const applyDesktopSettings = async (patch: {
    readonly mode?: DesktopVoiceMode;
    readonly hotkey?: string;
  }) => {
    const bridge = window.desktopBridge;
    if (!bridge?.setVoiceSettings || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");
    try {
      const next = await bridge.setVoiceSettings(patch);
      setDesktopStatus(next);
      if (patch.hotkey !== undefined) {
        setHotkeyDraft(null);
      }
    } catch (error) {
      setDesktopActionError(
        error instanceof Error ? error.message : gt`Could not update desktop voice settings.`,
      );
    }
    setDesktopBusy(false);
  };

  const triggerDesktopTest = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.triggerVoiceCapture || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");
    try {
      await bridge.triggerVoiceCapture("settings-test");
    } catch (error) {
      setDesktopActionError(
        error instanceof Error ? error.message : gt`Could not trigger desktop voice capture.`,
      );
    }
    setDesktopBusy(false);
  };

  const iosResult = buildSafeIosConfig(baseUrl, bearerToken, captureMode);
  const androidResult = buildSafeAndroidJson(baseUrl, bearerToken, captureMode);

  const selectPlatformTab = (next: PhonePlatformTab, moveFocus = false) => {
    setPlatformTab(next);
    if (moveFocus) {
      const ref = next === "ios" ? iosTabRef : androidTabRef;
      ref.current?.focus();
    }
  };

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowRight": {
        event.preventDefault();
        selectPlatformTab(platformTab === "ios" ? "android" : "ios", true);
        break;
      }
      case "Home": {
        event.preventDefault();
        selectPlatformTab("ios", true);
        break;
      }
      case "End": {
        event.preventDefault();
        selectPlatformTab("android", true);
        break;
      }
    }
  };

  const modeLabels: Record<DesktopVoiceMode, string> = {
    ptt: gt`Push-to-Talk (0% idle CPU)`,
    "wake-word": gt`Wake word (Opt-in local KWS)`,
    off: gt`Off`,
  };

  return (
    <SettingsSection id="voice-hands-free" title={gt`Hands-free & shortcuts`}>
      <SettingsRow
        title={gt`Orbis Live`}
        description={gt`Works on Desktop, Android, and iPhone 11 / Safari PWA with zero API key setup. Press Alt+Shift+O to toggle anytime.`}
        control={
          <Button size="sm" onClick={() => openOrbisVoiceOrb()}>
            <AudioLinesIcon aria-hidden />
            <T>Open Orbis Live Orb</T>
          </Button>
        }
      />
      {hasDesktopVoiceBridge ? (
        <>
          <SettingsRow
            title={gt`Desktop trigger mode`}
            description={gt`Push-to-Talk uses 0% idle CPU. Wake-word runs an opt-in local keyword spotter.`}
            control={
              <Select
                value={currentMode}
                disabled={desktopBusy || !desktopStatus}
                onValueChange={(value) => {
                  if (value === "ptt" || value === "wake-word" || value === "off") {
                    void applyDesktopSettings({ mode: value });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Desktop trigger mode`}>
                  <SelectValue>{modeLabels[currentMode]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="ptt">
                    <span className="flex flex-col">
                      <T>Push-to-Talk</T>
                      <span className="text-xs text-muted-foreground">
                        <T>0% idle CPU, triggered by your global hotkey</T>
                      </span>
                    </span>
                  </SelectItem>
                  <SelectItem value="wake-word">
                    <span className="flex flex-col">
                      <T>Wake word</T>
                      <span className="text-xs text-muted-foreground">
                        <T>Opt-in local keyword spotter</T>
                      </span>
                    </span>
                  </SelectItem>
                  <SelectItem value="off">
                    <T>Off</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title={gt`Global hotkey & wake word`}
            description={gt`Press the global shortcut anywhere to open Orbis hands-free voice capture.`}
            status={
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {desktopLoadFailed ? (
                  <Badge variant="warning" size="sm">
                    <T>Status unavailable</T>
                  </Badge>
                ) : desktopStatus ? (
                  <>
                    <Badge
                      variant={desktopStatus.hotkeyRegistered ? "success" : "warning"}
                      size="sm"
                    >
                      {desktopStatus.hotkeyRegistered ? (
                        <T>Hotkey registered</T>
                      ) : (
                        <T>Hotkey not registered</T>
                      )}
                    </Badge>
                    <Badge
                      variant={
                        desktopStatus.kwsRunning
                          ? "success"
                          : desktopStatus.kwsBinaryInstalled
                            ? "secondary"
                            : "outline"
                      }
                      size="sm"
                    >
                      {desktopStatus.kwsRunning ? (
                        <T>KWS running</T>
                      ) : desktopStatus.kwsBinaryInstalled ? (
                        <T>KWS binary ready</T>
                      ) : (
                        <T>KWS binary missing</T>
                      )}
                    </Badge>
                  </>
                ) : (
                  <Badge variant="outline" size="sm">
                    <T>Checking status…</T>
                  </Badge>
                )}
                {desktopStatus?.hotkeyError ? (
                  <span className="text-xs text-destructive">{desktopStatus.hotkeyError}</span>
                ) : null}
                {desktopActionError ? (
                  <span className="text-xs text-destructive">{desktopActionError}</span>
                ) : null}
              </div>
            }
            control={
              <div className="flex flex-wrap items-center gap-1.5">
                <Input
                  id={hotkeyInputId}
                  size="sm"
                  font="mono"
                  className="w-44"
                  aria-label={gt`Global hotkey`}
                  placeholder={DEFAULT_GLOBAL_HOTKEY}
                  value={currentHotkey}
                  disabled={desktopBusy || !desktopStatus}
                  onChange={(event) => setHotkeyDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    void applyDesktopSettings({
                      hotkey: currentHotkey.trim() || DEFAULT_GLOBAL_HOTKEY,
                    });
                  }}
                />
                <Button
                  size="sm"
                  variant="outline"
                  disabled={desktopBusy || !hotkeyDirty}
                  onClick={() =>
                    void applyDesktopSettings({
                      hotkey: currentHotkey.trim() || DEFAULT_GLOBAL_HOTKEY,
                    })
                  }
                >
                  <T>Apply</T>
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={
                    desktopBusy ||
                    !desktopStatus ||
                    typeof window.desktopBridge?.triggerVoiceCapture !== "function"
                  }
                  onClick={() => void triggerDesktopTest()}
                >
                  <PlayIcon />
                  <T>Test trigger</T>
                </Button>
              </div>
            }
          >
            {desktopStatus && !desktopStatus.kwsBinaryInstalled ? (
              <p className="pb-2 text-xs text-muted-foreground">
                <T>
                  Wake-word helper path:{" "}
                  <code>
                    <Var>{desktopStatus.kwsBinaryPath}</Var>
                  </code>
                </T>
              </p>
            ) : null}
          </SettingsRow>
        </>
      ) : null}

      <SettingsRow
        title={gt`Phone hands-free setup`}
        description={gt`Zero-build triggers for iOS Siri, Action Button, AirPods, CarPlay, and Android Side-Key or Quick Settings.`}
      >
        <div className="mt-3 space-y-4 pb-2">
          <div className="grid gap-3 @min-[34rem]/settings-row:grid-cols-2">
            <div className="grid gap-1.5">
              <Label htmlFor={baseUrlInputId}>
                <T>Capture server URL</T>
              </Label>
              <Input
                id={baseUrlInputId}
                size="sm"
                font="mono"
                value={baseUrl}
                placeholder="https://my-machine.tailnet.ts.net"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setBaseUrl(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                <T>Use your Tailscale HTTPS or T3 Connect URL for remote phone capture.</T>
              </p>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor={tokenInputId}>
                <T>Bearer token (optional)</T>
              </Label>
              <Input
                id={tokenInputId}
                size="sm"
                font="mono"
                type="password"
                value={bearerToken}
                placeholder={gt`Paste token to prefill snippets`}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setBearerToken(event.target.value)}
              />
              <p className="text-xs text-muted-foreground">
                <T>Held in local memory only and never saved to disk or settings.</T>
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label={gt`Phone platform`}
              className="inline-flex items-center gap-0.5 rounded-lg bg-input/40 p-0.5"
            >
              <button
                ref={iosTabRef}
                id={iosTabId}
                type="button"
                role="tab"
                aria-selected={platformTab === "ios"}
                aria-controls={iosPanelId}
                tabIndex={platformTab === "ios" ? 0 : -1}
                onClick={() => selectPlatformTab("ios")}
                onKeyDown={handleTabKeyDown}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  platformTab === "ios"
                    ? "bg-background text-foreground shadow-xs/5"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <SmartphoneIcon className="size-3.5" aria-hidden />
                <T>iPhone / iPad (iOS)</T>
              </button>
              <button
                ref={androidTabRef}
                id={androidTabId}
                type="button"
                role="tab"
                aria-selected={platformTab === "android"}
                aria-controls={androidPanelId}
                tabIndex={platformTab === "android" ? 0 : -1}
                onClick={() => selectPlatformTab("android")}
                onKeyDown={handleTabKeyDown}
                className={cn(
                  "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  platformTab === "android"
                    ? "bg-background text-foreground shadow-xs/5"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <RadioIcon className="size-3.5" aria-hidden />
                <T>Android</T>
              </button>
            </div>

            <ToggleGroup
              aria-label={gt`Shortcut capture mode`}
              value={[captureMode]}
              onValueChange={(values) => {
                const next = values[0];
                if (next === "text" || next === "voice") setCaptureMode(next);
              }}
              size="sm"
            >
              <ToggleGroupItem value="text">
                <T>Dictate text</T>
              </ToggleGroupItem>
              <ToggleGroupItem value="voice">
                <T>Record audio</T>
              </ToggleGroupItem>
            </ToggleGroup>
          </div>

          <div
            role="tabpanel"
            id={iosPanelId}
            aria-labelledby={iosTabId}
            hidden={platformTab !== "ios"}
            className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3"
          >
            {!iosResult.ok ? (
              <Alert variant="warning" size="compact">
                <AlertDescription>{iosResult.error}</AlertDescription>
              </Alert>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs font-medium text-foreground">
                      <T>Siri phrases:</T>
                    </span>
                    {iosResult.config.siriTriggerPhrases.map((phrase) => (
                      <Badge key={phrase} variant="secondary" size="sm">
                        {phrase}
                      </Badge>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => copyToClipboard(iosResult.config.endpointUrl, "endpoint")}
                    >
                      {activeCopied === "endpoint" ? <CheckIcon /> : <CopyIcon />}
                      {activeCopied === "endpoint" ? <T>Copied</T> : <T>Copy endpoint</T>}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() =>
                        copyToClipboard(
                          JSON.stringify(iosResult.config.headers, null, 2),
                          "headers",
                        )
                      }
                    >
                      {activeCopied === "headers" ? <CheckIcon /> : <CopyIcon />}
                      {activeCopied === "headers" ? <T>Copied</T> : <T>Copy headers</T>}
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => copyToClipboard(iosResult.config.curlSnippet, "curl")}
                    >
                      {activeCopied === "curl" ? <CheckIcon /> : <CopyIcon />}
                      {activeCopied === "curl" ? <T>Copied</T> : <T>Copy cURL</T>}
                    </Button>
                  </div>
                </div>

                <div className="space-y-1 text-xs text-muted-foreground">
                  <p>
                    <T>
                      Endpoint:{" "}
                      <code>
                        <Var>{`${iosResult.config.method} ${iosResult.config.endpointUrl}`}</Var>
                      </code>
                    </T>
                  </p>
                  <p>
                    <T>
                      Body:{" "}
                      <code>
                        <Var>{iosResult.config.bodyTemplate}</Var>
                      </code>{" "}
                      · Spoken reply field:{" "}
                      <code>
                        <Var>{iosResult.config.spokenResponseField}</Var>
                      </code>
                    </T>
                  </p>
                </div>

                <pre className="overflow-x-auto rounded-md border border-border/60 bg-background/80 p-2.5 font-mono text-xs leading-relaxed text-foreground">
                  {iosResult.config.curlSnippet}
                </pre>

                <ol className="list-decimal space-y-1 ps-5 text-xs leading-relaxed text-muted-foreground">
                  {iosResult.config.instructions.map((step) => (
                    <li key={step}>{step}</li>
                  ))}
                </ol>
              </>
            )}
          </div>

          <div
            role="tabpanel"
            id={androidPanelId}
            aria-labelledby={androidTabId}
            hidden={platformTab !== "android"}
            className="space-y-3 rounded-lg border border-border/60 bg-muted/20 p-3"
          >
            {!androidResult.ok ? (
              <Alert variant="warning" size="compact">
                <AlertDescription>{androidResult.error}</AlertDescription>
              </Alert>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-medium text-foreground">
                    <T>
                      Import into the Android <strong>HTTP Shortcuts</strong> app for instant
                      capture.
                    </T>
                  </p>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      onClick={() =>
                        downloadJsonFile(
                          `orbis-http-shortcuts-${captureMode}.json`,
                          androidResult.json,
                        )
                      }
                    >
                      <DownloadIcon />
                      <T>Download HTTP Shortcuts JSON</T>
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => copyToClipboard(androidResult.json, "json")}
                    >
                      {activeCopied === "json" ? <CheckIcon /> : <CopyIcon />}
                      {activeCopied === "json" ? <T>Copied</T> : <T>Copy JSON</T>}
                    </Button>
                  </div>
                </div>

                <ol className="list-decimal space-y-1 ps-5 text-xs leading-relaxed text-muted-foreground">
                  <li>
                    <T>
                      Install <strong>HTTP Shortcuts</strong> and import the downloaded JSON file to
                      add the Orbis <Var>{captureMode === "voice" ? "Voice" : "Text"}</Var> Capture
                      shortcut.
                    </T>
                  </li>
                  <li>
                    <T>
                      <strong>Side-Key:</strong> Open Android Settings → Advanced features → Side
                      button → Double press → choose HTTP Shortcuts or Orbis.
                    </T>
                  </li>
                  <li>
                    <T>
                      <strong>Quick Settings Tile:</strong> Swipe down twice from the status bar →
                      Edit tiles → add the Orbis Voice or HTTP Shortcuts tile.
                    </T>
                  </li>
                  <li>
                    <T>
                      <strong>Routines:</strong> Trigger the shortcut from Modes &amp; Routines or
                      Google Assistant Routines on voice phrases, Bluetooth headset, or driving.
                    </T>
                  </li>
                </ol>
              </>
            )}
          </div>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}
