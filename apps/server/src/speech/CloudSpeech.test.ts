import { it } from "@effect/vitest";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  ProviderDriverKind,
  ProviderInstanceEnvironmentVariableName,
  ProviderInstanceId,
  SecretProviderId,
  type ServerSettings as ServerSettingsContract,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import { expect, vi } from "vite-plus/test";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "./CloudSpeech.ts";

it.effect.each(["openai", "xai"] as const)("sends only to %s using its own saved key", (provider) =>
  Effect.gen(function* () {
    const reference = {
      provider: SecretProviderId.make("work"),
      reference: "op://Work/Voice/key",
    };
    let resolved: string | undefined;
    let cached: string | undefined;
    const read = vi.fn(() => Effect.sync(() => [(cached ??= resolved)]));
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ text: "hello" }));
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(
            Layer.mock(SecretResolver.SecretResolver)({
              read,
              label: () => Effect.succeed("Work"),
              invalidate: () =>
                Effect.sync(() => {
                  cached = undefined;
                }),
            }),
          ),
        ),
      ),
    );
    // A full dictionary plus a hint still stays within xAI's 100-term limit.
    const words = Array.from({ length: 99 }, (_, index) => `word${index}`);
    const transcribe = (pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer)) =>
      service
        .transcribe(provider, pcm, {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "en",
          speechCustomWords: ["T3 Code", ...words].map((term) => ({ term, aliases: [] })),
          speechHints: ["Server"],
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey(provider === "openai" ? "xai" : "openai", Redacted.make("other"));
    expect((yield* Effect.flip(transcribe()))._tag).toBe("CloudSpeechError");
    yield* service.setKey(provider, Redacted.make("chosen"));
    expect(yield* service.configured).toEqual({
      openai: true,
      xai: true,
      openrouter: false,
      groq: false,
    });
    yield* Effect.flip(transcribe(new Uint8Array(3)));
    expect(upstream).not.toHaveBeenCalled();
    expect(yield* transcribe()).toBe("hello");
    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe(
      {
        openai: "https://api.openai.com/v1/audio/transcriptions",
        xai: "https://api.x.ai/v1/stt",
      }[provider],
    );
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer chosen");
    const form = init?.body as FormData;
    expect(form.get("model")).toBe(
      provider === "openai" ? "gpt-transcribe" : "grok-voice-transcribe-2.0",
    );
    expect(form.getAll(provider === "openai" ? "keywords[]" : "keyterm")).toEqual([
      "Server",
      "T3 Code",
      ...words.slice(0, 98),
    ]);
    expect(form.get(provider === "openai" ? "languages[]" : "language")).toBe("en");
    expect([...form.keys()].at(-1)).toBe("file");
    const wav = new DataView(yield* Effect.promise(() => (form.get("file") as Blob).arrayBuffer()));
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.getInt16(46, true)).toBe(16384);
    upstream.mockResolvedValueOnce(new Response("sensitive upstream diagnostic", { status: 401 }));
    expect(yield* Effect.flip(transcribe())).toMatchObject({ provider, reason: "rejected-key" });
    yield* service.setKey(provider, null);
    expect((yield* service.configured)[provider]).toBe(false);
    yield* Effect.flip(transcribe());
    expect(upstream).toHaveBeenCalledTimes(2);
    yield* service.setKey(provider, reference);
    expect((yield* service.configured)[provider]).toBe(true);
    expect(read).not.toHaveBeenCalled();
    resolved = "resolved-fixture";
    expect(yield* transcribe()).toBe("hello");
    expect(read).toHaveBeenCalledWith([reference]);
    expect(new Headers(upstream.mock.calls[2]?.[1]?.headers).get("authorization")).toBe(
      "Bearer resolved-fixture",
    );
    resolved = undefined;
    expect(yield* Effect.flip(transcribe())).toMatchObject({
      provider,
      reason: "unreadable-key",
    });
    expect(upstream).toHaveBeenCalledTimes(3);
  }),
);

