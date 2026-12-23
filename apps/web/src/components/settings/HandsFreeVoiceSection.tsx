import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { getCloudSpeechKeys } from "@t3tools/client-runtime/voice-input";
import {
  DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
  DEFAULT_SERVER_SETTINGS,
  type DesktopVoiceMicrophonePermission,
  type DesktopVoiceSettingsStatus,
  type OrbisVoiceBackgroundReaction,
} from "@t3tools/contracts";
import {
  buildAndroidHttpShortcutsImportJson,
  buildIosShortcutConfig,
  type HandsFreeCaptureMode,
  type IosShortcutConfig,
} from "@t3tools/shared/handsFreeShortcuts";
import { useAtomValue } from "@effect/atom-react";
import { AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { msg, T, useGT, Var } from "gt-react";
import {
  AudioLinesIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  MicIcon,
  PauseIcon,
  PlayIcon,
  RadioIcon,
  Settings2Icon,
  SmartphoneIcon,
  VolumeXIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { connectionAtomRuntime } from "~/connection/runtime";
import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useMergedSettings, useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { cn } from "~/lib/utils";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { runEnvironmentSpeech } from "~/speech/runEnvironmentSpeech";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import { usePreparedConnection } from "~/state/session";
import { openOrbisVoiceOrb } from "../voice/OrbisVoiceOrbOverlay";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { SettingsRow, SettingsSection } from "./settingsLayout";

type PhonePlatformTab = "ios" | "android";
type CopyTarget = "endpoint" | "headers" | "curl" | "json";
type DesktopVoiceMode = DesktopVoiceSettingsStatus["mode"];
type FollowUpWindowOption = "0" | "6" | "10";

export type WakeEngineState =
  | { readonly status: "idle" }
  | { readonly status: "bootstrapping"; readonly modelId: string | null }
  | { readonly status: "cloud"; readonly cloudProviderLabel: string | null }
  | { readonly status: "local_ready"; readonly modelId: string | null }
  | { readonly status: "downloading"; readonly modelId: string | null }
  | { readonly status: "error"; readonly message: string };

export const LIGHTWEIGHT_ORBIS_WAKE_LOCAL_MODEL_ID = "handy-computer/whisper-small-gguf";

export function formatWakeModelLabel(modelId: string | null | undefined): string {
  if (!modelId || modelId === DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model catalog name stays in English
    return "Qwen3-ASR 0.6B (ID+EN)";
  }
  if (modelId === LIGHTWEIGHT_ORBIS_WAKE_LOCAL_MODEL_ID) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model catalog name stays in English
    return "Whisper Small";
  }
  if (modelId === "handy-computer/whisper-base-gguf") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- model catalog name stays in English
    return "Whisper Base";
  }
  const normalized = modelId
    .replace(/^[^/]+\//u, "")
    .replace(/-gguf$/iu, "")
    .replace(/-(\d+(?:\.\d+)*)$/u, " $1")
    .trim();
  return normalized || modelId;
}

interface BootstrapWakeModelResponse {
  readonly ready: boolean;
  readonly provider: "cloud" | "local" | "none";
  readonly downloading: boolean;
  readonly modelId: string | null;
  readonly reason?: string;
}

const DEFAULT_GLOBAL_HOTKEY = "CmdOrCtrl+Shift+O";

function buildBootstrapWakeModelUrl(httpBaseUrl: string): string {
  const url = new URL(httpBaseUrl);
  const trimmedPath = url.pathname.replace(/\/+$/u, "");
  url.pathname = `${trimmedPath}/api/voice/bootstrap-wake-model`;
  return url.toString();
}

async function resolveBootstrapRequestAuth(
  prepared: PreparedConnection,
  url: string,
): Promise<
  | {
      readonly ok: true;
      readonly headers: Record<string, string>;
      readonly credentials: RequestCredentials;
    }
  | { readonly ok: false; readonly message: string }
> {
  const auth = prepared.httpAuthorization;
  if (auth === null) {
    return { ok: true, headers: {}, credentials: "include" };
  }
  if (auth._tag === "Bearer") {
    return {
      ok: true,
      headers: { Authorization: `Bearer ${auth.token}` },
      credentials: "omit",
    };
  }
  try {
    const proof = await Effect.runPromise(
      AtomRegistry.getResult(appAtomRegistry, connectionAtomRuntime).pipe(
        Effect.flatMap((context) =>
          Effect.provide(
            Effect.flatMap(Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner), (signer) => {
              if (Option.isNone(signer)) {
                return Effect.succeed<string | null>(null);
              }
              return signer.value
                .createProof({
                  method: "POST",
                  url,
                  accessToken: auth.accessToken,
                })
                .pipe(Effect.map((value): string | null => value));
            }),
            context,
          ),
        ),
      ),
    );
    if (proof === null) {
      return {
        ok: false,
        message: m(msg("Could not authorize the voice engine request.")),
      };
    }
    return {
      ok: true,
      headers: {
        Authorization: `DPoP ${auth.accessToken}`,
        DPoP: proof,
      },
      credentials: "omit",
    };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error
          ? error.message
          : m(msg("Could not authorize the voice engine request.")),
    };
  }
}

