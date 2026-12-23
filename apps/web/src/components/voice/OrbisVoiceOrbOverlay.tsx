import { useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { mintMediaTicket } from "@t3tools/client-runtime/state/deviceHubAccess";
import { DEFAULT_SERVER_SETTINGS, type OrbisVoicePhase } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { T, useGT, Var } from "gt-react";
import {
  AlertCircleIcon,
  AudioLinesIcon,
  BotIcon,
  MicIcon,
  MicOffIcon,
  SendIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useMergedSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import {
  buildOrbisVoiceWsUrl,
  createInitialOrbisVoiceUiState,
  createOrbisVoiceController,
  type OrbisVoiceController,
  type OrbisVoiceUiState,
  unlockOrbisAudioContext,
} from "~/speech/orbisVoiceClient";
import { runEnvironmentSpeech } from "~/speech/runEnvironmentSpeech";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import { usePreparedConnection } from "~/state/session";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const ORBIS_OPEN_VOICE_ORB_EVENT = "orbis:open-voice-orb";

interface OrbisVoiceOrbEventDetail {
  readonly action?: "open" | "toggle";
}

export function openOrbisVoiceOrb(): void {
  unlockOrbisAudioContext();
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OrbisVoiceOrbEventDetail>(ORBIS_OPEN_VOICE_ORB_EVENT, {
      detail: { action: "open" },
    }),
  );
}

async function resolveOrbisVoiceEnvironmentWsUrl(
  prepared: PreparedConnection | null,
): Promise<string> {
  if (!prepared) {
    const fallbackBase =
      typeof window !== "undefined" && window.location?.origin
        ? window.location.origin
        : "http://localhost:3773";
    return buildOrbisVoiceWsUrl(fallbackBase);
  }

  if (prepared.httpAuthorization === null) {
    return buildOrbisVoiceWsUrl(prepared.httpBaseUrl);
  }

  try {
    const ticket = await runEnvironmentSpeech(mintMediaTicket(prepared));
    const url = new URL(buildOrbisVoiceWsUrl(prepared.httpBaseUrl));
    url.searchParams.set("wsTicket", Redacted.value(ticket.ticket));
    return url.toString();
  } catch (error) {
    if (prepared.httpAuthorization._tag === "Bearer") {
      return buildOrbisVoiceWsUrl(prepared.httpBaseUrl, prepared.httpAuthorization.token);
    }
    throw error;
  }
}

function getPhaseToneClasses(phase: OrbisVoicePhase): {
  readonly orb: string;
  readonly halo: string;
  readonly badge: "default" | "info" | "success" | "warning" | "error" | "secondary";
} {
  switch (phase) {
    case "listening":
      return {
        orb: "border-primary/60 bg-primary/14 text-primary",
        halo: "border-primary/35 bg-primary/8",
        badge: "success",
      };
    case "thinking":
      return {
        orb: "border-info/60 bg-info/14 text-info-foreground",
        halo: "border-info/35 bg-info/8",
        badge: "info",
      };
    case "speaking":
      return {
        orb: "border-primary bg-primary/22 text-primary",
        halo: "border-primary/45 bg-primary/12",
        badge: "default",
      };
    case "error":
      return {
        orb: "border-destructive/60 bg-destructive/14 text-destructive-foreground",
        halo: "border-destructive/35 bg-destructive/8",
        badge: "error",
      };
    case "connecting":
    case "idle":
      return {
        orb: "border-border bg-muted/60 text-muted-foreground",
        halo: "border-border/50 bg-muted/20",
        badge: "secondary",
      };
  }
}

function OrbisVoiceOrbDialog({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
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

  const [uiState, setUiState] = useState<OrbisVoiceUiState>(() => ({
    ...createInitialOrbisVoiceUiState(),
    phase: "connecting",
  }));
  const [rmsLevel, setRmsLevel] = useState(0);
  const [muted, setMuted] = useState(!orbisVoice.autoSpeakReplies);
  const [draftText, setDraftText] = useState("");

  const controllerRef = useRef<OrbisVoiceController | null>(null);
  const orbButtonRef = useRef<HTMLButtonElement | null>(null);
  const latestConfigRef = useRef({
    prepared,
    language: orbisVoice.language,
    mode: orbisVoice.mode,
    wakeWord: orbisVoice.wakeWord,
    bargeInEnabled: orbisVoice.bargeInEnabled,
    voiceReply: !muted,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes latest connection and Orbis Voice settings for async WS URL resolution
  useLayoutEffect(() => {
    latestConfigRef.current = {
      prepared,
      language: orbisVoice.language,
      mode: orbisVoice.mode,
      wakeWord: orbisVoice.wakeWord,
      bargeInEnabled: orbisVoice.bargeInEnabled,
      voiceReply: !muted,
    };
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the Orbis Live overlay when Escape is pressed
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("keydown", handleEscape);
    };
  }, [onClose]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages the active Orbis Live WebSocket and Web Audio controller while the dialog is mounted
  useEffect(() => {
    const config = latestConfigRef.current;
    const controller = createOrbisVoiceController({
      resolveWsUrl: () => resolveOrbisVoiceEnvironmentWsUrl(latestConfigRef.current.prepared),
      language: config.language,
      mode: config.mode,
      wakeWord: config.wakeWord,
      bargeInEnabled: config.bargeInEnabled,
      voiceReply: config.voiceReply,
      onStateChange: setUiState,
      onLevel: setRmsLevel,
    });
    controllerRef.current = controller;
    void controller.start();
    orbButtonRef.current?.focus();

    return () => {
      controller.dispose();
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
    };
  }, []);

  const handleOrbPress = () => {
    const controller = controllerRef.current;
    if (!controller) return;
    controller.unlockAudio();
    if (uiState.phase === "speaking" || uiState.phase === "thinking") {
      controller.bargeIn();
      return;
    }
    void controller.toggleListening();
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    setMuted(nextMuted);
    controllerRef.current?.unlockAudio();
    controllerRef.current?.setMuted(nextMuted);
  };

  const handleSendText = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draftText.trim();
    if (!trimmed) return;
    controllerRef.current?.sendText(trimmed);
    setDraftText("");
  };

  const tone = getPhaseToneClasses(uiState.phase);
  const clampedLevel = Math.min(1, Math.max(0, rmsLevel));
  const orbScale =
    uiState.phase === "listening" || uiState.phase === "speaking"
      ? 1 + clampedLevel * 0.14
      : uiState.phase === "thinking"
        ? 1.04
        : 1;
  const haloScale =
    uiState.phase === "listening" || uiState.phase === "speaking"
      ? 1.08 + clampedLevel * 0.28
      : 1.02;
  const haloOpacity =
    uiState.phase === "listening" || uiState.phase === "speaking"
      ? Math.min(0.95, 0.35 + clampedLevel * 0.6)
      : uiState.phase === "thinking"
        ? 0.45
        : 0.2;

  const phaseLabel =
    uiState.phase === "connecting" ? (
      <T>Connecting</T>
    ) : uiState.phase === "listening" ? (
      <T>Listening</T>
    ) : uiState.phase === "thinking" ? (
      <T>Thinking</T>
    ) : uiState.phase === "speaking" ? (
      <T>Speaking</T>
    ) : uiState.phase === "error" ? (
      <T>Attention</T>
    ) : (
      <T>Paused</T>
    );

  const orbAriaLabel =
    uiState.phase === "speaking" || uiState.phase === "thinking"
      ? gt`Interrupt Orbis`
      : uiState.phase === "listening"
        ? gt`Pause microphone`
        : gt`Start listening`;

  const displaySubtitle =
    uiState.assistantSubtitle || uiState.greeting || gt`Speak naturally or type below.`;

  return (
    <div
      className="fixed inset-0 z-110 flex items-center justify-center bg-background/80 p-4 backdrop-blur-md [-webkit-app-region:no-drag]"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={gt`Orbis Live`}
        className="w-full max-w-md space-y-4 rounded-2xl border border-border/80 bg-popover/95 p-5 text-popover-foreground shadow-2xl"
      >
        <header className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary/12 text-primary">
              <AudioLinesIcon className="size-4" aria-hidden />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate text-sm font-semibold tracking-tight text-foreground">
                  <T>Orbis Live</T>
                </h2>
                <Badge variant={tone.badge} size="sm">
                  {phaseLabel}
                </Badge>
                {uiState.latencyMs !== null ? (
                  <Badge variant="outline" size="sm">
                    <T>
                      <Var>{uiState.latencyMs}</Var> ms
                    </T>
                  </Badge>
                ) : null}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={muted ? gt`Unmute Orbis voice reply` : gt`Mute Orbis voice reply`}
              aria-pressed={muted}
              onClick={handleToggleMute}
            >
              {muted ? <VolumeXIcon aria-hidden /> : <Volume2Icon aria-hidden />}
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={gt`Close Orbis Live`}
              onClick={onClose}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        </header>

        <div className="flex flex-col items-center justify-center gap-3 py-2">
          <div className="relative flex size-40 items-center justify-center">
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute size-36 rounded-full border transition-transform duration-150 ease-out will-change-transform motion-reduce:transition-none",
                tone.halo,
              )}
              style={{
                transform: `scale(${haloScale})`,
                opacity: haloOpacity,
              }}
            />
            <button
              ref={orbButtonRef}
              type="button"
              aria-label={orbAriaLabel}
              onClick={handleOrbPress}
              className={cn(
                "relative flex size-28 cursor-pointer flex-col items-center justify-center gap-1 rounded-full border-2 outline-none transition-transform duration-150 ease-out will-change-transform focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none",
                tone.orb,
              )}
              style={{ transform: `scale(${orbScale})` }}
            >
              {uiState.phase === "speaking" ? (
                <AudioLinesIcon className="size-8" aria-hidden />
              ) : uiState.phase === "thinking" ? (
                <BotIcon className="size-8" aria-hidden />
              ) : uiState.phase === "error" ? (
                <AlertCircleIcon className="size-8" aria-hidden />
              ) : uiState.phase === "idle" ? (
                <MicOffIcon className="size-8" aria-hidden />
              ) : (
                <MicIcon className="size-8" aria-hidden />
              )}
            </button>
          </div>

          <p className="text-center text-xs text-muted-foreground">
            {uiState.phase === "speaking" || uiState.phase === "thinking" ? (
              <T>Tap orb to interrupt</T>
            ) : uiState.phase === "listening" ? (
              <T>Listening… tap orb to pause</T>
            ) : uiState.phase === "connecting" ? (
              <T>Connecting to Orbis Live…</T>
            ) : (
              <T>Tap orb to start listening</T>
            )}
          </p>
        </div>

        {uiState.toolPills.length > 0 ? (
          <div className="flex flex-wrap items-center justify-center gap-1.5">
            {uiState.toolPills.map((pill) => (
              <Badge
                key={pill.label}
                size="sm"
                variant={
                  pill.status === "done" ? "success" : pill.status === "error" ? "error" : "info"
                }
              >
                {pill.label}
              </Badge>
            ))}
          </div>
        ) : null}

        {orbisVoice.subtitlesEnabled || uiState.errorMessage ? (
          <div className="space-y-2 rounded-xl border border-border/60 bg-background/60 p-3.5">
            {orbisVoice.subtitlesEnabled && uiState.userSubtitle ? (
              <p className="text-xs leading-relaxed text-muted-foreground">
                <span className="font-medium text-foreground">
                  <T>You:</T>
                </span>{" "}
                {uiState.userSubtitle}
              </p>
            ) : null}

            {orbisVoice.subtitlesEnabled ? (
              <p aria-live="polite" className="text-sm leading-relaxed text-foreground">
                {displaySubtitle}
              </p>
            ) : null}

            {uiState.errorMessage ? (
              <Alert variant="error" size="compact">
                <AlertDescription>{uiState.errorMessage}</AlertDescription>
              </Alert>
            ) : null}
          </div>
        ) : null}

        <form onSubmit={handleSendText} className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Input
              size="sm"
              value={draftText}
              aria-label={gt`Message Orbis`}
              placeholder={gt`Type a message to Orbis…`}
              autoComplete="off"
              onChange={(event) => setDraftText(event.target.value)}
            />
          </div>
          <Button type="submit" size="sm" disabled={draftText.trim().length === 0}>
            <SendIcon aria-hidden />
            <T>Send</T>
          </Button>
        </form>
      </section>
    </div>
  );
}

export function OrbisVoiceOrbOverlay() {
  const [open, setOpen] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to global Orbis Live open/toggle events, desktopBridge voice triggers, and Alt+Shift+O shortcut
  useEffect(() => {
    const handleCustomEvent = (event: Event) => {
      const detail = (event as CustomEvent<OrbisVoiceOrbEventDetail>).detail;
      if (detail?.action === "toggle") {
        setOpen((current) => !current);
        return;
      }
      setOpen(true);
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (
        event.altKey &&
        event.shiftKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        (event.code === "KeyO" || event.key.toLowerCase() === "o")
      ) {
        event.preventDefault();
        unlockOrbisAudioContext();
        setOpen((current) => !current);
      }
    };

    window.addEventListener(ORBIS_OPEN_VOICE_ORB_EVENT, handleCustomEvent);
    window.addEventListener("keydown", handleKeyDown);
    const unsubscribeDesktop = window.desktopBridge?.onVoiceCaptureTrigger?.((payload) => {
      unlockOrbisAudioContext();
      if (payload?.source === "settings-test") {
        setOpen(true);
        return;
      }
      setOpen((current) => !current);
    });

    return () => {
      window.removeEventListener(ORBIS_OPEN_VOICE_ORB_EVENT, handleCustomEvent);
      window.removeEventListener("keydown", handleKeyDown);
      unsubscribeDesktop?.();
    };
  }, []);

  if (!open) {
    return null;
  }

  return <OrbisVoiceOrbDialog onClose={() => setOpen(false)} />;
}