it.effect("uploads to OpenRouter only for a listed exact model, as zero-retention JSON WAV", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async (input) =>
      new URL(String(input)).pathname.endsWith("/models")
        ? Response.json({ data: [{ id: "acme/transcribe-1" }, { id: "acme/transcribe-2" }] })
        : Response.json({ text: "hello" }),
    );
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const uploads = () =>
      upstream.mock.calls.filter(([url]) => String(url).endsWith("/audio/transcriptions"));
    const transcribe = (model: string | undefined) =>
      service
        .transcribe(
          "openrouter",
          new Uint8Array(new Float32Array([0, 0.5]).buffer),
          { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "en" },
          model,
        )
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
    yield* service.setKey("openrouter", Redacted.make("router-key"));
    expect(yield* Effect.flip(transcribe(undefined))).toMatchObject({ provider: "openrouter" });
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(yield* Effect.flip(transcribe("acme/transcribe-2"))).toMatchObject({
      reason: "unavailable",
    });
    expect(yield* Effect.flip(transcribe("acme/delisted"))).toMatchObject({
      provider: "openrouter",
    });
    expect(uploads()).toEqual([]);
    expect(yield* transcribe("acme/transcribe-2")).toBe("hello");
    const [[url, init]] = uploads() as [[URL, RequestInit]];
    expect(new URL(String(upstream.mock.calls[0]![0])).searchParams.get("zdr")).toBe("true");
    expect(String(url)).toBe("https://openrouter.ai/api/v1/audio/transcriptions");
    expect(init.redirect).toBe("error");
    const headers = new Headers(init.headers);
    expect(headers.get("authorization")).toBe("Bearer router-key");
    expect(headers.get("content-type")).toContain("application/json");
    const body = JSON.parse(yield* Effect.promise(() => new Response(init.body).text())) as {
      model: string;
      models?: unknown;
      provider: { zdr: boolean };
      input_audio: { format: string; data: string };
    };
    expect(body).toMatchObject({
      model: "acme/transcribe-2",
      provider: { zdr: true },
      input_audio: { format: "wav" },
    });
    expect(body.models).toBeUndefined();
    const wav = Buffer.from(body.input_audio.data, "base64");
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.readInt16LE(46)).toBe(16384);
  }),
);

it.effect("removing a key while a catalog read is pending prevents the upload", () =>
  Effect.gen(function* () {
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const catalogStarted = Promise.withResolvers<void>();
    const catalog = Promise.withResolvers<Response>();
    const uploads: string[] = [];
    const upstream: typeof fetch = async (input) => {
      if (new URL(String(input)).pathname.endsWith("/models")) {
        catalogStarted.resolve();
        return catalog.promise;
      }
      uploads.push(String(input));
      return Response.json({ text: "unexpected" });
    };
    yield* service.setKey("openrouter", Redacted.make("old-key"));
    const job = yield* service
      .transcribe(
        "openrouter",
        new Uint8Array(4),
        DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        "acme/voice",
      )
      .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream), Effect.forkChild);
    yield* Effect.promise(() => catalogStarted.promise);
    yield* service.setKey("openrouter", null);
    catalog.resolve(Response.json({ data: [{ id: "acme/voice" }] }));
    const exit = yield* Fiber.await(job);
    expect(uploads).toEqual([]);
    expect(exit._tag).toBe("Failure");
  }),
);