async function bootstrapWakeModelRequest(
  prepared: PreparedConnection,
  modelId: string = DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
): Promise<
  | { readonly ok: true; readonly data: BootstrapWakeModelResponse }
  | { readonly ok: false; readonly message: string }
> {
  const url = buildBootstrapWakeModelUrl(prepared.httpBaseUrl);
  const auth = await resolveBootstrapRequestAuth(prepared, url);
  if (!auth.ok) {
    return auth;
  }
  try {
    const response = await fetch(url, {
      method: "POST",
      credentials: auth.credentials,
      headers: {
        ...auth.headers,
        "content-type": "application/json",
      },
      body: JSON.stringify({ modelId }),
    });
    if (!response.ok) {
      return {
        ok: false,
        message: `HTTP ${response.status}`,
      };
    }
    const data = (await response.json()) as BootstrapWakeModelResponse;
    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      message:
        error instanceof Error ? error.message : m(msg("Could not prepare the wake-word engine.")),
    };
  }
}

export async function resolveWakeEngineState(
  prepared: PreparedConnection,
  modelId: string,
  unavailableLabel: string,
): Promise<WakeEngineState> {
  const res = await bootstrapWakeModelRequest(prepared, modelId);
  if (!res.ok) {
    return { status: "error", message: res.message };
  }
  if (res.data.provider === "cloud" && res.data.ready) {
    let cloudProviderLabel: string | null = null;
    try {
      const keys = await runEnvironmentSpeech(getCloudSpeechKeys(prepared));
      if (keys.groq) cloudProviderLabel = "Groq Whisper v3 Turbo";
      else if (keys.openai) cloudProviderLabel = "OpenAI Cloud Voice";
    } catch {
      cloudProviderLabel = null;
    }
    return { status: "cloud", cloudProviderLabel };
  }
  if (res.data.downloading) {
    return { status: "downloading", modelId: res.data.modelId ?? modelId };
  }
  if (res.data.ready) {
    return { status: "local_ready", modelId: res.data.modelId ?? modelId };
  }
  return {
    status: "error",
    message: res.data.reason || unavailableLabel,
  };
}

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

function resolveFollowUpWindowOption(seconds: number | undefined): FollowUpWindowOption {
  if (seconds === 0) return "0";
  if (seconds === 10) return "10";
  return "6";
}

