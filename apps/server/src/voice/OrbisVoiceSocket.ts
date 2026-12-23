import {
  AuthOrchestrationOperateScope,
  DEFAULT_ORBIS_VOICE,
  DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
  DEFAULT_PRIVACY_FIREWALL,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  ORBIS_VOICE_MAX_AUDIO_BYTES,
  ORBIS_VOICE_WS_PATH,
  OrbisVoiceClientMessage,
  type OrbisVoiceLanguage,
  type OrbisVoiceMode,
  OrbisVoiceServerEvent,
  type SpeechTranscriptionOptions,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import {
  classifyOrbisFastIntent,
  classifyVoiceIntentTier,
  encodeTurnAudioFrame,
  isHallucinatedTranscript,
  matchOrbisWakeWord,
  parseVoiceApprovalDecision,
  pcm16ToFloat32,
  splitSpeechClauses,
} from "@t3tools/shared/orbisVoice";
import { scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import {
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
} from "effect/http";
import * as Socket from "effect/socket/Socket";
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeOS from "node:os";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as CalendarService from "../calendar/CalendarService.ts";
import * as LifeCaptureService from "../life/LifeCaptureService.ts";
import * as ProactivePredictionService from "../life/ProactivePredictionService.ts";
import * as TimeTravelRecallService from "../life/TimeTravelRecallService.ts";
import * as OsControlService from "../osControl/OsControlService.ts";
import * as EphemeralClipboardService from "../peer/EphemeralClipboardService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { decodeAudioTo16kMonoFloat32Pcm } from "../speech/audioDecode.ts";
import * as CloudSpeech from "../speech/CloudSpeech.ts";
import { getSpeechModel } from "../speech/model.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import * as TtsService from "../speech/TtsService.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as OrbisVoiceAgentService from "./OrbisVoiceAgentService.ts";

const ORBIS_VOICE_IDLE_TIMEOUT = "5 minutes";
const ORBIS_VOICE_MAX_SESSION_DURATION = "60 minutes";
const MAX_CONTROL_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_STT_UNCONFIGURED_MESSAGE =
  "No server STT configured. Use browser/device mic dictation or add a Groq key.";
const CLIPBOARD_READ_PATTERN =
  /\b(?:bacakan clipboard|cek clipboard|isi clipboard|read clipboard|what(?:'s| is) (?:on|in) (?:my )?clipboard)\b/iu;
const WHISPER_HALLUCINATION_PHRASE_PATTERN =
  /^(?:terima kasih telah menonton|thank you for watching|thanks for watching|subtitles by|subscribe|amara\.org)[.!?\s]*$/iu;

function isDroppedTranscript(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.length === 0 ||
    isHallucinatedTranscript(trimmed) ||
    WHISPER_HALLUCINATION_PHRASE_PATTERN.test(trimmed)
  );
}

const decodeClientMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrbisVoiceClientMessage),
);
const encodeServerEvent = Schema.encodeEffect(Schema.fromJsonString(OrbisVoiceServerEvent));
const BootstrapWakeModelBody = Schema.Struct({
  modelId: Schema.optional(Schema.String),
});
const decodeBootstrapWakeModelBody = Schema.decodeUnknownEffect(
  Schema.fromJsonString(BootstrapWakeModelBody),
);

function buildOrbisChatPrompt(userText: string): string {
  return `You are Orbis, a concise bilingual (Indonesian & English) voice assistant. Reply directly to the user's message in 1-2 short natural spoken sentences matching the user's language. No markdown, no bullet lists, no code blocks.

<user_message>
${userText}
</user_message>

Return only a JSON object with a single "transcription" string containing your spoken reply. Do not include Markdown fences or commentary.`;
}

function defaultChatFallbackReply(scrubbed: string, lang: "id" | "en"): string {
  return lang === "id"
    ? `Diterima: ${scrubbed}. Perintah instan yang tersedia: catat pengeluaran, rekap pengeluaran, jadwal hari ini, alert, atau stop.`
    : `Heard: ${scrubbed}. Instant commands work right away: log an expense, recap spending, today's schedule, alerts, or stop.`;
}

const INDONESIAN_CUES = new Set([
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
  "catat",
  "catet",
  "rekap",
  "pengeluaran",
  "pemasukan",
  "jadwal",
  "kalender",
  "acara",
  "rapat",
  "prediksi",
  "tagihan",
  "pengingat",
  "simpan",
  "ingatkan",
  "beli",
  "bayar",
  "makan",
  "dapat",
  "gaji",
  "hentikan",
  "berhenti",
  "tolong",
  "bulan",
  "minggu",
  "siap",
  "semua",
]);

const ENGLISH_CUES = new Set([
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
  "today",
  "week",
  "month",
  "schedule",
  "calendar",
  "meeting",
  "alerts",
  "alert",
  "recap",
  "spent",
  "bought",
  "paid",
  "log",
  "note",
  "stop",
]);

export interface OrbisVoiceSocketDeps {
  readonly serverSettings?:
    | Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">
    | undefined;
  readonly tts?: Pick<TtsService.TtsService["Service"], "synthesize"> | undefined;
  readonly cloudSpeech?:
    | (Pick<CloudSpeech.CloudSpeech["Service"], "configured" | "transcribe"> &
        Partial<
          Pick<
            CloudSpeech.CloudSpeech["Service"],
            "bestAvailableProvider" | "transcribeBestAvailable" | "resolveProviderApiKey"
          >
        >)
    | undefined;
  readonly speech?:
    | Pick<SpeechService.SpeechService["Service"], "status" | "transcribe">
    | undefined;
  readonly osControl?: Pick<OsControlService.OsControlService["Service"], "abortAll"> | undefined;
  readonly orbisVoiceAgent?:
    | Pick<
        OrbisVoiceAgentService.OrbisVoiceAgentService["Service"],
        | "dispatchVoiceTask"
        | "respondToPendingApproval"
        | "hasPendingApproval"
        | "interruptActiveRun"
      >
    | undefined;
  readonly ephemeralClipboard?:
    | Pick<EphemeralClipboardService.EphemeralClipboardService["Service"], "latest" | "push">
    | undefined;
  readonly calendar?: Pick<CalendarService.CalendarService["Service"], "getUpcoming"> | undefined;
  readonly predictions?:
    | Pick<ProactivePredictionService.ProactivePredictionService["Service"], "list">
    | undefined;
  readonly lifeCapture?:
    | Pick<LifeCaptureService.LifeCaptureService["Service"], "capture" | "recap">
    | undefined;
  readonly timeTravelRecall?:
    | Pick<TimeTravelRecallService.TimeTravelRecallService["Service"], "recall" | "buildDailyBrief">
    | undefined;
  readonly textGeneration?:
    | Pick<TextGeneration.TextGeneration["Service"], "generateTranscriptionPostProcessing">
    | undefined;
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

function resolveReplyLanguage(text: string, configured: OrbisVoiceLanguage): "id" | "en" {
  if (configured === "id") return "id";
  if (configured === "en") return "en";
  const tokens = text.toLowerCase().match(/[a-z]+/gu);
  if (!tokens || tokens.length === 0) return "en";
  let idScore = 0;
  let enScore = 0;
  for (const token of tokens) {
    if (INDONESIAN_CUES.has(token)) idScore += 1;
    if (ENGLISH_CUES.has(token)) enScore += 1;
  }
  return idScore > enScore ? "id" : "en";
}

function detectRecapPeriod(text: string): "today" | "week" | "month" {
  if (/\b(?:hari ini|today)\b/iu.test(text)) return "today";
  if (/\b(?:minggu|week)\b/iu.test(text)) return "week";
  return "month";
}

function formatRecapSpeechReply(
  recap: Effect.Success<ReturnType<LifeCaptureService.LifeCaptureService["Service"]["recap"]>>,
  lang: "id" | "en",
): string {
  const periodLabel =
    lang === "id"
      ? recap.period === "today"
        ? "hari ini"
        : recap.period === "week"
          ? "minggu ini"
          : recap.period === "month"
            ? "bulan ini"
            : "semua waktu"
      : recap.period === "today"
        ? "today"
        : recap.period === "week"
          ? "this week"
          : recap.period === "month"
            ? "this month"
            : "all time";

  if (recap.totalsByCurrency.length === 0) {
    return lang === "id"
      ? `Belum ada catatan pemasukan atau pengeluaran untuk ${periodLabel}.`
      : `No income or expense entries recorded for ${periodLabel}.`;
  }

  const currencyParts = recap.totalsByCurrency.map((total) =>
    lang === "id"
      ? `${total.currency} pengeluaran ${total.expense}, pemasukan ${total.income}, saldo ${total.net}`
      : `${total.currency} expense ${total.expense}, income ${total.income}, net ${total.net}`,
  );
  const topCategory = recap.topExpenseCategories[0];
  const topPart = topCategory
    ? lang === "id"
      ? ` Kategori terbesar: ${topCategory.category} ${topCategory.total} ${topCategory.currency}.`
      : ` Top category: ${topCategory.category} ${topCategory.total} ${topCategory.currency}.`
    : "";

  return lang === "id"
    ? `Rekap ${periodLabel}: ${currencyParts.join("; ")}.${topPart}`
    : `Recap for ${periodLabel}: ${currencyParts.join("; ")}.${topPart}`;
}

const hasCloudSttConfigured = Effect.fnUntraced(function* (
  cloudSpeech: OrbisVoiceSocketDeps["cloudSpeech"],
  reuseProviderCredentials: boolean,
) {
  if (!cloudSpeech) return false;
  if (cloudSpeech.bestAvailableProvider) {
    const exit = yield* cloudSpeech
      .bestAvailableProvider({ reuseProviderCredentials })
      .pipe(Effect.exit);
    if (Exit.isSuccess(exit)) {
      return exit.value !== null;
    }
    if (!String(Cause.squash(exit.cause)).includes("Unimplemented method")) {
      return false;
    }
  }
  const cloudKeys = yield* cloudSpeech.configured.pipe(
    Effect.orElseSucceed(() => ({ openai: false, xai: false, groq: false })),
  );
  return cloudKeys.groq || cloudKeys.openai;
});

/**
 * Runs a duplex Orbis Live voice session over an upgraded WebSocket.
 * Handles buffered PCM16 audio commits, fast-path intents, PII scrubbing,
 * clause-streamed Edge TTS audio frames, and O(1) barge-in cancellation.
 */
export const runOrbisVoiceSocket = Effect.fn("orbisVoice.runSocket")(function* (
  socket: Socket.Socket,
  deps?: OrbisVoiceSocketDeps,
) {
  const scope = yield* Scope.Scope;
  const writer = yield* socket.writer;
  const reader = yield* socket.reader;
  const writeSemaphore = yield* Semaphore.make(1);

  const serverSettings =
    deps?.serverSettings ??
    Option.getOrUndefined(yield* Effect.serviceOption(ServerSettings.ServerSettingsService));
  const tts =
    deps?.tts ?? Option.getOrUndefined(yield* Effect.serviceOption(TtsService.TtsService));
  const cloudSpeech =
    deps?.cloudSpeech ??
    Option.getOrUndefined(yield* Effect.serviceOption(CloudSpeech.CloudSpeech));
  const speech =
    deps?.speech ?? Option.getOrUndefined(yield* Effect.serviceOption(SpeechService.SpeechService));
  const osControl =
    deps?.osControl ??
    Option.getOrUndefined(yield* Effect.serviceOption(OsControlService.OsControlService));
  const calendar =
    deps?.calendar ??
    Option.getOrUndefined(yield* Effect.serviceOption(CalendarService.CalendarService));
  const predictions =
    deps?.predictions ??
    Option.getOrUndefined(
      yield* Effect.serviceOption(ProactivePredictionService.ProactivePredictionService),
    );
  const lifeCapture =
    deps?.lifeCapture ??
    Option.getOrUndefined(yield* Effect.serviceOption(LifeCaptureService.LifeCaptureService));
  const timeTravelRecall =
    deps?.timeTravelRecall ??
    Option.getOrUndefined(
      yield* Effect.serviceOption(TimeTravelRecallService.TimeTravelRecallService),
    );
  const textGeneration =
    deps?.textGeneration ??
    Option.getOrUndefined(yield* Effect.serviceOption(TextGeneration.TextGeneration));
  const orbisVoiceAgent =
    deps?.orbisVoiceAgent ??
    Option.getOrUndefined(
      yield* Effect.serviceOption(OrbisVoiceAgentService.OrbisVoiceAgentService),
    );
  const ephemeralClipboard =
    deps?.ephemeralClipboard ??
    Option.getOrUndefined(
      yield* Effect.serviceOption(EphemeralClipboardService.EphemeralClipboardService),
    );
  const fileSystem = Option.getOrUndefined(yield* Effect.serviceOption(FileSystem.FileSystem));

  const activeTurnIdRef = yield* Ref.make(0);
  const activeFiberRef = yield* Ref.make<Fiber.Fiber<void, never> | null>(null);
  const activeAgentRunningRef = yield* Ref.make(false);
  const stoppedDeferred = yield* Deferred.make<void>();

  let ended = false;
  let sessionLanguage: OrbisVoiceLanguage = DEFAULT_ORBIS_VOICE.language;
  let _sessionMode: OrbisVoiceMode = DEFAULT_ORBIS_VOICE.mode;
  let sessionVoiceReply = true;
  let sessionWakeWord: string | undefined = DEFAULT_ORBIS_VOICE.wakeWord;
  let sessionRequireWakeWord = false;
  let activeProjectId: string | null = null;
  let activeThreadId: string | null = null;
  let latestTurnId = 0;

  let audioChunks: Array<Uint8Array> = [];
  let audioBufferedBytes = 0;

  const clearAudioBuffer = () => {
    audioChunks = [];
    audioBufferedBytes = 0;
  };

  const sendEvent = (event: OrbisVoiceServerEvent) =>
    writeSemaphore.withPermits(1)(
      ended
        ? Effect.void
        : encodeServerEvent(event).pipe(
            Effect.flatMap((json) => writer.write(json)),
            Effect.ignore,
          ),
    );

  const closeSocket = (code: number, reason?: string) =>
    writeSemaphore.withPermits(1)(
      writer.write(new Socket.CloseEvent(code, reason)).pipe(Effect.ignore),
    );

  const readSettingsSafely = () =>
    serverSettings
      ? serverSettings.getSettings.pipe(Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS))
      : Effect.succeed(DEFAULT_SERVER_SETTINGS);

  const resolveTtsApiKeys = Effect.fnUntraced(function* (reuseProviderCredentials: boolean) {
    if (!cloudSpeech?.resolveProviderApiKey) {
      return { openAiApiKey: undefined, geminiApiKey: undefined };
    }
    const [openAiApiKey, geminiApiKey] = yield* Effect.all([
      cloudSpeech
        .resolveProviderApiKey("openai", reuseProviderCredentials)
        .pipe(Effect.catchCause(() => Effect.succeed<string | undefined>(undefined))),
      cloudSpeech
        .resolveProviderApiKey("gemini", reuseProviderCredentials)
        .pipe(Effect.catchCause(() => Effect.succeed<string | undefined>(undefined))),
    ]);
    return {
      openAiApiKey: openAiApiKey?.trim() || undefined,
      geminiApiKey: geminiApiKey?.trim() || undefined,
    };
  });

  const checkSttAvailable = Effect.fnUntraced(function* () {
    const settings = yield* readSettingsSafely();
    const reuseProviderCredentials =
      (settings.orbisVoice ?? DEFAULT_ORBIS_VOICE).reuseProviderCredentials ?? true;
    if (yield* hasCloudSttConfigured(cloudSpeech, reuseProviderCredentials)) {
      return true;
    }
    if (!speech) {
      return false;
    }
    const status = yield* speech.status.pipe(
      Effect.orElseSucceed(() => ({ supported: false as const, reason: "unavailable" })),
    );
    return status.supported && status.state !== "missing-model";
  });

  const transcribeBufferedAudio = Effect.fn("orbisVoice.transcribeBufferedAudio")(function* (
    audioBytes: Uint8Array,
    language: OrbisVoiceLanguage,
    mimeType?: string,
  ) {
    const normalizedMime = mimeType?.split(";", 1)[0]?.trim().toLowerCase() ?? "";
    let float32Bytes: Uint8Array;
    if (
      normalizedMime.length > 0 &&
      normalizedMime !== "audio/pcm" &&
      !normalizedMime.startsWith("audio/l16")
    ) {
      const decoded = yield* decodeAudioTo16kMonoFloat32Pcm(audioBytes, mimeType).pipe(
        Effect.result,
      );
      if (Result.isFailure(decoded)) {
        return { ok: false as const, reason: "error" as const, message: decoded.failure.message };
      }
      if (decoded.success.byteLength < 4) {
        return { ok: false as const, reason: "empty" as const, message: "" };
      }
      float32Bytes = decoded.success;
    } else {
      const float32Samples = pcm16ToFloat32(audioBytes);
      if (float32Samples.length === 0) {
        return { ok: false as const, reason: "empty" as const, message: "" };
      }
      float32Bytes = new Uint8Array(
        float32Samples.buffer,
        float32Samples.byteOffset,
        float32Samples.byteLength,
      );
    }

    const settings = yield* readSettingsSafely();
    const voiceSettings = settings.orbisVoice ?? DEFAULT_ORBIS_VOICE;
    const reuseProviderCredentials = voiceSettings.reuseProviderCredentials ?? true;
    const options: SpeechTranscriptionOptions = {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: language,
      speechHints: [
        sessionWakeWord?.trim() || "Orbis",
        "catat",
        "rekap",
        "jadwal",
        "buka",
        "cek",
        "push",
        "commit",
      ],
      speechCustomWords: settings.speechProjectCustomWords ?? [],
    };

    let lastCloudError: string | null = null;
    let usedBestAvailable = false;
    if (cloudSpeech?.transcribeBestAvailable) {
      const exit = yield* cloudSpeech
        .transcribeBestAvailable(float32Bytes, options, { reuseProviderCredentials })
        .pipe(Effect.exit);
      if (Exit.isSuccess(exit)) {
        usedBestAvailable = true;
        if (exit.value !== null) {
          return { ok: true as const, text: exit.value.text.trim() };
        }
      } else {
        const typedError = Cause.findErrorOption(exit.cause);
        if (Option.isSome(typedError)) {
          usedBestAvailable = true;
          lastCloudError = typedError.value.message;
        } else {
          const msg = String(Cause.squash(exit.cause));
          if (!msg.includes("Unimplemented method")) {
            usedBestAvailable = true;
            lastCloudError = msg;
          }
        }
      }
    }

    if (cloudSpeech && !usedBestAvailable) {
      const cloudKeys = yield* cloudSpeech.configured.pipe(
        Effect.orElseSucceed(() => ({ openai: false, xai: false, groq: false })),
      );
      if (cloudKeys.groq) {
        const result = yield* cloudSpeech
          .transcribe("groq", float32Bytes, options)
          .pipe(Effect.result);
        if (Result.isSuccess(result)) {
          return { ok: true as const, text: result.success.trim() };
        }
        return { ok: false as const, reason: "error" as const, message: result.failure.message };
      }
      if (cloudKeys.openai) {
        const result = yield* cloudSpeech
          .transcribe("openai", float32Bytes, options)
          .pipe(Effect.result);
        if (Result.isSuccess(result)) {
          return { ok: true as const, text: result.success.trim() };
        }
        return { ok: false as const, reason: "error" as const, message: result.failure.message };
      }
    }

    if (speech) {
      const status = yield* speech.status.pipe(
        Effect.orElseSucceed(() => ({ supported: false as const, reason: "unavailable" })),
      );
      if (status.supported && status.state !== "missing-model") {
        const result = yield* speech.transcribe(float32Bytes, options).pipe(Effect.result);
        if (Result.isSuccess(result)) {
          return { ok: true as const, text: result.success.trim() };
        }
        return { ok: false as const, reason: "error" as const, message: result.failure.message };
      }
    }

    if (lastCloudError !== null) {
      return { ok: false as const, reason: "error" as const, message: lastCloudError };
    }

    return {
      ok: false as const,
      reason: "unconfigured" as const,
      message: DEFAULT_STT_UNCONFIGURED_MESSAGE,
    };
  });

  const speakTextClauses = Effect.fnUntraced(function* (
    turnId: number,
    text: string,
    language: "id" | "en",
    shouldContinue: () => Effect.Effect<boolean>,
    nextSeq: () => number,
  ) {
    if (!tts) return;
    const settings = yield* readSettingsSafely();
    const reuseProviderCredentials =
      (settings.orbisVoice ?? DEFAULT_ORBIS_VOICE).reuseProviderCredentials ?? true;
    const { openAiApiKey, geminiApiKey } = yield* resolveTtsApiKeys(reuseProviderCredentials);
    const clauses = splitSpeechClauses(text);
    for (const clause of clauses) {
      if (!(yield* shouldContinue())) return;
      const audioResult = yield* tts
        .synthesize({
          text: clause,
          engine: "auto",
          language,
          format: "raw",
          maxChars: 240,
          ...(openAiApiKey ? { openAiApiKey } : {}),
          ...(geminiApiKey ? { geminiApiKey } : {}),
        })
        .pipe(Effect.result);
      if (Result.isFailure(audioResult)) {
        yield* Effect.logWarning("Orbis voice clause TTS synthesis failed", {
          cause: audioResult.failure,
        });
        continue;
      }
      if (!(yield* shouldContinue())) return;
      const synthesized = audioResult.success;
      const seq = nextSeq();
      const binaryFrame = encodeTurnAudioFrame(turnId, synthesized.bytes);
      yield* writeSemaphore.withPermits(1)(
        Effect.gen(function* () {
          if (ended || !(yield* shouldContinue())) return;
          const metaEvent: OrbisVoiceServerEvent = {
            type: "audio_meta",
            turnId,
            seq,
            mimeType: synthesized.mimeType,
            byteLength: synthesized.bytes.byteLength,
          };
          const metaJson = yield* encodeServerEvent(metaEvent).pipe(Effect.option);
          if (Option.isSome(metaJson)) {
            yield* writer.write(metaJson.value).pipe(Effect.ignore);
            yield* writer.write(binaryFrame).pipe(Effect.ignore);
          }
        }),
      );
    }
  });

  const tryHandlePendingApproval = Effect.fnUntraced(function* (
    turnId: number,
    rawText: string,
    options?: { readonly transcriptAlreadyEmitted?: boolean },
  ) {
    if (!orbisVoiceAgent) return false;
    const hasPending = yield* orbisVoiceAgent.hasPendingApproval.pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!hasPending) return false;

    const wakeMatch = matchOrbisWakeWord(rawText, sessionWakeWord);
    const commandText = wakeMatch.matched ? wakeMatch.remainder : rawText;
    const decision = parseVoiceApprovalDecision(commandText);
    if (decision === null) return false;

    const startMs = yield* Clock.currentTimeMillis;
    const settings = yield* readSettingsSafely();
    const replyLang = resolveReplyLanguage(commandText, sessionLanguage);
    const res = yield* orbisVoiceAgent.respondToPendingApproval(decision, replyLang);
    if (!res.handled) return false;

    if (options?.transcriptAlreadyEmitted !== true) {
      yield* sendEvent({
        type: "user_transcript",
        turnId,
        text: commandText || rawText,
        final: true,
      });
    }
    yield* sendEvent({ type: "tool_pill", turnId, label: "Approval", status: "done" });
    yield* sendEvent({ type: "assistant_delta", turnId, text: res.spokenReply, final: true });

    const orbisVoiceSettings = settings.orbisVoice ?? DEFAULT_ORBIS_VOICE;
    const shouldSpeak =
      sessionVoiceReply && orbisVoiceSettings.autoSpeakReplies && tts !== undefined;
    if (shouldSpeak) {
      let seq = 0;
      yield* speakTextClauses(
        turnId,
        res.spokenReply,
        replyLang,
        () => Effect.succeed(!ended),
        () => seq++,
      );
    }

    const endMs = yield* Clock.currentTimeMillis;
    const latencyMs = Math.max(0, Math.round(endMs - startMs));
    yield* sendEvent({ type: "turn_done", turnId, latencyMs, fastPath: true });
    return true;
  });

  const cancelActiveTurn = Effect.fnUntraced(function* (nextTurnIdSentinel: number) {
    yield* Ref.set(activeTurnIdRef, nextTurnIdSentinel);
    const prevFiber = yield* Ref.getAndSet(activeFiberRef, null);
    if (prevFiber !== null) {
      yield* Fiber.interrupt(prevFiber).pipe(
        Effect.ignore,
        Effect.forkIn(scope, { startImmediately: true }),
      );
    }
  });

  const runTurn = Effect.fn("orbisVoice.runTurn")(function* (
    turnId: number,
    input:
      | { readonly kind: "text"; readonly text: string }
      | {
          readonly kind: "audio";
          readonly audioBytes: Uint8Array;
          readonly mimeType?: string | undefined;
        },
    options?: { readonly requireWakeWord?: boolean },
  ) {
    const startMs = yield* Clock.currentTimeMillis;
    const isCurrentTurn = () => Ref.get(activeTurnIdRef).pipe(Effect.map((id) => id === turnId));

    if (!(yield* isCurrentTurn())) return;
    yield* sendEvent({ type: "state", phase: "thinking", turnId });

    let rawText: string;
    if (input.kind === "text") {
      rawText = input.text;
    } else {
      const stt = yield* transcribeBufferedAudio(input.audioBytes, sessionLanguage, input.mimeType);
      if (!(yield* isCurrentTurn())) return;
      if (!stt.ok) {
        if (stt.reason !== "empty") {
          yield* sendEvent({ type: "error", turnId, message: stt.message });
        }
        yield* sendEvent({ type: "state", phase: "listening", turnId });
        return;
      }
      if (isDroppedTranscript(stt.text)) {
        if (options?.requireWakeWord === true) {
          yield* sendEvent({ type: "wake_miss", turnId });
        }
        yield* sendEvent({ type: "state", phase: "listening", turnId });
        return;
      }
      rawText = stt.text;
      if (options?.requireWakeWord !== true) {
        yield* sendEvent({ type: "user_transcript", turnId, text: rawText, final: true });
      }
    }

    const wakeMatch = matchOrbisWakeWord(rawText, sessionWakeWord);
    if (options?.requireWakeWord === true) {
      if (!wakeMatch.matched) {
        yield* sendEvent({ type: "wake_miss", turnId });
        yield* sendEvent({ type: "state", phase: "listening", turnId });
        return;
      }
      if (wakeMatch.isStandaloneWake) {
        yield* sendEvent({
          type: "wake_ack",
          turnId,
          matchedPhrase: wakeMatch.matchedPhrase,
        });
        yield* sendEvent({ type: "state", phase: "listening", turnId });
        return;
      }
      yield* sendEvent({
        type: "user_transcript",
        turnId,
        text: wakeMatch.remainder,
        final: true,
      });
    }

    const settings = yield* readSettingsSafely();
    if (!(yield* isCurrentTurn())) return;

    const commandText = wakeMatch.matched ? wakeMatch.remainder : rawText;
    const privacy = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
    const scrubbed =
      privacy.enabled && privacy.strictPiiScrubbing
        ? scrubSensitiveContent(commandText, { strict: true }).scrubbedText
        : commandText;

    const replyLang = resolveReplyLanguage(scrubbed, sessionLanguage);
    const intent = classifyOrbisFastIntent(scrubbed);
    const orbisVoiceSettings = settings.orbisVoice ?? DEFAULT_ORBIS_VOICE;
    const shouldSpeak =
      sessionVoiceReply && orbisVoiceSettings.autoSpeakReplies && tts !== undefined;

    let nextTtsSeq = 0;
    let fastPath = true;
    let reply: string;
    switch (intent.kind) {
      case "stop": {
        if (osControl) {
          yield* osControl.abortAll().pipe(Effect.ignore);
        }
        if (orbisVoiceAgent) {
          yield* orbisVoiceAgent.interruptActiveRun().pipe(Effect.ignore);
        }
        yield* Ref.set(activeAgentRunningRef, false);
        if (!(yield* isCurrentTurn())) return;
        yield* sendEvent({ type: "tool_pill", turnId, label: "Emergency Stop", status: "done" });
        reply =
          replyLang === "id" ? "Siap, semua aksi dihentikan." : "Stopped all active OS actions.";
        break;
      }
      case "daily_brief": {
        if (timeTravelRecall) {
          const result = yield* timeTravelRecall
            .buildDailyBrief({ hoursAhead: 24, language: replyLang })
            .pipe(Effect.result);
          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(result)) {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Daily Brief",
              status: "done",
            });
            reply = result.success.spokenText;
          } else {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Daily Brief",
              status: "error",
            });
            reply =
              replyLang === "id"
                ? "Gagal menyusun ringkasan harian."
                : "Unable to build daily brief right now.";
          }
        } else {
          yield* sendEvent({
            type: "tool_pill",
            turnId,
            label: "Daily Brief",
            status: "done",
          });
          reply =
            replyLang === "id"
              ? "Layanan ringkasan harian belum aktif."
              : "Daily brief service is unavailable.";
        }
        break;
      }
      case "recall": {
        const queryRaw = (intent.arg || scrubbed).trim().slice(0, 200);
        if (queryRaw.length === 0) {
          yield* sendEvent({
            type: "tool_pill",
            turnId,
            label: "Time-Travel Recall",
            status: "done",
          });
          reply =
            replyLang === "id"
              ? "Sebutkan kata kunci yang ingin dicari."
              : "Tell me what you want to recall.";
          break;
        }
        if (timeTravelRecall) {
          const result = yield* timeTravelRecall
            .recall({ query: TrimmedNonEmptyString.make(queryRaw), limit: 3 })
            .pipe(Effect.result);
          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(result)) {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Time-Travel Recall",
              status: "done",
            });
            const hits = result.success.hits;
            if (hits.length === 0) {
              reply =
                replyLang === "id"
                  ? `Tidak ditemukan catatan untuk ${queryRaw}.`
                  : `No matching notes found for ${queryRaw}.`;
            } else {
              const summary = hits
                .slice(0, 3)
                .map((hit) => `${hit.title}: ${hit.snippet}`)
                .join(". ");
              reply =
                replyLang === "id"
                  ? `Ditemukan ${hits.length} hasil untuk ${queryRaw}. ${summary}.`
                  : `Found ${hits.length} match${hits.length === 1 ? "" : "es"} for ${queryRaw}. ${summary}.`;
            }
          } else {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Time-Travel Recall",
              status: "error",
            });
            reply =
              replyLang === "id"
                ? "Gagal mencari riwayat catatan."
                : "Unable to search memory right now.";
          }
        } else {
          yield* sendEvent({
            type: "tool_pill",
            turnId,
            label: "Time-Travel Recall",
            status: "done",
          });
          reply =
            replyLang === "id"
              ? "Layanan pencarian memori belum aktif."
              : "Time-travel recall service is unavailable.";
        }
        break;
      }
      case "calendar": {
        if (calendar) {
          const result = yield* calendar.getUpcoming({ hoursAhead: 24 }).pipe(Effect.result);
          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(result)) {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Calendar", status: "done" });
            const summary = result.success.briefSummary.trim();
            reply =
              summary.length > 0
                ? summary
                : replyLang === "id"
                  ? "Belum ada kalender tersinkronisasi untuk 24 jam ke depan."
                  : "No calendar feeds synced for the next 24 hours.";
          } else {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Calendar", status: "error" });
            reply =
              replyLang === "id"
                ? "Gagal membaca jadwal kalender."
                : "Unable to read calendar schedule right now.";
          }
        } else {
          yield* sendEvent({ type: "tool_pill", turnId, label: "Calendar", status: "done" });
          reply =
            replyLang === "id"
              ? "Belum ada kalender tersinkronisasi."
              : "No calendar feeds synced yet.";
        }
        break;
      }
      case "predictions": {
        if (predictions) {
          const result = yield* predictions.list({ limit: 5 }).pipe(Effect.result);
          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(result)) {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Insights", status: "done" });
            const items = result.success.items;
            if (items.length === 0) {
              reply =
                replyLang === "id" ? "Tidak ada peringatan aktif." : "No active alerts right now.";
            } else {
              const summary = items
                .slice(0, 3)
                .map((item) => (item.detail ? `${item.title}: ${item.detail}` : item.title))
                .join(". ");
              reply = `${summary}.`;
            }
          } else {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Insights", status: "error" });
            reply =
              replyLang === "id"
                ? "Gagal membaca peringatan proaktif."
                : "Unable to check active alerts right now.";
          }
        } else {
          yield* sendEvent({ type: "tool_pill", turnId, label: "Insights", status: "done" });
          reply =
            replyLang === "id" ? "Tidak ada peringatan aktif." : "No active alerts right now.";
        }
        break;
      }
      case "life_recap": {
        const period = detectRecapPeriod(scrubbed);
        if (lifeCapture) {
          const result = yield* lifeCapture.recap({ period }).pipe(Effect.result);
          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(result)) {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Life Recap", status: "done" });
            reply = formatRecapSpeechReply(result.success, replyLang);
          } else {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Life Recap", status: "error" });
            reply =
              replyLang === "id"
                ? "Gagal mengambil rekap catatan."
                : "Unable to fetch life recap right now.";
          }
        } else {
          yield* sendEvent({ type: "tool_pill", turnId, label: "Life Recap", status: "done" });
          reply =
            replyLang === "id"
              ? "Layanan rekap catatan belum aktif."
              : "Life recap service is unavailable.";
        }
        break;
      }
      case "life_capture": {
        if (scrubbed.trim().length === 0) {
          reply =
            replyLang === "id"
              ? "Catatan kosong, silakan ulangi."
              : "Nothing to save, please try again.";
          break;
        }
        if (lifeCapture) {
          const result = yield* lifeCapture
            .capture({ text: scrubbed, source: "http_voice" })
            .pipe(Effect.result);
          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(result)) {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Obsidian Vault",
              status: "done",
            });
            const { kind, title } = result.success.entry;
            reply =
              replyLang === "id" ? `Dicatat ke ${kind}: ${title}.` : `Saved to ${kind}: ${title}.`;
          } else {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Obsidian Vault",
              status: "error",
            });
            reply =
              replyLang === "id"
                ? "Gagal menyimpan catatan ke vault."
                : "Failed to save note to vault.";
          }
        } else {
          yield* sendEvent({
            type: "tool_pill",
            turnId,
            label: "Obsidian Vault",
            status: "done",
          });
          reply =
            replyLang === "id"
              ? "Layanan pencatatan belum aktif."
              : "Life capture service is unavailable.";
        }
        break;
      }
      case "chat": {
        if (scrubbed.length === 0) {
          reply =
            replyLang === "id"
              ? "Ya, Orbis siap mendengarkan. Coba katakan catat pengeluaran, rekap hari ini, jadwal hari ini, atau alert."
              : "Yes, Orbis is listening. Try saying log an expense, recap today, today's schedule, or alerts.";
          break;
        }

        if (ephemeralClipboard && CLIPBOARD_READ_PATTERN.test(scrubbed)) {
          const latestResult = yield* ephemeralClipboard.latest({ limit: 1 }).pipe(Effect.result);
          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(latestResult)) {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Clipboard", status: "done" });
            const latestItem = latestResult.success.items[0];
            if (!latestItem || latestItem.text.trim().length === 0) {
              reply =
                replyLang === "id"
                  ? "Clipboard saat ini kosong."
                  : "Your clipboard is currently empty.";
            } else {
              const snippet = latestItem.text.trim().slice(0, 240);
              reply =
                replyLang === "id"
                  ? `Isi clipboard terbaru: ${snippet}`
                  : `Latest clipboard item: ${snippet}`;
            }
          } else {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Clipboard", status: "error" });
            reply =
              replyLang === "id"
                ? "Gagal membaca clipboard."
                : "Unable to read clipboard right now.";
          }
          break;
        }

        const tier = classifyVoiceIntentTier(scrubbed);
        if (tier === "agent_tier3" && orbisVoiceAgent) {
          fastPath = false;
          yield* sendEvent({ type: "tool_pill", turnId, label: "Orbis Agent", status: "running" });
          const ackText =
            replyLang === "id" ? "Siap, Orbis kerjakan sekarang." : "Got it, working on that now.";
          yield* sendEvent({ type: "assistant_delta", turnId, text: ackText, final: false });
          if (shouldSpeak) {
            yield* speakTextClauses(turnId, ackText, replyLang, isCurrentTurn, () => nextTtsSeq++);
          }
          if (!(yield* isCurrentTurn())) return;
          yield* sendEvent({ type: "state", phase: "thinking", turnId });

          yield* Ref.set(activeAgentRunningRef, true);
          const agentResult = yield* orbisVoiceAgent
            .dispatchVoiceTask({
              text: scrubbed,
              language: replyLang,
              activeProjectId,
              activeThreadId,
              onThreadBound: Effect.fnUntraced(function* (ref) {
                activeProjectId = ref.projectId;
                activeThreadId = ref.threadId;
                yield* sendEvent({
                  type: "agent_thread",
                  turnId,
                  projectId: ref.projectId,
                  threadId: ref.threadId,
                  projectTitle: ref.projectTitle,
                  ...(ref.runId ? { runId: ref.runId } : {}),
                });
              }),
              onToolPill: (pill) =>
                sendEvent({
                  type: "tool_pill",
                  turnId,
                  label: pill.label,
                  status: pill.status,
                }),
              onApprovalPrompt: Effect.fnUntraced(function* (prompt) {
                yield* sendEvent({
                  type: "approval_prompt",
                  turnId,
                  requestId: prompt.requestId,
                  summary: prompt.summary,
                  risk: prompt.risk,
                });
                yield* sendEvent({
                  type: "assistant_delta",
                  turnId,
                  text: prompt.summary,
                  final: false,
                });
                if (shouldSpeak) {
                  yield* speakTextClauses(
                    turnId,
                    prompt.summary,
                    replyLang,
                    isCurrentTurn,
                    () => nextTtsSeq++,
                  );
                }
              }),
            })
            .pipe(Effect.ensuring(Ref.set(activeAgentRunningRef, false)), Effect.result);

          if (!(yield* isCurrentTurn())) return;
          if (Result.isSuccess(agentResult)) {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Orbis Agent",
              status: agentResult.success.status === "completed" ? "done" : "error",
            });
            reply = agentResult.success.spokenSummary;
          } else {
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Orbis Agent",
              status: "error",
            });
            reply =
              replyLang === "id"
                ? "Maaf, terjadi kendala saat menjalankan tugas agen."
                : "Sorry, something went wrong while running the agent task.";
          }
          break;
        }

        const fallbackReply = defaultChatFallbackReply(scrubbed, replyLang);
        const modelSelection =
          resolveSpeechPostProcessingModelSelection(settings) ?? settings.defaultModelSelection;

        if (textGeneration && modelSelection) {
          yield* sendEvent({ type: "tool_pill", turnId, label: "Orbis AI", status: "running" });
          const aiResult = yield* Effect.scoped(
            Effect.gen(function* () {
              const cwd = fileSystem
                ? yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-orbis-ai-" })
                : NodeOS.tmpdir();
              return yield* textGeneration.generateTranscriptionPostProcessing({
                cwd,
                modelSelection,
                prompt: buildOrbisChatPrompt(scrubbed),
              });
            }),
          ).pipe(Effect.timeoutOption("8 seconds"), Effect.result);
          if (!(yield* isCurrentTurn())) return;

          const aiText =
            Result.isSuccess(aiResult) && Option.isSome(aiResult.success)
              ? aiResult.success.value.transcription.trim()
              : "";

          if (aiText.length > 0) {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Orbis AI", status: "done" });
            reply = aiText;
          } else {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Orbis AI", status: "error" });
            reply = fallbackReply;
          }
        } else {
          reply = fallbackReply;
        }
        break;
      }
    }

    if (!(yield* isCurrentTurn())) return;
    yield* sendEvent({ type: "assistant_delta", turnId, text: reply, final: true });

    if (shouldSpeak && tts) {
      yield* sendEvent({ type: "state", phase: "speaking", turnId });
      yield* speakTextClauses(turnId, reply, replyLang, isCurrentTurn, () => nextTtsSeq++);
    }

    if (!(yield* isCurrentTurn())) return;
    const endMs = yield* Clock.currentTimeMillis;
    const latencyMs = Math.max(0, Math.round(endMs - startMs));
    yield* sendEvent({ type: "turn_done", turnId, latencyMs, fastPath });
    if (intent.kind !== "stop") {
      const followUpSeconds = Math.max(
        0,
        Math.min(15, orbisVoiceSettings.followUpWindowSeconds ?? 6),
      );
      if (followUpSeconds > 0) {
        yield* sendEvent({
          type: "follow_up_window",
          turnId,
          durationMs: followUpSeconds * 1000,
        });
      }
    }
    yield* sendEvent({ type: "state", phase: "listening", turnId });
  });

  const launchTurn = Effect.fnUntraced(function* (
    turnId: number,
    input:
      | { readonly kind: "text"; readonly text: string }
      | {
          readonly kind: "audio";
          readonly audioBytes: Uint8Array;
          readonly mimeType?: string | undefined;
        },
    options?: { readonly requireWakeWord?: boolean },
  ) {
    latestTurnId = Math.max(latestTurnId, turnId);
    yield* cancelActiveTurn(turnId);
    if (input.kind === "text" && options?.requireWakeWord !== true) {
      yield* sendEvent({ type: "user_transcript", turnId, text: input.text, final: true });
    }
    const gate = yield* Deferred.make<void>();
    let spawned: Fiber.Fiber<void, never> | null = null;
    spawned = yield* Deferred.await(gate).pipe(
      Effect.andThen(runTurn(turnId, input, options)),
      Effect.ensuring(
        Ref.update(activeFiberRef, (current) => (current === spawned ? null : current)),
      ),
      Effect.ignore,
      Effect.forkIn(scope),
    );
    yield* Ref.set(activeFiberRef, spawned);
    yield* Deferred.succeed(gate, undefined);
  });

  const receive = (data: string | Uint8Array) => {
    if (ended) return Effect.void;
    return Effect.gen(function* () {
      if (typeof data !== "string") {
        if (audioBufferedBytes + data.byteLength > ORBIS_VOICE_MAX_AUDIO_BYTES) {
          clearAudioBuffer();
          yield* sendEvent({
            type: "error",
            turnId: latestTurnId,
            message: "Audio buffer exceeded maximum size.",
          });
          return;
        }
        audioChunks.push(data.slice());
        audioBufferedBytes += data.byteLength;
        return;
      }

      if (new TextEncoder().encode(data).byteLength > MAX_CONTROL_MESSAGE_BYTES) {
        yield* sendEvent({
          type: "error",
          turnId: latestTurnId,
          message: "Orbis voice message exceeds maximum size.",
        });
        return;
      }

      const parsed = yield* decodeClientMessage(data).pipe(Effect.result);
      if (Result.isFailure(parsed)) {
        yield* sendEvent({
          type: "error",
          turnId: latestTurnId,
          message: "Invalid Orbis voice message.",
        });
        return;
      }

      const msg = parsed.success;
      switch (msg.type) {
        case "start": {
          const settings = yield* readSettingsSafely();
          const voiceSettings = settings.orbisVoice ?? DEFAULT_ORBIS_VOICE;
          sessionLanguage = msg.language ?? voiceSettings.language;
          _sessionMode = msg.mode ?? voiceSettings.mode;
          sessionVoiceReply = msg.voiceReply ?? true;
          sessionWakeWord = msg.wakeWord ?? voiceSettings.wakeWord;
          sessionRequireWakeWord = msg.requireWakeWord ?? false;
          activeProjectId = msg.activeProjectId ?? null;
          activeThreadId = msg.activeThreadId ?? null;

          const reuseProviderCredentials = voiceSettings.reuseProviderCredentials ?? true;
          const [{ openAiApiKey, geminiApiKey }, sttAvailable] = yield* Effect.all([
            resolveTtsApiKeys(reuseProviderCredentials),
            checkSttAvailable(),
          ]);
          const ttsEngine = openAiApiKey ? "openai" : geminiApiKey ? "gemini" : "edge";
          const greeting = sessionLanguage === "id" ? "Orbis siap." : "Orbis ready.";
          yield* sendEvent({
            type: "ready",
            resolvedMode: "fast_free",
            ttsEngine,
            sttAvailable,
            greeting,
          });
          yield* sendEvent({ type: "state", phase: "listening", turnId: 0 });
          return;
        }
        case "context_update": {
          if (msg.activeProjectId !== undefined) {
            activeProjectId = msg.activeProjectId;
          }
          if (msg.activeThreadId !== undefined) {
            activeThreadId = msg.activeThreadId;
          }
          return;
        }
        case "utterance_text": {
          clearAudioBuffer();
          const hasPending = orbisVoiceAgent
            ? yield* orbisVoiceAgent.hasPendingApproval.pipe(Effect.orElseSucceed(() => false))
            : false;
          if (hasPending) {
            yield* Effect.gen(function* () {
              const handled = yield* tryHandlePendingApproval(msg.turnId, msg.text);
              if (!handled) {
                yield* launchTurn(
                  msg.turnId,
                  { kind: "text", text: msg.text },
                  { requireWakeWord: sessionRequireWakeWord },
                );
              }
            }).pipe(Effect.ignore, Effect.forkIn(scope));
            return;
          }
          yield* launchTurn(
            msg.turnId,
            { kind: "text", text: msg.text },
            { requireWakeWord: sessionRequireWakeWord },
          );
          return;
        }
        case "audio_commit": {
          const audioBytes = concatChunks(audioChunks, audioBufferedBytes);
          clearAudioBuffer();
          if (audioBytes.byteLength < 2) {
            yield* sendEvent({
              type: "error",
              turnId: msg.turnId,
              message: "No audio buffered for transcription.",
            });
            yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
            return;
          }
          const requireWakeWord = msg.requireWakeWord ?? sessionRequireWakeWord;
          const hasPending = orbisVoiceAgent
            ? yield* orbisVoiceAgent.hasPendingApproval.pipe(Effect.orElseSucceed(() => false))
            : false;
          if (hasPending) {
            yield* Effect.gen(function* () {
              const stt = yield* transcribeBufferedAudio(audioBytes, sessionLanguage, msg.mimeType);
              if (!stt.ok) {
                if (stt.reason !== "empty") {
                  yield* sendEvent({ type: "error", turnId: msg.turnId, message: stt.message });
                }
                yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
                return;
              }
              if (isDroppedTranscript(stt.text)) {
                if (requireWakeWord) {
                  yield* sendEvent({ type: "wake_miss", turnId: msg.turnId });
                }
                yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
                return;
              }
              const handled = yield* tryHandlePendingApproval(msg.turnId, stt.text);
              if (!handled) {
                yield* launchTurn(
                  msg.turnId,
                  { kind: "text", text: stt.text },
                  { requireWakeWord },
                );
              }
            }).pipe(Effect.ignore, Effect.forkIn(scope));
            return;
          }
          yield* launchTurn(
            msg.turnId,
            { kind: "audio", audioBytes, mimeType: msg.mimeType },
            { requireWakeWord },
          );
          return;
        }
        case "barge_in": {
          clearAudioBuffer();
          latestTurnId = Math.max(latestTurnId, msg.turnId);
          yield* cancelActiveTurn(-1);
          yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
          return;
        }
        case "stop": {
          clearAudioBuffer();
          ended = true;
          yield* cancelActiveTurn(-1);
          yield* closeSocket(1000, "Orbis voice session stopped");
          yield* Deferred.succeed(stoppedDeferred, undefined).pipe(Effect.ignore);
          return;
        }
      }
    });
  };

  let unanswered = 0;
  const activity = yield* Queue.sliding<void>(1);
  const idle = Effect.gen(function* () {
    while (true) {
      const heard = yield* Queue.take(activity).pipe(
        Effect.timeoutOption(ORBIS_VOICE_IDLE_TIMEOUT),
      );
      const activeFiber = yield* Ref.get(activeFiberRef);
      const activeAgentRunning = yield* Ref.get(activeAgentRunningRef);
      if (Option.isNone(heard) && unanswered === 0 && activeFiber === null && !activeAgentRunning) {
        ended = true;
        yield* closeSocket(1000, "Orbis voice idle timeout");
        return;
      }
    }
  });

  const read = Effect.gen(function* () {
    const pending = yield* Queue.bounded<string | Uint8Array>(64);
    yield* Effect.forever(
      Queue.take(pending).pipe(
        Effect.flatMap(receive),
        Effect.andThen(() => {
          unanswered = Math.max(0, unanswered - 1);
          return Queue.offer(activity, undefined);
        }),
      ),
    ).pipe(Effect.forkScoped);

    while (true) {
      const frames = yield* reader.pull;
      unanswered += frames.length;
      yield* Queue.offer(activity, undefined);
      yield* Effect.forEach(frames, (frame) => Queue.offer(pending, frame), {
        discard: true,
      });
    }
  });

  yield* Effect.raceAll([read, idle, Deferred.await(stoppedDeferred)]).pipe(
    Effect.timeoutOrElse({
      duration: ORBIS_VOICE_MAX_SESSION_DURATION,
      orElse: () => Effect.void,
    }),
    Effect.ensuring(cancelActiveTurn(-1).pipe(Effect.ignore)),
    Effect.ignore,
  );
});