it.effect("uploads to Groq Whisper v3 Turbo as OpenAI-compatible multipart/form-data WAV", () =>
  Effect.gen(function* () {
    const upstream = vi.fn<typeof fetch>(async () => Response.json({ text: "catat kopi 25rb" }));
    const service = yield* CloudSpeech.CloudSpeech.pipe(
      Effect.provide(
        CloudSpeech.layer.pipe(
          Layer.provide(FetchHttpClient.layer),
          Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
          Layer.provide(Layer.mock(SecretResolver.SecretResolver)({})),
        ),
      ),
    );
    const pcm = new Uint8Array(new Float32Array([0, 0.5]).buffer);
    const words = Array.from({ length: 120 }, (_, index) => `vocabularyTerm${index}`);
    const transcribe = (options = DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS) =>
      service
        .transcribe("groq", pcm, options)
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

    expect(yield* Effect.flip(transcribe())).toMatchObject({
      provider: "groq",
      reason: "missing-key",
    });

    yield* service.setKey("groq", Redacted.make("gsk-test-key"));
    expect(yield* service.configured).toEqual({
      openai: false,
      xai: false,
      openrouter: false,
      groq: true,
    });

    expect(
      yield* transcribe({
        ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        speechLanguage: "id",
        speechHints: ["Orbis"],
        speechCustomWords: words.map((term) => ({ term, aliases: [] })),
      }),
    ).toBe("catat kopi 25rb");

    const [url, init] = upstream.mock.calls[0]!;
    expect(String(url)).toBe("https://api.groq.com/openai/v1/audio/transcriptions");
    expect(init?.redirect).toBe("error");
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer gsk-test-key");
    const form = init?.body as FormData;
    expect(form.get("model")).toBe("whisper-large-v3-turbo");
    expect(form.get("language")).toBe("id");
    expect(form.get("response_format")).toBe("json");
    const prompt = form.get("prompt");
    expect(typeof prompt).toBe("string");
    expect(String(prompt)).toContain("Orbis");
    expect(String(prompt).length).toBeLessThanOrEqual(800);
    expect(String(prompt).endsWith(",")).toBe(false);
    const file = form.get("file") as File;
    expect(file.name).toBe("dictation.wav");
    const wav = new DataView(yield* Effect.promise(() => file.arrayBuffer()));
    expect(wav.getUint32(24, true)).toBe(16_000);
    expect(wav.getInt16(46, true)).toBe(16384);

    // Auto language omits explicit language and empty vocabulary omits prompt.
    expect(yield* transcribe(DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)).toBe("catat kopi 25rb");
    const autoForm = upstream.mock.calls[1]?.[1]?.body as FormData;
    expect(autoForm.get("language")).toBeNull();
    expect(autoForm.get("prompt")).toBeNull();
    expect(autoForm.get("response_format")).toBe("json");

    upstream.mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));
    expect(yield* Effect.flip(transcribe())).toMatchObject({
      provider: "groq",
      reason: "rejected-key",
    });

    upstream.mockResolvedValueOnce(new Response("rate limited", { status: 429 }));
    expect(yield* Effect.flip(transcribe())).toMatchObject({
      provider: "groq",
      reason: "rate-limit",
    });
  }),
);

const buildBestAvailableService = (
  settingsOverrides: Parameters<typeof ServerSettings.ServerSettingsService.layerTest>[0] = {},
  secretResolverMock: Partial<SecretResolver.SecretResolver["Service"]> = {},
) =>
  CloudSpeech.CloudSpeech.pipe(
    Effect.provide(
      CloudSpeech.layer.pipe(
        Layer.provide(FetchHttpClient.layer),
        Layer.provide(ServerSettings.ServerSettingsService.layerTest(settingsOverrides)),
        Layer.provide(Layer.mock(SecretResolver.SecretResolver)(secretResolverMock)),
      ),
    ),
  );

const samplePcm = new Uint8Array(new Float32Array([0, 0.5]).buffer);

