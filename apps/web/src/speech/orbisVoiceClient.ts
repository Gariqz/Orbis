import {
  ORBIS_VOICE_WS_PATH,
  type OrbisVoiceClientMessage,
  type OrbisVoiceLanguage,
  type OrbisVoiceMode,
  type OrbisVoicePhase,
  OrbisVoiceServerEvent,
} from "@t3tools/contracts";
import {
  decodeTurnAudioFrame,
  float32ToPcm16,
  matchOrbisWakeWord,
} from "@t3tools/shared/orbisVoice";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { msg } from "gt-react";

import { isElectron, isTauri } from "../env";
import { m } from "../i18n/messages";
import { PcmResampler } from "./pcmResampler";

export interface OrbisVoiceToolPill {
  readonly label: string;
  readonly status: "running" | "done" | "error";
}

export interface OrbisVoiceUiState {
  readonly phase: OrbisVoicePhase;
  readonly activeTurnId: number;
  readonly userSubtitle: string;
  readonly assistantSubtitle: string;
  readonly toolPills: ReadonlyArray<OrbisVoiceToolPill>;
  readonly latencyMs: number | null;
  readonly greeting: string;
  readonly resolvedMode: "fast_free" | "gemini_live" | "openai_realtime" | null;
  readonly ttsEngine: string | null;
  readonly sttAvailable: boolean;
  readonly standbyWakeWord: boolean;
  readonly followUpRemainingMs: number;
  readonly errorMessage: string | null;
  readonly activeThread: {
    readonly projectId: string;
    readonly threadId: string;
    readonly projectTitle: string;
    readonly runId?: string;
  } | null;
  readonly pendingApproval: {
    readonly requestId: string;
    readonly summary: string;
    readonly risk: "low" | "medium" | "high";
  } | null;
}

export interface OrbisVoiceAudioFrameDecision {
  readonly accept: boolean;
  readonly payload: Uint8Array | null;
}

export interface OrbisVoiceControllerOptions {
  readonly resolveWsUrl: () => Promise<string> | string;
  readonly language?: OrbisVoiceLanguage;
  readonly mode?: OrbisVoiceMode;
  readonly voiceReply?: boolean;
  readonly wakeWord?: string;
  readonly requireWakeWord?: boolean;
  readonly bargeInEnabled?: boolean;
  readonly preferServerPcm?: boolean;
  readonly activeProjectId?: string | null;
  readonly activeThreadId?: string | null;
  readonly onStateChange: (state: OrbisVoiceUiState) => void;
  readonly onLevel?: (level: number) => void;
}

export interface OrbisVoiceController {
  start: () => Promise<void>;
  toggleListening: () => Promise<void>;
  sendText: (text: string) => void;
  bargeIn: () => void;
  setMuted: (muted: boolean) => void;
  setRequireWakeWord: (enabled: boolean) => void;
  updateContext?: (context: {
    readonly activeProjectId?: string | null;
    readonly activeThreadId?: string | null;
  }) => void;
  unlockAudio: () => void;
  dispose: () => void;
}

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}

interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
}

interface SpeechRecognitionResultListLike {
  readonly length: number;
  readonly [index: number]: SpeechRecognitionResultLike | undefined;
}

interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike {
  readonly error: string;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  onsoundstart: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionLike;
type AudioContextConstructor = new () => AudioContext;

interface WindowWithVoiceApis extends Window {
  AudioContext?: AudioContextConstructor;
  webkitAudioContext?: AudioContextConstructor;
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
}

interface LegacyScriptProcessorAudioContext extends AudioContext {
  createScriptProcessor: (
    bufferSize?: number,
    numberOfInputChannels?: number,
    numberOfOutputChannels?: number,
  ) => ScriptProcessorNode;
}

const TARGET_PCM_SAMPLE_RATE = 16_000;
const VAD_SPEECH_RMS_THRESHOLD = 0.008;
const VAD_SILENCE_COMMIT_MS = 900;
const MAX_VAD_UTTERANCE_MS = 15_000;
const VAD_PRE_ROLL_CHUNKS = 2;
const WAKE_ARM_WINDOW_MS = 8_000;
const READY_WAIT_TIMEOUT_MS = 2_000;

const decodeServerEvent = Schema.decodeUnknownOption(Schema.fromJsonString(OrbisVoiceServerEvent));

let sharedUnlockedAudioContext: AudioContext | null = null;

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as WindowWithVoiceApis;
  return win.AudioContext ?? win.webkitAudioContext ?? null;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as WindowWithVoiceApis;
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function resolveRecognitionLocale(language: OrbisVoiceLanguage): string {
  if (language === "id") return "id-ID";
  if (language === "en") return "en-US";
  if (typeof navigator !== "undefined" && navigator.language) {
    return navigator.language;
  }
  return "en-US";
}

function unlockContextInstance(context: AudioContext): void {
  if (context.state === "suspended") {
    void context.resume().catch(() => undefined);
  }
  try {
    // Playing a 1-sample silent buffer inside a tap gesture unlocks iOS Safari audio output.
    const buffer = context.createBuffer(1, 1, 22_050);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    source.start(0);
  } catch {
    // Ignore when audio hardware is unavailable (e.g. headless test environments).
  }
}

export function unlockOrbisAudioContext(): AudioContext | null {
  const Ctor = getAudioContextConstructor();
  if (!Ctor) return null;
  if (!sharedUnlockedAudioContext || sharedUnlockedAudioContext.state === "closed") {
    try {
      sharedUnlockedAudioContext = new Ctor();
    } catch {
      return null;
    }
  }
  unlockContextInstance(sharedUnlockedAudioContext);
  return sharedUnlockedAudioContext;
}

export function buildOrbisVoiceWsUrl(httpBaseUrl: string, token?: string | null): string {
  const url = new URL(httpBaseUrl);
  if (url.protocol === "https:") {
    url.protocol = "wss:";
  } else if (url.protocol === "http:") {
    url.protocol = "ws:";
  } else if (url.protocol !== "ws:" && url.protocol !== "wss:") {
    throw new Error(`Unsupported base URL protocol for Orbis Voice: ${url.protocol}`);
  }
  const trimmedPath = url.pathname.replace(/\/+$/u, "");
  url.pathname = trimmedPath.endsWith(ORBIS_VOICE_WS_PATH)
    ? trimmedPath
    : `${trimmedPath}${ORBIS_VOICE_WS_PATH}`;
  const trimmedToken = token?.trim();
  if (trimmedToken) {
    url.searchParams.set("token", trimmedToken);
  }
  return url.toString();
}

export function shouldAcceptAudioFrame(
  frame: Uint8Array,
  activeTurnId: number,
): OrbisVoiceAudioFrameDecision {
  const decoded = decodeTurnAudioFrame(frame);
  if (!decoded || decoded.turnId !== activeTurnId) {
    return { accept: false, payload: null };
  }
  return { accept: true, payload: decoded.payload };
}

export function computeRmsEnergy(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const sample = samples[i] ?? 0;
    if (Number.isFinite(sample)) {
      sum += sample * sample;
    }
  }
  const rms = Math.sqrt(sum / samples.length);
  return Math.min(1, Math.max(0, rms));
}

export function createInitialOrbisVoiceUiState(): OrbisVoiceUiState {
  return {
    phase: "idle",
    activeTurnId: 0,
    userSubtitle: "",
    assistantSubtitle: "",
    toolPills: [],
    latencyMs: null,
    greeting: "",
    resolvedMode: null,
    ttsEngine: null,
    sttAvailable: false,
    standbyWakeWord: false,
    followUpRemainingMs: 0,
    errorMessage: null,
    activeThread: null,
    pendingApproval: null,
  };
}

function mergeAssistantDeltaText(
  current: string,
  incoming: string,
  final: boolean,
  isNewTurn: boolean,
): string {
  if (isNewTurn) {
    return incoming;
  }
  if (!final) {
    return `${current}${incoming}`;
  }
  if (incoming.length === 0) {
    return current;
  }
  if (current.length > 0 && incoming.startsWith(current)) {
    return incoming;
  }
  return `${current}${incoming}`;
}

export function reduceOrbisVoiceEvent(
  state: OrbisVoiceUiState,
  event: OrbisVoiceServerEvent,
): OrbisVoiceUiState {
  switch (event.type) {
    case "ready": {
      return {
        ...state,
        phase: state.phase === "idle" || state.phase === "connecting" ? "listening" : state.phase,
        resolvedMode: event.resolvedMode,
        ttsEngine: event.ttsEngine,
        sttAvailable: event.sttAvailable,
        greeting: event.greeting,
        errorMessage: null,
      };
    }
    case "state": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      const isNewTurn = event.turnId > state.activeTurnId;
      return {
        ...state,
        phase: event.phase,
        activeTurnId: event.turnId,
        ...(isNewTurn
          ? {
              assistantSubtitle: "",
              toolPills: [],
              latencyMs: null,
            }
          : {}),
        ...(event.phase === "thinking" || event.phase === "speaking" || event.phase === "error"
          ? { followUpRemainingMs: 0 }
          : {}),
        errorMessage: event.phase === "error" ? state.errorMessage : null,
      };
    }
    case "user_transcript": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      const isNewTurn = event.turnId > state.activeTurnId;
      return {
        ...state,
        activeTurnId: event.turnId,
        userSubtitle: event.text,
        standbyWakeWord: false,
        pendingApproval: null,
        ...(isNewTurn
          ? {
              assistantSubtitle: "",
              toolPills: [],
              latencyMs: null,
              followUpRemainingMs: 0,
              errorMessage: null,
            }
          : {}),
      };
    }
    case "assistant_delta": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      const isNewTurn = event.turnId > state.activeTurnId;
      return {
        ...state,
        activeTurnId: event.turnId,
        assistantSubtitle: mergeAssistantDeltaText(
          state.assistantSubtitle,
          event.text,
          event.final,
          isNewTurn,
        ),
        ...(isNewTurn
          ? {
              toolPills: [],
              latencyMs: null,
            }
          : {}),
      };
    }
    case "tool_pill": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      const isNewTurn = event.turnId > state.activeTurnId;
      const basePills = isNewTurn ? [] : state.toolPills;
      const existingIndex = basePills.findIndex((pill) => pill.label === event.label);
      const nextPill: OrbisVoiceToolPill = { label: event.label, status: event.status };
      const nextPills =
        existingIndex >= 0
          ? basePills.map((pill, index) => (index === existingIndex ? nextPill : pill))
          : [...basePills, nextPill];
      return {
        ...state,
        activeTurnId: event.turnId,
        toolPills: nextPills,
        ...(isNewTurn
          ? {
              assistantSubtitle: "",
              latencyMs: null,
            }
          : {}),
      };
    }
    case "audio_meta": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return event.turnId > state.activeTurnId ? { ...state, activeTurnId: event.turnId } : state;
    }
    case "turn_done": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return {
        ...state,
        activeTurnId: event.turnId,
        latencyMs: event.latencyMs,
        pendingApproval: null,
      };
    }
    case "wake_ack": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return {
        ...state,
        phase: "listening",
        activeTurnId: event.turnId,
        standbyWakeWord: false,
        followUpRemainingMs: 0,
        errorMessage: null,
      };
    }
    case "wake_miss": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return {
        ...state,
        phase: "listening",
        activeTurnId: event.turnId,
        errorMessage: null,
      };
    }
    case "follow_up_window": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return {
        ...state,
        activeTurnId: event.turnId,
        standbyWakeWord: event.durationMs > 0 ? false : state.standbyWakeWord,
        followUpRemainingMs: event.durationMs,
      };
    }
    case "agent_thread": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return {
        ...state,
        activeTurnId: event.turnId,
        activeThread: {
          projectId: event.projectId,
          threadId: event.threadId,
          projectTitle: event.projectTitle,
          ...(event.runId !== undefined ? { runId: event.runId } : {}),
        },
      };
    }
    case "approval_prompt": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return {
        ...state,
        activeTurnId: event.turnId,
        pendingApproval: {
          requestId: event.requestId,
          summary: event.summary,
          risk: event.risk,
        },
      };
    }
    case "error": {
      if (event.turnId < state.activeTurnId) {
        return state;
      }
      return {
        ...state,
        phase: "error",
        activeTurnId: event.turnId,
        followUpRemainingMs: 0,
        errorMessage: event.message,
      };
    }
  }
}

