import { useAtomValue } from "@effect/atom-react";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { mintMediaTicket } from "@t3tools/client-runtime/state/deviceHubAccess";
import { DEFAULT_SERVER_SETTINGS, ThreadId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { T, useGT, Var } from "gt-react";
import {
  ArrowRightIcon,
  KeyboardIcon,
  MicIcon,
  SendIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { useMergedSettings } from "~/hooks/useSettings";
import { useThreadRouteRef } from "~/hooks/useThreadRouteTarget";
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
import { useQuietThreadShell } from "~/state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "~/state/environments";
import { primaryServerSettingsAtom, serverEnvironment } from "~/state/server";
import { usePreparedConnection } from "~/state/session";
import { buildThreadRouteParams } from "~/threadRoutes";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { OrbisVoiceOrb, type OrbisVoiceOrbPhase } from "./OrbisVoiceOrb";

const ORBIS_OPEN_VOICE_ORB_EVENT = "orbis:open-voice-orb";

const FLOATING_TEXT_SHADOW =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- borderless floating text requires multi-layer text-shadow for legibility on light and dark surfaces
  "[text-shadow:0_1px_12px_rgba(0,0,0,0.92),0_0_3px_rgba(0,0,0,0.98)]";

const MICRO_BUTTON_CLASS =
  // oxlint-disable-next-line shadcn/no-arbitrary-values -- borderless transparent micro-buttons need drop-shadow contrast over arbitrary wallpapers
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/75 transition-opacity hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60 [filter:drop-shadow(0_1px_5px_rgba(0,0,0,0.92))]";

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

function dispatchOpenOrbisEvent(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OrbisVoiceOrbEventDetail>(ORBIS_OPEN_VOICE_ORB_EVENT, {
      detail: { action: "open" },
    }),
  );
}

export function openOrbisVoiceOrb(): void {
  unlockOrbisAudioContext();
  if (typeof window === "undefined") return;
  const triggerVoiceHud = window.desktopBridge?.triggerVoiceHud;
  if (typeof triggerVoiceHud === "function") {
    void triggerVoiceHud("manual")
      .then((handled) => {
        if (!handled) dispatchOpenOrbisEvent();
      })
      .catch(() => {
        dispatchOpenOrbisEvent();
      });
    return;
  }
  dispatchOpenOrbisEvent();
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
  const [showTextInput, setShowTextInput] = useState(false);
  const [draftText, setDraftText] = useState("");

  const controllerRef = useRef<OrbisVoiceController | null>(null);
  const orbButtonRef = useRef<HTMLButtonElement | null>(null);
  const textInputRef = useRef<HTMLInputElement | null>(null);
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the text input or Orbis Live overlay when Escape is pressed
  useEffect(() => {
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (showTextInput) {
          setShowTextInput(false);
          orbButtonRef.current?.focus();
          return;
        }
        onClose();
      }
    };
    window.addEventListener("keydown", handleEscape);
    return () => {
      window.removeEventListener("keydown", handleEscape);
    };
  }, [onClose, showTextInput]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages the active Orbis Live WebSocket and Web Audio controller while the overlay is mounted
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

  const handleToggleTextInput = () => {
    const next = !showTextInput;
    setShowTextInput(next);
    if (next) {
      requestAnimationFrame(() => {
        textInputRef.current?.focus();
      });
    }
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

  const orbAriaLabel =
    uiState.phase === "speaking" || uiState.phase === "thinking"
      ? gt`Interrupt Orbis`
      : uiState.phase === "listening"
        ? gt`Pause microphone`
        : gt`Start listening`;

  const trimmedError = uiState.errorMessage?.trim() ?? "";
  const trimmedUserSubtitle = uiState.userSubtitle.trim();
  const trimmedAssistantSubtitle = uiState.assistantSubtitle.trim();
  const trimmedGreeting = uiState.greeting.trim();
  const activeToolPill =
    uiState.toolPills.find((pill) => pill.status === "running") ??
    uiState.toolPills[uiState.toolPills.length - 1] ??
    null;
  const activeToolLabel = activeToolPill?.label.trim() ?? "";

  const phaseStatusText =
    uiState.phase === "connecting" ? (
      <T>Connecting</T>
    ) : uiState.phase === "listening" && uiState.standbyWakeWord ? (
      <T>Standby</T>
    ) : uiState.phase === "listening" && uiState.followUpRemainingMs > 0 ? (
      <T>Listening for follow-up…</T>
    ) : uiState.phase === "listening" ? (
      <T>Listening</T>
    ) : uiState.phase === "thinking" ? (
      <T>Thinking</T>
    ) : uiState.phase === "speaking" ? (
      <T>Speaking</T>
    ) : uiState.phase === "error" ? (
      <T>Voice unavailable</T>
    ) : (
      <T>Paused</T>
    );

  const primaryLine =
    orbisVoice.subtitlesEnabled && trimmedAssistantSubtitle.length > 0
      ? trimmedAssistantSubtitle
      : activeToolLabel.length > 0 && trimmedAssistantSubtitle.length === 0
        ? activeToolLabel
        : orbisVoice.subtitlesEnabled &&
            trimmedGreeting.length > 0 &&
            uiState.activeTurnId === 0 &&
            uiState.phase !== "connecting" &&
            !uiState.standbyWakeWord
          ? trimmedGreeting
          : phaseStatusText;

  const muteLabel = muted ? gt`Unmute Orbis voice reply` : gt`Mute Orbis voice reply`;
  const wakeWordLabel = gt`Hands-free wake ('Orbis')`;
  const keyboardLabel = gt`Type a message`;
  const closeLabel = gt`Close Orbis Live`;

  return (
    <div
      role="region"
      aria-label={gt`Orbis Live`}
      className="pointer-events-none fixed inset-x-0 top-5 z-110 flex flex-col items-center gap-2 bg-transparent px-4 font-display select-none [-webkit-app-region:no-drag]"
    >
      <div className="group pointer-events-auto relative flex items-center justify-center">
        <div className="absolute right-full mr-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
          <SharedTooltipTrigger
            label={muteLabel}
            side="bottom"
            render={
              <button
                type="button"
                aria-label={muteLabel}
                aria-pressed={muted}
                onClick={handleToggleMute}
                className={MICRO_BUTTON_CLASS}
              >
                {muted ? (
                  <VolumeXIcon className="size-3.5" aria-hidden />
                ) : (
                  <Volume2Icon className="size-3.5" aria-hidden />
                )}
              </button>
            }
          />
          <SharedTooltipTrigger
            label={wakeWordLabel}
            side="bottom"
            render={
              <button
                type="button"
                aria-label={wakeWordLabel}
                aria-pressed={requireWakeWord}
                onClick={handleToggleWakeWord}
                className={cn(MICRO_BUTTON_CLASS, requireWakeWord && "text-info hover:text-white")}
              >
                <MicIcon className="size-3.5" aria-hidden />
              </button>
            }
          />
        </div>

        <OrbisVoiceOrb
          size={76}
          phase={orbPhase}
          rmsLevel={clampedLevel}
          active
          followUpProgress={followUpProgress}
          onClick={handleOrbPress}
          ariaLabel={orbAriaLabel}
          buttonRef={orbButtonRef}
        />

        <div className="absolute left-full ml-2 flex items-center gap-1 opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 motion-reduce:transition-none">
          <SharedTooltipTrigger
            label={keyboardLabel}
            side="bottom"
            render={
              <button
                type="button"
                aria-label={keyboardLabel}
                aria-pressed={showTextInput}
                aria-expanded={showTextInput}
                onClick={handleToggleTextInput}
                className={cn(MICRO_BUTTON_CLASS, showTextInput && "text-white")}
              >
                <KeyboardIcon className="size-3.5" aria-hidden />
              </button>
            }
          />
          <SharedTooltipTrigger
            label={closeLabel}
            side="bottom"
            render={
              <button
                type="button"
                aria-label={closeLabel}
                onClick={onClose}
                className={MICRO_BUTTON_CLASS}
              >
                <XIcon className="size-3.5" aria-hidden />
              </button>
            }
          />
        </div>
      </div>

      <div className="pointer-events-auto flex max-w-[340px] flex-col items-center gap-0.5 bg-transparent text-center">
        {orbisVoice.subtitlesEnabled && trimmedUserSubtitle.length > 0 ? (
          <p
            className={cn(
              "max-w-[310px] truncate text-2xs leading-tight text-white/75",
              FLOATING_TEXT_SHADOW,
            )}
          >
            {trimmedUserSubtitle}
          </p>
        ) : null}

        {trimmedError.length > 0 ? (
          <p
            aria-live="polite"
            className={cn(
              "line-clamp-3 text-sm leading-snug font-medium tracking-tight text-error",
              FLOATING_TEXT_SHADOW,
            )}
          >
            {trimmedError}
          </p>
        ) : (
          <p
            aria-live="polite"
            className={cn(
              "line-clamp-3 text-sm leading-snug font-medium tracking-tight text-white",
              FLOATING_TEXT_SHADOW,
            )}
          >
            {primaryLine}
          </p>
        )}

        {uiState.phase === "listening" && !uiState.sttAvailable && trimmedError.length === 0 ? (
          <p className={cn("mt-0.5 text-2xs leading-tight text-white/75", FLOATING_TEXT_SHADOW)}>
            <T>No voice model ready yet. Select one in Settings → Voice or type below.</T>
          </p>
        ) : null}

        {uiState.activeThread && targetEnvironmentId ? (
          <button
            type="button"
            onClick={handleOpenActiveThread}
            className={cn(
              "mt-1 inline-flex cursor-pointer items-center gap-1 border-0 bg-transparent text-2xs font-medium text-white/90 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60",
              FLOATING_TEXT_SHADOW,
            )}
          >
            <T>
              Open <Var>{uiState.activeThread.projectTitle}</Var> thread
            </T>
            <ArrowRightIcon className="size-3" aria-hidden />
          </button>
        ) : null}

        {uiState.pendingApproval ? (
          <div className="mt-1.5 flex max-w-[320px] flex-col items-center gap-1 bg-transparent text-center">
            <p
              className={cn(
                "text-xs leading-snug font-medium",
                uiState.pendingApproval.risk === "high"
                  ? "text-error"
                  : uiState.pendingApproval.risk === "medium"
                    ? "text-warning"
                    : "text-white/90",
                FLOATING_TEXT_SHADOW,
              )}
            >
              {uiState.pendingApproval.summary}
            </p>
            <div className="flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => controllerRef.current?.sendText("yes")}
                className={cn(
                  "cursor-pointer border-0 bg-transparent text-xs font-semibold text-info hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60",
                  FLOATING_TEXT_SHADOW,
                )}
              >
                <T>Approve</T>
              </button>
              <button
                type="button"
                onClick={() => controllerRef.current?.sendText("cancel")}
                className={cn(
                  "cursor-pointer border-0 bg-transparent text-xs font-medium text-white/75 hover:text-white hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60",
                  FLOATING_TEXT_SHADOW,
                )}
              >
                <T>Cancel</T>
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {showTextInput ? (
        <form
          onSubmit={handleSendText}
          className="pointer-events-auto mt-1 flex w-64 items-center gap-1 rounded-full border border-white/15 bg-black/55 px-2.5 py-0.5 text-white shadow-lg backdrop-blur-md"
        >
          <div className="min-w-0 flex-1">
            <Input
              ref={textInputRef}
              unstyled
              size="compact"
              value={draftText}
              aria-label={gt`Message Orbis`}
              placeholder={gt`Type a message to Orbis…`}
              autoComplete="off"
              onChange={(event) => setDraftText(event.target.value)}
            />
          </div>
          <button
            type="submit"
            disabled={draftText.trim().length === 0}
            aria-label={gt`Send`}
            className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 bg-transparent text-white/80 transition-colors hover:text-white disabled:cursor-default disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/60"
          >
            <SendIcon className="size-3.5" aria-hidden />
          </button>
        </form>
      ) : null}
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