it.effect(
  "bestAvailableProvider returns null when no keys exist and respects reuseProviderCredentials",
  () =>
    Effect.gen(function* () {
      const emptyService = yield* buildBestAvailableService({
        orbisVoice: {
          relaySttUrl: "off",
        } as ServerSettingsContract["orbisVoice"],
      });
      expect(yield* emptyService.bestAvailableProvider()).toBeNull();
      expect(
        yield* emptyService.bestAvailableProvider({ reuseProviderCredentials: false }),
      ).toBeNull();
      expect(
        yield* emptyService.transcribeBestAvailable(
          samplePcm,
          DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        ),
      ).toBeNull();

      const defaultRelayService = yield* buildBestAvailableService();
      expect(yield* defaultRelayService.bestAvailableProvider()).toBe("relay");

      const reusedOnlyService = yield* buildBestAvailableService({
        orbisVoice: {
          relaySttUrl: "off",
        } as ServerSettingsContract["orbisVoice"],
        messagingGateways: {
          imageGeneration: {
            geminiApiKey: "gem-only-key",
          },
        },
      });
      expect(
        yield* reusedOnlyService.bestAvailableProvider({ reuseProviderCredentials: false }),
      ).toBeNull();
      expect(
        yield* reusedOnlyService.bestAvailableProvider({ reuseProviderCredentials: true }),
      ).toBe("gemini");
      expect(yield* reusedOnlyService.bestAvailableProvider()).toBe("gemini");

      const explicitAndReusedService = yield* buildBestAvailableService({
        cloudSpeechCredentials: {
          xai: "xai-explicit-key",
        },
        messagingGateways: {
          imageGeneration: {
            geminiApiKey: "gem-reused-key",
          },
        },
      });
      expect(
        yield* explicitAndReusedService.bestAvailableProvider({ reuseProviderCredentials: false }),
      ).toBe("xai");
      expect(
        yield* explicitAndReusedService.bestAvailableProvider({ reuseProviderCredentials: true }),
      ).toBe("gemini");
    }),
);

it.effect(
  "transcribeBestAvailable reuses Gemini imageGeneration key with x-goog-api-key, WAV inlineData, hints, and handles silence",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async () =>
        Response.json({
          candidates: [{ content: { parts: [{ text: "  catat kopi 25rb di Orbis  " }] } }],
        }),
      );
      const service = yield* buildBestAvailableService({
        messagingGateways: {
          imageGeneration: {
            geminiApiKey: "AIzaSyTestGeminiKey123",
          },
        },
      });

      const result = yield* service
        .transcribeBestAvailable(samplePcm, {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechLanguage: "id",
          speechHints: ["Orbis"],
          speechCustomWords: [{ term: "kopi", aliases: [] }],
        })
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(result).toEqual({ text: "catat kopi 25rb di Orbis", provider: "gemini" });
      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe(
        "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent",
      );
      expect(new URL(String(url)).search).toBe("");
      expect(new Headers(init?.headers).get("x-goog-api-key")).toBe("AIzaSyTestGeminiKey123");
      const body = JSON.parse(yield* Effect.promise(() => new Response(init?.body).text())) as {
        contents: Array<{
          parts: Array<{ text?: string; inlineData?: { mimeType: string; data: string } }>;
        }>;
        generationConfig: { temperature: number; maxOutputTokens: number };
      };
      expect(body.generationConfig).toEqual({ temperature: 0, maxOutputTokens: 256 });
      expect(body.contents[0]?.parts[0]?.text).toContain(
        "Prefer these terms if heard: Orbis, kopi",
      );
      const inline = body.contents[0]?.parts[1]?.inlineData;
      expect(inline?.mimeType).toBe("audio/wav");
      const wav = Buffer.from(inline?.data ?? "", "base64");
      expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
      expect(wav.readInt16LE(46)).toBe(16384);

      upstream.mockResolvedValueOnce(
        Response.json({
          candidates: [{ content: { parts: [{ text: "   " }] } }],
        }),
      );
      expect(
        yield* service
          .transcribeBestAvailable(samplePcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
      ).toEqual({ text: "", provider: "gemini" });
    }),
);

