import { getEnvironmentSpeechStreamUrl } from "@t3tools/client-runtime/voice-input";
import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  ORBIS_VOICE_MAX_AUDIO_BYTES,
  ORBIS_VOICE_WS_PATH,
  OrbisVoiceServerEvent,
  type EnvironmentId,
  type OrbisVoicePhase,
} from "@t3tools/contracts";
import { decodeTurnAudioFrame } from "@t3tools/shared/orbisVoice";
import { requireOptionalNativeModule } from "expo";
import {
  AudioModule,
  RecordingPresets,
  createAudioPlayer,
  requestRecordingPermissionsAsync,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import { File, Paths } from "expo-file-system";
import * as Haptics from "expo-haptics";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, View } from "react-native";
import Animated, {
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppTextInput, AppText as Text } from "../../components/ui/AppText";
import { ErrorBanner } from "../../components/ui/ErrorBanner";
import { IconButton } from "../../components/ui/IconButton";
import {
  acquireAudioSession,
  activateAudioSession,
  disposeAudioPlayer,
  pauseAudioPlayer,
  releaseAudioSession,
} from "../../lib/audioSession";
import { cn } from "../../lib/cn";
import { useEnvironments } from "../../state/environments";
import { usePreparedConnection } from "../../state/session";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { runSpeech } from "./voiceDestination";

const decodeOrbisVoiceServerEvent = Schema.decodeUnknownOption(OrbisVoiceServerEvent);

const { ios: IOS_RECORDING_OPTIONS, android: ANDROID_RECORDING_OPTIONS } =
  RecordingPresets.HIGH_QUALITY;
const RECORDING_OPTIONS = {
  extension: RecordingPresets.HIGH_QUALITY.extension,
  sampleRate: RecordingPresets.HIGH_QUALITY.sampleRate,
  numberOfChannels: RecordingPresets.HIGH_QUALITY.numberOfChannels,
  bitRate: RecordingPresets.HIGH_QUALITY.bitRate,
  ...(Platform.OS === "ios" ? IOS_RECORDING_OPTIONS : ANDROID_RECORDING_OPTIONS),
};

const nativeVoiceModule = requireOptionalNativeModule<{
  decodeRecording?: (uri: string) => Promise<Uint8Array>;
}>("T3VoiceTranscription");

interface OrbisToolPill {
  readonly id: string;
  readonly label: string;
  readonly status: "running" | "done" | "error";
}

interface OrbisAgentThread {
  readonly projectId: string;
  readonly threadId: string;
  readonly projectTitle: string;
}

interface OrbisApprovalPrompt {
  readonly turnId: number;
  readonly requestId: string;
  readonly summary: string;
  readonly risk: "low" | "medium" | "high";
}

interface QueuedAudioChunk {
  readonly turnId: number;
  readonly seq: number;
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

export interface OrbisVoiceOrbModalProps {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly environmentId?: EnvironmentId | null;
}

function audioExtensionForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("wav") || lower.includes("pcm") || lower.includes("l16")) return ".wav";
  if (lower.includes("ogg") || lower.includes("opus")) return ".ogg";
  if (lower.includes("mp4") || lower.includes("m4a") || lower.includes("aac")) return ".m4a";
  return ".mp3";
}

