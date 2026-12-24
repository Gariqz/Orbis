import {
  CloudSpeechApiKey,
  CloudSpeechError,
  CloudSpeechModel,
  CloudSpeechModelId,
  SettingsSecretValue,
  isSecretReference,
  type ProviderInstanceConfig,
  type SecretReference,
  type ServerSettings as ServerSettingsContract,
  type ServerSettingsError,
  type CloudSpeechKeys,
  type CloudSpeechProvider,
  EnvironmentSpeechTranscriptionResult,
  type SpeechTranscriptionOptions,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import { cloudSpeechLanguages, effectiveSpeechLanguage } from "@t3tools/shared/speech";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ServerSettings from "../serverSettings.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import { applySpeechAliases, speechRecognitionWords } from "./customWords.ts";
import { removeSpeechFillerWords } from "./fillerWords.ts";
import { decodeSpeechPcm, SpeechInvalidAudioError } from "./SpeechService.ts";

const BUILTIN_ORBIS_VOICE_RELAY_URL = "https://orbis-voice-relay.ghassanariq7.workers.dev";
const DEFAULT_ORBIS_VOICE_RELAY_URL =
  process.env.ORBIS_VOICE_RELAY_URL !== undefined
    ? process.env.ORBIS_VOICE_RELAY_URL.trim()
    : BUILTIN_ORBIS_VOICE_RELAY_URL;

export type EffectiveCloudSpeechProvider =
  | "groq"
  | "openai"
  | "gemini"
  | "openrouter"
  | "xai"
  | "relay";

export type EffectiveCloudSpeechResult = {
  readonly text: string;
  readonly provider: EffectiveCloudSpeechProvider;
};

type ByoCloudSpeechProvider = Exclude<EffectiveCloudSpeechProvider, "relay">;

const EFFECTIVE_PROVIDER_PRIORITY: ReadonlyArray<ByoCloudSpeechProvider> = [
  "groq",
  "openai",
  "gemini",
  "openrouter",
  "xai",
];

const endpoints = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
  groq: {
    url: "https://api.groq.com/openai/v1/audio/transcriptions",
    model: "whisper-large-v3-turbo",
  },
};
const GEMINI_TRANSCRIBE_URL =
  "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent";
const GEMINI_TIMEOUT = "12 seconds";
const RELAY_TIMEOUT = "8 seconds";
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/u;
const GEMINI_TRANSCRIBE_PROMPT =
  "Transcribe this audio verbatim in its spoken language (Indonesian or English). Output ONLY the exact spoken words with normal punctuation, no commentary, no markdown, no translation. If the audio is silent or has no intelligible speech, output an empty string.";
const GROQ_PROMPT_MAX_CHARS = 800;
const OPENROUTER_CATALOG_URL =
  "https://openrouter.ai/api/v1/models?output_modalities=transcription&zdr=true";