it.effect(
  "transcribeBestAvailable reuses textGenerators, providerInstances, imageGeneration openaiApiKey, obeys priority order, and falls through on errors",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.includes("api.groq.com")) {
          return new Response("rate limited", { status: 429 });
        }
        if (url.includes("api.openai.com")) {
          return Response.json({ text: "openai transcript" });
        }
        return Response.json({ candidates: [{ content: { parts: [{ text: "gemini" }] } }] });
      });

      const groqTextGenId = ProviderInstanceId.make("groq-tg");
      const antigravityId = ProviderInstanceId.make("antigravity");
      const xaiInstanceId = ProviderInstanceId.make("xai-inst");
      const service = yield* buildBestAvailableService({
        textGenerators: {
          [groqTextGenId]: {
            kind: "openaiCompatible",
            baseUrl: "https://api.groq.com/openai/v1",
            apiKey: "gsk-reused-tg",
            enabled: true,
          },
        } as ServerSettingsContract["textGenerators"],
        messagingGateways: {
          imageGeneration: {
            openaiApiKey: "sk-reused-img-openai",
          },
        },
        providerInstances: {
          [antigravityId]: {
            driver: ProviderDriverKind.make("antigravity"),
            environment: [
              {
                name: ProviderInstanceEnvironmentVariableName.make("GEMINI_API_KEY"),
                value: "gem-from-env",
                sensitive: true,
              },
            ],
          },
          [xaiInstanceId]: {
            driver: ProviderDriverKind.make("codex"),
            environment: [
              {
                name: ProviderInstanceEnvironmentVariableName.make("XAI_API_KEY"),
                value: "xai-from-env",
                sensitive: true,
              },
            ],
          },
        } as ServerSettingsContract["providerInstances"],
      });

      expect(yield* service.bestAvailableProvider()).toBe("groq");

      const result = yield* service
        .transcribeBestAvailable(samplePcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));

      expect(result).toEqual({ text: "openai transcript", provider: "openai" });
      expect(upstream).toHaveBeenCalledTimes(2);
      expect(String(upstream.mock.calls[0]![0])).toBe(
        "https://api.groq.com/openai/v1/audio/transcriptions",
      );
      expect(new Headers(upstream.mock.calls[0]![1]?.headers).get("authorization")).toBe(
        "Bearer gsk-reused-tg",
      );
      expect(String(upstream.mock.calls[1]![0])).toBe(
        "https://api.openai.com/v1/audio/transcriptions",
      );
      expect(new Headers(upstream.mock.calls[1]![1]?.headers).get("authorization")).toBe(
        "Bearer sk-reused-img-openai",
      );

      // When Groq and OpenAI fail, fall through to Gemini from providerInstances.
      const fallbackUpstream = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.includes("api.groq.com")) {
          return new Response("unauthorized", { status: 401 });
        }
        if (url.includes("api.openai.com")) {
          throw new Error("network down");
        }
        return Response.json({
          candidates: [{ content: { parts: [{ text: "gemini fallback ok" }] } }],
        });
      });

      const fallbackResult = yield* service
        .transcribeBestAvailable(samplePcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
        .pipe(Effect.provideService(FetchHttpClient.Fetch, fallbackUpstream));

      expect(fallbackResult).toEqual({ text: "gemini fallback ok", provider: "gemini" });
      expect(new Headers(fallbackUpstream.mock.calls[2]![1]?.headers).get("x-goog-api-key")).toBe(
        "gem-from-env",
      );
    }),
);

it.effect(
  "transcribeBestAvailable resolves antigravity config key and secret references without leaking keys in errors",
  () =>
    Effect.gen(function* () {
      const secretRef = {
        provider: SecretProviderId.make("work"),
        reference: "op://Work/Gemini/key",
      };
      const antigravityId = ProviderInstanceId.make("antigravity");
      const service = yield* buildBestAvailableService(
        {
          providerInstances: {
            [antigravityId]: {
              driver: ProviderDriverKind.make("antigravity"),
              config: {
                authMethod: "gemini-api-key",
                apiKey: secretRef,
              },
            },
          } as ServerSettingsContract["providerInstances"],
        },
        {
          read: () => Effect.succeed(["AIzaSecretFromVault999"]),
          label: () => Effect.succeed("Work"),
          invalidate: () => Effect.void,
        },
      );

      expect(yield* service.bestAvailableProvider()).toBe("gemini");

      const upstream = vi.fn<typeof fetch>(
        async () => new Response("invalid key", { status: 401 }),
      );
      const err = yield* Effect.flip(
        service
          .transcribeBestAvailable(samplePcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
          .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream)),
      );

      expect(err._tag).toBe("CloudSpeechError");
      expect(err.reason).toBe("rejected-key");
      expect(err.message).not.toContain("AIzaSecretFromVault999");
      expect(new Headers(upstream.mock.calls[0]![1]?.headers).get("x-goog-api-key")).toBe(
        "AIzaSecretFromVault999",
      );
    }),
);