export const orbisVoiceRouteLayer = Layer.unwrap(
  Effect.gen(function* () {
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const serverSettings = Option.getOrUndefined(
      yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
    );
    const tts = Option.getOrUndefined(yield* Effect.serviceOption(TtsService.TtsService));
    const cloudSpeech = Option.getOrUndefined(yield* Effect.serviceOption(CloudSpeech.CloudSpeech));
    const speech = Option.getOrUndefined(yield* Effect.serviceOption(SpeechService.SpeechService));
    const osControl = Option.getOrUndefined(
      yield* Effect.serviceOption(OsControlService.OsControlService),
    );
    const calendar = Option.getOrUndefined(
      yield* Effect.serviceOption(CalendarService.CalendarService),
    );
    const predictions = Option.getOrUndefined(
      yield* Effect.serviceOption(ProactivePredictionService.ProactivePredictionService),
    );
    const lifeCapture = Option.getOrUndefined(
      yield* Effect.serviceOption(LifeCaptureService.LifeCaptureService),
    );
    const timeTravelRecall = Option.getOrUndefined(
      yield* Effect.serviceOption(TimeTravelRecallService.TimeTravelRecallService),
    );
    const textGeneration = Option.getOrUndefined(
      yield* Effect.serviceOption(TextGeneration.TextGeneration),
    );
    const orbisVoiceAgent = Option.getOrUndefined(
      yield* Effect.serviceOption(OrbisVoiceAgentService.OrbisVoiceAgentService),
    );
    const ephemeralClipboard = Option.getOrUndefined(
      yield* Effect.serviceOption(EphemeralClipboardService.EphemeralClipboardService),
    );

    const deps: OrbisVoiceSocketDeps = {
      serverSettings,
      tts,
      cloudSpeech,
      speech,
      osControl,
      orbisVoiceAgent,
      ephemeralClipboard,
      calendar,
      predictions,
      lifeCapture,
      timeTravelRecall,
      textGeneration,
    };

    let bootstrapInFlightModelId: string | null = null;

    const wsRoute = HttpRouter.add(
      "GET",
      ORBIS_VOICE_WS_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* auth
          .authenticateWebSocketUpgrade(request, "media")
          .pipe(Effect.result);
        if (session._tag === "Failure") return HttpServerResponse.empty({ status: 401 });
        if (!session.success.scopes.includes(AuthOrchestrationOperateScope))
          return HttpServerResponse.empty({ status: 403 });
        const socket = yield* request.upgrade;
        yield* runOrbisVoiceSocket(socket, deps).pipe(Effect.scoped);
        return HttpServerResponse.empty();
      }),
    );

    const bootstrapWakeModelRoute = HttpRouter.add(
      "POST",
      "/api/voice/bootstrap-wake-model",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const session = yield* auth.authenticateHttpRequest(request).pipe(
          Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
            failEnvironmentAuthInvalid(
              EnvironmentAuth.serverAuthCredentialReason(error),
              EnvironmentAuth.serverAuthDpopFailureReason(error),
            ),
          ),
          Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
            failEnvironmentInternal("internal_error", error),
          ),
        );
        if (!session.scopes.includes(AuthOrchestrationOperateScope)) {
          return yield* failEnvironmentScopeRequired(AuthOrchestrationOperateScope);
        }

        const rawBody = yield* request.text.pipe(Effect.orElseSucceed(() => ""));
        let targetModelId = DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID;
        if (rawBody.trim().length > 0) {
          const parsedBody = yield* decodeBootstrapWakeModelBody(rawBody).pipe(Effect.result);
          if (Result.isFailure(parsedBody)) {
            return HttpServerResponse.jsonUnsafe(
              { error: "invalid_request", message: "Invalid JSON body." },
              { status: 400 },
            );
          }
          if (parsedBody.success.modelId !== undefined) {
            targetModelId = parsedBody.success.modelId.trim();
          }
        }

        if (!getSpeechModel(targetModelId)) {
          return HttpServerResponse.jsonUnsafe(
            { error: "invalid_model_id", message: `Unknown speech model: ${targetModelId}` },
            { status: 400 },
          );
        }

        const settings = serverSettings
          ? yield* serverSettings.getSettings.pipe(
              Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
            )
          : DEFAULT_SERVER_SETTINGS;
        const reuseProviderCredentials =
          (settings.orbisVoice ?? DEFAULT_ORBIS_VOICE).reuseProviderCredentials ?? true;
        if (yield* hasCloudSttConfigured(cloudSpeech, reuseProviderCredentials)) {
          return HttpServerResponse.jsonUnsafe(
            { ready: true, provider: "cloud", downloading: false, modelId: null },
            { status: 200 },
          );
        }

        if (!speech) {
          return HttpServerResponse.jsonUnsafe(
            {
              ready: false,
              provider: "none",
              downloading: false,
              modelId: null,
              reason: "speech_unavailable",
            },
            { status: 200 },
          );
        }

        const status = yield* speech.status.pipe(
          Effect.orElseSucceed(() => ({ supported: false as const, reason: "unavailable" })),
        );
        if (!status.supported) {
          return HttpServerResponse.jsonUnsafe(
            {
              ready: false,
              provider: "none",
              downloading: false,
              modelId: null,
              reason: status.reason,
            },
            { status: 200 },
          );
        }

        if (status.state !== "missing-model") {
          return HttpServerResponse.jsonUnsafe(
            {
              ready: true,
              provider: "local",
              downloading: false,
              modelId: status.modelId,
            },
            { status: 200 },
          );
        }

        const catalog = yield* speech
          .models(false)
          .pipe(Effect.orElseSucceed(() => ({ models: [] })));
        const activeDownload = catalog.models.find(
          (model) => model.state === "downloading" || model.state === "verifying",
        );
        if (activeDownload) {
          return HttpServerResponse.jsonUnsafe(
            {
              ready: false,
              provider: "local",
              downloading: true,
              modelId: activeDownload.id,
            },
            { status: 200 },
          );
        }

        const targetCatalogEntry = catalog.models.find((model) => model.id === targetModelId);
        if (targetCatalogEntry?.state === "installed") {
          yield* speech.selectModel(targetModelId).pipe(Effect.ignore);
          return HttpServerResponse.jsonUnsafe(
            {
              ready: true,
              provider: "local",
              downloading: false,
              modelId: targetModelId,
            },
            { status: 200 },
          );
        }

        if (bootstrapInFlightModelId !== null) {
          return HttpServerResponse.jsonUnsafe(
            {
              ready: false,
              provider: "local",
              downloading: true,
              modelId: bootstrapInFlightModelId,
            },
            { status: 200 },
          );
        }

        bootstrapInFlightModelId = targetModelId;
        yield* speech.downloadModel(targetModelId).pipe(
          Effect.andThen(speech.selectModel(targetModelId)),
          Effect.ensuring(
            Effect.sync(() => {
              if (bootstrapInFlightModelId === targetModelId) {
                bootstrapInFlightModelId = null;
              }
            }),
          ),
          Effect.ignore,
          Effect.forkDetach,
        );

        return HttpServerResponse.jsonUnsafe(
          {
            ready: false,
            provider: "local",
            downloading: true,
            modelId: targetModelId,
          },
          { status: 200 },
        );
      }).pipe(
        Effect.catchTags({
          EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
          EnvironmentInternalError: HttpServerRespondable.toResponse,
          EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
        }),
      ),
    );

    return Layer.mergeAll(wsRoute, bootstrapWakeModelRoute);
  }),
);
