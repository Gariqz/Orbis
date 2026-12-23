// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off -- Spawns local TTS binaries, cleans temp files, and calls OpenAI TTS HTTP endpoint.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeWS from "@effect/platform-node/NodeWS";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { detectMixedOrIndonesianLanguage } from "@t3tools/shared/orbisVoice";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import { encodeAudioToOggOpus, MAX_TTS_AUDIO_BYTES } from "./audioEncode.ts";
import {
  EDGE_SEC_MS_GEC_VERSION,
  EDGE_TRUSTED_CLIENT_TOKEN,
  generateEdgeSecMsGecV2,
} from "./edgeDrm.ts";

const EDGE_TTS_WS_BASE_URL =
  "wss://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1";
const EDGE_CLOCK_SKEW_THRESHOLD_MS = 60_000;
const EDGE_TIMEOUT_MS = 15_000;
const EDGE_CIRCUIT_BREAKER_MS = 5 * 60 * 1000;
const LOCAL_TTS_TIMEOUT_MS = 20_000;
const OpenAiTtsRequestJson = Schema.fromJsonString(
  Schema.Struct({
    model: Schema.String,
    voice: Schema.String,
    input: Schema.String,
    response_format: Schema.String,
    instructions: Schema.String,
    speed: Schema.Number,
  }),
);
const encodeOpenAiTtsRequest = Schema.encodeSync(OpenAiTtsRequestJson);
const OPENAI_TTS_URL = "https://api.openai.com/v1/audio/speech";
const OPENAI_TTS_TIMEOUT_MS = 20_000;
const OPENAI_TTS_INSTRUCTIONS =
  "Speak warmly, naturally, and at a crisp conversational pace like a helpful human assistant.";
const GEMINI_TTS_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-preview-tts:generateContent";
const GEMINI_TTS_TIMEOUT_MS = 8_000;
const GEMINI_TTS_CIRCUIT_BREAKER_MS = 3 * 60 * 1000;
const GeminiTtsRequestJson = Schema.fromJsonString(
  Schema.Struct({
    contents: Schema.Array(
      Schema.Struct({
        parts: Schema.Array(
          Schema.Struct({
            text: Schema.String,
          }),
        ),
      }),
    ),
    generationConfig: Schema.Struct({
      responseModalities: Schema.Array(Schema.String),
      speechConfig: Schema.Struct({
        voiceConfig: Schema.Struct({
          prebuiltVoiceConfig: Schema.Struct({
            voiceName: Schema.String,
          }),
        }),
      }),
    }),
  }),
);
const encodeGeminiTtsRequest = Schema.encodeSync(GeminiTtsRequestJson);
const GeminiTtsResponseSchema = Schema.Struct({
  candidates: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          content: Schema.optionalKey(
            Schema.NullOr(
              Schema.Struct({
                parts: Schema.optionalKey(
                  Schema.NullOr(
                    Schema.Array(
                      Schema.Struct({
                        inlineData: Schema.optionalKey(
                          Schema.NullOr(
                            Schema.Struct({
                              data: Schema.optionalKey(Schema.NullOr(Schema.String)),
                              mimeType: Schema.optionalKey(Schema.NullOr(Schema.String)),
                            }),
                          ),
                        ),
                      }),
                    ),
                  ),
                ),
              }),
            ),
          ),
        }),
      ),
    ),
  ),
});
const decodeGeminiTtsResponse = Schema.decodeUnknownSync(GeminiTtsResponseSchema);
const OS_TTS_TIMEOUT_MS = 20_000;

const PIPER_MODEL_BY_LANG = {
  id: "id_ID-news_tts-medium.onnx",
  en: "en_US-lessac-medium.onnx",
} as const;

const ID_LANGUAGE_MARKERS = new Set([
  "yang",
  "dan",
  "di",
  "ke",
  "dari",
  "ini",
  "itu",
  "untuk",
  "dengan",
  "sudah",
  "belum",
  "bisa",
  "tidak",
  "gak",
  "nggak",
  "gua",
  "aku",
  "kamu",
  "bro",
  "saya",
  "atau",
  "kalau",
  "kalo",
  "tapi",
  "juga",
  "aja",
  "udah",
  "lagi",
  "mau",
  "ada",
  "buat",
  "rp",
  "ribu",
  "juta",
  "besok",
  "hari",
]);

const EN_LANGUAGE_MARKERS = new Set([
  "the",
  "and",
  "is",
  "are",
  "to",
  "of",
  "in",
  "for",
  "with",
  "this",
  "that",
  "have",
  "has",
  "not",
  "you",
  "your",
  "can",
  "will",
  "should",
  "from",
  "about",
  "here",
  "done",
]);

const textDecoder = new TextDecoder();

export type TtsEngine = "auto" | "edge" | "local-onnx" | "openai" | "gemini" | "os";
export type ConcreteTtsEngine = Exclude<TtsEngine, "auto">;
export type TtsLanguage = "auto" | "id" | "en";

export class TtsError extends Schema.TaggedError<TtsError>()("TtsError", {
  engine: Schema.optional(Schema.String),
  reason: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    return this.engine
      ? `TTS (${this.engine}) failed: ${this.reason}`
      : `TTS failed: ${this.reason}`;
  }
}

const isTtsError = Schema.is(TtsError);

export interface TtsSynthesizeInput {
  readonly text: string;
  readonly engine?: TtsEngine | undefined;
  readonly language?: TtsLanguage | undefined;
  readonly voiceId?: string | undefined;
  readonly openAiApiKey?: string | undefined;
  readonly geminiApiKey?: string | undefined;
  readonly format?: "ogg-opus" | "raw" | undefined;
  readonly maxChars?: number | undefined;
  readonly localBinaryPath?: string | undefined;
  readonly localModelDir?: string | undefined;
  readonly ffmpegPath?: string | undefined;
}

