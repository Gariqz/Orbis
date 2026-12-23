import { useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { mintMediaTicket } from "@t3tools/client-runtime/state/deviceHubAccess";
import { DEFAULT_SERVER_SETTINGS, type OrbisVoicePhase, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { T, useGT, Var } from "gt-react";
import {
  ArrowRightIcon,
  AudioLinesIcon,
  MicIcon,
  SendIcon,
  ShieldAlertIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useMergedSettings } from "~/hooks/useSettings";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
import {
  buildOrbisVoiceWsUrl,
  createInitialOrbisVoiceUiState,
  createOrbisVoiceController,
  type OrbisVoiceController,
  type OrbisVoiceUiState,
  unlockOrbisAudioContext,
} from "~/speech/orbisVoiceClient";
import { runEnvironmentSpeech } from "~/speech/runEnvironmentSpeech";
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import { usePreparedConnection } from "~/state/session";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { OrbisVoiceOrb, type OrbisVoiceOrbPhase } from "./OrbisVoiceOrb";

const ORBIS_OPEN_VOICE_ORB_EVENT = "orbis:open-voice-orb";

interface OrbisVoiceOrbEventDetail {
  readonly action?: "open" | "toggle";
}

interface OverlaySnapshot {
  readonly uiState: OrbisVoiceUiState;
  readonly followUpTotalMs: number;
}

function nextOverlaySnapshot(prev: OverlaySnapshot, nextState: OrbisVoiceUiState): OverlaySnapshot {
  if (nextState.followUpRemainingMs <= 0) {
    return { uiState: nextState, followUpTotalMs: 0 };
  }
  const enteringFollowUp = prev.uiState.followUpRemainingMs <= 0;
  const nextTotal =
    enteringFollowUp || nextState.followUpRemainingMs > prev.followUpTotalMs
      ? Math.max(nextState.followUpRemainingMs, 1)
      : prev.followUpTotalMs;
  return { uiState: nextState, followUpTotalMs: nextTotal };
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

function getPhaseBadgeVariant(
  phase: OrbisVoicePhase,
): "default" | "info" | "success" | "warning" | "error" | "secondary" {
  switch (phase) {
    case "listening":
      return "success";
    case "thinking":
      return "info";
    case "speaking":
      return "default";
    case "error":
      return "error";
    case "connecting":
    case "idle":
      return "secondary";
  }
}

function OrbisVoiceOrbDialog({ onClose }: { readonly onClose: () => void }) {
  const gt = useGT();
  const navigate = useNavigate();
  const routeThreadRef = useThreadRouteRef();
  const serverThread = useQuietThreadShell(routeThreadRef);
  const activeThreadId = routeThreadRef?.threadId ?? null;
  const activeProjectId = serverThread?.projectId ?? null;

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

  const [snapshot, setSnapshot] = useState<OverlaySnapshot>(() => ({
    uiState: {
      ...createInitialOrbisVoiceUiState(),
      phase: "connecting",
    },
    followUpTotalMs: 0,
  }));
  const [rmsLevel, setRmsLevel] = useState(0);
  const [muted, setMuted] = useState(!orbisVoice.autoSpeakReplies);
  const [requireWakeWord, setRequireWakeWord] = useState(false);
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
    requireWakeWord,
    activeProjectId,
    activeThreadId,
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
      requireWakeWord,
      activeProjectId,
      activeThreadId,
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
      requireWakeWord: config.requireWakeWord,
      bargeInEnabled: config.bargeInEnabled,
      voiceReply: config.voiceReply,
      activeProjectId: config.activeProjectId,
      activeThreadId: config.activeThreadId,
      onStateChange: (nextState) => {
        setSnapshot((prev) => nextOverlaySnapshot(prev, nextState));
      },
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pushes active project/thread route context updates to the open Orbis Voice session
  useEffect(() => {
    controllerRef.current?.updateContext?.({
      activeProjectId,
      activeThreadId,
    });
  }, [activeProjectId, activeThreadId]);

  const { uiState, followUpTotalMs } = snapshot;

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

  const handleToggleWakeWord = () => {
    const nextEnabled = !requireWakeWord;
    setRequireWakeWord(nextEnabled);
    controllerRef.current?.unlockAudio();
    controllerRef.current?.setRequireWakeWord(nextEnabled);
  };

  const handleSendText = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = draftText.trim();
    if (!trimmed) return;
    controllerRef.current?.sendText(trimmed);
    setDraftText("");
  };

  const handleOpenActiveThread = () => {
    const activeThread = uiState.activeThread;
    if (!activeThread || !targetEnvironmentId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(
        scopeThreadRef(targetEnvironmentId, ThreadId.make(activeThread.threadId)),
      ),
    });
    onClose();
  };

  const clampedLevel = Math.min(1, Math.max(0, rmsLevel));
  const orbPhase: OrbisVoiceOrbPhase =
    uiState.phase === "listening" && uiState.standbyWakeWord
      ? "standby"
      : uiState.phase === "listening" && uiState.followUpRemainingMs > 0
        ? "follow_up"
        : uiState.phase;
  const followUpProgress =
    orbPhase === "follow_up" && uiState.followUpRemainingMs > 0 && followUpTotalMs > 0
      ? Math.min(1, Math.max(0, uiState.followUpRemainingMs / followUpTotalMs))
      : null;

  const phaseLabel =
    uiState.phase === "connecting" ? (
      <T>Connecting</T>
    ) : uiState.phase === "listening" && uiState.standbyWakeWord ? (
      <T>Standby</T>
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
                <h2 className="truncate font-display text-sm font-semibold tracking-tight text-foreground">
                  <T>Orbis Live</T>
                </h2>
                <Badge variant={getPhaseBadgeVariant(uiState.phase)} size="sm">
                  {phaseLabel}
                </Badge>
                {uiState.latencyMs !== null ? (
                  <Badge variant="outline" size="sm">
                    <span className="tabular-nums">
                      <T>
                        <Var>{uiState.latencyMs}</Var> ms
                      </T>
                    </span>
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

        <div className="flex flex-col items-center justify-center gap-3 py-3">
          <div className="flex h-36 items-center justify-center">
            <OrbisVoiceOrb
              size={96}
              phase={orbPhase}
              rmsLevel={clampedLevel}
              active
              followUpProgress={followUpProgress}
              onClick={handleOrbPress}
              ariaLabel={orbAriaLabel}
              buttonRef={orbButtonRef}
            />
          </div>

          <p className="text-center text-xs tracking-normal text-muted-foreground">
            {uiState.phase === "speaking" || uiState.phase === "thinking" ? (
              <T>Tap orb to interrupt</T>
            ) : uiState.followUpRemainingMs > 0 ? (
              <T>Listening for follow-up…</T>
            ) : uiState.phase === "listening" && uiState.standbyWakeWord ? (
              <T>Say “Orbis” followed by your request</T>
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

        {uiState.activeThread && targetEnvironmentId ? (
          <div className="flex justify-center">
            <Button type="button" size="xs" variant="secondary" onClick={handleOpenActiveThread}>
              <T>
                Open <Var>{uiState.activeThread.projectTitle}</Var> thread
              </T>
              <ArrowRightIcon aria-hidden />
            </Button>
          </div>
        ) : null}

        {uiState.pendingApproval ? (
          <Alert
            variant={
              uiState.pendingApproval.risk === "high"
                ? "error"
                : uiState.pendingApproval.risk === "medium"
                  ? "warning"
                  : "info"
            }
            size="compact"
          >
            <ShieldAlertIcon aria-hidden />
            <AlertTitle>
              <T>Approval requested</T>
            </AlertTitle>
            <AlertDescription>{uiState.pendingApproval.summary}</AlertDescription>
            <AlertAction>
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => controllerRef.current?.sendText("yes")}
              >
                <T>Approve</T>
              </Button>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => controllerRef.current?.sendText("cancel")}
              >
                <T>Cancel</T>
              </Button>
            </AlertAction>
          </Alert>
        ) : null}

        {orbisVoice.subtitlesEnabled || uiState.errorMessage ? (
          <div className="space-y-2 rounded-xl border border-border/60 bg-background/60 p-3.5">
            {orbisVoice.subtitlesEnabled && uiState.userSubtitle ? (
              <p className="text-xs leading-relaxed tracking-normal text-muted-foreground">
                <span className="font-medium text-foreground">
                  <T>You:</T>
                </span>{" "}
                {uiState.userSubtitle}
              </p>
            ) : null}

            {orbisVoice.subtitlesEnabled ? (
              <p
                aria-live="polite"
                className="text-sm leading-relaxed tracking-normal text-foreground"
              >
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

        {uiState.phase === "listening" && !uiState.sttAvailable && !uiState.errorMessage ? (
          <Alert variant="info" size="compact">
            <AlertDescription>
              <T>No voice model ready yet. Select one in Settings → Voice or type below.</T>
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button
            type="button"
            size="sm-pill"
            variant={requireWakeWord ? "secondary" : "outline"}
            aria-pressed={requireWakeWord}
            onClick={handleToggleWakeWord}
          >
            <MicIcon aria-hidden />
            <T>Hands-free wake ('Orbis')</T>
          </Button>
          {uiState.followUpRemainingMs > 0 ? (
            <span className="text-xs text-muted-foreground">
              <T>Follow-up active</T>
            </span>
          ) : null}
        </div>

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
      if (payload?.source === "settings-test" || payload?.source === "wake-word") {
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