function wrapPcm16AsWav(pcm16: Uint8Array, sampleRate = 24_000): Uint8Array {
  const wav = new Uint8Array(44 + pcm16.byteLength);
  const view = new DataView(wav.buffer);
  const writeAscii = (offset: number, text: string) => {
    for (let i = 0; i < text.length; i += 1) {
      view.setUint8(offset + i, text.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + pcm16.byteLength, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, pcm16.byteLength, true);
  wav.set(pcm16, 44);
  return wav;
}

function parsePcmSampleRate(mimeType: string): number {
  const match = /rate=(\d+)/i.exec(mimeType);
  if (!match) return 24_000;
  const parsed = Number(match[1]);
  return Number.isFinite(parsed) && parsed >= 8_000 && parsed <= 96_000 ? parsed : 24_000;
}

function isPcmMimeType(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return lower.includes("audio/pcm") || lower.includes("audio/l16");
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

async function resolveOrbisVoiceWsUrl(
  prepared: PreparedConnection,
  signal: AbortSignal,
): Promise<string> {
  if (prepared.httpAuthorization !== null) {
    const speechUrl = await runSpeech(getEnvironmentSpeechStreamUrl(prepared), signal);
    const url = new URL(speechUrl);
    url.pathname = ORBIS_VOICE_WS_PATH;
    return url.toString();
  }
  const url = new URL(prepared.socketUrl);
  url.pathname = ORBIS_VOICE_WS_PATH;
  url.search = "";
  return url.toString();
}

async function stopAndReadRecordedAudio(
  recorder: InstanceType<typeof AudioModule.AudioRecorder>,
): Promise<{
  readonly payload: Uint8Array;
  readonly mimeType: string;
  readonly sampleRate: number;
} | null> {
  await recorder.stop();
  const uri = recorder.getStatus().url;
  if (!uri) return null;

  try {
    if (typeof nativeVoiceModule?.decodeRecording === "function") {
      const payload = await nativeVoiceModule.decodeRecording(uri);
      return { payload, mimeType: "audio/pcm", sampleRate: 16_000 };
    }
    const bytes = await new File(uri).arrayBuffer();
    return {
      payload: new Uint8Array(bytes),
      mimeType: "audio/mp4",
      sampleRate: RECORDING_OPTIONS.sampleRate,
    };
  } finally {
    try {
      new File(uri).delete();
    } catch {
      // Ignore temp recording deletion failure.
    }
  }
}

async function startRecordedAudio(): Promise<
  | { readonly ok: true; readonly recorder: InstanceType<typeof AudioModule.AudioRecorder> }
  | { readonly ok: false; readonly reason: "permission-denied" }
> {
  const permission = await requestRecordingPermissionsAsync();
  if (!permission.granted) {
    return { ok: false, reason: "permission-denied" };
  }
  const recorder = new AudioModule.AudioRecorder(RECORDING_OPTIONS);
  await recorder.prepareToRecordAsync();
  recorder.record();
  return { ok: true, recorder };
}

function createOrbisAudioPlayback() {
  let disposed = false;
  let muted = false;
  let activeTurnId = 0;
  let cancelledTurnId = -1;
  let mimeType = "audio/mpeg";
  let seq = 0;
  let stopGeneration = 0;
  let playing = false;
  let queue: Array<QueuedAudioChunk> = [];
  let player: AudioPlayer | null = null;
  let playerSub: { remove(): void } | null = null;
  let currentFile: File | null = null;
  let onDrainIdle: (() => void) | null = null;

  const cleanupCurrentFile = () => {
    const file = currentFile;
    currentFile = null;
    if (!file) return;
    try {
      file.delete();
    } catch {
      // Ignore temp file cleanup errors.
    }
  };

  const stopImmediate = () => {
    stopGeneration += 1;
    queue = [];
    playing = false;
    if (player) {
      try {
        pauseAudioPlayer(player);
      } catch {
        // Native player may already be released.
      }
    }
    cleanupCurrentFile();
  };

  const drain = async () => {
    if (disposed || playing || muted) return;
    const drainGeneration = stopGeneration;
    while (queue.length > 0) {
      if (disposed || muted || drainGeneration !== stopGeneration) return;
      const next = queue.shift();
      if (!next) break;
      if (next.turnId <= cancelledTurnId || next.turnId < activeTurnId) {
        continue;
      }
      playing = true;
      try {
        const ext = audioExtensionForMime(next.mimeType);
        const bytes = isPcmMimeType(next.mimeType)
          ? wrapPcm16AsWav(next.bytes, parsePcmSampleRate(next.mimeType))
          : next.bytes;
        const file = new File(Paths.cache, "orbis-voice", `chunk-${next.turnId}-${next.seq}${ext}`);
        file.create({ intermediates: true, overwrite: true });
        await file.write(bytes);
        if (
          disposed ||
          muted ||
          drainGeneration !== stopGeneration ||
          next.turnId <= cancelledTurnId ||
          next.turnId < activeTurnId
        ) {
          try {
            file.delete();
          } catch {
            // Ignore cleanup failure.
          }
          if (drainGeneration !== stopGeneration) return;
          playing = false;
          continue;
        }
        if (!player) {
          player = createAudioPlayer(null, { updateInterval: 100 });
          playerSub = player.addListener("playbackStatusUpdate", (status: AudioStatus) => {
            if (status.didJustFinish || status.error) {
              playing = false;
              cleanupCurrentFile();
              void drain();
            }
          });
        }
        cleanupCurrentFile();
        currentFile = file;
        player.replace({ uri: file.uri });
        player.play();
        return;
      } catch {
        // Degrade gracefully to live subtitles if playback is unsupported in the runtime.
        playing = false;
        cleanupCurrentFile();
      }
    }
    if (
      !disposed &&
      !muted &&
      drainGeneration === stopGeneration &&
      !playing &&
      queue.length === 0
    ) {
      onDrainIdle?.();
    }
  };

  return {
    setMuted(nextMuted: boolean) {
      muted = nextMuted;
      if (nextMuted) stopImmediate();
    },
    setActiveTurnId(turnId: number) {
      activeTurnId = Math.max(activeTurnId, turnId);
    },
    setCancelledTurnId(turnId: number) {
      cancelledTurnId = Math.max(cancelledTurnId, turnId);
    },
    setMimeType(nextMimeType: string) {
      mimeType = nextMimeType;
    },
    setOnDrainIdle(listener: (() => void) | null) {
      onDrainIdle = listener;
    },
    isIdle() {
      return !playing && queue.length === 0;
    },
    enqueue(turnId: number, bytes: Uint8Array) {
      if (disposed || muted || bytes.byteLength === 0) return;
      if (turnId <= cancelledTurnId || turnId < activeTurnId) return;
      seq += 1;
      queue.push({ turnId, seq, bytes, mimeType });
      void drain();
    },
    stopImmediate,
    dispose() {
      disposed = true;
      onDrainIdle = null;
      stopImmediate();
      playerSub?.remove();
      playerSub = null;
      if (player) {
        disposeAudioPlayer(player);
        player = null;
      }
    },
  };
}

export function OrbisVoiceOrbModal(props: OrbisVoiceOrbModalProps) {
  if (!props.visible) return null;
  return (
    <OrbisVoiceOrbModalContent
      onClose={props.onClose}
      environmentId={props.environmentId ?? null}
    />
  );
}

function OrbisVoiceOrbModalContent(props: {
  readonly onClose: () => void;
  readonly environmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const reducedMotion = useReducedMotion();
  const selectDetail = useSelectWorkspaceDetail();
  const { environments } = useEnvironments();

  const targetEnvironment =
    (props.environmentId
      ? environments.find((env) => env.environmentId === props.environmentId)
      : undefined) ??
    environments.find((env) => env.connection.phase === "connected") ??
    environments[0] ??
    null;

  const isEnvironmentConnected = targetEnvironment?.connection.phase === "connected";
  const preparedOption = usePreparedConnection(targetEnvironment?.environmentId ?? null);
  const prepared = Option.getOrNull(preparedOption);

  const [phase, setPhase] = useState<OrbisVoicePhase>("connecting");
  const [resolvedMode, setResolvedMode] = useState<string | null>(null);
  const [sttAvailable, setSttAvailable] = useState(false);
  const [userTranscript, setUserTranscript] = useState("");
  const [userTranscriptFinal, setUserTranscriptFinal] = useState(true);
  const [assistantText, setAssistantText] = useState("");
  const [toolPills, setToolPills] = useState<ReadonlyArray<OrbisToolPill>>([]);
  const [agentThread, setAgentThread] = useState<OrbisAgentThread | null>(null);
  const [approvalPrompt, setApprovalPrompt] = useState<OrbisApprovalPrompt | null>(null);
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [muted, setMuted] = useState(false);
  const [draftText, setDraftText] = useState("");
  const [recording, setRecording] = useState(false);
  const [socketOpen, setSocketOpen] = useState(false);

  const [playback] = useState(createOrbisAudioPlayback);
  const socketRef = useRef<WebSocket | null>(null);
  const activeTurnIdRef = useRef(0);
  const assistantTurnIdRef = useRef(-1);
  const cancelledTurnIdRef = useRef(-1);
  const mutedRef = useRef(muted);
  const sttAvailableRef = useRef(sttAvailable);
  const recordingRef = useRef(recording);
  const recordingStartInFlightRef = useRef(false);
  const manuallyDismissedRef = useRef(false);
  const unmountedRef = useRef(false);
  const pendingFollowUpMsRef = useRef(0);
  const deferredListeningTurnIdRef = useRef<number | null>(null);
  const recorderRef = useRef<InstanceType<typeof AudioModule.AudioRecorder> | null>(null);
  const reconnectRef = useRef<(() => void) | null>(null);

  const startListeningRecording = async () => {
    if (
      unmountedRef.current ||
      manuallyDismissedRef.current ||
      recordingRef.current ||
      recorderRef.current ||
      recordingStartInFlightRef.current
    ) {
      return;
    }
    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    recordingStartInFlightRef.current = true;
    const started = await startRecordedAudio().catch((error: unknown) => {
      if (!unmountedRef.current && !manuallyDismissedRef.current) {
        setErrorMessage(
          error instanceof Error ? error.message : gt`Could not start microphone recording.`,
        );
      }
      return null;
    });
    recordingStartInFlightRef.current = false;
    if (!started) {
      recorderRef.current = null;
      recordingRef.current = false;
      if (!unmountedRef.current) {
        setRecording(false);
      }
      return;
    }
    if (!started.ok) {
      if (!unmountedRef.current && !manuallyDismissedRef.current) {
        setErrorMessage(gt`Allow microphone access in Settings to speak with Orbis.`);
      }
      return;
    }
    if (unmountedRef.current || manuallyDismissedRef.current) {
      void started.recorder.stop().catch(() => {});
      return;
    }
    recorderRef.current = started.recorder;
    recordingRef.current = true;
    setRecording(true);
    setPhase("listening");
  };

  const handlePlaybackDrainIdle = useEffectEvent(() => {
    if (unmountedRef.current) return;
    if (deferredListeningTurnIdRef.current !== null) {
      deferredListeningTurnIdRef.current = null;
      setPhase((current) => (current === "speaking" ? "listening" : current));
    }
    if (
      pendingFollowUpMsRef.current > 0 &&
      !manuallyDismissedRef.current &&
      !mutedRef.current &&
      !recordingRef.current &&
      !recorderRef.current &&
      !recordingStartInFlightRef.current &&
      socketRef.current?.readyState === WebSocket.OPEN &&
      (sttAvailableRef.current || typeof nativeVoiceModule?.decodeRecording === "function")
    ) {
      pendingFollowUpMsRef.current = 0;
      void Haptics.selectionAsync().catch(() => {});
      void startListeningRecording();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to playback drain events for deferred listening and hands-free follow-up
  useEffect(() => {
    playback.setOnDrainIdle(() => {
      handlePlaybackDrainIdle();
    });
    return () => {
      playback.setOnDrainIdle(null);
    };
  }, [playback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- disposes audio player and recorder resources when the modal closes
  useEffect(() => {
    return () => {
      unmountedRef.current = true;
      pendingFollowUpMsRef.current = 0;
      deferredListeningTurnIdRef.current = null;
      playback.dispose();
      const activeRecorder = recorderRef.current;
      recorderRef.current = null;
      recordingRef.current = false;
      if (activeRecorder) {
        void activeRecorder.stop().catch(() => {});
      }
    };
  }, [playback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps playback mute state synced without recreating the WebSocket
  useEffect(() => {
    mutedRef.current = muted;
    playback.setMuted(muted);
  }, [muted, playback]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps STT availability synced for async playback drain callbacks
  useEffect(() => {
    sttAvailableRef.current = sttAvailable;
  }, [sttAvailable]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- acquires and releases the shared duplex audio session while the modal is open
  useEffect(() => {
    const token = acquireAudioSession("duplex", () => {
      playback.stopImmediate();
    });
    void activateAudioSession(token, { allowBluetoothRecording: true }).catch(() => {});
    return () => {
      playback.stopImmediate();
      void releaseAudioSession(token).catch(() => {});
    };
  }, [playback]);

  const handleSocketConnectError = useEffectEvent((message?: string) => {
    setSocketOpen(false);
    setPhase("error");
    setErrorMessage(message ?? gt`Could not connect to Orbis Live on this environment.`);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- manages the live WebSocket lifecycle for the connected environment
  useEffect(() => {
    if (!targetEnvironment || !isEnvironmentConnected || !prepared) {
      reconnectRef.current = null;
      return;
    }

    let disposed = false;
    let activeAbort: AbortController | null = null;
    let activeSocket: WebSocket | null = null;

    const cleanupConnection = () => {
      activeAbort?.abort();
      activeAbort = null;
      if (activeSocket) {
        if (activeSocket.readyState === WebSocket.OPEN) {
          try {
            activeSocket.send(JSON.stringify({ type: "stop" }));
          } catch {
            // Ignore close-time send failure.
          }
        }
        try {
          activeSocket.close(1000, "closed");
        } catch {
          // Ignore close error.
        }
        if (socketRef.current === activeSocket) {
          socketRef.current = null;
        }
        activeSocket = null;
      }
    };

    const connect = () => {
      if (disposed) return;
      cleanupConnection();
      const abortController = new AbortController();
      activeAbort = abortController;

      void resolveOrbisVoiceWsUrl(prepared, abortController.signal)
        .then((wsUrl) => {
          if (disposed || abortController.signal.aborted) return;
          const ws = new WebSocket(wsUrl);
          ws.binaryType = "arraybuffer";
          activeSocket = ws;
          socketRef.current = ws;

          ws.addEventListener("open", () => {
            if (disposed || socketRef.current !== ws) return;
            setSocketOpen(true);
            setErrorMessage(null);
            ws.send(
              JSON.stringify({
                type: "start",
                language: "auto",
                mode: "auto",
                voiceReply: !mutedRef.current,
              }),
            );
          });

          ws.addEventListener("message", (event) => {
            if (disposed || socketRef.current !== ws) return;
            if (typeof event.data === "string") {
              let raw: unknown;
              try {
                raw = JSON.parse(event.data);
              } catch {
                return;
              }
              const parsed = decodeOrbisVoiceServerEvent(raw);
              if (Option.isNone(parsed)) return;
              const msgEvent = parsed.value;
              switch (msgEvent.type) {
                case "ready":
                  setResolvedMode(msgEvent.resolvedMode);
                  setSttAvailable(msgEvent.sttAvailable);
                  sttAvailableRef.current = msgEvent.sttAvailable;
                  setPhase("listening");
                  if (msgEvent.greeting.trim().length > 0) {
                    setAssistantText(msgEvent.greeting);
                  }
                  break;
                case "state":
                  if (msgEvent.turnId >= cancelledTurnIdRef.current) {
                    activeTurnIdRef.current = Math.max(activeTurnIdRef.current, msgEvent.turnId);
                    playback.setActiveTurnId(activeTurnIdRef.current);
                    if (msgEvent.phase === "listening" && !playback.isIdle()) {
                      deferredListeningTurnIdRef.current = msgEvent.turnId;
                    } else {
                      deferredListeningTurnIdRef.current = null;
                      setPhase(msgEvent.phase);
                    }
                  }
                  break;
                case "user_transcript":
                  if (msgEvent.turnId >= activeTurnIdRef.current) {
                    activeTurnIdRef.current = msgEvent.turnId;
                    playback.setActiveTurnId(msgEvent.turnId);
                    setUserTranscript(msgEvent.text);
                    setUserTranscriptFinal(msgEvent.final);
                  }
                  break;
                case "assistant_delta":
                  if (
                    msgEvent.turnId > cancelledTurnIdRef.current &&
                    msgEvent.turnId >= activeTurnIdRef.current
                  ) {
                    activeTurnIdRef.current = msgEvent.turnId;
                    playback.setActiveTurnId(msgEvent.turnId);
                    if (assistantTurnIdRef.current !== msgEvent.turnId) {
                      assistantTurnIdRef.current = msgEvent.turnId;
                      setAssistantText(msgEvent.text);
                    } else {
                      setAssistantText((prev) => `${prev}${msgEvent.text}`);
                    }
                  }
                  break;
                case "tool_pill":
                  if (msgEvent.turnId > cancelledTurnIdRef.current) {
                    const pillId = `${msgEvent.turnId}:${msgEvent.label}`;
                    setToolPills((prev) => {
                      const existingIndex = prev.findIndex((item) => item.id === pillId);
                      const updated: OrbisToolPill = {
                        id: pillId,
                        label: msgEvent.label,
                        status: msgEvent.status,
                      };
                      if (existingIndex === -1) {
                        return [...prev.slice(-3), updated];
                      }
                      return prev.map((item, idx) => (idx === existingIndex ? updated : item));
                    });
                  }
                  break;
                case "audio_meta":
                  playback.setMimeType(msgEvent.mimeType);
                  break;
                case "turn_done":
                  if (msgEvent.turnId >= activeTurnIdRef.current) {
                    setLatencyMs(msgEvent.latencyMs);
                  }
                  break;
                case "follow_up_window":
                  if (
                    msgEvent.turnId > cancelledTurnIdRef.current &&
                    msgEvent.turnId >= activeTurnIdRef.current
                  ) {
                    if (
                      msgEvent.durationMs > 0 &&
                      !mutedRef.current &&
                      !manuallyDismissedRef.current
                    ) {
                      pendingFollowUpMsRef.current = msgEvent.durationMs;
                      if (playback.isIdle()) {
                        handlePlaybackDrainIdle();
                      }
                    } else {
                      pendingFollowUpMsRef.current = 0;
                    }
                  }
                  break;
                case "agent_thread":
                  if (msgEvent.turnId > cancelledTurnIdRef.current) {
                    setAgentThread({
                      projectId: msgEvent.projectId,
                      threadId: msgEvent.threadId,
                      projectTitle: msgEvent.projectTitle,
                    });
                  }
                  break;
                case "approval_prompt":
                  if (msgEvent.turnId > cancelledTurnIdRef.current) {
                    setApprovalPrompt({
                      turnId: msgEvent.turnId,
                      requestId: msgEvent.requestId,
                      summary: msgEvent.summary,
                      risk: msgEvent.risk,
                    });
                  }
                  break;
                case "error":
                  pendingFollowUpMsRef.current = 0;
                  deferredListeningTurnIdRef.current = null;
                  setErrorMessage(msgEvent.message);
                  setPhase("error");
                  break;
              }
              return;
            }

            const frameBytes = toUint8Array(event.data);
            if (!frameBytes) return;
            const decoded = decodeTurnAudioFrame(frameBytes);
            if (!decoded) return;
            playback.enqueue(decoded.turnId, decoded.payload);
          });

          ws.addEventListener("error", () => {
            if (disposed || socketRef.current !== ws) return;
            handleSocketConnectError();
          });

          ws.addEventListener("close", () => {
            if (disposed || socketRef.current !== ws) return;
            socketRef.current = null;
            pendingFollowUpMsRef.current = 0;
            deferredListeningTurnIdRef.current = null;
            setSocketOpen(false);
            setPhase((current) => (current === "error" ? "error" : "idle"));
          });
        })
        .catch((error) => {
          if (disposed || abortController.signal.aborted) return;
          handleSocketConnectError(error instanceof Error ? error.message : undefined);
        });
    };

    reconnectRef.current = () => {
      setPhase("connecting");
      setErrorMessage(null);
      setSocketOpen(false);
      connect();
    };
    connect();

    return () => {
      disposed = true;
      reconnectRef.current = null;
      cleanupConnection();
    };
  }, [targetEnvironment, isEnvironmentConnected, prepared, playback]);

  const effectiveSocketOpen = Boolean(
    targetEnvironment && isEnvironmentConnected && prepared && socketOpen,
  );
  const displayPhase: OrbisVoicePhase = !targetEnvironment
    ? "error"
    : !isEnvironmentConnected || !prepared
      ? "idle"
      : phase;

  const outerRingScale = useSharedValue(1);
  const outerRingOpacity = useSharedValue(0.14);
  const haloScale = useSharedValue(1);
  const haloOpacity = useSharedValue(0.3);
  const coreScale = useSharedValue(1);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drives Reanimated UI-thread scale and opacity from the Orbis phase
  useEffect(() => {
    if (reducedMotion || displayPhase === "idle" || displayPhase === "error") {
      outerRingScale.value = withTiming(1, { duration: 180, reduceMotion: ReduceMotion.System });
      outerRingOpacity.value = withTiming(displayPhase === "error" ? 0.18 : 0.12, {
        duration: 180,
        reduceMotion: ReduceMotion.System,
      });
      haloScale.value = withTiming(1, { duration: 180, reduceMotion: ReduceMotion.System });
      haloOpacity.value = withTiming(displayPhase === "error" ? 0.28 : 0.2, {
        duration: 180,
        reduceMotion: ReduceMotion.System,
      });
      coreScale.value = withTiming(1, { duration: 180, reduceMotion: ReduceMotion.System });
      return;
    }

    if (displayPhase === "speaking") {
      outerRingScale.value = withRepeat(
        withTiming(1.32, {
          duration: 680,
          easing: Easing.inOut(Easing.sin),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      outerRingOpacity.value = withRepeat(
        withTiming(0.28, {
          duration: 680,
          easing: Easing.inOut(Easing.sin),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      haloScale.value = withRepeat(
        withTiming(1.18, {
          duration: 680,
          easing: Easing.inOut(Easing.sin),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      haloOpacity.value = withRepeat(
        withTiming(0.55, {
          duration: 680,
          easing: Easing.inOut(Easing.sin),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      coreScale.value = withRepeat(
        withTiming(1.06, {
          duration: 680,
          easing: Easing.inOut(Easing.sin),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      return;
    }

    if (displayPhase === "thinking") {
      outerRingScale.value = withRepeat(
        withTiming(1.2, {
          duration: 520,
          easing: Easing.inOut(Easing.quad),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      outerRingOpacity.value = withRepeat(
        withTiming(0.24, {
          duration: 520,
          easing: Easing.inOut(Easing.quad),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      haloScale.value = withRepeat(
        withTiming(1.1, {
          duration: 520,
          easing: Easing.inOut(Easing.quad),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      haloOpacity.value = withRepeat(
        withTiming(0.45, {
          duration: 520,
          easing: Easing.inOut(Easing.quad),
          reduceMotion: ReduceMotion.System,
        }),
        -1,
        true,
      );
      coreScale.value = withTiming(0.96, { duration: 220, reduceMotion: ReduceMotion.System });
      return;
    }

    outerRingScale.value = withRepeat(
      withTiming(1.18, {
        duration: 1400,
        easing: Easing.inOut(Easing.sin),
        reduceMotion: ReduceMotion.System,
      }),
      -1,
      true,
    );
    outerRingOpacity.value = withRepeat(
      withTiming(0.2, {
        duration: 1400,
        easing: Easing.inOut(Easing.sin),
        reduceMotion: ReduceMotion.System,
      }),
      -1,
      true,
    );
    haloScale.value = withRepeat(
      withTiming(1.09, {
        duration: 1400,
        easing: Easing.inOut(Easing.sin),
        reduceMotion: ReduceMotion.System,
      }),
      -1,
      true,
    );
    haloOpacity.value = withRepeat(
      withTiming(0.38, {
        duration: 1400,
        easing: Easing.inOut(Easing.sin),
        reduceMotion: ReduceMotion.System,
      }),
      -1,
      true,
    );
    coreScale.value = withRepeat(
      withTiming(1.02, {
        duration: 1400,
        easing: Easing.inOut(Easing.sin),
        reduceMotion: ReduceMotion.System,
      }),
      -1,
      true,
    );
  }, [
    displayPhase,
    reducedMotion,
    outerRingScale,
    outerRingOpacity,
    haloScale,
    haloOpacity,
    coreScale,
  ]);

  const outerRingAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: outerRingScale.value }],
    opacity: outerRingOpacity.value,
  }));

  const haloAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: haloScale.value }],
    opacity: haloOpacity.value,
  }));

  const coreAnimatedStyle = useAnimatedStyle(() => ({
    transform: [{ scale: coreScale.value }],
  }));

  const triggerBargeIn = () => {
    pendingFollowUpMsRef.current = 0;
    deferredListeningTurnIdRef.current = null;
    const turnId = activeTurnIdRef.current;
    cancelledTurnIdRef.current = Math.max(cancelledTurnIdRef.current, turnId);
    playback.setCancelledTurnId(turnId);
    playback.stopImmediate();
    const ws = socketRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "barge_in", turnId }));
    }
    if (displayPhase === "speaking" || displayPhase === "thinking") {
      setPhase("listening");
    }
    void Haptics.selectionAsync().catch(() => {});
  };

  const stopAndSubmitRecording = async () => {
    pendingFollowUpMsRef.current = 0;
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;
    recordingRef.current = false;
    setRecording(false);
    if (!activeRecorder) return;

    const recorded = await stopAndReadRecordedAudio(activeRecorder).catch((error: unknown) => {
      if (!unmountedRef.current && !manuallyDismissedRef.current) {
        setErrorMessage(
          error instanceof Error ? error.message : gt`Could not send recorded audio.`,
        );
      }
      return undefined;
    });
    if (!recorded || unmountedRef.current || manuallyDismissedRef.current) return;

    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    if (
      recorded.payload.byteLength === 0 ||
      recorded.payload.byteLength > ORBIS_VOICE_MAX_AUDIO_BYTES
    ) {
      setErrorMessage(gt`Recorded audio was empty or exceeded the size limit.`);
      return;
    }

    playback.stopImmediate();
    const nextTurnId = activeTurnIdRef.current + 1;
    activeTurnIdRef.current = nextTurnId;
    playback.setActiveTurnId(nextTurnId);
    assistantTurnIdRef.current = -1;
    setAssistantText("");
    setToolPills([]);
    setApprovalPrompt(null);
    setErrorMessage(null);
    setPhase("thinking");

    ws.send(recorded.payload);
    ws.send(
      JSON.stringify({
        type: "audio_commit",
        turnId: nextTurnId,
        sampleRate: recorded.sampleRate,
        mimeType: recorded.mimeType,
      }),
    );
  };

  const handleOrbPress = () => {
    if (!targetEnvironment || !isEnvironmentConnected) return;
    if (!effectiveSocketOpen && displayPhase !== "connecting") {
      reconnectRef.current?.();
      return;
    }
    if (recordingRef.current) {
      void stopAndSubmitRecording();
      return;
    }
    if (displayPhase === "speaking") {
      triggerBargeIn();
      void startListeningRecording();
      return;
    }
    triggerBargeIn();
  };

  const sendTextUtterance = (rawText: string): boolean => {
    const trimmed = rawText.trim();
    const ws = socketRef.current;
    if (trimmed.length === 0 || !ws || ws.readyState !== WebSocket.OPEN) return false;

    pendingFollowUpMsRef.current = 0;
    deferredListeningTurnIdRef.current = null;
    playback.stopImmediate();
    const nextTurnId = activeTurnIdRef.current + 1;
    activeTurnIdRef.current = nextTurnId;
    playback.setActiveTurnId(nextTurnId);
    assistantTurnIdRef.current = -1;
    setUserTranscript(trimmed);
    setUserTranscriptFinal(true);
    setAssistantText("");
    setToolPills([]);
    setApprovalPrompt(null);
    setErrorMessage(null);
    setPhase("thinking");
    ws.send(
      JSON.stringify({
        type: "utterance_text",
        text: trimmed,
        turnId: nextTurnId,
      }),
    );
    return true;
  };

  const handleSendText = () => {
    if (sendTextUtterance(draftText)) {
      setDraftText("");
    }
  };

  const handleApprovalDecision = (decision: "approve" | "deny") => {
    const approval = approvalPrompt;
    setApprovalPrompt(null);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const ws = socketRef.current;
    if (!approval || !ws || ws.readyState !== WebSocket.OPEN) return;
    ws.send(
      JSON.stringify({
        type: "approval_reply",
        turnId: approval.turnId,
        requestId: approval.requestId,
        decision,
      }),
    );
  };

  const handleToggleMute = () => {
    const nextMuted = !muted;
    mutedRef.current = nextMuted;
    setMuted(nextMuted);
    if (nextMuted) {
      pendingFollowUpMsRef.current = 0;
      playback.stopImmediate();
      if (deferredListeningTurnIdRef.current !== null) {
        deferredListeningTurnIdRef.current = null;
        setPhase((current) => (current === "speaking" ? "listening" : current));
      }
    }
    const ws = socketRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(
        JSON.stringify({
          type: "start",
          language: "auto",
          mode: "auto",
          voiceReply: !nextMuted,
        }),
      );
    }
  };

  const handleToggleRecording = async () => {
    if (recordingRef.current) {
      await stopAndSubmitRecording();
      return;
    }

    const ws = socketRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;

    triggerBargeIn();
    await startListeningRecording();
    if (recordingRef.current) {
      void Haptics.selectionAsync().catch(() => {});
    }
  };

  const handleClose = () => {
    manuallyDismissedRef.current = true;
    pendingFollowUpMsRef.current = 0;
    deferredListeningTurnIdRef.current = null;
    playback.stopImmediate();
    const activeRecorder = recorderRef.current;
    recorderRef.current = null;
    recordingRef.current = false;
    setRecording(false);
    if (activeRecorder) {
      void activeRecorder.stop().catch(() => {});
    }
    const ws = socketRef.current;
    socketRef.current = null;
    if (ws) {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "stop" }));
        } catch {
          // Ignore close-time send error.
        }
      }
      try {
        ws.close(1000, "closed");
      } catch {
        // Ignore close error.
      }
    }
    props.onClose();
  };

  const handleOpenAgentThread = () => {
    if (!agentThread || !targetEnvironment) return;
    const params = {
      environmentId: String(targetEnvironment.environmentId),
      threadId: agentThread.threadId,
    };
    handleClose();
    selectDetail({ name: "Thread", params });
  };

  const phaseLabel = !targetEnvironment
    ? gt`No environment paired`
    : !isEnvironmentConnected
      ? gt`Environment disconnected`
      : recording
        ? gt`Recording… tap mic to send`
        : displayPhase === "connecting"
          ? gt`Connecting to Orbis…`
          : displayPhase === "listening"
            ? gt`Listening`
            : displayPhase === "thinking"
              ? gt`Thinking…`
              : displayPhase === "speaking"
                ? gt`Speaking. Tap orb to interrupt.`
                : displayPhase === "error"
                  ? gt`Connection issue`
                  : gt`Tap orb to reconnect`;

  const outerRingColorClass =
    displayPhase === "error"
      ? "bg-danger"
      : displayPhase === "thinking"
        ? "bg-update"
        : displayPhase === "speaking" || displayPhase === "listening"
          ? "bg-primary/12"
          : "bg-subtle-strong";

  const haloColorClass =
    displayPhase === "error"
      ? "bg-danger"
      : displayPhase === "thinking"
        ? "bg-update"
        : displayPhase === "speaking" || displayPhase === "listening"
          ? "bg-primary/20"
          : "bg-subtle-strong";

  const coreColorClass =
    displayPhase === "error"
      ? "bg-danger"
      : displayPhase === "thinking"
        ? "bg-update"
        : displayPhase === "speaking"
          ? "bg-primary"
          : displayPhase === "listening"
            ? "bg-primary/90"
            : "bg-grouped-card";

  const coreIconName =
    displayPhase === "error"
      ? "exclamationmark.triangle"
      : displayPhase === "thinking"
        ? "brain"
        : displayPhase === "speaking"
          ? "stop.fill"
          : !targetEnvironment || !isEnvironmentConnected
            ? "wifi.slash"
            : "mic";

  const coreIconTint =
    displayPhase === "error"
      ? "accent-danger-foreground"
      : displayPhase === "thinking"
        ? "accent-primary-text"
        : displayPhase === "speaking" || displayPhase === "listening"
          ? "accent-primary-foreground"
          : "accent-icon";

  const canSendText = effectiveSocketOpen && draftText.trim().length > 0;

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="fullScreen"
      onRequestClose={handleClose}
    >
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-screen">
          <SafeAreaView style={{ flex: 1 }}>
            <KeyboardAvoidingView
              style={{ flex: 1 }}
              behavior={Platform.OS === "ios" ? "padding" : undefined}
            >
              {/* Header */}
              <View className="flex-row items-center justify-between gap-3 px-4 pt-2 pb-2">
                <IconButton
                  icon="xmark"
                  accessibilityLabel={gt`Close Orbis Live`}
                  onPress={handleClose}
                />
                <View className="min-w-0 flex-1 items-center">
                  <Text numberOfLines={1} className="text-base font-t3-bold text-foreground">
                    {gt`Orbis Live`}
                  </Text>
                  <Text numberOfLines={1} className="text-xs text-foreground-muted">
                    {targetEnvironment
                      ? resolvedMode
                        ? gt`${{ environment: targetEnvironment.label }} · ${{ mode: resolvedMode }}`
                        : targetEnvironment.label
                      : gt`No connected environment`}
                  </Text>
                </View>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={muted ? gt`Unmute Orbis voice` : gt`Mute Orbis voice`}
                  accessibilityState={{ selected: !muted }}
                  onPress={handleToggleMute}
                  className={cn(
                    "min-h-10 flex-row items-center gap-1.5 rounded-full border px-3 active:opacity-70",
                    muted ? "border-border bg-grouped-card" : "border-primary/30 bg-update",
                  )}
                >
                  <SymbolView
                    name={muted ? "slash.circle" : "headphones"}
                    size={16}
                    tintColorClassName={muted ? "accent-icon-muted" : "accent-primary-text"}
                    type="monochrome"
                  />
                  <Text
                    textRole="footnote"
                    className={cn(
                      "font-t3-medium",
                      muted ? "text-foreground-muted" : "text-primary-text",
                    )}
                  >
                    {muted ? gt`Muted` : gt`Voice on`}
                  </Text>
                </Pressable>
              </View>

              {/* Environment missing or disconnected banner */}
              {!targetEnvironment ? (
                <View className="mx-5 mt-2">
                  <ErrorBanner
                    message={gt`No environment paired yet. Pair or connect an environment first to use Orbis Live.`}
                  />
                </View>
              ) : !isEnvironmentConnected ? (
                <View className="mx-5 mt-2">
                  <ErrorBanner
                    message={gt`${{ environment: targetEnvironment.label }} is disconnected. Reconnect it to start Orbis Live.`}
                  />
                </View>
              ) : errorMessage ? (
                <View className="mx-5 mt-2">
                  <ErrorBanner message={errorMessage} />
                </View>
              ) : null}

              {/* Center Orb */}
              <View className="items-center justify-center px-5 pt-6 pb-4">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={
                    displayPhase === "speaking" || displayPhase === "thinking"
                      ? gt`Interrupt Orbis`
                      : gt`Orbis voice orb`
                  }
                  accessibilityHint={phaseLabel}
                  disabled={!targetEnvironment || !isEnvironmentConnected}
                  onPress={handleOrbPress}
                  className="size-44 items-center justify-center active:opacity-90"
                >
                  <Animated.View
                    pointerEvents="none"
                    style={outerRingAnimatedStyle}
                    className={cn("absolute size-44 rounded-full", outerRingColorClass)}
                  />
                  <Animated.View
                    pointerEvents="none"
                    style={haloAnimatedStyle}
                    className={cn("absolute size-36 rounded-full", haloColorClass)}
                  />
                  <Animated.View
                    style={coreAnimatedStyle}
                    className={cn(
                      "size-28 items-center justify-center rounded-full shadow-sm",
                      coreColorClass,
                    )}
                  >
                    {displayPhase === "connecting" && isEnvironmentConnected ? (
                      <AppActivityIndicator colorClassName="accent-primary-text" />
                    ) : (
                      <SymbolView
                        name={coreIconName}
                        size={34}
                        tintColorClassName={coreIconTint}
                        type="monochrome"
                      />
                    )}
                  </Animated.View>
                </Pressable>

                <Text className="mt-2 text-center text-sm font-t3-medium text-foreground">
                  {phaseLabel}
                </Text>

                <View className="mt-2 flex-row flex-wrap items-center justify-center gap-2">
                  {latencyMs !== null ? (
                    <View className="rounded-full bg-grouped-card px-2.5 py-1">
                      <Text textRole="caption" className="font-t3-medium text-foreground-muted">
                        {gt`${{ latency: latencyMs }} ms`}
                      </Text>
                    </View>
                  ) : null}
                  {agentThread ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={
                        agentThread.projectTitle.trim().length > 0
                          ? gt`Open thread in ${{ project: agentThread.projectTitle }}`
                          : gt`Open thread`
                      }
                      onPress={handleOpenAgentThread}
                      className="flex-row items-center gap-1.5 rounded-full border border-primary/35 bg-update px-3 py-1.5 active:opacity-75"
                    >
                      <SymbolView
                        name="arrow.up.right"
                        size={13}
                        tintColorClassName="accent-primary-text"
                        type="monochrome"
                      />
                      <Text
                        textRole="caption"
                        numberOfLines={1}
                        className="max-w-[220px] font-t3-bold text-primary-text"
                      >
                        {agentThread.projectTitle.trim().length > 0
                          ? gt`Open thread · ${{ project: agentThread.projectTitle }}`
                          : gt`Open thread`}
                      </Text>
                    </Pressable>
                  ) : null}
                  {toolPills.map((pill) => (
                    <View
                      key={pill.id}
                      className="flex-row items-center gap-1.5 rounded-full border border-border bg-grouped-card px-2.5 py-1"
                    >
                      {pill.status === "running" ? (
                        <AppActivityIndicator size="small" colorClassName="accent-icon-muted" />
                      ) : (
                        <SymbolView
                          name={
                            pill.status === "error" ? "exclamationmark.circle" : "checkmark.circle"
                          }
                          size={13}
                          tintColorClassName={
                            pill.status === "error"
                              ? "accent-danger-foreground"
                              : "accent-primary-text"
                          }
                          type="monochrome"
                        />
                      )}
                      <Text textRole="caption" className="text-foreground-secondary">
                        {pill.label}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>

              {/* Live Dual Subtitles */}
              <ScrollView
                className="flex-1 px-5"
                contentContainerClassName="gap-3 pb-4"
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
              >
                {userTranscript.trim().length > 0 ? (
                  <View className="max-w-[88%] self-end rounded-2xl border border-border bg-grouped-card px-4 py-3">
                    <Text textRole="caption" className="mb-1 font-t3-medium text-foreground-muted">
                      {gt`You`}
                    </Text>
                    <Text
                      className={cn(
                        "text-sm text-foreground",
                        !userTranscriptFinal && "opacity-70",
                      )}
                    >
                      {userTranscript}
                    </Text>
                  </View>
                ) : null}

                {assistantText.trim().length > 0 ? (
                  <View className="max-w-[92%] self-start rounded-2xl border border-border bg-card px-4 py-3">
                    <Text textRole="caption" className="mb-1 font-t3-medium text-primary-text">
                      {gt`Orbis`}
                    </Text>
                    <Text className="text-base text-foreground">{assistantText}</Text>
                  </View>
                ) : isEnvironmentConnected ? (
                  <View className="items-center px-4 py-6">
                    <Text className="text-center text-sm text-foreground-muted">
                      <T>
                        Type a message or tap the microphone to talk with Orbis. Tap the orb anytime
                        to interrupt.
                      </T>
                    </Text>
                  </View>
                ) : null}
              </ScrollView>

              {/* Approval Confirmation Strip */}
              {approvalPrompt ? (
                <View
                  className={cn(
                    "mx-4 mb-2 rounded-2xl border px-3.5 py-2.5",
                    approvalPrompt.risk === "high"
                      ? "border-danger-border bg-danger"
                      : approvalPrompt.risk === "medium"
                        ? "border-warning-border bg-warning"
                        : "border-border bg-grouped-card",
                  )}
                >
                  <View className="flex-row items-start gap-2.5">
                    <SymbolView
                      name="exclamationmark.shield"
                      size={18}
                      tintColorClassName={
                        approvalPrompt.risk === "high"
                          ? "accent-danger-foreground"
                          : approvalPrompt.risk === "medium"
                            ? "accent-warning-foreground"
                            : "accent-primary-text"
                      }
                      type="monochrome"
                    />
                    <Text
                      className={cn(
                        "min-w-0 flex-1 text-sm font-t3-medium",
                        approvalPrompt.risk === "high"
                          ? "text-danger-foreground"
                          : approvalPrompt.risk === "medium"
                            ? "text-warning-foreground"
                            : "text-foreground",
                      )}
                    >
                      {approvalPrompt.summary}
                    </Text>
                  </View>
                  <View className="mt-2.5 flex-row items-center justify-end gap-2">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Cancel action`}
                      disabled={!effectiveSocketOpen}
                      onPress={() => handleApprovalDecision("deny")}
                      className="min-h-9 items-center justify-center rounded-full border border-border bg-card px-3.5 active:opacity-75"
                    >
                      <Text textRole="footnote" className="font-t3-medium text-foreground">
                        {gt`Cancel`}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={gt`Approve action`}
                      disabled={!effectiveSocketOpen}
                      onPress={() => handleApprovalDecision("approve")}
                      className={cn(
                        "min-h-9 items-center justify-center rounded-full px-4 active:opacity-75",
                        approvalPrompt.risk === "high" ? "bg-danger-foreground" : "bg-primary",
                      )}
                    >
                      <Text textRole="footnote" className="font-t3-bold text-primary-foreground">
                        {gt`Approve`}
                      </Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              {/* Quick Text Input + Mic + Send */}
              <View className="flex-row items-end gap-2 border-t border-border-subtle bg-screen px-4 py-3">
                {sttAvailable || typeof nativeVoiceModule?.decodeRecording === "function" ? (
                  <IconButton
                    icon={recording ? "stop.fill" : "mic"}
                    variant={recording ? "danger" : "tonal"}
                    accessibilityLabel={recording ? gt`Stop voice recording` : gt`Speak to Orbis`}
                    disabled={!effectiveSocketOpen}
                    onPress={() => void handleToggleRecording()}
                  />
                ) : null}
                <View className="min-w-0 flex-1">
                  <AppTextInput
                    value={draftText}
                    onChangeText={setDraftText}
                    placeholder={gt`Message Orbis…`}
                    editable={effectiveSocketOpen}
                    returnKeyType="send"
                    onSubmitEditing={handleSendText}
                    className="min-h-12 py-2.5"
                  />
                </View>
                <IconButton
                  icon="arrow.up"
                  variant="primary"
                  accessibilityLabel={gt`Send message to Orbis`}
                  disabled={!canSendText}
                  onPress={handleSendText}
                />
              </View>
            </KeyboardAvoidingView>
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