export interface TtsSynthesizeResult {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly fileName: string;
  readonly isOpus: boolean;
  readonly engine: ConcreteTtsEngine;
  readonly language: "id" | "en";
  readonly voiceId: string;
}

export interface EdgeWebSocketLike {
  readonly readyState: number;
  binaryType?: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  terminate?(): void;
  addEventListener?(type: string, listener: (...args: ReadonlyArray<unknown>) => void): void;
  removeEventListener?(type: string, listener: (...args: ReadonlyArray<unknown>) => void): void;
  on?(event: string, listener: (...args: ReadonlyArray<unknown>) => void): void;
  off?(event: string, listener: (...args: ReadonlyArray<unknown>) => void): void;
  removeListener?(event: string, listener: (...args: ReadonlyArray<unknown>) => void): void;
}

export type SpawnTtsProcess = (
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnOptions,
) => NodeChildProcess.ChildProcess;

export interface TtsServiceTestOptions {
  readonly platform?: NodeJS.Platform | undefined;
  readonly stateDir?: string | undefined;
  readonly localBinaryPath?: string | undefined;
  readonly ffmpegPath?: string | undefined;
  readonly createWebSocket?:
    | ((url: string, headers: Readonly<Record<string, string>>) => EdgeWebSocketLike)
    | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly spawn?: SpawnTtsProcess | undefined;
  readonly fileExists?: ((filePath: string) => Promise<boolean>) | undefined;
  readonly readFile?: ((filePath: string) => Promise<Uint8Array>) | undefined;
  readonly removeFile?: ((filePath: string) => Promise<void>) | undefined;
}