it.effect(
  "transcribeWithRelay posts raw audio to <relayUrl>/v1/transcribe, strips trailing slashes, validates URLs, and handles 429/5xx gracefully",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async () => Response.json({ text: "  halo orbis  " }));
      const audioBytes = new Uint8Array([1, 2, 3, 4]);

      const runRelay = (
        relayUrl: string,
        options = DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
        mimeType = "audio/wav",
      ) =>
        CloudSpeech.transcribeWithRelay(relayUrl, audioBytes, options, mimeType).pipe(
          Effect.provide(FetchHttpClient.layer),
          Effect.provideService(FetchHttpClient.Fetch, upstream),
        );

      const text = yield* runRelay(
        "https://orbis-relay.example.workers.dev///",
        { ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, speechLanguage: "id" },
        "audio/wav",
      );

      expect(text).toBe("halo orbis");
      const [url, init] = upstream.mock.calls[0]!;
      expect(String(url)).toBe("https://orbis-relay.example.workers.dev/v1/transcribe");
      expect(init?.method).toBe("POST");
      expect(init?.redirect).toBe("error");
      const headers = new Headers(init?.headers);
      expect(headers.get("content-type")).toBe("audio/wav");
      expect(headers.get("x-orbis-language")).toBe("id");

      // Localhost http:// is allowed for local testing
      yield* runRelay("http://127.0.0.1:8787/");
      expect(String(upstream.mock.calls[1]![0])).toBe("http://127.0.0.1:8787/v1/transcribe");
      expect(new Headers(upstream.mock.calls[1]![1]?.headers).get("x-orbis-language")).toBeNull();

      // 429 rate-limit -> graceful CloudSpeechError
      upstream.mockResolvedValueOnce(new Response("too many requests", { status: 429 }));
      const rateLimitRes = yield* Effect.result(
        runRelay("https://orbis-relay.example.workers.dev"),
      );
      expect(rateLimitRes._tag).toBe("Failure");
      if (rateLimitRes._tag === "Failure") {
        expect(rateLimitRes.failure._tag).toBe("CloudSpeechError");
        expect(rateLimitRes.failure.reason).toBe("rate-limit");
      }

      // 5xx & network error -> graceful CloudSpeechError
      upstream.mockResolvedValueOnce(new Response("server error", { status: 502 }));
      const serverRes = yield* Effect.result(runRelay("https://orbis-relay.example.workers.dev"));
      expect(serverRes._tag).toBe("Failure");
      if (serverRes._tag === "Failure") {
        expect(serverRes.failure._tag).toBe("CloudSpeechError");
        expect(serverRes.failure.reason).toBe("unavailable");
      }

      upstream.mockRejectedValueOnce(new Error("socket reset"));
      const netRes = yield* Effect.result(runRelay("https://orbis-relay.example.workers.dev"));
      expect(netRes._tag).toBe("Failure");
      if (netRes._tag === "Failure") {
        expect(netRes.failure._tag).toBe("CloudSpeechError");
        expect(netRes.failure.reason).toBe("unavailable");
      }

      // Reject insecure remote http://, embedded credentials, and control chars without calling fetch
      const prevCalls = upstream.mock.calls.length;
      for (const badUrl of [
        "http://insecure-relay.example.com",
        "https://user:pass@orbis-relay.example.workers.dev",
        "https://orbis-relay.example.workers.dev/\n",
        "ftp://orbis-relay.example.workers.dev",
      ]) {
        const badRes = yield* Effect.result(runRelay(badUrl));
        expect(badRes._tag).toBe("Failure");
        if (badRes._tag === "Failure") {
          expect(badRes.failure._tag).toBe("CloudSpeechError");
          expect(badRes.failure.reason).toBe("unavailable");
        }
      }
      expect(upstream.mock.calls.length).toBe(prevCalls);
    }),
);

