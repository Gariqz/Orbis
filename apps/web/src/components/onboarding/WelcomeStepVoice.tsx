import {
  DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
  type DesktopVoiceMicrophonePermission,
  type EnvironmentId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { T, useGT, Var } from "gt-react";
import {
  AudioLinesIcon,
  CheckIcon,
  ChevronRightIcon,
  MicIcon,
  Settings2Icon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { usePreparedConnection } from "~/state/session";
import {
  formatWakeModelLabel,
  LIGHTWEIGHT_ORBIS_WAKE_LOCAL_MODEL_ID,
  resolveWakeEngineState,
  type WakeEngineState,
} from "../settings/HandsFreeVoiceSection";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { OrbisVoiceOrb } from "../voice/OrbisVoiceOrb";
import { openOrbisVoiceOrb, OrbisVoiceOrbOverlay } from "../voice/OrbisVoiceOrbOverlay";
import { useOnboardingServerSettings } from "./WelcomeStepCapabilities";

type VoiceEnginePreset = "smart" | "lightweight";

export function WelcomeStepVoice({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const prepared = Option.getOrNull(usePreparedConnection(environmentId));
  const serverSettings = useOnboardingServerSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const orbisVoice = serverSettings.orbisVoice;

  const [micPermission, setMicPermission] = useState<DesktopVoiceMicrophonePermission | "unknown">(
    "unknown",
  );
  const [speechRecognitionPermission, setSpeechRecognitionPermission] = useState<
    DesktopVoiceMicrophonePermission | "unknown"
  >("unknown");
  const [nativeSpeechAvailable, setNativeSpeechAvailable] = useState<boolean | null>(() =>
    typeof window !== "undefined" && typeof window.desktopBridge?.getVoiceSettings === "function"
      ? null
      : false,
  );
  const [desktopVoiceMode, setDesktopVoiceMode] = useState<"ptt" | "wake-word" | "off" | null>(
    null,
  );
  const [micBusy, setMicBusy] = useState(false);
  const [speechBusy, setSpeechBusy] = useState(false);
  const [alwaysOnBusy, setAlwaysOnBusy] = useState(false);
  const [micError, setMicError] = useState("");
  const [selectedPreset, setSelectedPreset] = useState<VoiceEnginePreset>(() =>
    orbisVoice.preferredLocalWakeModelId === LIGHTWEIGHT_ORBIS_WAKE_LOCAL_MODEL_ID
      ? "lightweight"
      : "smart",
  );
  const [manualLocalModelRequested, setManualLocalModelRequested] = useState(false);
  const [wakeEngineState, setWakeEngineState] = useState<WakeEngineState>({ status: "idle" });
  const [tryingOrb, setTryingOrb] = useState(false);
  const tryTimerRef = useRef<number | null>(null);

  const selectedModelId =
    selectedPreset === "lightweight"
      ? LIGHTWEIGHT_ORBIS_WAKE_LOCAL_MODEL_ID
      : DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads initial voice permissions and native speech availability from desktop bridge or browser Permissions API
  useEffect(() => {
    let cancelled = false;
    const bridge = window.desktopBridge;
    if (bridge?.getVoiceSettings) {
      void bridge.getVoiceSettings().then(
        (status) => {
          if (cancelled) return;
          setMicPermission(status.microphonePermission ?? "unknown");
          setSpeechRecognitionPermission(status.speechRecognitionPermission ?? "unknown");
          setNativeSpeechAvailable(Boolean(status.nativeSpeechAvailable));
          setDesktopVoiceMode(status.mode);
        },
        () => {
          if (!cancelled) {
            setNativeSpeechAvailable(false);
          }
        },
      );
    } else if (typeof navigator !== "undefined" && navigator.permissions?.query) {
      void navigator.permissions
        .query({ name: "microphone" as PermissionName })
        .then((result) => {
          if (!cancelled) {
            setMicPermission(
              result.state === "granted"
                ? "granted"
                : result.state === "denied"
                  ? "denied"
                  : "not_determined",
            );
          }
        })
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- prepares the chosen voice engine when native macOS speech is unavailable and polls while a local speech model is downloading
  useEffect(() => {
    if (!prepared) return;
    if (nativeSpeechAvailable === null) return;
    if (nativeSpeechAvailable && !manualLocalModelRequested) return;
    let cancelled = false;
    let timer: number | undefined;

    const syncEngine = async () => {
      setWakeEngineState((current) =>
        current.status === "idle" ? { status: "bootstrapping", modelId: selectedModelId } : current,
      );
      const next = await resolveWakeEngineState(
        prepared,
        selectedModelId,
        gt`Speech engine unavailable.`,
      );
      if (cancelled) return;
      setWakeEngineState(next);
      if (next.status === "downloading") {
        timer = window.setTimeout(() => void syncEngine(), 2_500);
      }
    };

    void syncEngine();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [prepared, selectedModelId, nativeSpeechAvailable, manualLocalModelRequested, gt]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- clears the temporary Orb preview pulse timer on unmount
  useEffect(() => {
    return () => {
      if (tryTimerRef.current !== null) {
        window.clearTimeout(tryTimerRef.current);
      }
    };
  }, []);

  const handleAllowMicrophone = async () => {
    if (micBusy) return;
    setMicBusy(true);
    setMicError("");

    const bridge = window.desktopBridge;
    if (bridge?.requestMicrophonePermission) {
      try {
        const next = await bridge.requestMicrophonePermission();
        setMicPermission(next);
        if (next === "granted" && orbisVoice.alwaysOnWakeWord && bridge.setVoiceSettings) {
          const updated = await bridge.setVoiceSettings({ mode: "wake-word" }).catch(() => null);
          if (updated) setDesktopVoiceMode(updated.mode);
        }
      } catch (error) {
        setMicError(
          error instanceof Error ? error.message : gt`Could not request microphone permission.`,
        );
      }
      setMicBusy(false);
      return;
    }

    if (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        for (const track of stream.getTracks()) {
          track.stop();
        }
        setMicPermission("granted");
      } catch (error) {
        setMicPermission("denied");
        setMicError(error instanceof Error ? error.message : gt`Microphone permission was denied.`);
      }
    } else {
      setMicError(gt`Microphone access is not available in this browser.`);
    }
    setMicBusy(false);
  };

  const handleAllowSpeechRecognition = async () => {
    if (speechBusy) return;
    const requestSpeech = window.desktopBridge?.requestSpeechRecognitionPermission;
    if (!requestSpeech) return;
    setSpeechBusy(true);
    setMicError("");
    try {
      const next = await requestSpeech();
      setSpeechRecognitionPermission(next);
    } catch (error) {
      setMicError(
        error instanceof Error
          ? error.message
          : gt`Could not request speech recognition permission.`,
      );
    }
    setSpeechBusy(false);
  };

  const handleOpenMicSettings = async () => {
    await window.desktopBridge?.openOsPermissionPane?.("microphone");
  };

  const handleOpenSpeechSettings = async () => {
    await window.desktopBridge?.openOsPermissionPane?.("speech-recognition");
  };

  const handleEnableAlwaysOn = async () => {
    if (alwaysOnBusy) return;
    setAlwaysOnBusy(true);
    setMicError("");

    const bridge = window.desktopBridge;
    try {
      if (micPermission !== "granted") {
        if (bridge?.requestMicrophonePermission) {
          const nextMic = await bridge.requestMicrophonePermission();
          setMicPermission(nextMic);
        } else if (typeof navigator !== "undefined" && navigator.mediaDevices?.getUserMedia) {
          try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            for (const track of stream.getTracks()) {
              track.stop();
            }
            setMicPermission("granted");
          } catch (error) {
            setMicPermission("denied");
            setMicError(
              error instanceof Error ? error.message : gt`Microphone permission was denied.`,
            );
          }
        }
      }

      if (bridge?.requestSpeechRecognitionPermission && speechRecognitionPermission !== "granted") {
        try {
          const nextSpeech = await bridge.requestSpeechRecognitionPermission();
          setSpeechRecognitionPermission(nextSpeech);
        } catch (error) {
          setMicError(
            error instanceof Error
              ? error.message
              : gt`Could not request speech recognition permission.`,
          );
        }
      }

      if (bridge?.setVoiceSettings) {
        const updated = await bridge.setVoiceSettings({ mode: "wake-word" });
        setDesktopVoiceMode(updated.mode);
        if (updated.microphonePermission) {
          setMicPermission(updated.microphonePermission);
        }
        if (updated.speechRecognitionPermission) {
          setSpeechRecognitionPermission(updated.speechRecognitionPermission);
        }
      }

      updateSettings({
        orbisVoice: {
          ...orbisVoice,
          enabled: true,
          alwaysOnWakeWord: true,
        },
      });
    } catch (error) {
      setMicError(error instanceof Error ? error.message : gt`Could not enable Always-On 'Orbis'.`);
    }
    setAlwaysOnBusy(false);
  };

  const handleSelectPreset = (preset: VoiceEnginePreset) => {
    setManualLocalModelRequested(true);
    setSelectedPreset(preset);
    const nextModelId =
      preset === "lightweight"
        ? LIGHTWEIGHT_ORBIS_WAKE_LOCAL_MODEL_ID
        : DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID;
    setWakeEngineState({ status: "bootstrapping", modelId: nextModelId });
    updateSettings({
      orbisVoice: {
        ...orbisVoice,
        preferredLocalWakeModelId: nextModelId,
        ...(preset === "smart" ? { reuseProviderCredentials: true } : {}),
      },
    });
  };

  const handleTryOrb = () => {
    setTryingOrb(true);
    if (tryTimerRef.current !== null) {
      window.clearTimeout(tryTimerRef.current);
    }
    tryTimerRef.current = window.setTimeout(() => {
      setTryingOrb(false);
    }, 2_500);
    openOrbisVoiceOrb();
  };

  const renderEngineStatusBadge = () => {
    switch (wakeEngineState.status) {
      case "cloud":
        return (
          <Badge variant="success" size="sm">
            <T>
              Using your AI key (<Var>{wakeEngineState.cloudProviderLabel ?? gt`Cloud AI`}</Var>)
            </T>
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
        return null;
    }
  };

  const hasOsMicSettings =
    typeof window !== "undefined" &&
    typeof window.desktopBridge?.openOsPermissionPane === "function";
  const hasSpeechRecognitionBridge =
    typeof window !== "undefined" &&
    typeof window.desktopBridge?.requestSpeechRecognitionPermission === "function";
  const isAlwaysOnActive =
    orbisVoice.enabled &&
    orbisVoice.alwaysOnWakeWord &&
    (desktopVoiceMode === null || desktopVoiceMode === "wake-word");

  const localPresetRadioGroup = (
    <div role="radiogroup" aria-label={gt`Voice engine`} className="grid gap-2.5 sm:grid-cols-2">
      <button
        type="button"
        role="radio"
        aria-checked={selectedPreset === "smart"}
        onClick={() => handleSelectPreset("smart")}
        className={cn(
          "flex flex-col items-start gap-1.5 rounded-xl border p-4 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selectedPreset === "smart"
            ? "border-primary/50 bg-primary/[0.04]"
            : "border-border/60 bg-card/40 hover:bg-muted/30",
        )}
      >
        <div className="flex w-full items-center justify-between gap-2">
          <span className="flex items-center gap-1.5 text-sm font-medium text-foreground">
            <ZapIcon className="size-3.5 text-primary" aria-hidden />
            <T>Smart &amp; Accurate</T>
          </span>
          <Badge variant="secondary" size="sm">
            <T>Recommended</T>
          </Badge>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <T>
            Uses your existing AI provider key if available, or prepares Qwen3-ASR 0.6B offline.
          </T>
        </p>
      </button>

      <button
        type="button"
        role="radio"
        aria-checked={selectedPreset === "lightweight"}
        onClick={() => handleSelectPreset("lightweight")}
        className={cn(
          "flex flex-col items-start gap-1.5 rounded-xl border p-4 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          selectedPreset === "lightweight"
            ? "border-primary/50 bg-primary/[0.04]"
            : "border-border/60 bg-card/40 hover:bg-muted/30",
        )}
      >
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-sm font-medium text-foreground">
            <T>Lightweight Offline</T>
          </span>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">
          <T>Uses a smaller local speech model for older or low-RAM computers.</T>
        </p>
      </button>
    </div>
  );

  return (
    <div className="space-y-4">
      <OrbisVoiceOrbOverlay />

      <section className="rounded-xl border border-border/60 bg-card/40 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60 text-foreground/80">
              <MicIcon className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-sm font-medium text-foreground">
                  <T>Microphone access</T>
                </h2>
                {micPermission === "granted" ? (
                  <Badge variant="success" size="sm">
                    <CheckIcon aria-hidden />
                    <T>Microphone ready</T>
                  </Badge>
                ) : null}
              </div>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                <T>One-time system permission, automatic after this.</T>
              </p>
              {micError ? <p className="mt-1 text-xs text-destructive">{micError}</p> : null}
            </div>
          </div>

          {micPermission === "granted" ? null : (
            <div className="flex flex-wrap items-center gap-2">
              {micPermission === "denied" && hasOsMicSettings ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void handleOpenMicSettings()}
                >
                  <Settings2Icon aria-hidden />
                  <T>Open Mic Settings</T>
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={micBusy}
                onClick={() => void handleAllowMicrophone()}
              >
                <MicIcon aria-hidden />
                {micBusy ? <T>Checking…</T> : <T>Allow Microphone</T>}
              </Button>
            </div>
          )}
        </div>

        {hasSpeechRecognitionBridge || nativeSpeechAvailable ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border-t border-border/50 pt-3">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="text-sm font-medium text-foreground">
                  <T>Speech recognition</T>
                </h3>
                {speechRecognitionPermission === "granted" ? (
                  <Badge variant="success" size="sm">
                    <CheckIcon aria-hidden />
                    <T>Speech recognition ready</T>
                  </Badge>
                ) : speechRecognitionPermission === "denied" ? (
                  <Badge variant="error" size="sm">
                    <T>Blocked in OS</T>
                  </Badge>
                ) : speechRecognitionPermission === "not_determined" ? (
                  <Badge variant="warning" size="sm">
                    <T>Permission needed</T>
                  </Badge>
                ) : null}
              </div>
              <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                <T>Lets macOS recognize “Orbis” on-device with zero model download.</T>
              </p>
            </div>

            {speechRecognitionPermission === "granted" ? null : (
              <div className="flex flex-wrap items-center gap-2">
                {speechRecognitionPermission === "denied" && hasOsMicSettings ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void handleOpenSpeechSettings()}
                  >
                    <Settings2Icon aria-hidden />
                    <T>Open Settings</T>
                  </Button>
                ) : null}
                {hasSpeechRecognitionBridge ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    disabled={speechBusy}
                    onClick={() => void handleAllowSpeechRecognition()}
                  >
                    <MicIcon aria-hidden />
                    {speechBusy ? <T>Checking…</T> : <T>Allow Speech</T>}
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        ) : null}
      </section>

      <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-primary/[0.04] p-4">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-medium text-foreground">
              <T>Always-On “Orbis”</T>
            </h2>
            {isAlwaysOnActive ? (
              <Badge variant="success" size="sm">
                <CheckIcon aria-hidden />
                <T>Active</T>
              </Badge>
            ) : null}
          </div>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            <T>
              Say “Orbis” anytime from any app. Grants permissions and activates hands-free
              wake-word listening.
            </T>
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant={isAlwaysOnActive ? "outline" : "default"}
          disabled={alwaysOnBusy}
          onClick={() => void handleEnableAlwaysOn()}
          className="shrink-0"
        >
          <MicIcon aria-hidden />
          {alwaysOnBusy ? <T>Enabling…</T> : <T>Enable 'Orbis' Always-On</T>}
        </Button>
      </section>

      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
            <T>Voice engine</T>
          </h2>
          <div className="flex flex-wrap items-center gap-1.5">
            {nativeSpeechAvailable === true ? (
              <Badge variant="success" size="sm">
                <CheckIcon aria-hidden />
                <T>Built-in macOS Speech Ready (0 MB)</T>
              </Badge>
            ) : null}
            {renderEngineStatusBadge()}
          </div>
        </div>

        {nativeSpeechAvailable === true ? (
          <details className="group rounded-xl border border-border/60 bg-card/40">
            <summary className="flex cursor-pointer list-none items-center justify-between gap-2 rounded-xl px-4 py-3 text-xs font-medium text-muted-foreground select-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
              <span>
                <T>Offline local model (optional)</T>
              </span>
              <ChevronRightIcon
                aria-hidden
                className="size-3.5 transition-transform group-open:rotate-90"
              />
            </summary>
            <div className="border-t border-border/50 p-3">{localPresetRadioGroup}</div>
          </details>
        ) : (
          localPresetRadioGroup
        )}
      </section>

      <section className="flex flex-col items-center justify-between gap-4 rounded-xl border border-border/60 bg-card/40 p-4 sm:flex-row">
        <div className="flex items-center gap-4">
          <OrbisVoiceOrb
            size={72}
            phase={tryingOrb ? "listening" : "standby"}
            rmsLevel={tryingOrb ? 0.35 : 0}
            active={tryingOrb}
            ariaLabel={gt`Try saying 'Orbis'`}
            onClick={handleTryOrb}
          />
          <div className="min-w-0">
            <h2 className="text-sm font-medium text-foreground">
              <T>Quick live try-out</T>
            </h2>
            <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              <T>Tap to open the Orbis voice orb and test your microphone live.</T>
            </p>
          </div>
        </div>
        <Button type="button" size="sm" onClick={handleTryOrb} className="shrink-0">
          <AudioLinesIcon aria-hidden />
          <T>Try saying “Orbis”</T>
        </Button>
      </section>
    </div>
  );
}
