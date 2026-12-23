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

export const OrbisVoiceClientMessage = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("start"),
    language: Schema.optional(OrbisVoiceLanguage),
    mode: Schema.optional(OrbisVoiceMode),
    voiceReply: Schema.optional(Schema.Boolean),
    wakeWord: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal("utterance_text"),
    text: TrimmedNonEmptyString,
    turnId: NonNegativeInt,
  }),
  Schema.Struct({
    type: Schema.Literal("audio_commit"),
    turnId: NonNegativeInt,
    sampleRate: Schema.optional(Schema.Int),
    mimeType: Schema.optional(Schema.String),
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
    type: Schema.Literal("error"),
    turnId: NonNegativeInt,
    message: Schema.String,
  }),
]);
export type OrbisVoiceServerEvent = typeof OrbisVoiceServerEvent.Type;