export function createOrbisVoiceController(
  options: OrbisVoiceControllerOptions,
): OrbisVoiceController {
  const language: OrbisVoiceLanguage = options.language ?? "auto";
  const mode: OrbisVoiceMode = options.mode ?? "auto";
  const bargeInEnabled = options.bargeInEnabled ?? true;
  const preferServerPcm = options.preferServerPcm ?? (isTauri || isElectron);

  let requireWakeWordEnabled = Boolean(options.requireWakeWord);
  let currentActiveProjectId = options.activeProjectId?.trim() || null;
  let currentActiveThreadId = options.activeThreadId?.trim() || null;
  let serverSessionRequiresWakeWord = false;
  let armedUntilMs = 0;
  let armedExpiryTimer: ReturnType<typeof setTimeout> | null = null;

  let state: OrbisVoiceUiState = {
    ...createInitialOrbisVoiceUiState(),
    standbyWakeWord: requireWakeWordEnabled,
  };
  let disposed = false;
  let socket: WebSocket | null = null;
  let socketReady = false;
  let connectPromise: Promise<void> | null = null;
  let cancelPendingConnect: (() => void) | null = null;
  let listeningActive = false;
  let muted = options.voiceReply === false;
  let lastAudioMimeType = "audio/mpeg";

  // Audio playback state
  let audioContext: AudioContext | null = null;
  let playbackGeneration = 0;
  let playbackDraining = false;
  const audioQueue: Array<Uint8Array> = [];
  let activeSourceNode: AudioBufferSourceNode | null = null;
  let activeHtmlAudio: HTMLAudioElement | null = null;
  let activeHtmlAudioUrl: string | null = null;

  // SpeechRecognition state
  let recognition: SpeechRecognitionLike | null = null;
  let recognitionRestartTimer: ReturnType<typeof setTimeout> | null = null;
  let recognitionErrorCount = 0;
  let recognitionSilentEndCount = 0;

  // PCM fallback capture state
  let captureStream: MediaStream | null = null;
  let captureSourceNode: MediaStreamAudioSourceNode | null = null;
  let captureWorkletNode: AudioWorkletNode | null = null;
  let captureScriptNode: ScriptProcessorNode | null = null;
  let captureSilentGainNode: GainNode | null = null;
  let vadSilenceTimer: ReturnType<typeof setTimeout> | null = null;
  let vadMaxDurationTimer: ReturnType<typeof setTimeout> | null = null;
  let vadSpeechActive = false;
  let vadHasSentAudio = false;
  let vadPreRoll: Array<Uint8Array<ArrayBuffer>> = [];

  const emitState = (next: OrbisVoiceUiState) => {
    state = next;
    if (!disposed) {
      options.onStateChange(state);
    }
  };

  const emitLevel = (level: number) => {
    if (!disposed) {
      options.onLevel?.(Math.min(1, Math.max(0, level)));
    }
  };

  const sendMessage = (message: OrbisVoiceClientMessage) => {
    if (socket && socket.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify(message));
    }
  };

  const ensureAudioContext = (): AudioContext | null => {
    if (audioContext && audioContext.state !== "closed") {
      return audioContext;
    }
    const unlocked = unlockOrbisAudioContext();
    if (unlocked) {
      audioContext = unlocked;
    }
    return audioContext;
  };

  const unlockAudio = () => {
    const context = ensureAudioContext();
    if (context) {
      unlockContextInstance(context);
    }
  };

  const stopPlayback = () => {
    playbackGeneration += 1;
    audioQueue.length = 0;
    playbackDraining = false;
    if (activeSourceNode) {
      try {
        activeSourceNode.onended = null;
        activeSourceNode.stop();
      } catch {
        // Ignore if already stopped.
      }
      try {
        activeSourceNode.disconnect();
      } catch {
        // Ignore disconnect errors.
      }
      activeSourceNode = null;
    }
    if (activeHtmlAudio) {
      activeHtmlAudio.onended = null;
      activeHtmlAudio.onerror = null;
      activeHtmlAudio.pause();
      activeHtmlAudio.src = "";
      activeHtmlAudio = null;
    }
    if (activeHtmlAudioUrl) {
      URL.revokeObjectURL(activeHtmlAudioUrl);
      activeHtmlAudioUrl = null;
    }
  };

  const playWithHtmlAudio = (bytes: Uint8Array, generation: number): Promise<void> =>
    new Promise((resolve) => {
      if (disposed || generation !== playbackGeneration || typeof Audio === "undefined") {
        resolve();
        return;
      }
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: lastAudioMimeType });
      const objectUrl = URL.createObjectURL(blob);
      const audio = new Audio(objectUrl);
      activeHtmlAudio = audio;
      activeHtmlAudioUrl = objectUrl;
      const finish = () => {
        if (activeHtmlAudio === audio) {
          activeHtmlAudio = null;
        }
        if (activeHtmlAudioUrl === objectUrl) {
          URL.revokeObjectURL(objectUrl);
          activeHtmlAudioUrl = null;
        }
        resolve();
      };
      audio.onended = finish;
      audio.onerror = finish;
      void audio.play().catch(finish);
    });

  const playAudioChunk = async (bytes: Uint8Array, generation: number): Promise<void> => {
    if (disposed || generation !== playbackGeneration) return;
    const context = ensureAudioContext();
    if (context && context.state !== "closed") {
      try {
        if (context.state === "suspended") {
          await context.resume();
        }
        const copy = new Uint8Array(bytes.byteLength);
        copy.set(bytes);
        const decoded = await context.decodeAudioData(copy.buffer);
        if (disposed || generation !== playbackGeneration) return;
        await new Promise<void>((resolve) => {
          const source = context.createBufferSource();
          source.buffer = decoded;
          source.connect(context.destination);
          activeSourceNode = source;
          source.onended = () => {
            if (activeSourceNode === source) {
              activeSourceNode = null;
            }
            resolve();
          };
          source.start(0);
        });
        return;
      } catch {
        // Fall back to <audio> Blob URL for older iOS WebKit or unsupported chunk decoding.
      }
    }
    await playWithHtmlAudio(bytes, generation);
  };

  const drainAudioQueue = async () => {
    if (playbackDraining || disposed || muted) return;
    playbackDraining = true;
    const generation = playbackGeneration;
    for (;;) {
      if (disposed || muted || generation !== playbackGeneration) break;
      const next = audioQueue.shift();
      if (!next) break;
      await playAudioChunk(next, generation);
    }
    if (generation === playbackGeneration) {
      playbackDraining = false;
    }
  };

  const stopPcmCapture = () => {
    if (vadSilenceTimer) {
      clearTimeout(vadSilenceTimer);
      vadSilenceTimer = null;
    }
    if (vadMaxDurationTimer) {
      clearTimeout(vadMaxDurationTimer);
      vadMaxDurationTimer = null;
    }
    vadSpeechActive = false;
    vadHasSentAudio = false;
    vadPreRoll = [];
    if (captureWorkletNode) {
      try {
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        captureWorkletNode.port.postMessage("stop");
        captureWorkletNode.port.close();
        captureWorkletNode.disconnect();
      } catch {
        // Ignore worklet cleanup errors.
      }
      captureWorkletNode = null;
    }
    if (captureScriptNode) {
      try {
        captureScriptNode.onaudioprocess = null;
        captureScriptNode.disconnect();
      } catch {
        // Ignore script processor cleanup errors.
      }
      captureScriptNode = null;
    }
    if (captureSilentGainNode) {
      try {
        captureSilentGainNode.disconnect();
      } catch {
        // Ignore gain node disconnect errors.
      }
      captureSilentGainNode = null;
    }
    if (captureSourceNode) {
      try {
        captureSourceNode.disconnect();
      } catch {
        // Ignore source disconnect errors.
      }
      captureSourceNode = null;
    }
    if (captureStream) {
      for (const track of captureStream.getTracks()) {
        track.stop();
      }
      captureStream = null;
    }
    emitLevel(0);
  };

  const stopSpeechRecognition = () => {
    recognitionSilentEndCount = 0;
    if (recognitionRestartTimer) {
      clearTimeout(recognitionRestartTimer);
      recognitionRestartTimer = null;
    }
    if (recognition) {
      recognition.onresult = null;
      recognition.onerror = null;
      recognition.onend = null;
      recognition.onsoundstart = null;
      try {
        recognition.abort();
      } catch {
        // Ignore abort errors.
      }
      recognition = null;
    }
  };

  const nextTurnId = (): number => state.activeTurnId + 1;

  const clearWakeArmTimer = () => {
    if (armedExpiryTimer) {
      clearTimeout(armedExpiryTimer);
      armedExpiryTimer = null;
    }
  };

  const armWakeWindow = (durationMs: number) => {
    clearWakeArmTimer();
    if (durationMs <= 0) {
      armedUntilMs = 0;
      return;
    }
    armedUntilMs = Date.now() + durationMs;
    armedExpiryTimer = setTimeout(() => {
      armedExpiryTimer = null;
      if (disposed) return;
      if (Date.now() >= armedUntilMs) {
        emitState({
          ...state,
          followUpRemainingMs: 0,
          standbyWakeWord: requireWakeWordEnabled,
        });
      }
    }, durationMs);
  };

  const commitTextUtterance = (rawText: string) => {
    const trimmed = rawText.trim();
    if (!trimmed || disposed) return;
    if ((state.phase === "speaking" || state.phase === "thinking") && bargeInEnabled) {
      bargeIn();
    }
    const turnId = nextTurnId();
    emitState({
      ...state,
      phase: "thinking",
      activeTurnId: turnId,
      userSubtitle: trimmed,
      assistantSubtitle: "",
      toolPills: [],
      latencyMs: null,
      standbyWakeWord: false,
      followUpRemainingMs: 0,
      errorMessage: null,
      pendingApproval: null,
    });
    const wireText =
      serverSessionRequiresWakeWord && !matchOrbisWakeWord(trimmed, options.wakeWord).matched
        ? `${options.wakeWord?.trim() || "Orbis"} ${trimmed}`
        : trimmed;
    sendMessage({
      type: "utterance_text",
      turnId,
      text: wireText,
    });
  };

  const commitPcmTurn = () => {
    if (vadSilenceTimer) {
      clearTimeout(vadSilenceTimer);
      vadSilenceTimer = null;
    }
    if (vadMaxDurationTimer) {
      clearTimeout(vadMaxDurationTimer);
      vadMaxDurationTimer = null;
    }
    if (!vadSpeechActive || !vadHasSentAudio) {
      vadSpeechActive = false;
      vadHasSentAudio = false;
      return;
    }
    vadSpeechActive = false;
    vadHasSentAudio = false;
    vadPreRoll = [];
    const turnId = nextTurnId();
    const pcmRequireWakeWord = requireWakeWordEnabled
      ? Date.now() >= armedUntilMs
      : serverSessionRequiresWakeWord
        ? false
        : undefined;
    armedUntilMs = 0;
    emitState({
      ...state,
      phase: "thinking",
      activeTurnId: turnId,
      assistantSubtitle: "",
      toolPills: [],
      latencyMs: null,
      followUpRemainingMs: 0,
      errorMessage: null,
      pendingApproval: null,
    });
    sendMessage({
      type: "audio_commit",
      turnId,
      sampleRate: TARGET_PCM_SAMPLE_RATE,
      mimeType: "audio/pcm",
      ...(pcmRequireWakeWord !== undefined ? { requireWakeWord: pcmRequireWakeWord } : {}),
    });
  };

  const handlePcmFrame = (samples16k: Float32Array, rms: number) => {
    if (disposed || !listeningActive) return;
    emitLevel(Math.min(1, rms * 4));
    const rawPcm16 = float32ToPcm16(samples16k);
    const pcm16 = new Uint8Array(new ArrayBuffer(rawPcm16.byteLength));
    pcm16.set(rawPcm16);
    if (rms >= VAD_SPEECH_RMS_THRESHOLD) {
      if (!vadSpeechActive) {
        vadSpeechActive = true;
        if (!vadMaxDurationTimer) {
          vadMaxDurationTimer = setTimeout(() => {
            vadMaxDurationTimer = null;
            commitPcmTurn();
          }, MAX_VAD_UTTERANCE_MS);
        }
        if ((state.phase === "speaking" || state.phase === "thinking") && bargeInEnabled) {
          bargeIn();
        }
        if (socket && socket.readyState === WebSocket.OPEN) {
          for (const preRollChunk of vadPreRoll) {
            socket.send(preRollChunk);
          }
        }
        vadPreRoll = [];
      }
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(pcm16);
        vadHasSentAudio = true;
      }
      if (vadSilenceTimer) {
        clearTimeout(vadSilenceTimer);
        vadSilenceTimer = null;
      }
      vadSilenceTimer = setTimeout(() => {
        vadSilenceTimer = null;
        commitPcmTurn();
      }, VAD_SILENCE_COMMIT_MS);
      return;
    }

    if (vadSpeechActive) {
      if (socket && socket.readyState === WebSocket.OPEN) {
        socket.send(pcm16);
      }
      if (!vadSilenceTimer) {
        vadSilenceTimer = setTimeout(() => {
          vadSilenceTimer = null;
          commitPcmTurn();
        }, VAD_SILENCE_COMMIT_MS);
      }
    } else {
      vadPreRoll.push(pcm16);
      if (vadPreRoll.length > VAD_PRE_ROLL_CHUNKS) {
        vadPreRoll.shift();
      }
    }
  };

  const startPcmCapture = async (): Promise<void> => {
    if (disposed || !listeningActive) return;
    stopPcmCapture();
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      emitState({
        ...state,
        phase: "error",
        errorMessage: m(msg("Microphone capture is unavailable in this browser context.")),
      });
      listeningActive = false;
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
    } catch (error) {
      listeningActive = false;
      emitState({
        ...state,
        phase: "error",
        errorMessage:
          error instanceof Error
            ? error.message
            : m(msg("Microphone permission was denied or unavailable.")),
      });
      return;
    }

    if (disposed || !listeningActive) {
      for (const track of stream.getTracks()) track.stop();
      return;
    }

    const context = ensureAudioContext();
    if (!context) {
      for (const track of stream.getTracks()) track.stop();
      listeningActive = false;
      emitState({
        ...state,
        phase: "error",
        errorMessage: m(msg("Web Audio is unavailable in this browser.")),
      });
      return;
    }

    if (context.state === "suspended") {
      await context.resume().catch(() => undefined);
    }

    captureStream = stream;
    const source = context.createMediaStreamSource(stream);
    captureSourceNode = source;
    // Route capture through a 0-gain node so WebKit drives the audio graph without speaker echo.
    const silentGain = context.createGain();
    silentGain.gain.value = 0;
    silentGain.connect(context.destination);
    captureSilentGainNode = silentGain;

    let workletAttached = false;
    if (typeof AudioWorkletNode !== "undefined" && context.audioWorklet) {
      try {
        const mod = await import("./pcmWorklet.ts?worker&url");
        await context.audioWorklet.addModule(mod.default);
        if (disposed || !listeningActive) {
          stopPcmCapture();
          return;
        }
        const workletNode = new AudioWorkletNode(context, "t3-pcm-capture", { channelCount: 1 });
        workletNode.port.onmessage = ({
          data,
        }: MessageEvent<Float32Array | number | "stopped" | "limit">) => {
          if (disposed || !listeningActive) return;
          if (typeof data === "number") {
            emitLevel(data);
            return;
          }
          if (data instanceof Float32Array) {
            handlePcmFrame(data, computeRmsEnergy(data));
          }
        };
        source.connect(workletNode);
        workletNode.connect(silentGain);
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet MessagePorts do not accept a target origin
        workletNode.port.postMessage("start");
        captureWorkletNode = workletNode;
        workletAttached = true;
      } catch {
        workletAttached = false;
      }
    }

    if (!workletAttached) {
      const legacyContext = context as LegacyScriptProcessorAudioContext;
      const resampler = new PcmResampler(context.sampleRate);
      const scriptNode = legacyContext.createScriptProcessor(4096, 1, 1);
      scriptNode.onaudioprocess = (event: AudioProcessingEvent) => {
        if (disposed || !listeningActive) return;
        const inputChannel = event.inputBuffer.getChannelData(0);
        const rms = computeRmsEnergy(inputChannel);
        const resampled = resampler.push(inputChannel);
        if (resampled.length > 0) {
          handlePcmFrame(resampled, rms);
        } else {
          emitLevel(Math.min(1, rms * 4));
        }
      };
      source.connect(scriptNode);
      scriptNode.connect(silentGain);
      captureScriptNode = scriptNode;
    }
  };

  const hasPcmCaptureSupport = (): boolean =>
    typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";

  const startSpeechRecognition = (): boolean => {
    const RecognitionCtor = getSpeechRecognitionConstructor();
    if (!RecognitionCtor) return false;

    stopSpeechRecognition();
    const instance = new RecognitionCtor();
    instance.continuous = true;
    instance.interimResults = true;
    instance.lang = resolveRecognitionLocale(language);

    instance.onsoundstart = () => {
      emitLevel(0.35);
    };

    instance.onresult = (event: SpeechRecognitionEventLike) => {
      if (disposed || !listeningActive) return;
      recognitionSilentEndCount = 0;
      if (state.phase === "speaking" && !bargeInEnabled) {
        return;
      }
      let finalChunk = "";
      let interimChunk = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript ?? "";
        if (!transcript) continue;
        if (result?.isFinal) {
          finalChunk += `${transcript} `;
        } else {
          interimChunk += `${transcript} `;
        }
      }

      const trimmedInterim = interimChunk.trim();
      const trimmedFinal = finalChunk.trim();
      const isStandbyGated = requireWakeWordEnabled && Date.now() >= armedUntilMs;
      if (trimmedInterim) {
        if (!isStandbyGated || matchOrbisWakeWord(trimmedInterim, options.wakeWord).matched) {
          emitLevel(0.55);
          emitState({
            ...state,
            userSubtitle: trimmedInterim,
          });
        }
      }
      if (trimmedFinal) {
        recognitionErrorCount = 0;
        if (isStandbyGated) {
          const match = matchOrbisWakeWord(trimmedFinal, options.wakeWord);
          if (!match.matched) {
            return;
          }
          if (match.isStandaloneWake) {
            armWakeWindow(WAKE_ARM_WINDOW_MS);
            emitLevel(0.25);
            emitState({
              ...state,
              phase: "listening",
              userSubtitle: "",
              standbyWakeWord: false,
              errorMessage: null,
            });
            return;
          }
          emitLevel(0.15);
          commitTextUtterance(match.remainder);
          return;
        }
        armedUntilMs = 0;
        clearWakeArmTimer();
        emitLevel(0.15);
        commitTextUtterance(trimmedFinal);
      }
    };

    instance.onerror = (event: SpeechRecognitionErrorEventLike) => {
      if (disposed || !listeningActive) return;
      if (event.error === "no-speech" || event.error === "aborted") {
        return;
      }
      if (event.error === "service-not-allowed" && hasPcmCaptureSupport()) {
        stopSpeechRecognition();
        void startPcmCapture();
        return;
      }
      if (event.error === "not-allowed" || event.error === "service-not-allowed") {
        listeningActive = false;
        stopSpeechRecognition();
        emitState({
          ...state,
          phase: "error",
          errorMessage: m(msg("Microphone permission was denied. You can still type below.")),
        });
        return;
      }
      recognitionErrorCount += 1;
      if (event.error === "network" || recognitionErrorCount >= 2) {
        stopSpeechRecognition();
        void startPcmCapture();
      }
    };

    instance.onend = () => {
      if (disposed || !listeningActive || recognition !== instance) return;
      recognitionSilentEndCount += 1;
      if (recognitionSilentEndCount >= 2 && hasPcmCaptureSupport()) {
        stopSpeechRecognition();
        void startPcmCapture();
        return;
      }
      recognitionRestartTimer = setTimeout(() => {
        recognitionRestartTimer = null;
        if (disposed || !listeningActive || recognition !== instance) return;
        try {
          instance.start();
        } catch {
          stopSpeechRecognition();
          void startPcmCapture();
        }
      }, 150);
    };

    recognition = instance;
    try {
      instance.start();
      return true;
    } catch {
      stopSpeechRecognition();
      return false;
    }
  };

  const beginInputListening = async () => {
    listeningActive = true;
    if (state.phase === "idle" || state.phase === "error") {
      emitState({
        ...state,
        phase: "listening",
        errorMessage: null,
      });
    }
    if (preferServerPcm || state.sttAvailable) {
      await startPcmCapture();
      return;
    }
    const startedRecognition = startSpeechRecognition();
    if (!startedRecognition) {
      await startPcmCapture();
    }
  };

  const pauseInputListening = () => {
    listeningActive = false;
    stopSpeechRecognition();
    stopPcmCapture();
    if (state.phase === "listening") {
      emitState({
        ...state,
        phase: "idle",
      });
    }
  };

  const connect = async (): Promise<void> => {
    if (disposed) return;
    if (
      socket &&
      (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
    ) {
      if (connectPromise) return connectPromise;
      return;
    }

    emitState({
      ...state,
      phase: "connecting",
      errorMessage: null,
    });

    const wsUrl = await options.resolveWsUrl();
    if (disposed) return;

    connectPromise = new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      ws.binaryType = "arraybuffer";
      socket = ws;
      socketReady = false;
      let settled = false;
      let readyFallbackTimer: ReturnType<typeof setTimeout> | null = null;

      const clearReadyFallbackTimer = () => {
        if (readyFallbackTimer !== null) {
          clearTimeout(readyFallbackTimer);
          readyFallbackTimer = null;
        }
      };

      const settleResolve = () => {
        clearReadyFallbackTimer();
        if (cancelPendingConnect === settleResolve) {
          cancelPendingConnect = null;
        }
        if (!settled) {
          settled = true;
          resolve();
        }
      };

      const settleReject = (error: Error) => {
        clearReadyFallbackTimer();
        if (cancelPendingConnect === settleResolve) {
          cancelPendingConnect = null;
        }
        if (!settled) {
          settled = true;
          reject(error);
        }
      };

      cancelPendingConnect = settleResolve;

      ws.addEventListener("open", () => {
        if (disposed) {
          ws.close();
          settleResolve();
          return;
        }
        socketReady = true;
        serverSessionRequiresWakeWord = requireWakeWordEnabled;
        sendMessage({
          type: "start",
          language,
          mode,
          voiceReply: !muted,
          ...(options.wakeWord ? { wakeWord: options.wakeWord } : {}),
          ...(requireWakeWordEnabled ? { requireWakeWord: true } : {}),
          ...(currentActiveProjectId ? { activeProjectId: currentActiveProjectId } : {}),
          ...(currentActiveThreadId ? { activeThreadId: currentActiveThreadId } : {}),
        });
        if (!settled && readyFallbackTimer === null) {
          readyFallbackTimer = setTimeout(() => {
            readyFallbackTimer = null;
            settleResolve();
          }, READY_WAIT_TIMEOUT_MS);
        }
      });

      ws.addEventListener("message", (event) => {
        if (disposed) return;
        if (typeof event.data === "string") {
          const parsed = decodeServerEvent(event.data);
          if (Option.isSome(parsed)) {
            if (parsed.value.type === "audio_meta") {
              lastAudioMimeType = parsed.value.mimeType;
            }
            if (parsed.value.type === "wake_ack") {
              armWakeWindow(WAKE_ARM_WINDOW_MS);
            } else if (parsed.value.type === "follow_up_window") {
              armWakeWindow(parsed.value.durationMs);
            }
            const reduced = reduceOrbisVoiceEvent(state, parsed.value);
            if (
              parsed.value.type === "state" &&
              parsed.value.phase === "listening" &&
              requireWakeWordEnabled
            ) {
              emitState({
                ...reduced,
                standbyWakeWord: Date.now() >= armedUntilMs,
              });
            } else {
              emitState(reduced);
            }
            if (parsed.value.type === "ready") {
              settleResolve();
            }
          }
          return;
        }

        const handleBinary = (bytes: Uint8Array) => {
          const decision = shouldAcceptAudioFrame(bytes, state.activeTurnId);
          if (!decision.accept || !decision.payload || muted) return;
          audioQueue.push(decision.payload);
          void drainAudioQueue();
        };

        if (event.data instanceof ArrayBuffer) {
          handleBinary(new Uint8Array(event.data));
        } else if (typeof Blob !== "undefined" && event.data instanceof Blob) {
          void event.data.arrayBuffer().then((buffer) => {
            if (!disposed) {
              handleBinary(new Uint8Array(buffer));
            }
          });
        }
      });

      ws.addEventListener("error", () => {
        if (disposed) return;
        const message = m(msg("Could not connect to Orbis Live."));
        emitState({
          ...state,
          phase: "error",
          errorMessage: message,
        });
        settleReject(new Error(message));
      });

      ws.addEventListener("close", () => {
        if (socket === ws) {
          socket = null;
          socketReady = false;
          connectPromise = null;
        }
        settleResolve();
      });
    });

    await connectPromise;
  };

  const bargeIn = () => {
    const bumpedTurnId = state.activeTurnId + 1;
    stopPlayback();
    emitState({
      ...state,
      phase: listeningActive ? "listening" : "idle",
      activeTurnId: bumpedTurnId,
      errorMessage: null,
      pendingApproval: null,
    });
    sendMessage({
      type: "barge_in",
      turnId: bumpedTurnId,
    });
  };

  return {
    start: async () => {
      unlockAudio();
      try {
        await connect();
      } catch {
        return;
      }
      if (!disposed) {
        await beginInputListening();
      }
    },
    toggleListening: async () => {
      unlockAudio();
      if (listeningActive) {
        if (vadSpeechActive && vadHasSentAudio) {
          commitPcmTurn();
        }
        pauseInputListening();
        return;
      }
      if (!socket || !socketReady || socket.readyState !== WebSocket.OPEN) {
        try {
          await connect();
        } catch {
          return;
        }
      }
      if (!disposed) {
        await beginInputListening();
      }
    },
    sendText: (text: string) => {
      unlockAudio();
      const trimmed = text.trim();
      if (!trimmed || disposed) return;
      if (!socket || !socketReady || socket.readyState !== WebSocket.OPEN) {
        void connect().then(() => {
          if (!disposed) commitTextUtterance(trimmed);
        });
        return;
      }
      commitTextUtterance(trimmed);
    },
    bargeIn,
    setMuted: (nextMuted: boolean) => {
      muted = nextMuted;
      if (muted) {
        stopPlayback();
      }
    },
    setRequireWakeWord: (enabled: boolean) => {
      requireWakeWordEnabled = enabled;
      armedUntilMs = 0;
      clearWakeArmTimer();
      emitState({
        ...state,
        followUpRemainingMs: 0,
        standbyWakeWord: enabled && state.phase !== "thinking" && state.phase !== "speaking",
      });
    },
    updateContext: (context) => {
      const nextProjectId =
        context.activeProjectId !== undefined
          ? context.activeProjectId?.trim() || null
          : currentActiveProjectId;
      const nextThreadId =
        context.activeThreadId !== undefined
          ? context.activeThreadId?.trim() || null
          : currentActiveThreadId;
      if (nextProjectId === currentActiveProjectId && nextThreadId === currentActiveThreadId) {
        return;
      }
      currentActiveProjectId = nextProjectId;
      currentActiveThreadId = nextThreadId;
      if (socket && socket.readyState === WebSocket.OPEN) {
        sendMessage({
          type: "context_update",
          activeProjectId: currentActiveProjectId,
          activeThreadId: currentActiveThreadId,
        });
      }
    },
    unlockAudio,
    dispose: () => {
      disposed = true;
      listeningActive = false;
      cancelPendingConnect?.();
      cancelPendingConnect = null;
      clearWakeArmTimer();
      stopPlayback();
      stopSpeechRecognition();
      stopPcmCapture();
      if (socket) {
        if (socket.readyState === WebSocket.OPEN) {
          try {
            socket.send(JSON.stringify({ type: "stop" } satisfies OrbisVoiceClientMessage));
          } catch {
            // Ignore send error on shutdown.
          }
        }
        try {
          socket.close();
        } catch {
          // Ignore close error on shutdown.
        }
        socket = null;
      }
      if (audioContext && audioContext !== sharedUnlockedAudioContext) {
        void audioContext.close().catch(() => undefined);
      }
      audioContext = null;
    },
  };
}