export function sanitizeTextForSpeech(rawText: string, maxChars = 1200): string {
  if (maxChars <= 0) return "";
  const trimmedRaw = rawText.trim();
  if (trimmedRaw.length === 0) return "";

  const hasFencedCode = /```[\s\S]*?```|~~~[\s\S]*?~~~/g.test(trimmedRaw);
  let text = trimmedRaw
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/~~~[\s\S]*?~~~/g, " ")
    // Handle an unclosed trailing code fence gracefully too.
    .replace(/```[\s\S]*$/g, " ")
    .replace(/~~~[\s\S]*$/g, " ");

  if (hasFencedCode && text.trim().length === 0) {
    const snippetMsg = "Code snippet sent in text.";
    return snippetMsg.length <= maxChars ? snippetMsg : snippetMsg.slice(0, maxChars).trim();
  }

  text = text
    // Markdown images and links: ![alt](url) / [label](url) -> alt / label
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    // Bare URLs
    .replace(/https?:\/\/[^\s)>]+/gi, " ")
    // Inline code backticks
    .replace(/`([^`]*)`/g, "$1")
    .replace(/`/g, "")
    // Headings, blockquotes, horizontal rules, list markers
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*>[ \t]?/gm, "")
    .replace(/^[ \t]*[-*_]{3,}[ \t]*$/gm, " ")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "")
    .replace(/^[ \t]*\d+\.[ \t]+/gm, "")
    // Bold, strikethrough, italic (avoid stripping underscores inside snake_case)
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, "$1$2")
    // Collapse whitespace
    .replace(/\s+/g, " ")
    .trim();

  if (text.length === 0) {
    return hasFencedCode ? "Code snippet sent in text.".slice(0, maxChars) : "";
  }
  if (text.length <= maxChars) return text;

  const minCut = Math.floor(maxChars * 0.5);
  const window = text.slice(0, maxChars);

  let sentenceCut = -1;
  for (let i = window.length - 1; i >= minCut; i -= 1) {
    const ch = window[i];
    if (ch === "." || ch === "!" || ch === "?") {
      const next = text[i + 1];
      if (next === undefined || /\s/.test(next)) {
        sentenceCut = i + 1;
        break;
      }
    }
  }
  if (sentenceCut > 0) {
    return window.slice(0, sentenceCut).trim();
  }

  const lastSpace = window.lastIndexOf(" ");
  if (lastSpace >= minCut) {
    return window.slice(0, lastSpace).trim();
  }

  return window.trim();
}

export function detectSpeechLanguage(text: string): "id" | "en" {
  const tokens = text.toLowerCase().match(/[a-z]+/g);
  if (!tokens || tokens.length === 0) return "en";

  let idScore = 0;
  let enScore = 0;
  for (const token of tokens) {
    if (ID_LANGUAGE_MARKERS.has(token)) idScore += 1;
    if (EN_LANGUAGE_MARKERS.has(token)) enScore += 1;
  }

  return idScore > enScore ? "id" : "en";
}

export function escapeXmlForSsml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => {
    switch (ch) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      case "'":
        return "&apos;";
      default:
        return ch;
    }
  });
}

export function resolveEdgeVoice(lang: "id" | "en" | "mixed", overrideVoiceId?: string): string {
  const trimmed = overrideVoiceId?.trim();
  if (trimmed && trimmed.length > 0) return trimmed;
  return lang === "id" ? "id-ID-GadisNeural" : "en-US-AvaMultilingualNeural";
}

export function buildEdgeTtsWsUrl(nowMs: number, connectionId: string): string {
  const secMsGec = generateEdgeSecMsGecV2(nowMs);
  const params = new URLSearchParams({
    TrustedClientToken: EDGE_TRUSTED_CLIENT_TOKEN,
    "Sec-MS-GEC": secMsGec,
    "Sec-MS-GEC-Version": EDGE_SEC_MS_GEC_VERSION,
    ConnectionId: connectionId,
  });
  return `${EDGE_TTS_WS_BASE_URL}?${params.toString()}`;
}

function buildEdgeTtsHeaders(): Record<string, string> {
  const muid = NodeCrypto.randomBytes(16).toString("hex").toUpperCase();
  return {
    Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
    Pragma: "no-cache",
    "Cache-Control": "no-cache",
    "Accept-Language": "en-US,en;q=0.9",
    Cookie: `muid=${muid};`,
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0",
  };
}

export function buildEdgeSsml(text: string, voice: string, lang: "id" | "en" | "mixed"): string {
  const xmlLang = lang === "id" ? "id-ID" : "en-US";
  const rate = lang === "id" ? "+16%" : "+12%";
  return `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='${xmlLang}'><voice name='${escapeXmlForSsml(voice)}'><prosody rate='${rate}'>${escapeXmlForSsml(text)}</prosody></voice></speak>`;
}

export function wrapPcm16AsWav(pcmBytes: Uint8Array, sampleRate: number, channels = 1): Uint8Array {
  const out = new Uint8Array(44 + pcmBytes.byteLength);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  view.setUint32(4, 36 + pcmBytes.byteLength, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8); // WAVE
  out.set([0x66, 0x6d, 0x74, 0x20], 12); // fmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * 2, true);
  view.setUint16(32, channels * 2, true);
  view.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36); // data
  view.setUint32(40, pcmBytes.byteLength, true);
  out.set(pcmBytes, 44);
  return out;
}

export function selectDarwinVoice(
  voiceListOutput: string,
  lang: "id" | "en",
  overrideVoiceId?: string,
): string | undefined {
  const override = overrideVoiceId?.trim();
  if (override && override.length > 0) return override;

  const lines = voiceListOutput.split(/\r?\n/);
  const localePattern = lang === "id" ? /\bid_ID\b/i : /\b(?:en_US|en_GB)\b/i;
  const qualityTiers = [/\(siri\)/i, /\(premium\)/i, /\(enhanced\)/i] as const;

  const extractVoiceName = (line: string): string | undefined => {
    const beforeLocale = line.split(/\s+[a-z]{2}_[A-Z]{2}\b/)[0]?.trim();
    if (!beforeLocale) return undefined;
    const match = /^(.*?\((?:siri|premium|enhanced)\))/i.exec(beforeLocale);
    if (match?.[1]) return match[1].trim();
    return beforeLocale.replace(/\s*\([^)]*\)\s*$/, "").trim() || beforeLocale;
  };

  for (const tierPattern of qualityTiers) {
    for (const line of lines) {
      if (localePattern.test(line) && tierPattern.test(line)) {
        const extracted = extractVoiceName(line);
        if (extracted) return extracted;
      }
    }
  }

  const lower = voiceListOutput.toLowerCase();
  if (lang === "id") {
    return lower.includes("damayanti") ? "Damayanti" : undefined;
  }
  return lower.includes("samantha") ? "Samantha" : undefined;
}

function fileNameForMimeType(mimeType: string, isOpus: boolean): string {
  const lower = mimeType.toLowerCase();
  if (isOpus || lower.includes("ogg")) return "voice.ogg";
  if (lower.includes("wav")) return "voice.wav";
  if (lower.includes("aiff")) return "voice.aiff";
  return "voice.mp3";
}

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

function concatChunks(chunks: ReadonlyArray<Uint8Array>, totalBytes: number): Uint8Array {
  const out = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

interface RawSynthesizeResult {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly isOpus: boolean;
  readonly engine: ConcreteTtsEngine;
  readonly voiceId: string;
}

export class TtsService extends Context.Service<
  TtsService,
  {
    readonly synthesize: (
      input: TtsSynthesizeInput,
    ) => Effect.Effect<TtsSynthesizeResult, TtsError>;
  }
>()("t3/speech/TtsService") {}

const makeTtsService = Effect.fnUntraced(function* (testOptions?: TtsServiceTestOptions) {
  const clock = yield* Clock.Clock;
  const now = () => clock.currentTimeMillisUnsafe();

  const hostPlatform = yield* HostProcess.Platform;
  const serverConfigOpt = yield* Effect.serviceOption(ServerConfig.ServerConfig);

  const platform = testOptions?.platform ?? hostPlatform;
  const configuredStateDir =
    testOptions?.stateDir ??
    Option.match(serverConfigOpt, {
      onNone: () => undefined,
      onSome: (config) => config.stateDir,
    });

  const spawnFn: SpawnTtsProcess = testOptions?.spawn ?? NodeChildProcess.spawn;
  const fetchFn = testOptions?.fetch ?? globalThis.fetch;
  const createWs =
    testOptions?.createWebSocket ??
    ((url: string, headers: Readonly<Record<string, string>>): EdgeWebSocketLike =>
      new NodeWS.WebSocket(url, { headers: { ...headers } }));
  const fileExists =
    testOptions?.fileExists ??
    (async (filePath: string) => {
      try {
        await NodeFSP.access(filePath);
        return true;
      } catch {
        return false;
      }
    });
  const readFile =
    testOptions?.readFile ??
    (async (filePath: string) => new Uint8Array(await NodeFSP.readFile(filePath)));
  const removeFile =
    testOptions?.removeFile ??
    (async (filePath: string) => {
      await NodeFSP.rm(filePath, { force: true }).catch(() => undefined);
    });

  let edgeCircuitOpenUntilMs = 0;
  let edgeClockSkewMs = 0;
  let geminiCircuitOpenUntilMs = 0;
  let darwinVoicesCache: string | null = null;

  const tripEdgeCircuit = () => {
    edgeCircuitOpenUntilMs = now() + EDGE_CIRCUIT_BREAKER_MS;
  };

  const runSpawnWithStdin = (
    engine: ConcreteTtsEngine,
    command: string,
    args: ReadonlyArray<string>,
    stdinText: string | undefined,
    timeoutMs: number,
    envOverrides?: Readonly<Record<string, string>>,
  ): Effect.Effect<Uint8Array, TtsError> =>
    Effect.callback<Uint8Array, TtsError>((resume) => {
      let settled = false;
      const stdoutChunks: Array<Uint8Array> = [];
      let totalStdout = 0;

      let child: NodeChildProcess.ChildProcess;
      try {
        child = spawnFn(command, args, {
          stdio: ["pipe", "pipe", "pipe"],
          windowsHide: true,
          ...(envOverrides ? { env: { ...process.env, ...envOverrides } } : {}),
        });
      } catch (cause) {
        const code = (cause as NodeJS.ErrnoException | undefined)?.code;
        resume(
          Effect.fail(
            new TtsError({
              engine,
              reason: code === "ENOENT" ? "binary_not_found" : "spawn_failed",
              cause,
            }),
          ),
        );
        return Effect.void;
      }

      const killChild = () => {
        try {
          if (child.exitCode === null && child.signalCode === null) {
            child.kill("SIGKILL");
          }
        } catch {
          // Ignore already-exited child errors.
        }
      };

      const fail = (error: TtsError) => {
        if (settled) return;
        settled = true;
        killChild();
        resume(Effect.fail(error));
      };

      child.stdin?.on("error", () => {
        // Ignore EPIPE when child exits early.
      });

      child.stdout?.on("data", (chunk: Uint8Array) => {
        if (settled) return;
        totalStdout += chunk.byteLength;
        if (totalStdout > MAX_TTS_AUDIO_BYTES) {
          fail(new TtsError({ engine, reason: "output_too_large" }));
          return;
        }
        stdoutChunks.push(chunk);
      });

      child.on("error", (err: NodeJS.ErrnoException) => {
        fail(
          new TtsError({
            engine,
            reason: err.code === "ENOENT" ? "binary_not_found" : "process_error",
            cause: err,
          }),
        );
      });

      child.on("close", (code) => {
        if (settled) return;
        if (code !== 0) {
          fail(new TtsError({ engine, reason: `exit_code_${code ?? "unknown"}` }));
          return;
        }
        settled = true;
        resume(Effect.succeed(concatChunks(stdoutChunks, totalStdout)));
      });

      if (stdinText !== undefined) {
        child.stdin?.end(stdinText, "utf8");
      } else {
        child.stdin?.end();
      }

      return Effect.sync(() => {
        settled = true;
        killChild();
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(timeoutMs),
        orElse: () => Effect.fail(new TtsError({ engine, reason: "timeout" })),
      }),
    );

  const synthesizeEdge = Effect.fn("TtsService.synthesizeEdge")(function* (
    text: string,
    lang: "id" | "en" | "mixed",
    overrideVoiceId?: string,
  ): Effect.fn.Return<RawSynthesizeResult, TtsError> {
    if (now() < edgeCircuitOpenUntilMs) {
      return yield* new TtsError({ engine: "edge", reason: "circuit_open" });
    }

    const voiceId = resolveEdgeVoice(lang, overrideVoiceId);
    const ssml = buildEdgeSsml(text, voiceId, lang);
    const effectiveNowMs = now() + edgeClockSkewMs;
    const timestamp = DateTime.formatIso(DateTime.makeUnsafe(effectiveNowMs));
    const requestId = NodeCrypto.randomUUID().replaceAll("-", "");
    const wsUrl = buildEdgeTtsWsUrl(effectiveNowMs, requestId);
    const wsHeaders = buildEdgeTtsHeaders();

    const audioBytes = yield* Effect.callback<Uint8Array, TtsError>((resume) => {
      let settled = false;
      let turnEnded = false;
      let totalAudioBytes = 0;
      const audioChunks: Array<Uint8Array> = [];

      let socket: EdgeWebSocketLike;
      try {
        socket = createWs(wsUrl, wsHeaders);
        socket.binaryType = "arraybuffer";
      } catch (cause) {
        resume(Effect.fail(new TtsError({ engine: "edge", reason: "ws_connect_failed", cause })));
        return Effect.void;
      }

      const cleanups: Array<() => void> = [];
      const addListener = (event: string, handler: (...args: ReadonlyArray<unknown>) => void) => {
        if (typeof socket.on === "function") {
          socket.on(event, handler);
          cleanups.push(() => {
            if (typeof socket.off === "function") {
              socket.off(event, handler);
            } else {
              socket.removeListener?.(event, handler);
            }
          });
          return;
        }
        socket.addEventListener?.(event, handler);
        cleanups.push(() => socket.removeEventListener?.(event, handler));
      };

      let socketCleanedUp = false;
      const cleanupSocket = () => {
        if (socketCleanedUp) return;
        socketCleanedUp = true;
        for (const dispose of cleanups) dispose();
        cleanups.length = 0;
        // Guard against ws.terminate() emitting an unhandled 'error' after listeners are removed.
        if (typeof socket.on === "function") {
          socket.on("error", () => {});
        } else {
          socket.addEventListener?.("error", () => {});
        }
        try {
          if (typeof socket.terminate === "function") {
            socket.terminate();
          } else {
            socket.close();
          }
        } catch {
          // Ignore close errors.
        }
      };

      const fail = (error: TtsError) => {
        if (settled) return;
        settled = true;
        cleanupSocket();
        resume(Effect.fail(error));
      };

      const succeed = (bytes: Uint8Array) => {
        if (settled) return;
        settled = true;
        cleanupSocket();
        resume(Effect.succeed(bytes));
      };

      addListener("open", () => {
        if (settled) return;
        try {
          const configFrame =
            `X-Timestamp:${timestamp}\r\n` +
            `Content-Type:application/json; charset=utf-8\r\n` +
            `Path:speech.config\r\n\r\n` +
            JSON.stringify({
              context: {
                synthesis: {
                  audio: {
                    metadataoptions: {
                      sentenceBoundaryEnabled: "false",
                      wordBoundaryEnabled: "false",
                    },
                    outputFormat: "audio-24khz-48kbitrate-mono-mp3",
                  },
                },
              },
            });
          const ssmlFrame =
            `X-RequestId:${requestId}\r\n` +
            `Content-Type:application/ssml+xml\r\n` +
            `X-Timestamp:${timestamp}\r\n` +
            `Path:ssml\r\n\r\n` +
            ssml;
          socket.send(configFrame);
          socket.send(ssmlFrame);
        } catch (cause) {
          fail(new TtsError({ engine: "edge", reason: "ws_send_failed", cause }));
        }
      });

      addListener("unexpected-response", (_req: unknown, res: unknown) => {
        const statusCode =
          typeof res === "object" && res !== null && "statusCode" in res
            ? Number((res as { statusCode?: unknown }).statusCode)
            : 0;
        if (
          statusCode === 403 &&
          typeof res === "object" &&
          res !== null &&
          "headers" in res &&
          typeof (res as { headers?: unknown }).headers === "object" &&
          (res as { headers?: unknown }).headers !== null
        ) {
          const headersObj = (res as { headers: Record<string, unknown> }).headers;
          const rawDate = headersObj.date ?? headersObj.Date;
          const dateStr = Array.isArray(rawDate) ? rawDate[0] : rawDate;
          if (typeof dateStr === "string") {
            const serverMs = Date.parse(dateStr);
            if (Number.isFinite(serverMs)) {
              const skewMs = serverMs - now();
              if (Math.abs(skewMs) > EDGE_CLOCK_SKEW_THRESHOLD_MS) {
                edgeClockSkewMs = skewMs;
              }
            }
          }
        }
        const reason =
          statusCode === 403 || statusCode === 429
            ? `http_${statusCode}`
            : `http_${statusCode || "unexpected"}`;
        fail(new TtsError({ engine: "edge", reason }));
      });

      addListener("message", (raw: unknown, isBinary?: unknown) => {
        if (settled) return;
        const payload =
          typeof raw === "object" && raw !== null && "data" in raw
            ? (raw as { data: unknown }).data
            : raw;

        if (typeof payload === "string" || isBinary === false) {
          const textMsg =
            typeof payload === "string"
              ? payload
              : textDecoder.decode(toUint8Array(payload) ?? new Uint8Array(0));
          if (textMsg.includes("Path:turn.end")) {
            turnEnded = true;
            if (totalAudioBytes === 0) {
              fail(new TtsError({ engine: "edge", reason: "empty_audio" }));
              return;
            }
            succeed(concatChunks(audioChunks, totalAudioBytes));
          }
          return;
        }

        const frameBytes = toUint8Array(payload);
        if (!frameBytes || frameBytes.byteLength < 2) return;
        const headerLen = (frameBytes[0]! << 8) | frameBytes[1]!;
        if (2 + headerLen > frameBytes.byteLength) return;
        const headerText = textDecoder.decode(frameBytes.subarray(2, 2 + headerLen));
        if (headerText.includes("Path:audio")) {
          const audioSlice = frameBytes.subarray(2 + headerLen);
          if (audioSlice.byteLength > 0) {
            totalAudioBytes += audioSlice.byteLength;
            if (totalAudioBytes > MAX_TTS_AUDIO_BYTES) {
              fail(new TtsError({ engine: "edge", reason: "output_too_large" }));
              return;
            }
            audioChunks.push(audioSlice.slice());
          }
        }
        if (headerText.includes("Path:turn.end")) {
          turnEnded = true;
          if (totalAudioBytes === 0) {
            fail(new TtsError({ engine: "edge", reason: "empty_audio" }));
            return;
          }
          succeed(concatChunks(audioChunks, totalAudioBytes));
        }
      });

      addListener("error", (err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err ?? "");
        const statusMatch = /\b(403|429)\b/.exec(msg);
        fail(
          new TtsError({
            engine: "edge",
            reason: statusMatch ? `http_${statusMatch[1]}` : "ws_error",
            cause: err,
          }),
        );
      });

      addListener("close", (code: unknown) => {
        if (settled) return;
        if (turnEnded && totalAudioBytes > 0) {
          succeed(concatChunks(audioChunks, totalAudioBytes));
          return;
        }
        fail(new TtsError({ engine: "edge", reason: `ws_closed_${String(code ?? "unknown")}` }));
      });

      return Effect.sync(() => {
        settled = true;
        cleanupSocket();
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(EDGE_TIMEOUT_MS),
        orElse: () => Effect.fail(new TtsError({ engine: "edge", reason: "timeout" })),
      }),
      Effect.tapError((error) =>
        Effect.sync(() => {
          if (error.reason !== "empty_audio") {
            tripEdgeCircuit();
          }
        }).pipe(
          Effect.andThen(
            Effect.logWarning(
              `Edge TTS failed (${error.reason}); circuit breaker open for 5 minutes.`,
            ),
          ),
        ),
      ),
    );

    edgeCircuitOpenUntilMs = 0;
    return {
      bytes: audioBytes,
      mimeType: "audio/mpeg",
      isOpus: false,
      engine: "edge",
      voiceId,
    };
  });

  const synthesizeLocalOnnx = Effect.fn("TtsService.synthesizeLocalOnnx")(function* (
    text: string,
    lang: "id" | "en",
    input: TtsSynthesizeInput,
  ): Effect.fn.Return<RawSynthesizeResult, TtsError> {
    const modelDir =
      input.localModelDir?.trim() ||
      (configuredStateDir
        ? NodePath.join(configuredStateDir, "speech", "models", "tts")
        : undefined);
    if (!modelDir) {
      return yield* new TtsError({ engine: "local-onnx", reason: "model_dir_unconfigured" });
    }

    const modelFilename = PIPER_MODEL_BY_LANG[lang];
    const modelPath = NodePath.join(modelDir, modelFilename);
    const hasModel = yield* Effect.tryPromise({
      try: () => fileExists(modelPath),
      catch: (cause) =>
        new TtsError({ engine: "local-onnx", reason: "model_access_failed", cause }),
    });
    if (!hasModel) {
      return yield* new TtsError({ engine: "local-onnx", reason: "model_not_found" });
    }

    const binary = input.localBinaryPath?.trim() || testOptions?.localBinaryPath?.trim() || "piper";
    const tempWavPath = NodePath.join(
      NodeOS.tmpdir(),
      `t3-tts-piper-${NodeCrypto.randomUUID()}.wav`,
    );

    const wavBytes = yield* runSpawnWithStdin(
      "local-onnx",
      binary,
      ["--model", modelPath, "--output_file", tempWavPath],
      text,
      LOCAL_TTS_TIMEOUT_MS,
    ).pipe(
      Effect.andThen(
        Effect.tryPromise({
          try: () => readFile(tempWavPath),
          catch: (cause) =>
            new TtsError({ engine: "local-onnx", reason: "output_read_failed", cause }),
        }),
      ),
      Effect.ensuring(Effect.promise(() => removeFile(tempWavPath))),
    );

    if (wavBytes.byteLength === 0) {
      return yield* new TtsError({ engine: "local-onnx", reason: "empty_audio" });
    }

    return {
      bytes: wavBytes,
      mimeType: "audio/wav",
      isOpus: false,
      engine: "local-onnx",
      voiceId: input.voiceId?.trim() || modelFilename.replace(/\.onnx$/, ""),
    };
  });

  const synthesizeOpenAi = Effect.fn("TtsService.synthesizeOpenAi")(function* (
    text: string,
    _lang: "id" | "en",
    input: TtsSynthesizeInput,
  ): Effect.fn.Return<RawSynthesizeResult, TtsError> {
    const apiKey = input.openAiApiKey?.trim();
    if (!apiKey) {
      return yield* new TtsError({ engine: "openai", reason: "missing_api_key" });
    }

    const voiceId = input.voiceId?.trim() || "coral";
    const wantRaw = input.format === "raw";
    const responseFormat = wantRaw ? "mp3" : "opus";

    const bytes = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetchFn(OPENAI_TTS_URL, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
          },
          body: encodeOpenAiTtsRequest({
            model: "gpt-4o-mini-tts",
            voice: voiceId,
            input: text,
            response_format: responseFormat,
            instructions: OPENAI_TTS_INSTRUCTIONS,
            speed: 1.08,
          }),
          signal,
        });
        if (!response.ok) {
          throw new TtsError({ engine: "openai", reason: `http_${response.status}` });
        }
        const buf = new Uint8Array(await response.arrayBuffer());
        if (buf.byteLength === 0) {
          throw new TtsError({ engine: "openai", reason: "empty_audio" });
        }
        if (buf.byteLength > MAX_TTS_AUDIO_BYTES) {
          throw new TtsError({ engine: "openai", reason: "output_too_large" });
        }
        return buf;
      },
      catch: (cause) =>
        isTtsError(cause)
          ? cause
          : new TtsError({ engine: "openai", reason: "request_failed", cause }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(OPENAI_TTS_TIMEOUT_MS),
        orElse: () => Effect.fail(new TtsError({ engine: "openai", reason: "timeout" })),
      }),
    );

    if (wantRaw) {
      return {
        bytes,
        mimeType: "audio/mpeg",
        isOpus: false,
        engine: "openai",
        voiceId,
      };
    }

    return {
      bytes,
      mimeType: "audio/ogg; codecs=opus",
      isOpus: true,
      engine: "openai",
      voiceId,
    };
  });

  const synthesizeGemini = Effect.fn("TtsService.synthesizeGemini")(function* (
    text: string,
    input: TtsSynthesizeInput,
  ): Effect.fn.Return<RawSynthesizeResult, TtsError> {
    if (now() < geminiCircuitOpenUntilMs) {
      return yield* new TtsError({ engine: "gemini", reason: "circuit_open" });
    }

    const apiKey = input.geminiApiKey?.trim();
    if (!apiKey) {
      return yield* new TtsError({ engine: "gemini", reason: "missing_api_key" });
    }

    const voiceId = input.voiceId?.trim() || "Aoede";

    const result = yield* Effect.tryPromise({
      try: async (signal) => {
        const response = await fetchFn(GEMINI_TTS_URL, {
          method: "POST",
          headers: {
            "x-goog-api-key": apiKey,
            "Content-Type": "application/json",
          },
          body: encodeGeminiTtsRequest({
            contents: [
              {
                parts: [
                  {
                    text: `Speak warmly, naturally, and at a crisp conversational pace: ${text}`,
                  },
                ],
              },
            ],
            generationConfig: {
              responseModalities: ["AUDIO"],
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: {
                    voiceName: voiceId,
                  },
                },
              },
            },
          }),
          signal,
        });
        if (!response.ok) {
          throw new TtsError({ engine: "gemini", reason: `http_${response.status}` });
        }
        const parsed = decodeGeminiTtsResponse(await response.json());
        const inlineData = parsed.candidates?.[0]?.content?.parts?.[0]?.inlineData;
        const base64Data = inlineData?.data?.trim();
        if (!base64Data) {
          throw new TtsError({ engine: "gemini", reason: "empty_audio" });
        }
        const nodeBuf = Buffer.from(base64Data, "base64");
        const rawBytes = new Uint8Array(nodeBuf.buffer, nodeBuf.byteOffset, nodeBuf.byteLength);
        if (rawBytes.byteLength === 0) {
          throw new TtsError({ engine: "gemini", reason: "empty_audio" });
        }
        if (rawBytes.byteLength > MAX_TTS_AUDIO_BYTES) {
          throw new TtsError({ engine: "gemini", reason: "output_too_large" });
        }

        const rawMime = inlineData?.mimeType?.trim() || "audio/L16;rate=24000";
        const lowerMime = rawMime.toLowerCase();
        if (lowerMime.startsWith("audio/l16") || lowerMime.startsWith("audio/pcm")) {
          const rateMatch = /rate=(\d+)/i.exec(rawMime);
          const parsedRate = rateMatch?.[1] ? Number(rateMatch[1]) : 24_000;
          const sampleRate = Number.isFinite(parsedRate) && parsedRate > 0 ? parsedRate : 24_000;
          const wavBytes = wrapPcm16AsWav(rawBytes, sampleRate, 1);
          if (wavBytes.byteLength > MAX_TTS_AUDIO_BYTES) {
            throw new TtsError({ engine: "gemini", reason: "output_too_large" });
          }
          return {
            bytes: wavBytes,
            mimeType: "audio/wav",
            isOpus: false,
            engine: "gemini" as const,
            voiceId,
          };
        }

        const normalizedMime = lowerMime.includes("opus")
          ? lowerMime
          : rawMime.split(";", 1)[0]?.trim().toLowerCase() || "audio/wav";
        return {
          bytes: rawBytes,
          mimeType: normalizedMime,
          isOpus: normalizedMime.includes("opus"),
          engine: "gemini" as const,
          voiceId,
        };
      },
      catch: (cause) =>
        isTtsError(cause)
          ? cause
          : new TtsError({ engine: "gemini", reason: "request_failed", cause }),
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(GEMINI_TTS_TIMEOUT_MS),
        orElse: () => Effect.fail(new TtsError({ engine: "gemini", reason: "timeout" })),
      }),
      Effect.tapError((error) => {
        if (
          error.reason === "http_429" ||
          error.reason === "http_403" ||
          error.reason === "timeout" ||
          error.reason === "request_failed"
        ) {
          geminiCircuitOpenUntilMs = now() + GEMINI_TTS_CIRCUIT_BREAKER_MS;
          return Effect.logWarning(
            `Gemini TTS failed (${error.reason}); circuit breaker open for 3 minutes.`,
          );
        }
        return Effect.void;
      }),
    );

    geminiCircuitOpenUntilMs = 0;
    return result;
  });

  const getDarwinVoices = Effect.fnUntraced(function* () {
    if (darwinVoicesCache !== null) return darwinVoicesCache;
    const out = yield* runSpawnWithStdin("os", "say", ["-v", "?"], undefined, 5_000).pipe(
      Effect.orElseSucceed(() => new Uint8Array(0)),
    );
    darwinVoicesCache = textDecoder.decode(out);
    return darwinVoicesCache;
  });

  const synthesizeOs = Effect.fn("TtsService.synthesizeOs")(function* (
    text: string,
    lang: "id" | "en",
    overrideVoiceId?: string,
  ): Effect.fn.Return<RawSynthesizeResult, TtsError> {
    if (platform === "darwin") {
      let voice = overrideVoiceId?.trim() || undefined;
      if (!voice) {
        const voiceList = yield* getDarwinVoices();
        voice = selectDarwinVoice(voiceList, lang);
      }
      const tempWavPath = NodePath.join(
        NodeOS.tmpdir(),
        `t3-tts-say-${NodeCrypto.randomUUID()}.wav`,
      );
      const args = [
        ...(voice ? ["-v", voice] : []),
        "--data-format=LEI16@22050",
        "--file-format=WAVE",
        "-r",
        "212",
        "-o",
        tempWavPath,
        "-f",
        "-",
      ];
      const wavBytes = yield* runSpawnWithStdin("os", "say", args, text, OS_TTS_TIMEOUT_MS).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () => readFile(tempWavPath),
            catch: (cause) => new TtsError({ engine: "os", reason: "output_read_failed", cause }),
          }),
        ),
        Effect.ensuring(Effect.promise(() => removeFile(tempWavPath))),
      );
      if (wavBytes.byteLength === 0) {
        return yield* new TtsError({ engine: "os", reason: "empty_audio" });
      }
      return {
        bytes: wavBytes,
        mimeType: "audio/wav",
        isOpus: false,
        engine: "os",
        voiceId: voice ?? "default",
      };
    }

    if (platform === "win32") {
      const tempWavPath = NodePath.join(
        NodeOS.tmpdir(),
        `t3-tts-sapi-${NodeCrypto.randomUUID()}.wav`,
      );
      const voice = overrideVoiceId?.trim() ?? "";
      const script =
        "Add-Type -AssemblyName System.Speech; " +
        "$s = New-Object System.Speech.Synthesis.SpeechSynthesizer; " +
        "if ($env:T3_TTS_VOICE) { $s.SelectVoice($env:T3_TTS_VOICE) }; " +
        "$s.Rate = 2; " +
        "$s.SetOutputToWaveFile($env:T3_TTS_OUT); " +
        "$s.Speak($env:T3_TTS_TEXT); " +
        "$s.Dispose()";
      const wavBytes = yield* runSpawnWithStdin(
        "os",
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", script],
        undefined,
        OS_TTS_TIMEOUT_MS,
        {
          T3_TTS_TEXT: text,
          T3_TTS_OUT: tempWavPath,
          ...(voice.length > 0 ? { T3_TTS_VOICE: voice } : {}),
        },
      ).pipe(
        Effect.andThen(
          Effect.tryPromise({
            try: () => readFile(tempWavPath),
            catch: (cause) => new TtsError({ engine: "os", reason: "output_read_failed", cause }),
          }),
        ),
        Effect.ensuring(Effect.promise(() => removeFile(tempWavPath))),
      );
      if (wavBytes.byteLength === 0) {
        return yield* new TtsError({ engine: "os", reason: "empty_audio" });
      }
      return {
        bytes: wavBytes,
        mimeType: "audio/wav",
        isOpus: false,
        engine: "os",
        voiceId: voice || "System.Speech",
      };
    }

    return yield* new TtsError({ engine: "os", reason: `unsupported_platform_${platform}` });
  });

  const runEngine = (
    engine: ConcreteTtsEngine,
    text: string,
    lang: "id" | "en",
    edgeLang: "id" | "en" | "mixed",
    input: TtsSynthesizeInput,
  ): Effect.Effect<RawSynthesizeResult, TtsError> => {
    switch (engine) {
      case "edge":
        return synthesizeEdge(text, edgeLang, input.voiceId);
      case "local-onnx":
        return synthesizeLocalOnnx(text, lang, input);
      case "openai":
        return synthesizeOpenAi(text, lang, input);
      case "gemini":
        return synthesizeGemini(text, input);
      case "os":
        return synthesizeOs(text, lang, input.voiceId);
    }
  };

  const synthesize: TtsService["Service"]["synthesize"] = Effect.fn("TtsService.synthesize")(
    function* (input) {
      const sanitizedText = sanitizeTextForSpeech(input.text, input.maxChars ?? 1200);
      if (sanitizedText.length === 0) {
        return yield* new TtsError({ reason: "empty_text" });
      }

      const detectedMixed = detectMixedOrIndonesianLanguage(sanitizedText);
      const language: "id" | "en" =
        input.language && input.language !== "auto"
          ? input.language
          : detectedMixed === "id"
            ? "id"
            : detectedMixed === "en"
              ? "en"
              : detectSpeechLanguage(sanitizedText);
      const edgeLanguage: "id" | "en" | "mixed" = detectedMixed === "mixed" ? "mixed" : language;

      const requestedEngine = input.engine ?? "auto";
      let rawResult: RawSynthesizeResult;

      if (requestedEngine === "auto") {
        const cascade: Array<ConcreteTtsEngine> = [];
        if (input.openAiApiKey?.trim()) cascade.push("openai");
        if (input.geminiApiKey?.trim()) cascade.push("gemini");
        cascade.push("edge", "local-onnx", "os");

        let chosen: RawSynthesizeResult | undefined;
        let lastError: TtsError | undefined;
        for (const candidate of cascade) {
          const attempt = yield* runEngine(
            candidate,
            sanitizedText,
            language,
            edgeLanguage,
            input,
          ).pipe(Effect.result);
          if (Result.isSuccess(attempt)) {
            chosen = attempt.success;
            break;
          }
          lastError = attempt.failure;
        }
        if (!chosen) {
          return yield* lastError ?? new TtsError({ reason: "all_engines_failed" });
        }
        rawResult = chosen;
      } else {
        rawResult = yield* runEngine(requestedEngine, sanitizedText, language, edgeLanguage, input);
      }

      if (input.format !== "raw" && !rawResult.isOpus) {
        const encoded = yield* encodeAudioToOggOpus(rawResult.bytes, rawResult.mimeType, {
          ffmpegPath: input.ffmpegPath ?? testOptions?.ffmpegPath,
        });
        return {
          bytes: encoded.bytes,
          mimeType: encoded.mimeType,
          fileName: fileNameForMimeType(encoded.mimeType, encoded.isOpus),
          isOpus: encoded.isOpus,
          engine: rawResult.engine,
          language,
          voiceId: rawResult.voiceId,
        };
      }

      return {
        bytes: rawResult.bytes,
        mimeType: rawResult.mimeType,
        fileName: fileNameForMimeType(rawResult.mimeType, rawResult.isOpus),
        isOpus: rawResult.isOpus,
        engine: rawResult.engine,
        language,
        voiceId: rawResult.voiceId,
      };
    },
  );

  return TtsService.of({ synthesize });
});

export const layer = Layer.effect(TtsService, makeTtsService());

export function makeLayerForTest(options?: TtsServiceTestOptions): Layer.Layer<TtsService> {
  return Layer.effect(TtsService, makeTtsService(options));
}