it.effect(
  "hasAvailableStt and transcribeBestAvailable prioritize BYO keys over relay and fall back to relay",
  () =>
    Effect.gen(function* () {
      const upstream = vi.fn<typeof fetch>(async (input) => {
        const url = String(input);
        if (url.includes("api.groq.com")) {
          return Response.json({ text: "from groq" });
        }
        if (url.includes("localhost:8787")) {
          return Response.json({ text: "from relay" });
        }
        return new Response("unexpected", { status: 500 });
      });

      // Relay-only settings
      const relayOnlyService = yield* buildBestAvailableService({
        orbisVoice: {
          relaySttUrl: "http://localhost:8787/",
        } as ServerSettingsContract["orbisVoice"],
      });
      expect(yield* relayOnlyService.bestAvailableProvider()).toBe("relay");
      const relayRes = yield* relayOnlyService
        .transcribeBestAvailable(samplePcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(relayRes).toEqual({ text: "from relay", provider: "relay" });

      // Both BYO Groq and relay configured -> BYO Groq wins without calling relay
      const byoAndRelayService = yield* buildBestAvailableService({
        cloudSpeechCredentials: { groq: "gsk-byo-priority" },
        orbisVoice: {
          relaySttUrl: "http://localhost:8787",
        } as ServerSettingsContract["orbisVoice"],
      });
      expect(yield* byoAndRelayService.bestAvailableProvider()).toBe("groq");
      const callsBeforeByo = upstream.mock.calls.length;
      const byoRes = yield* byoAndRelayService
        .transcribeBestAvailable(samplePcm, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
        .pipe(Effect.provideService(FetchHttpClient.Fetch, upstream));
      expect(byoRes).toEqual({ text: "from groq", provider: "groq" });
      expect(upstream.mock.calls.length).toBe(callsBeforeByo + 1);
      expect(String(upstream.mock.calls[callsBeforeByo]![0])).toContain("api.groq.com");

      // hasAvailableStt helper checks BYO, built-in relay fallback, and explicit disable/validation
      const baseSettings = yield* ServerSettings.ServerSettingsService.pipe(
        Effect.flatMap((s) => s.getSettings),
        Effect.provide(ServerSettings.ServerSettingsService.layerTest()),
      );
      expect(CloudSpeech.hasAvailableStt(baseSettings)).toBe(true);
      expect(
        CloudSpeech.hasAvailableStt({
          ...baseSettings,
          orbisVoice: { ...baseSettings.orbisVoice, relaySttUrl: "off" },
        }),
      ).toBe(false);
      expect(
        CloudSpeech.hasAvailableStt({
          ...baseSettings,
          orbisVoice: { ...baseSettings.orbisVoice, relaySttUrl: "none" },
        }),
      ).toBe(false);
      expect(
        CloudSpeech.hasAvailableStt({
          ...baseSettings,
          cloudSpeechCredentials: { ...baseSettings.cloudSpeechCredentials, groq: "gsk-123" },
          orbisVoice: { ...baseSettings.orbisVoice, relaySttUrl: "off" },
        }),
      ).toBe(true);
      expect(
        CloudSpeech.hasAvailableStt({
          ...baseSettings,
          orbisVoice: { ...baseSettings.orbisVoice, relaySttUrl: "https://relay.orbis.dev" },
        }),
      ).toBe(true);
      expect(
        CloudSpeech.hasAvailableStt({
          ...baseSettings,
          orbisVoice: { ...baseSettings.orbisVoice, relaySttUrl: "http://insecure.orbis.dev" },
        }),
      ).toBe(false);
    }),
);