const isApiKey = Schema.is(CloudSpeechApiKey);
const isModelId = Schema.is(CloudSpeechModelId);
const isSettingsSecretValue = Schema.is(SettingsSecretValue);
const sameCredential = Schema.toEquivalence(SettingsSecretValue);
const OpenRouterCatalog = Schema.Struct({
  data: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.optionalKey(Schema.String) })),
});
const GeminiTranscriptionResponse = Schema.Struct({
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
                        text: Schema.optionalKey(Schema.NullOr(Schema.String)),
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

function wave(samples: Float32Array) {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const tag = (at: number, value: string) =>
    new Uint8Array(buffer, at, 4).set(new TextEncoder().encode(value));
  tag(0, "RIFF");
  view.setUint32(4, buffer.byteLength - 8, true);
  tag(8, "WAVE");
  tag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  tag(36, "data");
  view.setUint32(40, buffer.byteLength - 44, true);
  for (let index = 0; index < samples.length; index++) {
    const sample = samples[index]!;
    view.setInt16(44 + index * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return buffer;
}

function joinGroqPromptWords(words: readonly string[]): string {
  let prompt = "";
  for (const word of words) {
    const next = prompt.length === 0 ? word : `${prompt}, ${word}`;
    if (next.length > GROQ_PROMPT_MAX_CHARS) break;
    prompt = next;
  }
  return prompt;
}

function audioBody(
  provider: "openai" | "xai" | "groq",
  audio: ArrayBuffer,
  language: string,
  options: SpeechTranscriptionOptions,
) {
  const form = new FormData();
  form.set("model", endpoints[provider].model);
  const words = speechRecognitionWords(
    options.speechHints,
    options.speechCustomWords.map(({ term }) => term),
  );
  if (provider === "groq") {
    if (language !== "auto") form.set("language", language);
    const prompt = joinGroqPromptWords(words);
    if (prompt.length > 0) form.set("prompt", prompt);
    form.set("response_format", "json");
  } else {
    if (language !== "auto") form.set(provider === "openai" ? "languages[]" : "language", language);
    for (const term of words) {
      if (provider === "openai" && /[<>\r\n]/.test(term)) continue;
      form.append(provider === "openai" ? "keywords[]" : "keyterm", term);
    }
    if (provider === "xai") {
      if (language !== "auto") form.set("format", "true");
      form.set(
        "filler_words",
        String(!options.speechRemoveFillerWords || Boolean(options.speechCorrectionWord)),
      );
      if (!options.speechSilenceFiltering) form.set("vad_threshold", "0");
    }
  }
  // xAI ignores options that follow the file part.
  form.set("file", new Blob([audio], { type: "audio/wav" }), "dictation.wav");
  return HttpClientRequest.bodyFormData(form);
}

function openRouterBody(model: string, audio: ArrayBuffer, language: string) {
  return HttpClientRequest.bodyJsonUnsafe({
    model,
    input_audio: { data: Buffer.from(audio).toString("base64"), format: "wav" },
    ...(language !== "auto" ? { language } : {}),
    provider: { zdr: true },
  });
}

function mapHttpStatusToReason(
  provider: CloudSpeechProvider,
  status: number,
): CloudSpeechError["reason"] {
  if (status === 429) return "rate-limit";
  if (status === 401 || status === 402 || status === 403) return "rejected-key";
  if (status === 404 && provider === "openrouter") return "model-unavailable";
  return "unavailable";
}

function postProcessTranscript(
  text: string,
  language: string,
  options: SpeechTranscriptionOptions,
): string {
  const corrected = applySpeechAliases(text, options.speechCustomWords);
  return (
    options.speechRemoveFillerWords
      ? removeSpeechFillerWords(corrected, language, options.speechCorrectionWord)
      : corrected
  ).trim();
}

function urlHostname(rawUrl: string): string | null {
  try {
    return new URL(rawUrl).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function findInstanceEnvVar(
  instance: ProviderInstanceConfig,
  name: string,
): SettingsSecretValue | undefined {
  return instance.environment?.find((variable) => variable.name === name)?.value;
}

function extractGeminiConfigKey(instance: ProviderInstanceConfig): SettingsSecretValue | undefined {
  const config = instance.config;
  if (config === null || typeof config !== "object") return undefined;
  const record = config as Readonly<Record<string, unknown>>;
  if (isSettingsSecretValue(record.geminiApiKey)) {
    return record.geminiApiKey;
  }
  if (
    instance.driver === "antigravity" &&
    record.authMethod !== "agent-platform" &&
    isSettingsSecretValue(record.apiKey)
  ) {
    return record.apiKey;
  }
  return undefined;
}

function collectCredentialCandidates(
  settings: ServerSettingsContract,
  provider: ByoCloudSpeechProvider,
  reuseProviderCredentials: boolean,
): ReadonlyArray<SettingsSecretValue> {
  if (!reuseProviderCredentials) {
    return provider === "gemini" ? [] : [settings.cloudSpeechCredentials[provider]];
  }
  const textGenerators = Object.values(settings.textGenerators).filter(
    (gen) => gen.enabled !== false,
  );
  const instances = Object.values(settings.providerInstances).filter(
    (instance) => instance.enabled !== false,
  );
  const collectEnv = (name: string): SettingsSecretValue[] =>
    instances.flatMap((instance) => {
      const value = findInstanceEnvVar(instance, name);
      return value !== undefined ? [value] : [];
    });

  switch (provider) {
    case "groq":
      return [
        settings.cloudSpeechCredentials.groq,
        ...textGenerators
          .filter((gen) => urlHostname(gen.baseUrl) === "api.groq.com")
          .map((gen) => gen.apiKey),
        ...collectEnv("GROQ_API_KEY"),
      ];
    case "openai":
      return [
        settings.cloudSpeechCredentials.openai,
        settings.messagingGateways.imageGeneration.openaiApiKey,
        ...textGenerators
          .filter((gen) => urlHostname(gen.baseUrl) === "api.openai.com")
          .map((gen) => gen.apiKey),
        ...collectEnv("OPENAI_API_KEY"),
      ];
    case "gemini":
      return [
        settings.messagingGateways.imageGeneration.geminiApiKey,
        ...instances.flatMap((instance) => {
          const configKey = extractGeminiConfigKey(instance);
          return configKey !== undefined ? [configKey] : [];
        }),
        ...collectEnv("GEMINI_API_KEY"),
        ...collectEnv("GOOGLE_API_KEY"),
      ];
    case "openrouter":
      return [
        settings.cloudSpeechCredentials.openrouter,
        ...textGenerators
          .filter((gen) => {
            const host = urlHostname(gen.baseUrl);
            return host === "openrouter.ai" || (host !== null && host.endsWith(".openrouter.ai"));
          })
          .map((gen) => gen.apiKey),
        ...collectEnv("OPENROUTER_API_KEY"),
      ];
    case "xai":
      return [settings.cloudSpeechCredentials.xai, ...collectEnv("XAI_API_KEY")];
  }
}

function validateOrbisRelayUrl(rawUrl: string | undefined): string | null {
  if (rawUrl === undefined || CONTROL_CHAR_PATTERN.test(rawUrl)) {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.username !== "" || parsed.password !== "") {
    return null;
  }
  const protocol = parsed.protocol.toLowerCase();
  const hostname = parsed.hostname.toLowerCase();
  if (protocol === "https:") {
    return trimmed.replace(/\/+$/u, "");
  }
  if (
    protocol === "http:" &&
    (hostname === "127.0.0.1" ||
      hostname === "localhost" ||
      hostname === "[::1]" ||
      hostname === "::1")
  ) {
    return trimmed.replace(/\/+$/u, "");
  }
  return null;
}

function resolveOrbisRelaySttUrl(settings: ServerSettingsContract): string | null {
  const explicitSetting = settings.orbisVoice?.relaySttUrl?.trim() ?? "";
  const lower = explicitSetting.toLowerCase();
  if (lower === "off" || lower === "none") {
    return null;
  }
  if (explicitSetting.length > 0) {
    return validateOrbisRelayUrl(explicitSetting);
  }
  if (process.env.ORBIS_VOICE_RELAY_URL !== undefined) {
    return validateOrbisRelayUrl(process.env.ORBIS_VOICE_RELAY_URL);
  }
  return validateOrbisRelayUrl(DEFAULT_ORBIS_VOICE_RELAY_URL);
}

function hasConfiguredSecretCandidate(candidate: SettingsSecretValue): boolean {
  if (!candidate) return false;
  if (isSecretReference(candidate)) return true;
  const trimmed = candidate.trim();
  return trimmed.length > 0 && isApiKey(trimmed);
}

export function hasAvailableStt(
  settings: ServerSettingsContract,
  options?: { readonly reuseProviderCredentials?: boolean },
): boolean {
  const reuse =
    options?.reuseProviderCredentials ?? settings.orbisVoice?.reuseProviderCredentials ?? true;
  for (const provider of EFFECTIVE_PROVIDER_PRIORITY) {
    const candidates = collectCredentialCandidates(settings, provider, reuse);
    if (candidates.some(hasConfiguredSecretCandidate)) {
      return true;
    }
  }
  return resolveOrbisRelaySttUrl(settings) !== null;
}

export const transcribeWithRelay = Effect.fn("CloudSpeech.transcribeWithRelay")(
  function* (
    relayUrl: string,
    audioBytes: ArrayBuffer | Uint8Array,
    options: SpeechTranscriptionOptions,
    mimeType = "audio/wav",
  ) {
    const validBase = validateOrbisRelayUrl(relayUrl);
    if (validBase === null) {
      return yield* new CloudSpeechError({ provider: "openai", reason: "unavailable" });
    }
    const http = yield* HttpClient.HttpClient;
    const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
    const bodyBytes = audioBytes instanceof Uint8Array ? audioBytes : new Uint8Array(audioBytes);
    const normalizedMime = mimeType.trim() || "audio/wav";
    let request = HttpClientRequest.post(`${validBase}/v1/transcribe`).pipe(
      HttpClientRequest.bodyUint8Array(bodyBytes, normalizedMime),
    );
    if (language !== "auto") {
      request = request.pipe(HttpClientRequest.setHeader("X-Orbis-Language", language));
    }
    const unavailable = () => new CloudSpeechError({ provider: "openai", reason: "unavailable" });
    const response = yield* http
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(unavailable),
      );
    if (response.status < 200 || response.status >= 300) {
      return yield* new CloudSpeechError({
        provider: "openai",
        reason: mapHttpStatusToReason("openai", response.status),
      });
    }
    const { text } = yield* HttpClientResponse.schemaBodyJson(EnvironmentSpeechTranscriptionResult)(
      response,
    ).pipe(Effect.mapError(unavailable));
    return postProcessTranscript(text, language, options);
  },
  (effect) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: RELAY_TIMEOUT,
        orElse: () =>
          Effect.fail(new CloudSpeechError({ provider: "openai", reason: "unavailable" })),
      }),
    ),
);

const transcribeWithGemini = Effect.fn("CloudSpeech.transcribeWithGemini")(
  function* (
    apiKey: string,
    wavBytes: ArrayBuffer | Uint8Array,
    options: SpeechTranscriptionOptions,
  ) {
    const http = yield* HttpClient.HttpClient;
    const words = speechRecognitionWords(
      options.speechHints,
      options.speechCustomWords.map(({ term }) => term),
    );
    const prompt =
      words.length > 0
        ? `${GEMINI_TRANSCRIBE_PROMPT}\nPrefer these terms if heard: ${words.join(", ")}.`
        : GEMINI_TRANSCRIBE_PROMPT;
    const wavBuffer =
      wavBytes instanceof Uint8Array
        ? Buffer.from(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength)
        : Buffer.from(wavBytes);
    const request = HttpClientRequest.post(GEMINI_TRANSCRIBE_URL).pipe(
      HttpClientRequest.setHeader("x-goog-api-key", apiKey),
      HttpClientRequest.bodyJsonUnsafe({
        contents: [
          {
            parts: [
              { text: prompt },
              { inlineData: { mimeType: "audio/wav", data: wavBuffer.toString("base64") } },
            ],
          },
        ],
        generationConfig: { temperature: 0, maxOutputTokens: 256 },
      }),
    );
    const unavailable = () => new CloudSpeechError({ provider: "openai", reason: "unavailable" });
    const response = yield* http
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(unavailable),
      );
    if (response.status < 200 || response.status >= 300) {
      return yield* new CloudSpeechError({
        provider: "openai",
        reason: mapHttpStatusToReason("openai", response.status),
      });
    }
    const body = yield* HttpClientResponse.schemaBodyJson(GeminiTranscriptionResponse)(
      response,
    ).pipe(Effect.mapError(unavailable));
    const parts = body.candidates?.[0]?.content?.parts ?? [];
    return parts
      .map((part) => part.text ?? "")
      .join("")
      .trim();
  },
  (effect) =>
    effect.pipe(
      Effect.timeoutOrElse({
        duration: GEMINI_TIMEOUT,
        orElse: () =>
          Effect.fail(new CloudSpeechError({ provider: "openai", reason: "unavailable" })),
      }),
    ),
);

export class CloudSpeech extends Context.Service<
  CloudSpeech,
  {
    readonly configured: Effect.Effect<CloudSpeechKeys, ServerSettingsError>;
    /** OpenRouter's public transcription catalog, cached briefly on this server. */
    readonly models: Effect.Effect<ReadonlyArray<CloudSpeechModel>, CloudSpeechError>;
    readonly setKey: (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) => Effect.Effect<void, ServerSettingsError>;
    readonly transcribe: (
      provider: CloudSpeechProvider,
      pcm: Uint8Array,
      options: SpeechTranscriptionOptions,
      model?: string | undefined,
    ) => Effect.Effect<string, CloudSpeechError | SpeechInvalidAudioError | ServerSettingsError>;
    readonly bestAvailableProvider: (options?: {
      readonly reuseProviderCredentials?: boolean;
    }) => Effect.Effect<EffectiveCloudSpeechProvider | null, never>;
    readonly transcribeBestAvailable: (
      pcmBytes: Uint8Array,
      options: SpeechTranscriptionOptions,
      opts?: { readonly reuseProviderCredentials?: boolean },
    ) => Effect.Effect<EffectiveCloudSpeechResult | null, CloudSpeechError>;
    readonly resolveProviderApiKey?: (
      provider: "openai" | "gemini",
      reuseProviderCredentials?: boolean,
    ) => Effect.Effect<string | undefined>;
  }
>()("t3/speech/CloudSpeech") {}

export const layer = Layer.effect(
  CloudSpeech,
  Effect.gen(function* () {
    const settings = yield* ServerSettings.ServerSettingsService;
    const resolver = yield* SecretResolver.SecretResolver;
    const http = yield* HttpClient.HttpClient;
    const credentials = settings.getSettings.pipe(
      Effect.map((value) => value.cloudSpeechCredentials),
    );
    const configured = credentials.pipe(
      Effect.map(({ openai, xai, openrouter, groq }) => ({
        openai: Boolean(openai),
        xai: Boolean(xai),
        openrouter: Boolean(openrouter),
        groq: Boolean(groq),
      })),
    );
    const execute = (request: HttpClientRequest.HttpClientRequest) =>
      http
        .execute(request)
        .pipe(
          Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
          Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        );
    const fetchCatalog = Effect.fn("CloudSpeech.catalog")(function* () {
      const unavailable = () =>
        new CloudSpeechError({ provider: "openrouter", reason: "unavailable" });
      const response = yield* execute(HttpClientRequest.get(OPENROUTER_CATALOG_URL)).pipe(
        Effect.mapError(unavailable),
      );
      if (response.status < 200 || response.status >= 300) return yield* unavailable();
      const { data } = yield* HttpClientResponse.schemaBodyJson(OpenRouterCatalog)(response).pipe(
        Effect.mapError(unavailable),
      );
      return data.flatMap(({ id, name }) =>
        isModelId(id) ? [{ id, name: name?.trim() || id }] : [],
      );
    });
    // The catalog is public, so the cache holds no credential or consent state.
    const models = yield* Effect.cachedWithTTL(
      fetchCatalog().pipe(
        Effect.timeoutOrElse({
          duration: "10 seconds",
          orElse: () =>
            Effect.fail(new CloudSpeechError({ provider: "openrouter", reason: "unavailable" })),
        }),
      ),
      (exit) => (Exit.isSuccess(exit) ? "10 minutes" : 0),
    );
    const setKey = Effect.fn("CloudSpeech.setKey")(function* (
      provider: CloudSpeechProvider,
      key: Redacted.Redacted<string> | SecretReference | null,
    ) {
      yield* settings.updateSettings({
        cloudSpeechCredentials: {
          [provider]: Redacted.isRedacted(key) ? Redacted.value(key) : (key ?? ""),
        },
      });
    });

    const resolveSecretCandidate = Effect.fnUntraced(function* (
      source: SettingsSecretValue,
      invalidateSecret: boolean,
    ) {
      if (!source) return null;
      if (isSecretReference(source)) {
        if (invalidateSecret) {
          yield* resolver.invalidate([source]).pipe(Effect.ignoreCause);
        }
        const resolved = yield* requireSettingsSecret(resolver, source).pipe(
          Effect.catchCause(() => Effect.succeed(null)),
        );
        if (resolved === null) return null;
        const trimmed = resolved.trim();
        return trimmed.length > 0 && isApiKey(trimmed) ? trimmed : null;
      }
      const trimmed = source.trim();
      return trimmed.length > 0 && isApiKey(trimmed) ? trimmed : null;
    });

    const resolveProviderKey = Effect.fnUntraced(function* (
      serverSettings: ServerSettingsContract,
      provider: ByoCloudSpeechProvider,
      reuseProviderCredentials: boolean,
      invalidateSecret: boolean,
    ) {
      const candidates = collectCredentialCandidates(
        serverSettings,
        provider,
        reuseProviderCredentials,
      );
      for (const candidate of candidates) {
        const key = yield* resolveSecretCandidate(candidate, invalidateSecret);
        if (key !== null) return key;
      }
      return null;
    });

    const sendCloudTranscription = Effect.fnUntraced(function* (
      provider: CloudSpeechProvider,
      key: string,
      audio: ArrayBuffer,
      language: string,
      options: SpeechTranscriptionOptions,
      model?: string,
    ) {
      const request = HttpClientRequest.post(endpoints[provider].url).pipe(
        HttpClientRequest.bearerToken(Redacted.make(key)),
        provider === "openrouter"
          ? openRouterBody(model!, audio, language)
          : audioBody(provider, audio, language, options),
      );
      const unavailable = () => new CloudSpeechError({ provider, reason: "unavailable" });
      const response = yield* execute(request).pipe(Effect.mapError(unavailable));
      if (response.status < 200 || response.status >= 300) {
        return yield* new CloudSpeechError({
          provider,
          reason: mapHttpStatusToReason(provider, response.status),
        });
      }
      const { text } = yield* HttpClientResponse.schemaBodyJson(
        EnvironmentSpeechTranscriptionResult,
      )(response).pipe(Effect.mapError(unavailable));
      return postProcessTranscript(text, language, options);
    });

    const transcribe = Effect.fn("CloudSpeech.transcribe")(
      function* (
        provider: CloudSpeechProvider,
        pcm: Uint8Array,
        options: SpeechTranscriptionOptions,
        model?: string,
      ) {
        const source = (yield* credentials)[provider];
        if (!source) return yield* new CloudSpeechError({ provider, reason: "missing-key" });
        if (provider === "openrouter" && (!model || !isModelId(model)))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        const samples = yield* Effect.try({
          try: () => decodeSpeechPcm(pcm),
          catch: () =>
            new SpeechInvalidAudioError({
              byteLength: pcm.byteLength,
              message: "Invalid PCM audio.",
            }),
        });
        const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);
        if (provider === "openrouter" && !(yield* models).some((entry) => entry.id === model))
          return yield* new CloudSpeechError({ provider, reason: "model-unavailable" });
        // A vault that locked since the last recording must not authorize a new upload.
        if (isSecretReference(source)) yield* resolver.invalidate([source]);
        const unreadable = () => new CloudSpeechError({ provider, reason: "unreadable-key" });
        const key = yield* requireSettingsSecret(resolver, source).pipe(
          Effect.mapError(unreadable),
        );
        if (!isApiKey(key)) return yield* unreadable();
        const audio = wave(samples);
        // A catalog fetch or vault lookup may have outlived the credential it started with.
        const current = (yield* credentials)[provider];
        if (!current || !sameCredential(source, current))
          return yield* new CloudSpeechError({
            provider,
            reason: current ? "key-changed" : "missing-key",
          });
        return yield* sendCloudTranscription(provider, key, audio, language, options, model);
      },
      (effect, provider) =>
        effect.pipe(
          Effect.timeoutOrElse({
            duration: "2 minutes",
            orElse: () => Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
          }),
        ),
    );

    const bestAvailableProvider = Effect.fn("CloudSpeech.bestAvailableProvider")(
      function* (options?: { readonly reuseProviderCredentials?: boolean }) {
        const reuse = options?.reuseProviderCredentials ?? true;
        const serverSettings = yield* settings.getSettings.pipe(
          Effect.catchCause(() => Effect.succeed(null)),
        );
        if (serverSettings === null) return null;
        for (const provider of EFFECTIVE_PROVIDER_PRIORITY) {
          const key = yield* resolveProviderKey(serverSettings, provider, reuse, false);
          if (key !== null) return provider;
        }
        return resolveOrbisRelaySttUrl(serverSettings) !== null ? "relay" : null;
      },
    );

    const transcribeBestAvailable = Effect.fn("CloudSpeech.transcribeBestAvailable")(function* (
      pcmBytes: Uint8Array,
      options: SpeechTranscriptionOptions,
      opts?: { readonly reuseProviderCredentials?: boolean },
    ) {
      const reuse = opts?.reuseProviderCredentials ?? true;
      const serverSettings = yield* settings.getSettings.pipe(
        Effect.mapError(() => new CloudSpeechError({ provider: "openai", reason: "unavailable" })),
      );
      const candidates: Array<{
        readonly provider: ByoCloudSpeechProvider;
        readonly key: string;
      }> = [];
      for (const provider of EFFECTIVE_PROVIDER_PRIORITY) {
        const key = yield* resolveProviderKey(serverSettings, provider, reuse, true);
        if (key !== null) candidates.push({ provider, key });
      }
      const relayUrl = resolveOrbisRelaySttUrl(serverSettings);
      if (candidates.length === 0 && relayUrl === null) return null;

      const firstProvider = candidates[0]?.provider ?? "openai";
      const samples = yield* Effect.try({
        try: () => decodeSpeechPcm(pcmBytes),
        catch: () =>
          new CloudSpeechError({
            provider: firstProvider === "gemini" ? "openai" : firstProvider,
            reason: "unavailable",
          }),
      });
      const audio = wave(samples);
      const language = effectiveSpeechLanguage(cloudSpeechLanguages, options.speechLanguage);

      let lastError: CloudSpeechError | null = null;
      for (const { provider, key } of candidates) {
        const attempt =
          provider === "gemini"
            ? transcribeWithGemini(key, audio, options).pipe(
                Effect.map((text) => postProcessTranscript(text, language, options)),
                Effect.provideService(HttpClient.HttpClient, http),
              )
            : (provider === "openrouter"
                ? models.pipe(
                    Effect.flatMap((catalog) => {
                      const modelId = catalog[0]?.id;
                      if (!modelId) {
                        return Effect.fail(
                          new CloudSpeechError({
                            provider: "openrouter",
                            reason: "model-unavailable",
                          }),
                        );
                      }
                      return sendCloudTranscription(
                        "openrouter",
                        key,
                        audio,
                        language,
                        options,
                        modelId,
                      );
                    }),
                  )
                : sendCloudTranscription(provider, key, audio, language, options)
              ).pipe(
                Effect.timeoutOrElse({
                  duration: "2 minutes",
                  orElse: () =>
                    Effect.fail(new CloudSpeechError({ provider, reason: "unavailable" })),
                }),
              );

        const outcome = yield* attempt.pipe(
          Effect.map((text) => ({ ok: true as const, text })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
        );
        if (outcome.ok) {
          return { text: outcome.text, provider };
        }
        if (provider !== "gemini" || lastError === null) {
          lastError = outcome.error;
        }
      }

      if (relayUrl !== null) {
        const relayOutcome = yield* transcribeWithRelay(relayUrl, audio, options, "audio/wav").pipe(
          Effect.provideService(HttpClient.HttpClient, http),
          Effect.map((text) => ({ ok: true as const, text })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
        );
        if (relayOutcome.ok) {
          return { text: relayOutcome.text, provider: "relay" as const };
        }
        if (lastError === null) {
          lastError = relayOutcome.error;
        }
      }

      return yield* (
        lastError ?? new CloudSpeechError({ provider: "openai", reason: "unavailable" })
      );
    });

    const resolveProviderApiKey = Effect.fn("CloudSpeech.resolveProviderApiKey")(function* (
      provider: "openai" | "gemini",
      reuseProviderCredentials = true,
    ) {
      const serverSettings = yield* settings.getSettings.pipe(
        Effect.catchCause(() => Effect.succeed(null)),
      );
      if (serverSettings === null) return undefined;
      const key = yield* resolveProviderKey(
        serverSettings,
        provider,
        reuseProviderCredentials,
        false,
      ).pipe(Effect.catchCause(() => Effect.succeed(null)));
      const trimmed = key?.trim();
      return trimmed && trimmed.length > 0 ? trimmed : undefined;
    });

    return CloudSpeech.of({
      configured,
      models,
      setKey,
      transcribe,
      bestAvailableProvider,
      transcribeBestAvailable,
      resolveProviderApiKey,
    });
  }),
);
