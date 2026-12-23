import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const ORBIS_VOICE_WS_PATH = "/ws/orbis-voice";
export const ORBIS_VOICE_MAX_AUDIO_BYTES = 10 * 1024 * 1024;

export const OrbisVoiceMode = Schema.Literals([
  "auto",
  "fast_free",
  "gemini_live",
  "openai_realtime",
]);
export type OrbisVoiceMode = typeof OrbisVoiceMode.Type;

export const OrbisVoicePhase = Schema.Literals([
  "idle",
  "connecting",
  "listening",
  "thinking",
  "speaking",
  "error",
]);
export type OrbisVoicePhase = typeof OrbisVoicePhase.Type;

export const OrbisVoiceLanguage = Schema.Literals(["auto", "id", "en"]);
export type OrbisVoiceLanguage = typeof OrbisVoiceLanguage.Type;

export const OrbisVoiceBackgroundReaction = Schema.Literals(["hud-pill", "open-orb"]);
export type OrbisVoiceBackgroundReaction = typeof OrbisVoiceBackgroundReaction.Type;

export const OrbisVoiceDaemonState = Schema.Literals([
  "off",
  "standby",
  "armed",
  "capturing",
  "thinking",
  "speaking",
  "follow_up",
  "muted",
  "error",
]);
export type OrbisVoiceDaemonState = typeof OrbisVoiceDaemonState.Type;

export const DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID = "handy-computer/Qwen3-ASR-0.6B-gguf";

export const OrbisVoiceClientMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("start"),
    language: Schema.optional(OrbisVoiceLanguage),
    mode: Schema.optional(OrbisVoiceMode),
    voiceReply: Schema.optional(Schema.Boolean),
    wakeWord: Schema.optional(Schema.String),
    requireWakeWord: Schema.optional(Schema.Boolean),
    backgroundClient: Schema.optional(Schema.Boolean),
    activeProjectId: Schema.optional(Schema.String),
    activeThreadId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("context_update"),
    activeProjectId: Schema.optional(Schema.NullOr(Schema.String)),
    activeThreadId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  Schema.Struct({
    type: Schema.Literal("utterance_text"),
    text: TrimmedNonEmptyString,
    turnId: NonNegativeInt,
    requireWakeWord: Schema.optional(Schema.Boolean),
    source: Schema.optional(Schema.Literals(["native_speech", "browser_speech", "text"])),
  }),
  Schema.Struct({
    type: Schema.Literal("audio_commit"),
    turnId: NonNegativeInt,
    sampleRate: Schema.optional(Schema.Int),
    mimeType: Schema.optional(Schema.String),
    requireWakeWord: Schema.optional(Schema.Boolean),
    localOnly: Schema.optional(Schema.Boolean),
  }),
  Schema.Struct({
    type: Schema.Literal("approval_reply"),
    turnId: NonNegativeInt,
    requestId: TrimmedNonEmptyString,
    decision: Schema.Literals(["approve", "deny"]),
  }),
  Schema.Struct({
    type: Schema.Literal("barge_in"),
    turnId: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("stop"),
  }),
]);
export type OrbisVoiceClientMessage = typeof OrbisVoiceClientMessage.Type;

export const OrbisVoiceServerEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("ready"),
    resolvedMode: Schema.Literals(["fast_free", "gemini_live", "openai_realtime"]),
    ttsEngine: Schema.String,
    sttAvailable: Schema.Boolean,
    greeting: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("state"),
    phase: OrbisVoicePhase,
    turnId: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("user_transcript"),
    turnId: NonNegativeInt,
    text: Schema.String,
    final: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("assistant_delta"),
    turnId: NonNegativeInt,
    text: Schema.String,
    final: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("tool_pill"),
    turnId: NonNegativeInt,
    label: Schema.String,
    status: Schema.Literals(["running", "done", "error"]),
  }),
  Schema.Struct({
    type: Schema.Literal("audio_meta"),
    turnId: NonNegativeInt,
    seq: NonNegativeInt,
    mimeType: Schema.String,
    byteLength: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("turn_done"),
    turnId: NonNegativeInt,
    latencyMs: NonNegativeInt,
    fastPath: Schema.Boolean,
  }),
  Schema.Struct({
    type: Schema.Literal("wake_ack"),
    turnId: NonNegativeInt,
    matchedPhrase: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal("wake_miss"),
    turnId: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("follow_up_window"),
    turnId: NonNegativeInt,
    durationMs: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("agent_thread"),
    turnId: NonNegativeInt,
    projectId: Schema.String,
    threadId: Schema.String,
    projectTitle: Schema.String,
    runId: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("approval_prompt"),
    turnId: NonNegativeInt,
    requestId: Schema.String,
    summary: Schema.String,
    risk: Schema.Literals(["low", "medium", "high"]),
  }),
  Schema.Struct({
    type: Schema.Literal("error"),
    turnId: NonNegativeInt,
    message: Schema.String,
  }),
]);
export type OrbisVoiceServerEvent = typeof OrbisVoiceServerEvent.Type;
