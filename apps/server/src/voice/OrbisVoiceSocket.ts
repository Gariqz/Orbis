import {
  AuthOrchestrationOperateScope,
  DEFAULT_ORBIS_VOICE,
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
  encodeTurnAudioFrame,
  pcm16ToFloat32,
  splitSpeechClauses,
  stripOrbisWakeWord,
} from "@t3tools/shared/orbisVoice";
import { scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as Socket from "effect/socket/Socket";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as CalendarService from "../calendar/CalendarService.ts";
import * as LifeCaptureService from "../life/LifeCaptureService.ts";
import * as ProactivePredictionService from "../life/ProactivePredictionService.ts";
import * as TimeTravelRecallService from "../life/TimeTravelRecallService.ts";
import * as OsControlService from "../osControl/OsControlService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "../speech/CloudSpeech.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import * as TtsService from "../speech/TtsService.ts";

const ORBIS_VOICE_IDLE_TIMEOUT = "5 minutes";
const ORBIS_VOICE_MAX_SESSION_DURATION = "60 minutes";
const MAX_CONTROL_MESSAGE_BYTES = 64 * 1024;
const DEFAULT_STT_UNCONFIGURED_MESSAGE =
  "No server STT configured. Use browser/device mic dictation or add a Groq key.";

const decodeClientMessage = Schema.decodeUnknownEffect(
  Schema.fromJsonString(OrbisVoiceClientMessage),
);
const encodeServerEvent = Schema.encodeEffect(Schema.fromJsonString(OrbisVoiceServerEvent));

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
    | Pick<CloudSpeech.CloudSpeech["Service"], "configured" | "transcribe">
    | undefined;
  readonly speech?:
    | Pick<SpeechService.SpeechService["Service"], "status" | "transcribe">
    | undefined;
  readonly osControl?: Pick<OsControlService.OsControlService["Service"], "abortAll"> | undefined;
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

  const activeTurnIdRef = yield* Ref.make(0);
  const activeFiberRef = yield* Ref.make<Fiber.Fiber<void, never> | null>(null);
  const stoppedDeferred = yield* Deferred.make<void>();

  let ended = false;
  let sessionLanguage: OrbisVoiceLanguage = DEFAULT_ORBIS_VOICE.language;
  let _sessionMode: OrbisVoiceMode = DEFAULT_ORBIS_VOICE.mode;
  let sessionVoiceReply = true;
  let sessionWakeWord: string | undefined = DEFAULT_ORBIS_VOICE.wakeWord;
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

  const checkSttAvailable = Effect.fnUntraced(function* () {
    const cloudKeys = cloudSpeech
      ? yield* cloudSpeech.configured.pipe(
          Effect.orElseSucceed(() => ({ openai: false, xai: false, groq: false })),
        )
      : { openai: false, xai: false, groq: false };
    if (cloudKeys.groq || cloudKeys.openai) {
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
    pcm16Bytes: Uint8Array,
    language: OrbisVoiceLanguage,
  ) {
    const float32Samples = pcm16ToFloat32(pcm16Bytes);
    if (float32Samples.length === 0) {
      return { ok: false as const, reason: "empty" as const, message: "" };
    }
    const float32Bytes = new Uint8Array(
      float32Samples.buffer,
      float32Samples.byteOffset,
      float32Samples.byteLength,
    );
    const options: SpeechTranscriptionOptions = {
      ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
      speechLanguage: language,
    };
    const cloudKeys = cloudSpeech
      ? yield* cloudSpeech.configured.pipe(
          Effect.orElseSucceed(() => ({ openai: false, xai: false, groq: false })),
        )
      : { openai: false, xai: false, groq: false };

    if (cloudSpeech && cloudKeys.groq) {
      const result = yield* cloudSpeech
        .transcribe("groq", float32Bytes, options)
        .pipe(Effect.result);
      if (Result.isSuccess(result)) {
        return { ok: true as const, text: result.success.trim() };
      }
      return { ok: false as const, reason: "error" as const, message: result.failure.message };
    }

    if (cloudSpeech && cloudKeys.openai) {
      const result = yield* cloudSpeech
        .transcribe("openai", float32Bytes, options)
        .pipe(Effect.result);
      if (Result.isSuccess(result)) {
        return { ok: true as const, text: result.success.trim() };
      }
      return { ok: false as const, reason: "error" as const, message: result.failure.message };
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

    return {
      ok: false as const,
      reason: "unconfigured" as const,
      message: DEFAULT_STT_UNCONFIGURED_MESSAGE,
    };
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
      | { readonly kind: "audio"; readonly pcm16: Uint8Array },
  ) {
    const startMs = yield* Clock.currentTimeMillis;
    const isCurrentTurn = () => Ref.get(activeTurnIdRef).pipe(Effect.map((id) => id === turnId));

    if (!(yield* isCurrentTurn())) return;
    yield* sendEvent({ type: "state", phase: "thinking", turnId });

    let rawText: string;
    if (input.kind === "text") {
      rawText = input.text;
    } else {
      const stt = yield* transcribeBufferedAudio(input.pcm16, sessionLanguage);
      if (!(yield* isCurrentTurn())) return;
      if (!stt.ok) {
        if (stt.reason !== "empty") {
          yield* sendEvent({ type: "error", turnId, message: stt.message });
        }
        yield* sendEvent({ type: "state", phase: "listening", turnId });
        return;
      }
      if (stt.text.length === 0) {
        yield* sendEvent({ type: "state", phase: "listening", turnId });
        return;
      }
      rawText = stt.text;
      yield* sendEvent({ type: "user_transcript", turnId, text: rawText, final: true });
    }

    const settings = yield* readSettingsSafely();
    if (!(yield* isCurrentTurn())) return;

    const { remainder } = stripOrbisWakeWord(rawText, sessionWakeWord);
    const privacy = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
    const scrubbed =
      privacy.enabled && privacy.strictPiiScrubbing
        ? scrubSensitiveContent(remainder, { strict: true }).scrubbedText
        : remainder;

    const replyLang = resolveReplyLanguage(scrubbed, sessionLanguage);
    const intent = classifyOrbisFastIntent(scrubbed);

    let reply: string;
    switch (intent.kind) {
      case "stop": {
        if (osControl) {
          yield* osControl.abortAll().pipe(Effect.ignore);
        }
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
        } else {
          reply =
            replyLang === "id"
              ? `Diterima: ${scrubbed}. Perintah instan yang tersedia: catat pengeluaran, rekap pengeluaran, jadwal hari ini, alert, atau stop.`
              : `Heard: ${scrubbed}. Instant commands work right away: log an expense, recap spending, today's schedule, alerts, or stop.`;
        }
        break;
      }
    }

    if (!(yield* isCurrentTurn())) return;
    yield* sendEvent({ type: "assistant_delta", turnId, text: reply, final: true });

    const orbisVoiceSettings = settings.orbisVoice ?? DEFAULT_ORBIS_VOICE;
    const shouldSpeak =
      sessionVoiceReply && orbisVoiceSettings.autoSpeakReplies && tts !== undefined;

    if (shouldSpeak && tts) {
      yield* sendEvent({ type: "state", phase: "speaking", turnId });
      const clauses = splitSpeechClauses(reply);
      for (let seq = 0; seq < clauses.length; seq += 1) {
        if (!(yield* isCurrentTurn())) return;
        const clause = clauses[seq];
        if (!clause) continue;
        const audioResult = yield* tts
          .synthesize({
            text: clause,
            engine: "auto",
            language: replyLang,
            format: "raw",
            maxChars: 240,
          })
          .pipe(Effect.result);
        if (Result.isFailure(audioResult)) {
          yield* Effect.logWarning("Orbis voice clause TTS synthesis failed", {
            cause: audioResult.failure,
          });
          continue;
        }
        if (!(yield* isCurrentTurn())) return;
        const synthesized = audioResult.success;
        const binaryFrame = encodeTurnAudioFrame(turnId, synthesized.bytes);
        yield* writeSemaphore.withPermits(1)(
          Effect.gen(function* () {
            if (ended || !(yield* isCurrentTurn())) return;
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
    }

    if (!(yield* isCurrentTurn())) return;
    const endMs = yield* Clock.currentTimeMillis;
    const latencyMs = Math.max(0, Math.round(endMs - startMs));
    yield* sendEvent({ type: "turn_done", turnId, latencyMs, fastPath: true });
    yield* sendEvent({ type: "state", phase: "listening", turnId });
  });

  const launchTurn = Effect.fnUntraced(function* (
    turnId: number,
    input:
      | { readonly kind: "text"; readonly text: string }
      | { readonly kind: "audio"; readonly pcm16: Uint8Array },
  ) {
    latestTurnId = Math.max(latestTurnId, turnId);
    yield* cancelActiveTurn(turnId);
    if (input.kind === "text") {
      yield* sendEvent({ type: "user_transcript", turnId, text: input.text, final: true });
    }
    const gate = yield* Deferred.make<void>();
    let spawned: Fiber.Fiber<void, never> | null = null;
    spawned = yield* Deferred.await(gate).pipe(
      Effect.andThen(runTurn(turnId, input)),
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

          const sttAvailable = yield* checkSttAvailable();
          const greeting = sessionLanguage === "id" ? "Orbis siap." : "Orbis ready.";
          yield* sendEvent({
            type: "ready",
            resolvedMode: "fast_free",
            ttsEngine: "edge",
            sttAvailable,
            greeting,
          });
          yield* sendEvent({ type: "state", phase: "listening", turnId: 0 });
          return;
        }
        case "utterance_text": {
          clearAudioBuffer();
          yield* launchTurn(msg.turnId, { kind: "text", text: msg.text });
          return;
        }
        case "audio_commit": {
          const pcm16 = concatChunks(audioChunks, audioBufferedBytes);
          clearAudioBuffer();
          if (pcm16.byteLength < 2) {
            yield* sendEvent({
              type: "error",
              turnId: msg.turnId,
              message: "No audio buffered for transcription.",
            });
            yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
            return;
          }
          yield* launchTurn(msg.turnId, { kind: "audio", pcm16 });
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
      if (Option.isNone(heard) && unanswered === 0 && activeFiber === null) {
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

    const deps: OrbisVoiceSocketDeps = {
      serverSettings,
      tts,
      cloudSpeech,
      speech,
      osControl,
      calendar,
      predictions,
      lifeCapture,
      timeTravelRecall,
    };

    return HttpRouter.add(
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
  }),
);
