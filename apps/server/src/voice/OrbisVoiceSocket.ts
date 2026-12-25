import {
  AuthOrchestrationOperateScope,
  DEFAULT_MODEL_BY_PROVIDER,
  DEFAULT_ORBIS_VOICE,
  DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
  DEFAULT_PRIVACY_FIREWALL,
  DEFAULT_SERVER_SETTINGS,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  DEFAULT_TEXT_GENERATION_MODEL,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  isProviderAvailable,
  isProviderTextGenerationCapable,
  type ModelSelection,
  ORBIS_VOICE_MAX_AUDIO_BYTES,
  ORBIS_VOICE_WS_PATH,
  OrbisVoiceClientMessage,
  type OrbisVoiceLanguage,
  type OrbisVoiceMode,
  OrbisVoiceServerEvent,
  ProviderInstanceId,
  resolveProviderInstanceEnabled,
  type ServerProvider,
  type ServerSettings as ServerSettingsContract,
  type SpeechTranscriptionOptions,
  textGeneratorForSelection,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { readCustomModelEntries } from "@t3tools/shared/model";
import {
  buildOrbisConversationPrompt,
  classifyOrbisFastIntent,
  classifyVoiceIntentTier,
  encodeTurnAudioFrame,
  isHallucinatedTranscript,
  matchOrbisWakeWord,
  ORBIS_VOICE_MAX_HISTORY_TURNS,
  type OrbisVoiceHistoryEntry,
  parseOrbisVoiceWorkflowIntent,
  parseVoiceApprovalDecision,
  pcm16ToFloat32,
  splitSpeechClauses,
} from "@t3tools/shared/orbisVoice";
import { scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import {
  isModelSelectionProviderEnabled,
  resolveSpeechPostProcessingModelSelection,
} from "@t3tools/shared/serverSettings";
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
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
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

const MAX_CONVERSATION_SESSIONS = 64;
const CONVERSATION_HISTORY_TTL_MS = 5 * 60 * 1000;
const MAX_CONVERSATION_ENTRIES = ORBIS_VOICE_MAX_HISTORY_TURNS * 2;
const conversationHistories = new Map<
  string,
  { readonly entries: Array<OrbisVoiceHistoryEntry>; updatedAt: number }
>();

export function resetOrbisConversationHistoriesForTest(): void {
  conversationHistories.clear();
}

function pruneExpiredConversationHistories(nowMs: number): void {
  for (const [key, value] of conversationHistories) {
    if (nowMs - value.updatedAt > CONVERSATION_HISTORY_TTL_MS) {
      conversationHistories.delete(key);
    }
  }
}

function getOrbisConversationHistory(
  sessionId: string,
  nowMs: number,
): ReadonlyArray<OrbisVoiceHistoryEntry> {
  pruneExpiredConversationHistories(nowMs);
  const existing = conversationHistories.get(sessionId);
  if (!existing) return [];
  return existing.entries.slice();
}

function appendOrbisConversationHistory(
  sessionId: string,
  userText: string,
  assistantText: string,
  nowMs: number,
): void {
  pruneExpiredConversationHistories(nowMs);
  const cleanUser = userText.trim();
  const cleanAssistant = assistantText.trim();
  if (cleanUser.length === 0 && cleanAssistant.length === 0) return;

  const existing = conversationHistories.get(sessionId);
  const nextEntries = existing ? [...existing.entries] : [];
  if (cleanUser.length > 0) {
    nextEntries.push({ role: "user", text: cleanUser });
  }
  if (cleanAssistant.length > 0) {
    nextEntries.push({ role: "assistant", text: cleanAssistant });
  }
  const boundedEntries =
    nextEntries.length > MAX_CONVERSATION_ENTRIES
      ? nextEntries.slice(-MAX_CONVERSATION_ENTRIES)
      : nextEntries;

  // Refresh insertion order so LRU eviction drops the oldest session.
  conversationHistories.delete(sessionId);
  conversationHistories.set(sessionId, { entries: boundedEntries, updatedAt: nowMs });
  while (conversationHistories.size > MAX_CONVERSATION_SESSIONS) {
    const oldestKey = conversationHistories.keys().next().value;
    if (oldestKey === undefined) break;
    conversationHistories.delete(oldestKey);
  }
}

const ORBIS_CHAT_PROVIDER_PREFERENCE: ReadonlyArray<string> = [
  "antigravity",
  "gemini",
  "opencode",
  "claudeAgent",
  "codex",
  "cursor",
  "muse",
  "pi",
  "kiro",
  "fx",
  "acpRegistry",
];

function providerPreferenceRank(driver: string): number {
  const index = ORBIS_CHAT_PROVIDER_PREFERENCE.indexOf(driver);
  return index === -1 ? ORBIS_CHAT_PROVIDER_PREFERENCE.length : index;
}

function isSnapshotChatUsable(snapshot: ServerProvider, requireAuthenticated: boolean): boolean {
  return (
    snapshot.enabled &&
    snapshot.installed &&
    snapshot.status !== "error" &&
    isProviderAvailable(snapshot) &&
    isProviderTextGenerationCapable(snapshot) &&
    (requireAuthenticated
      ? snapshot.auth.status === "authenticated"
      : snapshot.auth.status !== "unauthenticated")
  );
}

function pickModelForSnapshot(snapshot: ServerProvider): string {
  const preferred =
    DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[snapshot.driver] ??
    DEFAULT_MODEL_BY_PROVIDER[snapshot.driver];
  if (preferred) {
    const listed = snapshot.models.find((model) => model.slug === preferred);
    if (!listed || listed.supportsTextGeneration !== false) {
      return preferred;
    }
  }
  return (
    snapshot.models.find((model) => model.isDefault && model.supportsTextGeneration !== false)
      ?.slug ??
    snapshot.models.find((model) => model.supportsTextGeneration !== false)?.slug ??
    DEFAULT_TEXT_GENERATION_MODEL
  );
}

export function resolveOrbisChatModelSelection(
  settings: ServerSettingsContract,
  snapshots?: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  const isUsableSelection = (
    selection: ModelSelection | null | undefined,
  ): selection is ModelSelection => {
    if (!selection) return false;
    if (!isModelSelectionProviderEnabled(settings, selection)) return false;
    if (
      snapshots === undefined ||
      textGeneratorForSelection(settings, selection.instanceId) !== undefined
    ) {
      return true;
    }
    const snap = snapshots.find((candidate) => candidate.instanceId === selection.instanceId);
    return snap !== undefined && isSnapshotChatUsable(snap, false);
  };

  if (isUsableSelection(settings.speechPostProcessingModelSelection)) {
    return settings.speechPostProcessingModelSelection;
  }
  if (isUsableSelection(settings.defaultModelSelection)) {
    return settings.defaultModelSelection;
  }
  const speechPost = resolveSpeechPostProcessingModelSelection(settings, snapshots);
  if (isUsableSelection(speechPost)) {
    return speechPost;
  }

  if (snapshots && snapshots.length > 0) {
    for (const requireAuthenticated of [true, false]) {
      const candidates = snapshots
        .filter(
          (snap) => snap.driver !== "grok" && isSnapshotChatUsable(snap, requireAuthenticated),
        )
        .toSorted((a, b) => providerPreferenceRank(a.driver) - providerPreferenceRank(b.driver));
      const best = candidates[0];
      if (best) {
        return { instanceId: best.instanceId, model: pickModelForSnapshot(best) };
      }
    }
  }

  for (const [id, generator] of Object.entries(settings.textGenerators)) {
    if (generator.enabled !== false) {
      return {
        instanceId: ProviderInstanceId.make(id),
        model: DEFAULT_TEXT_GENERATION_MODEL,
      };
    }
  }

  const enabledInstances = Object.entries(settings.providerInstances)
    .filter(
      ([, instance]) => instance.driver !== "grok" && resolveProviderInstanceEnabled(instance),
    )
    .toSorted(
      ([, a], [, b]) => providerPreferenceRank(a.driver) - providerPreferenceRank(b.driver),
    );
  const firstInstance = enabledInstances[0];
  if (firstInstance) {
    const [id, instance] = firstInstance;
    const customModels = (instance.config as { readonly customModels?: unknown } | undefined)
      ?.customModels;
    const model =
      DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[instance.driver] ??
      DEFAULT_MODEL_BY_PROVIDER[instance.driver] ??
      readCustomModelEntries(customModels)[0]?.slug ??
      DEFAULT_TEXT_GENERATION_MODEL;
    return {
      instanceId: ProviderInstanceId.make(id),
      model,
    };
  }

  if (isUsableSelection(settings.fallbackModelSelection)) {
    return settings.fallbackModelSelection;
  }

  return null;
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
  "jalankan",
  "jalanin",
  "eksekusi",
  "automasi",
  "alur",
  "matikan",
  "jeda",
  "hidupkan",
  "nyalakan",
  "aktifkan",
  "nonaktifkan",
  "jam",
  "menit",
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
  "run",
  "trigger",
  "execute",
  "pause",
  "resume",
  "enable",
  "disable",
  "turn",
  "hour",
  "hours",
  "minute",
  "minutes",
  "automation",
  "flow",
]);

export interface OrbisVoiceSocketDeps {
  readonly sessionId?: string | undefined;
  readonly serverSettings?:
    | Pick<ServerSettings.ServerSettingsService["Service"], "getSettings">
    | undefined;
  readonly providerInstanceRegistry?:
    | Pick<ProviderInstanceRegistry.ProviderInstanceRegistry["Service"], "listInstances">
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
  readonly runAutomationFlowByName?:
    | ((
        query: string,
      ) => Effect.Effect<
        { readonly matchedName: string; readonly status: string } | null,
        { readonly _tag: string; readonly message?: string }
      >)
    | undefined;
  readonly controlWhatsAppBot?:
    | ((input: {
        readonly action: "pause" | "resume" | "away";
        readonly durationMinutes?: number;
      }) => Effect.Effect<
        { readonly summary: string },
        { readonly _tag: string; readonly message?: string }
      >)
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

function formatWhatsAppBotFallbackReply(
  action: "pause" | "resume" | "away",
  durationMinutes: number | undefined,
  lang: "id" | "en",
): string {
  if (action === "pause") {
    return lang === "id" ? "Bot WhatsApp dijeda." : "WhatsApp bot paused.";
  }
  if (action === "resume") {
    return lang === "id" ? "Bot WhatsApp diaktifkan kembali." : "WhatsApp bot resumed.";
  }
  if (durationMinutes !== undefined) {
    return lang === "id"
      ? `Mode away WhatsApp aktif selama ${durationMinutes} menit.`
      : `WhatsApp away mode enabled for ${durationMinutes} minutes.`;
  }
  return lang === "id" ? "Mode away WhatsApp aktif." : "WhatsApp away mode enabled.";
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
  const providerInstanceRegistry =
    deps?.providerInstanceRegistry ??
    Option.getOrUndefined(
      yield* Effect.serviceOption(ProviderInstanceRegistry.ProviderInstanceRegistry),
    );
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
  const runAutomationFlowByName = deps?.runAutomationFlowByName;
  const controlWhatsAppBot = deps?.controlWhatsAppBot;

  const activeTurnIdRef = yield* Ref.make(0);
  const activeFiberRef = yield* Ref.make<Fiber.Fiber<void, never> | null>(null);
  const activeAgentRunningRef = yield* Ref.make(false);
  const stoppedDeferred = yield* Deferred.make<void>();

  const sessionKey = deps?.sessionId?.trim() || "anonymous";
  let ended = false;
  let sessionLanguage: OrbisVoiceLanguage = DEFAULT_ORBIS_VOICE.language;
  let lastReplyLanguage: "id" | "en" = "en";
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
    if (cloudSpeech && CloudSpeech.hasAvailableStt(settings, { reuseProviderCredentials })) {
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

  const readProviderSnapshotsSafely = Effect.fnUntraced(function* () {
    if (!providerInstanceRegistry) return undefined;
    return yield* providerInstanceRegistry.listInstances.pipe(
      Effect.flatMap((instances) =>
        Effect.forEach(instances, (instance) => instance.snapshot.getSnapshot, {
          concurrency: "unbounded",
        }),
      ),
      Effect.orElseSucceed(() => undefined),
    );
  });

  const transcribeBufferedAudio = Effect.fn("orbisVoice.transcribeBufferedAudio")(function* (
    audioBytes: Uint8Array,
    language: OrbisVoiceLanguage,
    mimeType?: string,
    localOnly = false,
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
    if (!localOnly && cloudSpeech?.transcribeBestAvailable) {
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

    if (!localOnly && cloudSpeech && !usedBestAvailable) {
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

    if (localOnly) {
      return { ok: false as const, reason: "local_unavailable" as const, message: "" };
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

  const streamSpokenReply = Effect.fnUntraced(function* (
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
    if (clauses.length === 0) return;

    const synthesizeClause = (clause: string) =>
      tts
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

    const maxPrefetch = 2;
    const fibers = new Array<
      | Fiber.Fiber<Result.Result<TtsService.TtsSynthesizeResult, TtsService.TtsError>, never>
      | undefined
    >(clauses.length);
    let nextToStart = 0;

    const cleanupFibers = Effect.suspend(() =>
      Effect.forEach(
        fibers,
        (fiber) => (fiber ? Fiber.interrupt(fiber).pipe(Effect.ignore) : Effect.void),
        { concurrency: "unbounded", discard: true },
      ),
    );

    yield* Effect.gen(function* () {
      for (let i = 0; i < clauses.length; i += 1) {
        if (!(yield* shouldContinue())) return;
        while (nextToStart < clauses.length && nextToStart - i < maxPrefetch) {
          if (!(yield* shouldContinue())) return;
          const idx = nextToStart;
          nextToStart += 1;
          fibers[idx] = yield* synthesizeClause(clauses[idx]!).pipe(Effect.forkChild);
        }
        const fiber = fibers[i];
        if (!fiber) return;
        const audioResult = yield* Fiber.join(fiber);
        fibers[i] = undefined;

        if (!(yield* shouldContinue())) return;
        if (Result.isFailure(audioResult)) {
          yield* Effect.logWarning("Orbis voice clause TTS synthesis failed", {
            cause: audioResult.failure,
          });
          continue;
        }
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
    }).pipe(Effect.ensuring(cleanupFibers));
  });

  const handleApprovalReply = Effect.fnUntraced(function* (msg: {
    readonly turnId: number;
    readonly requestId: string;
    readonly decision: "approve" | "deny";
  }) {
    const startMs = yield* Clock.currentTimeMillis;
    const settings = yield* readSettingsSafely();
    const replyLang: "id" | "en" =
      sessionLanguage === "id" || sessionLanguage === "en" ? sessionLanguage : lastReplyLanguage;
    const agentDecision = msg.decision === "approve" ? "accept" : "decline";
    const res = orbisVoiceAgent
      ? yield* orbisVoiceAgent.respondToPendingApproval(agentDecision, replyLang)
      : {
          handled: false,
          spokenReply:
            replyLang === "id"
              ? "Tidak ada permintaan izin yang sedang menunggu."
              : "There is no pending approval request.",
        };

    const replyText = res.handled
      ? msg.decision === "approve"
        ? replyLang === "id"
          ? "Oke, dilanjutkan."
          : "Okay, approved."
        : replyLang === "id"
          ? "Oke, dibatalkan."
          : "Okay, cancelled."
      : res.spokenReply;

    yield* sendEvent({
      type: "tool_pill",
      turnId: msg.turnId,
      label: "Approval",
      status: res.handled ? "done" : "error",
    });
    yield* sendEvent({
      type: "assistant_delta",
      turnId: msg.turnId,
      text: replyText,
      final: true,
    });

    const orbisVoiceSettings = settings.orbisVoice ?? DEFAULT_ORBIS_VOICE;
    const shouldSpeak =
      sessionVoiceReply && orbisVoiceSettings.autoSpeakReplies && tts !== undefined;
    if (shouldSpeak) {
      let seq = 0;
      yield* streamSpokenReply(
        msg.turnId,
        replyText,
        replyLang,
        () => Effect.succeed(!ended),
        () => seq++,
      );
    }

    const endMs = yield* Clock.currentTimeMillis;
    const latencyMs = Math.max(0, Math.round(endMs - startMs));
    yield* sendEvent({ type: "turn_done", turnId: msg.turnId, latencyMs, fastPath: true });
    yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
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
      yield* streamSpokenReply(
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
    options?: { readonly requireWakeWord?: boolean; readonly localOnly?: boolean },
  ) {
    const startMs = yield* Clock.currentTimeMillis;
    const isCurrentTurn = () => Ref.get(activeTurnIdRef).pipe(Effect.map((id) => id === turnId));

    if (!(yield* isCurrentTurn())) return;
    yield* sendEvent({ type: "state", phase: "thinking", turnId });

    let rawText: string;
    if (input.kind === "text") {
      rawText = input.text;
    } else {
      const localOnly = options?.localOnly === true || options?.requireWakeWord === true;
      const stt = yield* transcribeBufferedAudio(
        input.audioBytes,
        sessionLanguage,
        input.mimeType,
        localOnly,
      );
      if (!(yield* isCurrentTurn())) return;
      if (!stt.ok) {
        if (stt.reason === "local_unavailable") {
          yield* sendEvent({ type: "wake_miss", turnId });
        } else if (stt.reason !== "empty") {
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
      yield* sendEvent({
        type: "wake_ack",
        turnId,
        matchedPhrase: wakeMatch.matchedPhrase,
      });
      if (wakeMatch.isStandaloneWake) {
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
    lastReplyLanguage = replyLang;
    const intent = classifyOrbisFastIntent(scrubbed);
    const workflowIntent = intent.kind === "stop" ? null : parseOrbisVoiceWorkflowIntent(scrubbed);
    const orbisVoiceSettings = settings.orbisVoice ?? DEFAULT_ORBIS_VOICE;
    const shouldSpeak =
      sessionVoiceReply && orbisVoiceSettings.autoSpeakReplies && tts !== undefined;

    let nextTtsSeq = 0;
    let fastPath = true;
    let reply: string;
    if (workflowIntent !== null) {
      if (workflowIntent.kind === "run_workflow") {
        if (runAutomationFlowByName) {
          const exit = yield* runAutomationFlowByName(workflowIntent.query).pipe(Effect.exit);
          if (!(yield* isCurrentTurn())) return;
          if (Exit.isSuccess(exit)) {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Workflow", status: "done" });
            if (exit.value !== null) {
              reply =
                replyLang === "id"
                  ? `Workflow ${exit.value.matchedName} dijalankan, status ${exit.value.status}.`
                  : `Started workflow ${exit.value.matchedName}, status ${exit.value.status}.`;
            } else {
              reply =
                replyLang === "id"
                  ? `Workflow ${workflowIntent.query} tidak ditemukan.`
                  : `No workflow matched ${workflowIntent.query}.`;
            }
          } else {
            yield* sendEvent({ type: "tool_pill", turnId, label: "Workflow", status: "error" });
            reply =
              replyLang === "id"
                ? `Gagal menjalankan workflow ${workflowIntent.query}.`
                : `Unable to run workflow ${workflowIntent.query} right now.`;
          }
        } else {
          yield* sendEvent({ type: "tool_pill", turnId, label: "Workflow", status: "done" });
          reply =
            replyLang === "id"
              ? "Layanan automasi workflow belum aktif."
              : "Workflow automation service is unavailable.";
        }
      } else if (controlWhatsAppBot) {
        const exit = yield* controlWhatsAppBot({
          action: workflowIntent.action,
          ...(workflowIntent.durationMinutes !== undefined
            ? { durationMinutes: workflowIntent.durationMinutes }
            : {}),
        }).pipe(Effect.exit);
        if (!(yield* isCurrentTurn())) return;
        if (Exit.isSuccess(exit)) {
          yield* sendEvent({
            type: "tool_pill",
            turnId,
            label: "WhatsApp Bot",
            status: "done",
          });
          const summary = exit.value.summary.trim();
          reply =
            summary.length > 0
              ? summary
              : formatWhatsAppBotFallbackReply(
                  workflowIntent.action,
                  workflowIntent.durationMinutes,
                  replyLang,
                );
        } else {
          yield* sendEvent({
            type: "tool_pill",
            turnId,
            label: "WhatsApp Bot",
            status: "error",
          });
          reply =
            replyLang === "id"
              ? "Gagal mengubah status bot WhatsApp."
              : "Unable to update WhatsApp bot mode right now.";
        }
      } else {
        yield* sendEvent({
          type: "tool_pill",
          turnId,
          label: "WhatsApp Bot",
          status: "done",
        });
        reply =
          replyLang === "id"
            ? "Layanan kontrol bot WhatsApp belum aktif."
            : "WhatsApp bot control service is unavailable.";
      }
    } else {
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
                  replyLang === "id"
                    ? "Tidak ada peringatan aktif."
                    : "No active alerts right now.";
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
                replyLang === "id"
                  ? `Dicatat ke ${kind}: ${title}.`
                  : `Saved to ${kind}: ${title}.`;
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
            yield* sendEvent({
              type: "tool_pill",
              turnId,
              label: "Orbis Agent",
              status: "running",
            });
            const ackText =
              replyLang === "id"
                ? "Siap, Orbis kerjakan sekarang."
                : "Got it, working on that now.";
            yield* sendEvent({ type: "assistant_delta", turnId, text: ackText, final: false });
            if (shouldSpeak) {
              yield* streamSpokenReply(
                turnId,
                ackText,
                replyLang,
                isCurrentTurn,
                () => nextTtsSeq++,
              );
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
                    type: "follow_up_window",
                    turnId,
                    durationMs: 12_000,
                  });
                  yield* sendEvent({
                    type: "assistant_delta",
                    turnId,
                    text: prompt.summary,
                    final: false,
                  });
                  if (shouldSpeak) {
                    yield* streamSpokenReply(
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
          const snapshots = yield* readProviderSnapshotsSafely();
          const modelSelection = resolveOrbisChatModelSelection(settings, snapshots);
          const nowMs = yield* Clock.currentTimeMillis;
          const history = getOrbisConversationHistory(sessionKey, nowMs);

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
                  prompt: buildOrbisConversationPrompt(history, scrubbed),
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
    }

    if (!(yield* isCurrentTurn())) return;
    if (intent.kind !== "stop" && scrubbed.trim().length > 0) {
      const historyNowMs = yield* Clock.currentTimeMillis;
      const scrubbedReply =
        privacy.enabled && privacy.strictPiiScrubbing
          ? scrubSensitiveContent(reply, { strict: true }).scrubbedText
          : reply;
      appendOrbisConversationHistory(sessionKey, scrubbed, scrubbedReply, historyNowMs);
    }
    yield* sendEvent({ type: "assistant_delta", turnId, text: reply, final: true });

    if (shouldSpeak && tts) {
      yield* sendEvent({ type: "state", phase: "speaking", turnId });
      yield* streamSpokenReply(turnId, reply, replyLang, isCurrentTurn, () => nextTtsSeq++);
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
    options?: { readonly requireWakeWord?: boolean; readonly localOnly?: boolean },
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
          const effectiveRequireWakeWord = msg.requireWakeWord ?? sessionRequireWakeWord;
          const hasPending = orbisVoiceAgent
            ? yield* orbisVoiceAgent.hasPendingApproval.pipe(Effect.orElseSucceed(() => false))
            : false;
          if (hasPending) {
            yield* Effect.gen(function* () {
              if (effectiveRequireWakeWord) {
                const wakeMatch = matchOrbisWakeWord(msg.text, sessionWakeWord);
                if (!wakeMatch.matched) {
                  yield* launchTurn(
                    msg.turnId,
                    { kind: "text", text: msg.text },
                    { requireWakeWord: true },
                  );
                  return;
                }
              }
              const handled = yield* tryHandlePendingApproval(msg.turnId, msg.text);
              if (!handled) {
                yield* launchTurn(
                  msg.turnId,
                  { kind: "text", text: msg.text },
                  { requireWakeWord: effectiveRequireWakeWord },
                );
              }
            }).pipe(Effect.ignore, Effect.forkIn(scope));
            return;
          }
          yield* launchTurn(
            msg.turnId,
            { kind: "text", text: msg.text },
            { requireWakeWord: effectiveRequireWakeWord },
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
          const effectiveRequireWakeWord = msg.requireWakeWord ?? sessionRequireWakeWord;
          const localOnly = effectiveRequireWakeWord === true || msg.localOnly === true;
          const hasPending = orbisVoiceAgent
            ? yield* orbisVoiceAgent.hasPendingApproval.pipe(Effect.orElseSucceed(() => false))
            : false;
          if (hasPending) {
            yield* Effect.gen(function* () {
              const stt = yield* transcribeBufferedAudio(
                audioBytes,
                sessionLanguage,
                msg.mimeType,
                localOnly,
              );
              if (!stt.ok) {
                if (stt.reason === "local_unavailable") {
                  yield* sendEvent({ type: "wake_miss", turnId: msg.turnId });
                } else if (stt.reason !== "empty") {
                  yield* sendEvent({ type: "error", turnId: msg.turnId, message: stt.message });
                }
                yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
                return;
              }
              if (isDroppedTranscript(stt.text)) {
                if (effectiveRequireWakeWord) {
                  yield* sendEvent({ type: "wake_miss", turnId: msg.turnId });
                }
                yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
                return;
              }
              if (effectiveRequireWakeWord) {
                const wakeMatch = matchOrbisWakeWord(stt.text, sessionWakeWord);
                if (!wakeMatch.matched) {
                  yield* sendEvent({ type: "wake_miss", turnId: msg.turnId });
                  yield* sendEvent({ type: "state", phase: "listening", turnId: msg.turnId });
                  return;
                }
              }
              const handled = yield* tryHandlePendingApproval(msg.turnId, stt.text);
              if (!handled) {
                yield* launchTurn(
                  msg.turnId,
                  { kind: "text", text: stt.text },
                  { requireWakeWord: effectiveRequireWakeWord },
                );
              }
            }).pipe(Effect.ignore, Effect.forkIn(scope));
            return;
          }
          yield* launchTurn(
            msg.turnId,
            { kind: "audio", audioBytes, mimeType: msg.mimeType },
            { requireWakeWord: effectiveRequireWakeWord, localOnly },
          );
          return;
        }
        case "approval_reply": {
          clearAudioBuffer();
          yield* handleApprovalReply(msg).pipe(Effect.ignore, Effect.forkIn(scope));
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

export function makeOrbisVoiceRouteLayer(
  extraDeps?: Pick<OrbisVoiceSocketDeps, "runAutomationFlowByName" | "controlWhatsAppBot">,
) {
  return Layer.unwrap(
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const serverSettings = Option.getOrUndefined(
        yield* Effect.serviceOption(ServerSettings.ServerSettingsService),
      );
      const tts = Option.getOrUndefined(yield* Effect.serviceOption(TtsService.TtsService));
      const cloudSpeech = Option.getOrUndefined(
        yield* Effect.serviceOption(CloudSpeech.CloudSpeech),
      );
      const speech = Option.getOrUndefined(
        yield* Effect.serviceOption(SpeechService.SpeechService),
      );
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
      const providerInstanceRegistry = Option.getOrUndefined(
        yield* Effect.serviceOption(ProviderInstanceRegistry.ProviderInstanceRegistry),
      );

      const deps: OrbisVoiceSocketDeps = {
        serverSettings,
        providerInstanceRegistry,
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
        ...extraDeps,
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
          yield* runOrbisVoiceSocket(socket, {
            ...deps,
            sessionId: session.success.sessionId,
          }).pipe(Effect.scoped);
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
}

export const orbisVoiceRouteLayer = makeOrbisVoiceRouteLayer();