export function HandsFreeVoiceSection() {
  const gt = useGT();
  const hasDesktopVoiceBridge =
    typeof window !== "undefined" && typeof window.desktopBridge?.getVoiceSettings === "function";
  const hasSpeechRecognitionBridge =
    typeof window !== "undefined" &&
    typeof window.desktopBridge?.requestSpeechRecognitionPermission === "function";

  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { environments } = useEnvironments();
  const targetEnvironmentId = primaryEnvironmentId ?? environments[0]?.environmentId ?? null;
  const prepared = Option.getOrNull(usePreparedConnection(targetEnvironmentId));
  const targetServerSettings = useAtomValue(
    targetEnvironmentId === null
      ? primaryServerSettingsAtom
      : serverEnvironment.settingsValueAtom(targetEnvironmentId),
  );
  const orbisVoice = useMergedSettings(
    targetServerSettings ?? DEFAULT_SERVER_SETTINGS,
    (settings) => settings.orbisVoice,
  );
  const updateTargetSettings = useUpdateEnvironmentSettings(targetEnvironmentId);
  const preferredWakeModelId =
    orbisVoice.preferredLocalWakeModelId || DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID;

  const [desktopStatus, setDesktopStatus] = useState<DesktopVoiceSettingsStatus | null>(null);
  const [desktopLoadFailed, setDesktopLoadFailed] = useState(false);
  const [desktopBusy, setDesktopBusy] = useState(false);
  const [desktopActionError, setDesktopActionError] = useState("");
  const [hotkeyDraft, setHotkeyDraft] = useState<string | null>(null);
  const [relayUrlDraft, setRelayUrlDraft] = useState<string | null>(null);
  const [wakeEngineState, setWakeEngineState] = useState<WakeEngineState>({ status: "idle" });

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
  const relayUrlInputId = useId();
  const baseUrlInputId = useId();
  const tokenInputId = useId();
  const iosTabId = useId();
  const androidTabId = useId();
  const iosPanelId = useId();
  const androidPanelId = useId();
  const iosTabRef = useRef<HTMLButtonElement>(null);
  const androidTabRef = useRef<HTMLButtonElement>(null);

  const refreshDesktopVoiceStatus = useStableCallback(async () => {
    const getVoiceSettings = window.desktopBridge?.getVoiceSettings;
    if (!getVoiceSettings) return null;
    try {
      const status = await getVoiceSettings();
      setDesktopStatus(status);
      setDesktopLoadFailed(false);
      return status;
    } catch {
      setDesktopLoadFailed(true);
      return null;
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads desktop Tauri hands-free status and subscribes to HUD daemon phase transitions
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.getVoiceSettings) return;
    let cancelled = false;
    void bridge.getVoiceSettings().then(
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
    const unsubscribeHud = bridge.onVoiceHudState?.(() => {
      if (!cancelled) {
        void refreshDesktopVoiceStatus();
      }
    });
    return () => {
      cancelled = true;
      unsubscribeHud?.();
    };
  }, [refreshDesktopVoiceStatus]);

  const currentMode: DesktopVoiceMode = desktopStatus?.mode ?? "ptt";
  const currentHotkey = hotkeyDraft ?? desktopStatus?.hotkey ?? DEFAULT_GLOBAL_HOTKEY;
  const hotkeyDirty =
    desktopStatus !== null &&
    currentHotkey.trim().length > 0 &&
    currentHotkey.trim() !== desktopStatus.hotkey;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs wake-word engine readiness when Always-On mode is active or downloading
  useEffect(() => {
    if (!prepared || currentMode !== "wake-word" || desktopStatus?.nativeSpeechAvailable) return;
    let cancelled = false;
    let timer: number | undefined;

    const checkEngine = async () => {
      const next = await resolveWakeEngineState(
        prepared,
        preferredWakeModelId,
        gt`Speech engine unavailable.`,
      );
      if (cancelled) return;
      setWakeEngineState(next);
      if (next.status === "downloading") {
        timer = window.setTimeout(() => void checkEngine(), 2_500);
      }
    };

    void checkEngine();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [prepared, currentMode, desktopStatus?.nativeSpeechAvailable, preferredWakeModelId, gt]);

  const applyDesktopSettings = async (patch: {
    readonly mode?: DesktopVoiceMode;
    readonly hotkey?: string;
    readonly backgroundReaction?: OrbisVoiceBackgroundReaction;
    readonly followUpWindowSeconds?: number;
    readonly muteMinutes?: number | null;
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

  const handleRequestMicrophonePermission = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.requestMicrophonePermission || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");
    try {
      await bridge.requestMicrophonePermission();
      await refreshDesktopVoiceStatus();
    } catch (error) {
      setDesktopActionError(
        error instanceof Error ? error.message : gt`Could not request microphone permission.`,
      );
    }
    setDesktopBusy(false);
  };

  const handleOpenMicSettings = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.openOsPermissionPane) return;
    await bridge.openOsPermissionPane("microphone");
  };

  const handleRequestSpeechPermission = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.requestSpeechRecognitionPermission || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");
    try {
      await bridge.requestSpeechRecognitionPermission();
      await refreshDesktopVoiceStatus();
    } catch (error) {
      setDesktopActionError(
        error instanceof Error
          ? error.message
          : gt`Could not request speech recognition permission.`,
      );
    }
    setDesktopBusy(false);
  };

  const handleOpenSpeechSettings = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.openOsPermissionPane) return;
    await bridge.openOsPermissionPane("speech-recognition");
  };

  const enableAlwaysOnOrbis = async () => {
    const bridge = window.desktopBridge;
    if (!bridge?.setVoiceSettings || desktopBusy) return;
    setDesktopBusy(true);
    setDesktopActionError("");

    let micPermission: DesktopVoiceMicrophonePermission | undefined =
      desktopStatus?.microphonePermission;
    if (micPermission !== "granted" && bridge.requestMicrophonePermission) {
      try {
        micPermission = await bridge.requestMicrophonePermission();
      } catch {
        micPermission = undefined;
      }
    }

    let speechPermission: DesktopVoiceMicrophonePermission | undefined =
      desktopStatus?.speechRecognitionPermission;
    if (speechPermission !== "granted" && bridge.requestSpeechRecognitionPermission) {
      try {
        speechPermission = await bridge.requestSpeechRecognitionPermission();
      } catch {
        speechPermission = undefined;
      }
    }

    if (prepared && !desktopStatus?.nativeSpeechAvailable) {
      setWakeEngineState({ status: "bootstrapping", modelId: preferredWakeModelId });
      const next = await resolveWakeEngineState(
        prepared,
        preferredWakeModelId,
        gt`Speech engine unavailable.`,
      );
      setWakeEngineState(next);
    }

    try {
      const next = await bridge.setVoiceSettings({ mode: "wake-word" });
      setDesktopStatus({
        ...next,
        ...(micPermission !== undefined ? { microphonePermission: micPermission } : {}),
        ...(speechPermission !== undefined
          ? { speechRecognitionPermission: speechPermission }
          : {}),
      });
    } catch (error) {
      setDesktopActionError(
        error instanceof Error ? error.message : gt`Could not enable Always-On 'Orbis'.`,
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
    "wake-word": gt`Always-On 'Orbis' (Background)`,
    off: gt`Off`,
  };

  const backgroundReaction: OrbisVoiceBackgroundReaction =
    desktopStatus?.backgroundReaction ?? "hud-pill";
  const backgroundReactionLabels: Record<OrbisVoiceBackgroundReaction, string> = {
    "hud-pill": gt`Floating Pill HUD (Seamless)`,
    "open-orb": gt`Open Full Orbis Orb`,
  };

  const followUpOption = resolveFollowUpWindowOption(desktopStatus?.followUpWindowSeconds);
  const followUpLabels: Record<FollowUpWindowOption, string> = {
    "0": gt`Off (0s)`,
    "6": gt`6 seconds (Recommended)`,
    "10": gt`10 seconds`,
  };

  const micPermission = desktopStatus?.microphonePermission;
  const speechPermission = desktopStatus?.speechRecognitionPermission;
  const nativeSpeechAvailable = Boolean(desktopStatus?.nativeSpeechAvailable);
  const trimmedRelayUrl = orbisVoice.relaySttUrl?.trim() ?? "";
  const currentRelayUrl = relayUrlDraft ?? orbisVoice.relaySttUrl ?? "";
  const relayUrlDirty = currentRelayUrl.trim() !== trimmedRelayUrl;

  const saveRelayUrl = () => {
    const trimmed = currentRelayUrl.trim();
    const { relaySttUrl: _previousRelayUrl, ...orbisVoiceWithoutRelay } = orbisVoice;
    updateTargetSettings({
      orbisVoice: trimmed
        ? { ...orbisVoiceWithoutRelay, relaySttUrl: trimmed }
        : orbisVoiceWithoutRelay,
    });
    setRelayUrlDraft(null);
  };

  const daemonState = desktopStatus?.daemonState;
  const isDaemonMuted = daemonState === "muted" || Boolean(desktopStatus?.mutedUntil);

  const renderDaemonBadge = () => {
    if (!desktopStatus) return null;
    if (daemonState === "standby") {
      return (
        <Badge variant="success" size="sm">
          <T>Listening for 'Orbis'</T>
        </Badge>
      );
    }
    if (
      daemonState === "armed" ||
      daemonState === "capturing" ||
      daemonState === "thinking" ||
      daemonState === "speaking" ||
      daemonState === "follow_up"
    ) {
      return (
        <Badge variant="info" size="sm">
          <T>Active</T>
        </Badge>
      );
    }
    if (daemonState === "muted") {
      return (
        <Badge variant="secondary" size="sm">
          <T>Muted</T>
        </Badge>
      );
    }
    if (daemonState === "error") {
      return (
        <Badge variant="warning" size="sm">
          {desktopStatus.daemonError || gt`Daemon error`}
        </Badge>
      );
    }
    if (daemonState === "off") {
      return (
        <Badge variant="outline" size="sm">
          <T>Paused</T>
        </Badge>
      );
    }
    return (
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
          <T>Listening for 'Orbis'</T>
        ) : desktopStatus.kwsBinaryInstalled ? (
          <T>Engine ready</T>
        ) : (
          <T>Paused</T>
        )}
      </Badge>
    );
  };

  const renderVoiceEngineBadge = () => {
    if (nativeSpeechAvailable) {
      return (
        <Badge variant="success" size="sm">
          <T>macOS Native Speech (0 MB)</T>
        </Badge>
      );
    }
    switch (wakeEngineState.status) {
      case "cloud":
        return (
          <Badge variant="success" size="sm">
            {wakeEngineState.cloudProviderLabel ?? gt`Cloud AI Voice`}
          </Badge>
        );
      case "local_ready":
        return (
          <Badge variant="success" size="sm">
            <T>
              <Var>{formatWakeModelLabel(wakeEngineState.modelId)}</Var> Ready
            </T>
          </Badge>
        );
      case "downloading":
      case "bootstrapping":
        return (
          <Badge variant="info" size="sm">
            <T>
              Preparing <Var>{formatWakeModelLabel(wakeEngineState.modelId)}</Var>…
            </T>
          </Badge>
        );
      case "error":
        return (
          <Badge variant="warning" size="sm">
            {wakeEngineState.message}
          </Badge>
        );
      case "idle":
        return trimmedRelayUrl ? (
          <Badge variant="success" size="sm">
            <T>Voice Relay</T>
          </Badge>
        ) : null;
    }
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
      <SettingsRow
        title={gt`Auto-use my AI provider keys for voice`}
        description={gt`Orbis reuses your existing Groq, OpenAI, or Gemini key for instant voice accuracy without re-entering keys.`}
        control={
          <Switch
            checked={orbisVoice.reuseProviderCredentials}
            onCheckedChange={(checked) =>
              updateTargetSettings({
                orbisVoice: {
                  ...orbisVoice,
                  reuseProviderCredentials: Boolean(checked),
                },
              })
            }
            aria-label={gt`Auto-use my AI provider keys for voice`}
          />
        }
      />
      {hasDesktopVoiceBridge ? (
        <>
          <SettingsRow
            title={gt`Always-On 'Orbis' (Background)`}
            description={gt`Say "Orbis" anytime without opening the window. After a 1-time Allow on macOS (or immediately on Windows), mic access stays automatic with zero popups and works while minimized to tray (Auto-unload).`}
            status={
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {desktopLoadFailed ? (
                  <Badge variant="warning" size="sm">
                    <T>Status unavailable</T>
                  </Badge>
                ) : desktopStatus ? (
                  <>
                    {micPermission === "granted" ? (
                      <Badge variant="success" size="sm">
                        <T>Mic Allowed</T>
                      </Badge>
                    ) : micPermission === "not_determined" ? (
                      <Badge variant="warning" size="sm">
                        <T>Mic Permission Needed</T>
                      </Badge>
                    ) : micPermission === "denied" ? (
                      <Badge variant="error" size="sm">
                        <T>Mic Blocked in OS</T>
                      </Badge>
                    ) : null}
                    {renderDaemonBadge()}
                    {renderVoiceEngineBadge()}
                  </>
                ) : (
                  <Badge variant="outline" size="sm">
                    <T>Checking status…</T>
                  </Badge>
                )}
                {desktopActionError ? (
                  <span className="text-xs text-destructive">{desktopActionError}</span>
                ) : null}
              </div>
            }
            control={
              <div className="flex flex-wrap items-center gap-1.5 @min-[32rem]/settings-row:justify-end">
                {micPermission === "not_determined" &&
                typeof window.desktopBridge?.requestMicrophonePermission === "function" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={desktopBusy}
                    onClick={() => void handleRequestMicrophonePermission()}
                  >
                    <MicIcon aria-hidden />
                    <T>Allow Microphone</T>
                  </Button>
                ) : null}
                {micPermission === "denied" &&
                typeof window.desktopBridge?.openOsPermissionPane === "function" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={desktopBusy}
                    onClick={() => void handleOpenMicSettings()}
                  >
                    <Settings2Icon aria-hidden />
                    <T>Open Mic Settings</T>
                  </Button>
                ) : null}
                {currentMode === "wake-word" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={desktopBusy || !desktopStatus}
                    onClick={() =>
                      void applyDesktopSettings({
                        muteMinutes: isDaemonMuted ? 0 : 15,
                      })
                    }
                  >
                    {isDaemonMuted ? <PlayIcon aria-hidden /> : <VolumeXIcon aria-hidden />}
                    {isDaemonMuted ? <T>Resume</T> : <T>Mute 15m</T>}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={desktopBusy || !desktopStatus}
                    onClick={() => void enableAlwaysOnOrbis()}
                  >
                    <MicIcon aria-hidden />
                    <T>Enable Always-On 'Orbis'</T>
                  </Button>
                )}
                <Select
                  value={currentMode}
                  disabled={desktopBusy || !desktopStatus}
                  onValueChange={(value) => {
                    if (value === "wake-word") {
                      void enableAlwaysOnOrbis();
                      return;
                    }
                    if (value === "ptt" || value === "off") {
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
                        <T>Always-On 'Orbis' (Background)</T>
                        <span className="text-xs text-muted-foreground">
                          <T>Built-in background wake-word &amp; auto model setup</T>
                        </span>
                      </span>
                    </SelectItem>
                    <SelectItem value="off">
                      <T>Off</T>
                    </SelectItem>
                  </SelectPopup>
                </Select>
              </div>
            }
          />
          <SettingsRow
            title={gt`Background reaction`}
            description={gt`Choose how Orbis appears when you speak "Orbis" while working in other apps.`}
            control={
              <Select
                value={backgroundReaction}
                disabled={desktopBusy || !desktopStatus}
                onValueChange={(value) => {
                  if (value === "hud-pill" || value === "open-orb") {
                    void applyDesktopSettings({ backgroundReaction: value });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Background reaction`}>
                  <SelectValue>{backgroundReactionLabels[backgroundReaction]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="hud-pill">
                    <T>Floating Pill HUD (Seamless)</T>
                  </SelectItem>
                  <SelectItem value="open-orb">
                    <T>Open Full Orbis Orb</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title={gt`Follow-up window`}
            description={gt`Keep listening briefly after each reply so you can follow up without saying "Orbis" again.`}
            control={
              <Select
                value={followUpOption}
                disabled={desktopBusy || !desktopStatus}
                onValueChange={(value) => {
                  if (value === "0" || value === "6" || value === "10") {
                    void applyDesktopSettings({ followUpWindowSeconds: Number(value) });
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Follow-up window`}>
                  <SelectValue>{followUpLabels[followUpOption]}</SelectValue>
                </SelectTrigger>
                <SelectPopup align="end" alignItemWithTrigger={false}>
                  <SelectItem value="0">
                    <T>Off (0s)</T>
                  </SelectItem>
                  <SelectItem value="6">
                    <T>6 seconds (Recommended)</T>
                  </SelectItem>
                  <SelectItem value="10">
                    <T>10 seconds</T>
                  </SelectItem>
                </SelectPopup>
              </Select>
            }
          />
          <SettingsRow
            title={gt`Global hotkey`}
            description={gt`Press the global shortcut anywhere to open Orbis hands-free voice capture.`}
            status={
              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                {desktopStatus ? (
                  <Badge variant={desktopStatus.hotkeyRegistered ? "success" : "warning"} size="sm">
                    {desktopStatus.hotkeyRegistered ? (
                      <T>Hotkey registered</T>
                    ) : (
                      <T>Hotkey not registered</T>
                    )}
                  </Badge>
                ) : null}
                {desktopStatus?.hotkeyError ? (
                  <span className="text-xs text-destructive">{desktopStatus.hotkeyError}</span>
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
                  <PlayIcon aria-hidden />
                  <T>Test trigger</T>
                </Button>
                {currentMode === "wake-word" &&
                desktopStatus &&
                desktopStatus.engineKind === "builtin-daemon" ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={desktopBusy}
                    onClick={() => void applyDesktopSettings({ mode: "ptt" })}
                  >
                    <PauseIcon aria-hidden />
                    <T>Pause daemon</T>
                  </Button>
                ) : null}
              </div>
            }
          />
          {hasSpeechRecognitionBridge ? (
            <SettingsRow
              title={gt`Speech recognition`}
              description={gt`On-device macOS speech recognition for zero-download wake-word and voice capture.`}
              status={
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {speechPermission === "granted" ? (
                    <Badge variant="success" size="sm">
                      <T>Speech Allowed</T>
                    </Badge>
                  ) : speechPermission === "denied" ? (
                    <Badge variant="error" size="sm">
                      <T>Speech Blocked in OS</T>
                    </Badge>
                  ) : speechPermission === "not_determined" ? (
                    <Badge variant="warning" size="sm">
                      <T>Speech Permission Needed</T>
                    </Badge>
                  ) : (
                    <Badge variant="outline" size="sm">
                      <T>Unknown</T>
                    </Badge>
                  )}
                </div>
              }
              control={
                speechPermission === "granted" ? null : (
                  <div className="flex flex-wrap items-center gap-1.5">
                    {speechPermission === "denied" &&
                    typeof window.desktopBridge?.openOsPermissionPane === "function" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={desktopBusy}
                        aria-label={gt`Open speech recognition settings`}
                        onClick={() => void handleOpenSpeechSettings()}
                      >
                        <Settings2Icon aria-hidden />
                        <T>Open Settings</T>
                      </Button>
                    ) : null}
                    {speechPermission !== "denied" ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={desktopBusy}
                        aria-label={gt`Allow speech recognition`}
                        onClick={() => void handleRequestSpeechPermission()}
                      >
                        <MicIcon aria-hidden />
                        <T>Allow</T>
                      </Button>
                    ) : null}
                  </div>
                )
              }
            />
          ) : null}
        </>
      ) : null}

      <details className="group px-3 py-2.5 sm:px-4">
        <summary className="flex min-h-9 cursor-pointer list-none items-center gap-2 rounded-md text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <T>Advanced</T>
          <ChevronRightIcon
            aria-hidden
            className="size-3 text-muted-foreground transition-transform group-open:rotate-90"
          />
        </summary>
        <div className="mt-2 space-y-2 pb-1">
          <div className="grid gap-1.5">
            <Label htmlFor={relayUrlInputId}>
              <T>Voice Relay URL (optional)</T>
            </Label>
            <div className="flex flex-wrap items-center gap-1.5">
              <Input
                id={relayUrlInputId}
                size="sm"
                font="mono"
                type="url"
                className="min-w-0 flex-1"
                value={currentRelayUrl}
                placeholder="https://orbis-voice-relay.your-account.workers.dev"
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setRelayUrlDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  saveRelayUrl();
                }}
              />
              <Button size="sm" variant="outline" disabled={!relayUrlDirty} onClick={saveRelayUrl}>
                <T>Save</T>
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>
                Optional self-hosted Cloudflare Workers AI relay URL for cloud speech transcription.
              </T>
            </p>
          </div>
        </div>
      </details>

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
