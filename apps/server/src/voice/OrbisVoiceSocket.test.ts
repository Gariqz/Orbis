// @effect-diagnostics globalFetch:off globalFetchInEffect:off -- real HTTP boundary test against NodeHttpServer.layerTest.
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSessionId,
  CloudSpeechError,
  DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
  DEFAULT_SERVER_SETTINGS,
  LifeCaptureId,
  ORBIS_VOICE_MAX_AUDIO_BYTES,
  OrbisVoiceServerEvent,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type SpeechTranscriptionOptions,
  TextGenerationError,
  type AuthEnvironmentScope,
  type DailyBriefInput,
  type LifeCaptureAddInput,
  type LifeCaptureAddResult,
  type LifeCaptureRecapInput,
  type LifeCaptureRecapResult,
  type TimeTravelRecallInput,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { decodeTurnAudioFrame, float32ToPcm16 } from "@t3tools/shared/orbisVoice";
import { it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as NetAddress from "effect/net/NetAddress";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter, HttpServer } from "effect/http";
import { expect } from "vite-plus/test";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CloudSpeech from "../speech/CloudSpeech.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import type { TtsSynthesizeInput } from "../speech/TtsService.ts";
import type { VoiceAgentDispatchInput } from "./OrbisVoiceAgentService.ts";
import {
  type OrbisVoiceSocketDeps,
  orbisVoiceRouteLayer,
  resetOrbisConversationHistoriesForTest,
  resolveOrbisChatModelSelection,
  runOrbisVoiceSocket,
} from "./OrbisVoiceSocket.ts";

const decodeServerEvent = Schema.decodeUnknownSync(Schema.fromJsonString(OrbisVoiceServerEvent));

type RecordedFrame =
  | { readonly kind: "text"; readonly event: OrbisVoiceServerEvent }
  | { readonly kind: "binary"; readonly bytes: Uint8Array }
  | { readonly kind: "close"; readonly code: number; readonly reason?: string | undefined };

function makeMockSocketHarness() {
  return Effect.gen(function* () {
    const incoming =
      yield* Queue.unbounded<readonly [string | Uint8Array, ...(string | Uint8Array)[]]>();
    const outgoing = yield* Queue.unbounded<RecordedFrame>();
    const recorded: Array<RecordedFrame> = [];

    const socket = Socket.make({
      reader: Effect.succeed({
        pull: Queue.take(incoming),
        upgrade: () => Effect.void,
      }),
      writer: Effect.succeed({
        write: (chunk) =>
          Effect.gen(function* () {
            let item: RecordedFrame;
            if (Socket.isCloseEvent(chunk)) {
              item = { kind: "close", code: chunk.code, reason: chunk.reason };
            } else if (typeof chunk === "string") {
              item = { kind: "text", event: decodeServerEvent(chunk) };
            } else {
              item = { kind: "binary", bytes: chunk.slice() };
            }
            recorded.push(item);
            yield* Queue.offer(outgoing, item);
          }),
        writeAll: (chunks) =>
          Effect.forEach(
            chunks,
            (chunk) =>
              Effect.gen(function* () {
                const item: RecordedFrame =
                  typeof chunk === "string"
                    ? { kind: "text", event: decodeServerEvent(chunk) }
                    : { kind: "binary", bytes: chunk.slice() };
                recorded.push(item);
                yield* Queue.offer(outgoing, item);
              }),
            { discard: true },
          ),
      }),
    });

    const sendJson = (payload: unknown) => Queue.offer(incoming, [JSON.stringify(payload)]);
    const sendBinary = (bytes: Uint8Array) => Queue.offer(incoming, [bytes]);

    const nextFrame = () => Queue.take(outgoing);

    const nextTextEvent = (): Effect.Effect<OrbisVoiceServerEvent> =>
      Effect.gen(function* () {
        while (true) {
          const frame = yield* nextFrame();
          if (frame.kind === "text") return frame.event;
        }
      });

    const collectUntil = (predicate: (frame: RecordedFrame) => boolean) =>
      Effect.gen(function* () {
        const collected: Array<RecordedFrame> = [];
        while (true) {
          const frame = yield* nextFrame();
          collected.push(frame);
          if (predicate(frame)) return collected;
        }
      });

    return {
      socket,
      recorded,
      sendJson,
      sendBinary,
      nextFrame,
      nextTextEvent,
      collectUntil,
    };
  });
}

it.effect("emits Orbis ready greeting (never Jarvis), fast_free mode, and edge ttsEngine", () =>
  Effect.gen(function* () {
    const harness = yield* makeMockSocketHarness();
    yield* runOrbisVoiceSocket(harness.socket, {
      serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
    }).pipe(Effect.scoped, Effect.forkScoped);

    yield* harness.sendJson({ type: "start", language: "id" });
    const ready = yield* harness.nextTextEvent();
    expect(ready).toEqual({
      type: "ready",
      resolvedMode: "fast_free",
      ttsEngine: "edge",
      sttAvailable: false,
      greeting: "Orbis siap.",
    });
    expect(JSON.stringify(ready).toLowerCase()).not.toContain("jarvis");

    const listening = yield* harness.nextTextEvent();
    expect(listening).toEqual({ type: "state", phase: "listening", turnId: 0 });

    yield* harness.sendJson({ type: "start", language: "en" });
    const readyEn = yield* harness.nextTextEvent();
    expect(readyEn).toMatchObject({ type: "ready", greeting: "Orbis ready." });
    expect(JSON.stringify(readyEn).toLowerCase()).not.toContain("jarvis");
  }),
);

it.effect("routes fast-paths: stop, calendar, predictions, life_capture, and life_recap", () =>
  Effect.gen(function* () {
    let abortCalls = 0;
    let calendarCalls = 0;
    let predictionCalls = 0;
    const captureInputs: Array<LifeCaptureAddInput> = [];
    const recapInputs: Array<LifeCaptureRecapInput> = [];
    const recallInputs: Array<TimeTravelRecallInput> = [];
    const dailyBriefInputs: Array<DailyBriefInput> = [];

    const sampleAddResult: LifeCaptureAddResult = {
      entry: {
        id: LifeCaptureId.make("cap-1"),
        kind: "expense",
        title: "Kopi",
        rawText: "catat beli kopi 25rb",
        amount: 25_000,
        currency: "IDR",
        category: "food",
        projectName: null,
        dueAt: null,
        obsidianPath: "Daily/2026-12-23.md",
        confidence: 0.95,
        source: "http_voice",
        scheduledTaskId: null,
        undoneAt: null,
        createdAt: "2026-12-23T05:00:00.000Z",
      },
      createdReminderId: null,
      summary: "expense | Kopi | 25000 IDR",
      needsConfirmation: false,
    };

    const sampleRecapResult: LifeCaptureRecapResult = {
      period: "today",
      dateFrom: "2026-12-23T00:00:00.000Z",
      dateTo: "2026-12-23T23:59:59.999Z",
      totalsByCurrency: [
        { currency: "IDR", income: 500_000, expense: 75_000, net: 425_000, count: 3 },
      ],
      topExpenseCategories: [{ category: "food", currency: "IDR", total: 75_000, count: 2 }],
      upcomingSchedules: [],
      recentEntries: [],
      markdownSummary: "## Life Recap",
    };

    const deps: OrbisVoiceSocketDeps = {
      serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
      osControl: {
        abortAll: () =>
          Effect.sync(() => {
            abortCalls += 1;
            return { aborted: true };
          }),
      },
      calendar: {
        getUpcoming: () =>
          Effect.sync(() => {
            calendarCalls += 1;
            return {
              events: [],
              lastSyncedAt: "2026-12-23T05:00:00.000Z",
              briefSummary: "Standup at 10:00 AM.",
            };
          }),
      },
      predictions: {
        list: () =>
          Effect.sync(() => {
            predictionCalls += 1;
            return {
              items: [
                {
                  id: "pred-1",
                  kind: "recurring_bill",
                  title: "Internet bill due",
                  detail: "Due tomorrow",
                  severity: "warn",
                  suggestedAction: null,
                  createdAt: "2026-12-23T05:00:00.000Z",
                  dismissedAt: null,
                },
              ],
            };
          }),
      },
      lifeCapture: {
        capture: (input) =>
          Effect.sync(() => {
            captureInputs.push(input);
            return sampleAddResult;
          }),
        recap: (input) =>
          Effect.sync(() => {
            recapInputs.push(input);
            return sampleRecapResult;
          }),
      },
      timeTravelRecall: {
        recall: (input) =>
          Effect.sync(() => {
            recallInputs.push(input);
            return {
              query: input.query,
              hits: [
                {
                  id: TrimmedNonEmptyString.make("lc_1"),
                  source: "life_capture",
                  title: "Kopi Kenangan",
                  snippet: "Beli kopi 35rb",
                  timestamp: "2026-12-23T02:00:00.000Z",
                  reference: "Finance/2026-12.md",
                  score: 0.95,
                },
              ],
              elapsedMs: 4,
            };
          }),
        buildDailyBrief: (input) =>
          Effect.sync(() => {
            dailyBriefInputs.push(input);
            return {
              spokenText: "Morning brief: one standup at ten and one internet bill due tomorrow.",
              markdownSummary: "## Daily Brief\n- Standup at 10:00",
              upcomingEventCount: 1,
              activeAlertCount: 1,
              generatedAt: "2026-12-23T05:00:00.000Z",
            };
          }),
      },
    };

    const harness = yield* makeMockSocketHarness();
    yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

    yield* harness.sendJson({ type: "start", language: "auto", voiceReply: false });
    yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );

    // 1. stop
    yield* harness.sendJson({ type: "utterance_text", turnId: 1, text: "stop" });
    const stopFrames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );
    expect(abortCalls).toBe(1);
    expect(stopFrames).toContainEqual({
      kind: "text",
      event: { type: "tool_pill", turnId: 1, label: "Emergency Stop", status: "done" },
    });

    // 2. calendar
    yield* harness.sendJson({ type: "utterance_text", turnId: 2, text: "what is on my calendar" });
    const calFrames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );
    expect(calendarCalls).toBe(1);
    expect(calFrames).toContainEqual({
      kind: "text",
      event: {
        type: "assistant_delta",
        turnId: 2,
        text: "Standup at 10:00 AM.",
        final: true,
      },
    });

    // 3. predictions
    yield* harness.sendJson({ type: "utterance_text", turnId: 3, text: "cek alert tagihan" });
    const predFrames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );
    expect(predictionCalls).toBe(1);
    expect(predFrames).toContainEqual({
      kind: "text",
      event: {
        type: "tool_pill",
        turnId: 3,
        label: "Insights",
        status: "done",
      },
    });

    // 4. life_capture
    yield* harness.sendJson({
      type: "utterance_text",
      turnId: 4,
      text: "Hey Orbis, catat beli kopi 25rb",
    });
    const capFrames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );
    expect(captureInputs).toEqual([{ text: "catat beli kopi 25rb", source: "http_voice" }]);
    expect(capFrames).toContainEqual({
      kind: "text",
      event: {
        type: "assistant_delta",
        turnId: 4,
        text: "Dicatat ke expense: Kopi.",
        final: true,
      },
    });

    // 5. life_recap
    yield* harness.sendJson({
      type: "utterance_text",
      turnId: 5,
      text: "rekap pengeluaran hari ini",
    });
    const recapFrames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );
    expect(recapInputs).toEqual([{ period: "today" }]);
    const recapDelta = recapFrames.find(
      (f): f is Extract<RecordedFrame, { kind: "text" }> =>
        f.kind === "text" && f.event.type === "assistant_delta",
    );
    expect(recapDelta?.event.type === "assistant_delta" && recapDelta.event.text).toContain(
      "75000",
    );
    expect(recapDelta?.event.type === "assistant_delta" && recapDelta.event.text).toContain(
      "500000",
    );

    // 6. recall
    yield* harness.sendJson({
      type: "utterance_text",
      turnId: 6,
      text: "recall kopi",
    });
    const recallFrames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );
    expect(recallInputs).toEqual([{ query: "kopi", limit: 3 }]);
    expect(recallFrames).toContainEqual({
      kind: "text",
      event: {
        type: "tool_pill",
        turnId: 6,
        label: "Time-Travel Recall",
        status: "done",
      },
    });
    const recallDelta = recallFrames.find(
      (f): f is Extract<RecordedFrame, { kind: "text" }> =>
        f.kind === "text" && f.event.type === "assistant_delta",
    );
    expect(recallDelta?.event.type === "assistant_delta" && recallDelta.event.text).toContain(
      "Kopi Kenangan",
    );

    // 7. daily_brief
    yield* harness.sendJson({
      type: "utterance_text",
      turnId: 7,
      text: "daily brief",
    });
    const briefFrames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );
    expect(dailyBriefInputs).toEqual([{ hoursAhead: 24, language: "en" }]);
    expect(briefFrames).toContainEqual({
      kind: "text",
      event: {
        type: "tool_pill",
        turnId: 7,
        label: "Daily Brief",
        status: "done",
      },
    });
    expect(briefFrames).toContainEqual({
      kind: "text",
      event: {
        type: "assistant_delta",
        turnId: 7,
        text: "Morning brief: one standup at ten and one internet bill due tomorrow.",
        final: true,
      },
    });
  }),
);

it.effect("streams clause TTS as audio_meta plus 4-byte turnId-prefixed binary frames", () =>
  Effect.gen(function* () {
    const synthesizedClauses: Array<string> = [];
    const deps: OrbisVoiceSocketDeps = {
      serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
      calendar: {
        getUpcoming: () =>
          Effect.succeed({
            events: [],
            lastSyncedAt: "2026-12-23T05:00:00.000Z",
            briefSummary: "First meeting at nine. Second meeting at noon.",
          }),
      },
      tts: {
        synthesize: (input) =>
          Effect.sync(() => {
            synthesizedClauses.push(input.text);
            const payload = new TextEncoder().encode(`mp3:${input.text}`);
            return {
              bytes: payload,
              mimeType: "audio/mpeg",
              fileName: "voice.mp3",
              isOpus: false,
              engine: "edge",
              language: "en",
              voiceId: "en-US-AndrewNeural",
            };
          }),
      },
    };

    const harness = yield* makeMockSocketHarness();
    yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

    yield* harness.sendJson({ type: "start", language: "en", voiceReply: true });
    yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );

    yield* harness.sendJson({ type: "utterance_text", turnId: 7, text: "what is my schedule" });
    const frames = yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );

    expect(synthesizedClauses).toEqual(["First meeting at nine.", "Second meeting at noon."]);

    const metas = frames.filter(
      (f): f is Extract<RecordedFrame, { kind: "text" }> =>
        f.kind === "text" && f.event.type === "audio_meta",
    );
    const binaries = frames.filter(
      (f): f is Extract<RecordedFrame, { kind: "binary" }> => f.kind === "binary",
    );
    expect(metas).toHaveLength(2);
    expect(binaries).toHaveLength(2);

    const decoded0 = decodeTurnAudioFrame(binaries[0]!.bytes);
    const decoded1 = decodeTurnAudioFrame(binaries[1]!.bytes);
    expect(decoded0?.turnId).toBe(7);
    expect(decoded1?.turnId).toBe(7);
    expect(new TextDecoder().decode(decoded0!.payload)).toBe("mp3:First meeting at nine.");
    expect(new TextDecoder().decode(decoded1!.payload)).toBe("mp3:Second meeting at noon.");
  }),
);

it.effect("O(1) barge_in cancels in-flight TTS clause and drops stale audio frames", () =>
  Effect.gen(function* () {
    const clauseStarted = yield* Deferred.make<void>();
    const releaseSlowClause = yield* Deferred.make<void>();

    const deps: OrbisVoiceSocketDeps = {
      serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
      calendar: {
        getUpcoming: () =>
          Effect.succeed({
            events: [],
            lastSyncedAt: "2026-12-23T05:00:00.000Z",
            briefSummary: "Clause one. Clause two.",
          }),
      },
      tts: {
        synthesize: (input) =>
          Effect.gen(function* () {
            yield* Deferred.succeed(clauseStarted, undefined);
            yield* Deferred.await(releaseSlowClause);
            return {
              bytes: new TextEncoder().encode(`late:${input.text}`),
              mimeType: "audio/mpeg",
              fileName: "voice.mp3",
              isOpus: false,
              engine: "edge",
              language: "en",
              voiceId: "en-US-AndrewNeural",
            };
          }),
      },
    };

    const harness = yield* makeMockSocketHarness();
    yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

    yield* harness.sendJson({ type: "start", language: "en", voiceReply: true });
    yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );

    yield* harness.sendJson({ type: "utterance_text", turnId: 10, text: "calendar" });
    yield* Deferred.await(clauseStarted);

    yield* harness.sendJson({ type: "barge_in", turnId: 10 });
    const afterBargeIn = yield* harness.collectUntil(
      (f) =>
        f.kind === "text" &&
        f.event.type === "state" &&
        f.event.phase === "listening" &&
        f.event.turnId === 10,
    );
    expect(afterBargeIn.some((f) => f.kind === "binary")).toBe(false);

    // Even if the slow clause resolves afterward, stale audio must never be emitted.
    yield* Deferred.succeed(releaseSlowClause, undefined);
    yield* Effect.yieldNow;
    yield* Effect.yieldNow;

    const binaries = harness.recorded.filter((f) => f.kind === "binary");
    const metas = harness.recorded.filter(
      (f) => f.kind === "text" && f.event.type === "audio_meta",
    );
    const turnDone = harness.recorded.filter(
      (f) => f.kind === "text" && f.event.type === "turn_done" && f.event.turnId === 10,
    );
    expect(binaries).toHaveLength(0);
    expect(metas).toHaveLength(0);
    expect(turnDone).toHaveLength(0);
  }),
);

it.effect("scrubs OTP and password PII before LifeCaptureService.capture receives text", () =>
  Effect.gen(function* () {
    const capturedTexts: Array<string> = [];
    const deps: OrbisVoiceSocketDeps = {
      serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
      lifeCapture: {
        capture: (input) =>
          Effect.sync(() => {
            capturedTexts.push(input.text);
            return {
              entry: {
                id: LifeCaptureId.make("cap-pii"),
                kind: "journal",
                title: "Safe note",
                rawText: input.text,
                amount: null,
                currency: null,
                category: null,
                projectName: null,
                dueAt: null,
                obsidianPath: "Daily/2026-12-23.md",
                confidence: 0.9,
                source: "http_voice",
                scheduledTaskId: null,
                undoneAt: null,
                createdAt: "2026-12-23T05:00:00.000Z",
              },
              createdReminderId: null,
              summary: "saved",
              needsConfirmation: false,
            };
          }),
        recap: () => Effect.die("unexpected recap"),
      },
    };

    const harness = yield* makeMockSocketHarness();
    yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

    yield* harness.sendJson({ type: "start", language: "en", voiceReply: false });
    yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );

    yield* harness.sendJson({
      type: "utterance_text",
      turnId: 3,
      text: "note password is supersecretvalue and otp 482910",
    });
    yield* harness.collectUntil(
      (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
    );

    expect(capturedTexts).toHaveLength(1);
    expect(capturedTexts[0]).not.toContain("supersecretvalue");
    expect(capturedTexts[0]).not.toContain("482910");
    expect(capturedTexts[0]).toContain("[REDACTED:PASSWORD]");
    expect(capturedTexts[0]).toContain("[REDACTED:OTP]");
  }),
);

it.effect(
  "transcribes buffered PCM16 audio via CloudSpeech or emits helpful error when unconfigured",
  () =>
    Effect.gen(function* () {
      const pcm16 = float32ToPcm16(new Float32Array([0.1, -0.1, 0.25, -0.25]));

      // Case 1: unconfigured STT returns helpful guidance error
      const unconfiguredHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(unconfiguredHarness.socket, {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
      }).pipe(Effect.scoped, Effect.forkScoped);

      yield* unconfiguredHarness.sendJson({ type: "start", language: "en", voiceReply: false });
      yield* unconfiguredHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* unconfiguredHarness.sendBinary(pcm16);
      yield* unconfiguredHarness.sendJson({ type: "audio_commit", turnId: 1 });
      const unconfiguredFrames = yield* unconfiguredHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(unconfiguredFrames).toContainEqual({
        kind: "text",
        event: {
          type: "error",
          turnId: 1,
          message: "No server STT configured. Use browser/device mic dictation or add a Groq key.",
        },
      });

      // Case 2: overflow buffer clears and emits error
      const oversized = new Uint8Array(ORBIS_VOICE_MAX_AUDIO_BYTES + 2);
      yield* unconfiguredHarness.sendBinary(oversized);
      const overflowErr = yield* unconfiguredHarness.nextTextEvent();
      expect(overflowErr).toEqual({
        type: "error",
        turnId: 1,
        message: "Audio buffer exceeded maximum size.",
      });

      // Case 3: Groq configured transcribes Float32 bytes and runs turn
      let seenProvider: string | null = null;
      let seenFloat32ByteLength = 0;
      const groqHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(groqHarness.socket, {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        cloudSpeech: {
          configured: Effect.succeed({ openai: false, xai: false, groq: true }),
          transcribe: (provider, float32Bytes) =>
            Effect.sync(() => {
              seenProvider = provider;
              seenFloat32ByteLength = float32Bytes.byteLength;
              return "stop";
            }),
        },
      }).pipe(Effect.scoped, Effect.forkScoped);

      yield* groqHarness.sendJson({ type: "start", language: "en", voiceReply: false });
      yield* groqHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* groqHarness.sendBinary(pcm16);
      yield* groqHarness.sendJson({ type: "audio_commit", turnId: 2 });
      const groqFrames = yield* groqHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(seenProvider).toBe("groq");
      expect(seenFloat32ByteLength).toBe(pcm16.byteLength * 2);
      expect(groqFrames).toContainEqual({
        kind: "text",
        event: { type: "user_transcript", turnId: 2, text: "stop", final: true },
      });
    }),
);

it.effect(
  "enforces requireWakeWord on audio turns via local SpeechService only (hard privacy gate): wake_miss, standalone wake_ack, and stripped wake command",
  () =>
    Effect.gen(function* () {
      const pcm16 = float32ToPcm16(new Float32Array([0.1, -0.1, 0.2, -0.2]));
      const transcriptQueue = [
        "ya terus kemarin gimana kabarnya",
        "Orbis",
        "Orvis, catat beli kopi 35 ribu",
      ];
      let ttsCalls = 0;
      let cloudCalls = 0;
      const captureInputs: Array<LifeCaptureAddInput> = [];

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        cloudSpeech: {
          configured: Effect.succeed({ openai: false, xai: false, groq: true }),
          transcribe: () =>
            Effect.sync(() => {
              cloudCalls += 1;
              return "unexpected cloud";
            }),
          transcribeBestAvailable: () =>
            Effect.sync(() => {
              cloudCalls += 1;
              return { text: "unexpected cloud", provider: "groq" as const };
            }),
        },
        speech: {
          status: Effect.succeed({
            supported: true as const,
            state: "ready" as const,
            modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
            model: "Qwen3 ASR",
            size: 100,
            supportsStreaming: false,
            supportsTranslation: false,
            acceleration: "auto" as const,
            benchmarkTier: "cpu" as const,
            modelUnloadTimeout: "min_15" as const,
            gpuDevices: [],
          }),
          transcribe: () => Effect.sync(() => transcriptQueue.shift() ?? ""),
        },
        tts: {
          synthesize: (input) =>
            Effect.sync(() => {
              ttsCalls += 1;
              return {
                bytes: new TextEncoder().encode(`tts:${input.text}`),
                mimeType: "audio/mpeg",
                fileName: "voice.mp3",
                isOpus: false,
                engine: "edge",
                language: "id",
                voiceId: "id-ID-GadisNeural",
              };
            }),
        },
        lifeCapture: {
          capture: (input) =>
            Effect.sync(() => {
              captureInputs.push(input);
              return {
                entry: {
                  id: LifeCaptureId.make("cap-wake"),
                  kind: "expense",
                  title: "Beli kopi",
                  rawText: input.text,
                  amount: 35_000,
                  currency: "IDR",
                  category: "food",
                  projectName: null,
                  dueAt: null,
                  obsidianPath: "Finance/Ledger/2026-12.md",
                  confidence: 0.95,
                  source: "http_voice",
                  scheduledTaskId: null,
                  undoneAt: null,
                  createdAt: "2026-12-23T05:00:00.000Z",
                },
                createdReminderId: null,
                summary: "expense | Beli kopi | 35000 IDR",
                needsConfirmation: false,
              };
            }),
          recap: () => Effect.die("unexpected recap"),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({
        type: "start",
        language: "id",
        voiceReply: true,
        requireWakeWord: true,
        backgroundClient: true,
      });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      // 1. Non-wake ambient speech -> wake_miss, zero TTS, zero life capture, zero user_transcript
      yield* harness.sendBinary(pcm16);
      yield* harness.sendJson({ type: "audio_commit", turnId: 1 });
      const missFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(missFrames).toContainEqual({ kind: "text", event: { type: "wake_miss", turnId: 1 } });
      expect(
        missFrames.some(
          (f) =>
            f.kind === "text" &&
            (f.event.type === "user_transcript" ||
              f.event.type === "assistant_delta" ||
              f.event.type === "follow_up_window"),
        ),
      ).toBe(false);
      expect(missFrames.some((f) => f.kind === "binary")).toBe(false);
      expect(ttsCalls).toBe(0);
      expect(captureInputs).toHaveLength(0);

      // 2. Standalone "Orbis" -> wake_ack with matchedPhrase, zero TTS
      yield* harness.sendBinary(pcm16);
      yield* harness.sendJson({ type: "audio_commit", turnId: 2 });
      const ackFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(ackFrames).toContainEqual({
        kind: "text",
        event: { type: "wake_ack", turnId: 2, matchedPhrase: "Orbis" },
      });
      expect(
        ackFrames.some(
          (f) =>
            f.kind === "text" &&
            (f.event.type === "user_transcript" ||
              f.event.type === "assistant_delta" ||
              f.event.type === "follow_up_window"),
        ),
      ).toBe(false);
      expect(ttsCalls).toBe(0);
      expect(captureInputs).toHaveLength(0);

      // 3. "Orvis, catat beli kopi 35 ribu" -> strips wake word, emits remainder transcript, captures, speaks, and opens follow_up_window
      yield* harness.sendBinary(pcm16);
      yield* harness.sendJson({ type: "audio_commit", turnId: 3 });
      const cmdFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 3,
      );
      expect(cmdFrames).toContainEqual({
        kind: "text",
        event: {
          type: "user_transcript",
          turnId: 3,
          text: "catat beli kopi 35 ribu",
          final: true,
        },
      });
      expect(captureInputs).toEqual([{ text: "catat beli kopi 35 ribu", source: "http_voice" }]);
      expect(cmdFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 3,
          text: "Dicatat ke expense: Beli kopi.",
          final: true,
        },
      });
      expect(cmdFrames.some((f) => f.kind === "text" && f.event.type === "turn_done")).toBe(true);
      expect(cmdFrames).toContainEqual({
        kind: "text",
        event: { type: "follow_up_window", turnId: 3, durationMs: 6000 },
      });
      expect(ttsCalls).toBeGreaterThan(0);
      expect(cloudCalls).toBe(0);
    }),
);

it.effect(
  "audio_commit requireWakeWord: false overrides start.requireWakeWord: true for armed/follow-up turns",
  () =>
    Effect.gen(function* () {
      const pcm16 = float32ToPcm16(new Float32Array([0.1, -0.1, 0.2, -0.2]));
      const captureInputs: Array<LifeCaptureAddInput> = [];

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        cloudSpeech: {
          configured: Effect.succeed({ openai: false, xai: false, groq: true }),
          transcribe: () => Effect.succeed("catat bayar parkir 5 ribu"),
        },
        lifeCapture: {
          capture: (input) =>
            Effect.sync(() => {
              captureInputs.push(input);
              return {
                entry: {
                  id: LifeCaptureId.make("cap-followup"),
                  kind: "expense",
                  title: "Bayar parkir",
                  rawText: input.text,
                  amount: 5_000,
                  currency: "IDR",
                  category: "transport",
                  projectName: null,
                  dueAt: null,
                  obsidianPath: "Finance/Ledger/2026-12.md",
                  confidence: 0.9,
                  source: "http_voice",
                  scheduledTaskId: null,
                  undoneAt: null,
                  createdAt: "2026-12-23T05:00:00.000Z",
                },
                createdReminderId: null,
                summary: "expense | Bayar parkir | 5000 IDR",
                needsConfirmation: false,
              };
            }),
          recap: () => Effect.die("unexpected recap"),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({
        type: "start",
        language: "id",
        voiceReply: false,
        requireWakeWord: true,
      });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* harness.sendBinary(pcm16);
      yield* harness.sendJson({ type: "audio_commit", turnId: 4, requireWakeWord: false });
      const frames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 4,
      );

      expect(captureInputs).toEqual([{ text: "catat bayar parkir 5 ribu", source: "http_voice" }]);
      expect(frames).toContainEqual({
        kind: "text",
        event: {
          type: "user_transcript",
          turnId: 4,
          text: "catat bayar parkir 5 ribu",
          final: true,
        },
      });
      expect(frames).toContainEqual({
        kind: "text",
        event: { type: "follow_up_window", turnId: 4, durationMs: 6000 },
      });
    }),
);

it.effect(
  "routes general chat through TextGeneration when available and falls back cleanly on error",
  () =>
    Effect.gen(function* () {
      const seenPrompts: Array<string> = [];
      let shouldFail = false;

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: {
          getSettings: Effect.succeed({
            ...DEFAULT_SERVER_SETTINGS,
            orbisVoice: {
              ...DEFAULT_SERVER_SETTINGS.orbisVoice,
              followUpWindowSeconds: 8,
            },
          }),
        },
        textGeneration: {
          generateTranscriptionPostProcessing: (input) => {
            seenPrompts.push(input.prompt);
            return shouldFail
              ? Effect.fail(
                  new TextGenerationError({
                    operation: "generateTranscriptionPostProcessing",
                    detail: "upstream failed",
                  }),
                )
              : Effect.succeed({
                  transcription: "Cuaca hari ini cerah dan cocok untuk jalan sebentar.",
                });
          },
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({ type: "start", language: "id", voiceReply: false });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      // Success path
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 1,
        text: "gimana cuaca hari ini ya",
      });
      const okFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(seenPrompts).toHaveLength(1);
      expect(seenPrompts[0]).toContain("gimana cuaca hari ini ya");
      expect(okFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 1, label: "Orbis AI", status: "running" },
      });
      expect(okFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 1, label: "Orbis AI", status: "done" },
      });
      expect(okFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 1,
          text: "Cuaca hari ini cerah dan cocok untuk jalan sebentar.",
          final: true,
        },
      });
      expect(okFrames).toContainEqual({
        kind: "text",
        event: { type: "follow_up_window", turnId: 1, durationMs: 8000 },
      });

      // Failure path falls back to friendly reply
      shouldFail = true;
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 2,
        text: "ceritakan sesuatu dong",
      });
      const errFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(errFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 2, label: "Orbis AI", status: "error" },
      });
      const fallbackDelta = errFrames.find(
        (f): f is Extract<RecordedFrame, { kind: "text" }> =>
          f.kind === "text" && f.event.type === "assistant_delta",
      );
      expect(fallbackDelta?.event.type === "assistant_delta" && fallbackDelta.event.text).toContain(
        "ceritakan sesuatu dong",
      );

      // Stop turn does not emit follow_up_window
      yield* harness.sendJson({ type: "utterance_text", turnId: 3, text: "stop" });
      const stopFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 3,
      );
      expect(stopFrames.some((f) => f.kind === "text" && f.event.type === "follow_up_window")).toBe(
        false,
      );
    }),
);

function makeBootstrapTestAuthLayer(
  resolveScopes: (authHeader: string | undefined) => ReadonlyArray<AuthEnvironmentScope> | null,
) {
  return Layer.mock(EnvironmentAuth.EnvironmentAuth)({
    authenticateHttpRequest: (request) => {
      const scopes = resolveScopes(request.headers.authorization);
      if (scopes === null) {
        return Effect.fail(
          new EnvironmentAuth.ServerAuthInvalidCredentialError({
            diagnostic: "Invalid credential.",
          }),
        );
      }
      return Effect.succeed({
        sessionId: AuthSessionId.make("orbis-bootstrap-test"),
        subject: "test-user",
        method: "bearer-access-token" as const,
        scopes,
      });
    },
    authenticateWebSocketUpgrade: () =>
      Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({ diagnostic: "unused" })),
  });
}

it.live(
  "POST /api/voice/bootstrap-wake-model enforces auth, validates modelId, and bootstraps local wake model",
  () =>
    Effect.gen(function* () {
      let groqConfigured = false;
      let modelDownloaded = false;
      const downloadStarted = yield* Deferred.make<void>();
      const releaseDownload = yield* Deferred.make<void>();
      const selectedModels: Array<string> = [];

      const speechLayer = Layer.succeed(SpeechService.SpeechService, {
        status: Effect.sync(() =>
          modelDownloaded
            ? {
                supported: true as const,
                state: "ready" as const,
                modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
                model: "Whisper Base",
                size: 100,
                supportsStreaming: false,
                supportsTranslation: false,
                acceleration: "auto" as const,
                benchmarkTier: "cpu" as const,
                modelUnloadTimeout: "min_15" as const,
                gpuDevices: [],
              }
            : {
                supported: true as const,
                state: "missing-model" as const,
                modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
                model: "Whisper Base",
                size: 100,
                supportsStreaming: false,
                supportsTranslation: false,
                acceleration: "auto" as const,
                benchmarkTier: "cpu" as const,
                modelUnloadTimeout: "min_15" as const,
                gpuDevices: [],
              },
        ),
        models: () => Effect.succeed({ models: [] }),
        downloadModel: () =>
          Effect.gen(function* () {
            yield* Deferred.succeed(downloadStarted, undefined).pipe(Effect.ignore);
            yield* Deferred.await(releaseDownload);
            modelDownloaded = true;
            return { models: [], cancelled: false };
          }),
        selectModel: (modelId) =>
          Effect.sync(() => {
            selectedModels.push(modelId);
            return { models: [] };
          }),
        cancelDownload: () => Effect.succeed({ models: [] }),
        removeModel: () => Effect.succeed({ models: [] }),
        linkModels: () => Effect.succeed({ models: [] }),
        prepareModel: Effect.void,
        transcribe: () => Effect.succeed(""),
        startStream: () => Effect.die("unused"),
        updateAcceleration: () => Effect.die("unused"),
        updateModelUnloadTimeout: () => Effect.die("unused"),
      });

      const cloudSpeechLayer = Layer.mock(CloudSpeech.CloudSpeech)({
        configured: Effect.sync(() => ({ openai: false, xai: false, groq: groqConfigured })),
        transcribe: () => Effect.succeed(""),
      });

      const authLayer = makeBootstrapTestAuthLayer((header) => {
        if (header === "Bearer operate") return [AuthOrchestrationOperateScope];
        if (header === "Bearer readonly") return [AuthOrchestrationReadScope];
        return null;
      });

      const routes = orbisVoiceRouteLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            authLayer,
            speechLayer,
            cloudSpeechLayer,
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }),
        );
        const server = yield* HttpServer.HttpServer;
        const address = server.address as NetAddress.InetAddress;
        const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
        const url = `http://${host}:${address.port}/api/voice/bootstrap-wake-model`;

        // 401 when unauthenticated
        const unauth = yield* Effect.promise(() => fetch(url, { method: "POST" }));
        expect(unauth.status).toBe(401);

        // 403 when missing operate scope
        const forbidden = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer readonly" },
          }),
        );
        expect(forbidden.status).toBe(403);

        // 400 for unknown modelId
        const badModel = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: {
              authorization: "Bearer operate",
              "content-type": "application/json",
            },
            body: JSON.stringify({ modelId: "unknown/fake-model" }),
          }),
        );
        expect(badModel.status).toBe(400);

        // Starts background download when missing-model
        const bootRes = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer operate" },
          }),
        );
        expect(bootRes.status).toBe(200);
        expect(yield* Effect.promise(() => bootRes.json())).toEqual({
          ready: false,
          provider: "local",
          downloading: true,
          modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
        });

        yield* Deferred.await(downloadStarted);

        // Second call while downloading returns downloading: true without error
        const secondRes = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer operate" },
          }),
        );
        expect(secondRes.status).toBe(200);
        expect(yield* Effect.promise(() => secondRes.json())).toEqual({
          ready: false,
          provider: "local",
          downloading: true,
          modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
        });

        // Finish download and verify ready: true
        yield* Deferred.succeed(releaseDownload, undefined);
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(selectedModels).toEqual([DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID]);

        const readyRes = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer operate" },
          }),
        );
        expect(readyRes.status).toBe(200);
        expect(yield* Effect.promise(() => readyRes.json())).toEqual({
          ready: true,
          provider: "local",
          downloading: false,
          modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
        });

        // Cloud configured short-circuits to provider: "cloud"
        groqConfigured = true;
        const cloudRes = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer operate" },
          }),
        );
        expect(cloudRes.status).toBe(200);
        expect(yield* Effect.promise(() => cloudRes.json())).toEqual({
          ready: true,
          provider: "cloud",
          downloading: false,
          modelId: null,
        });
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer)),
        Effect.scoped,
      );
    }),
);

function makeMonoWavBytes(pcm16Samples: ReadonlyArray<number>): Uint8Array {
  const dataBytes = pcm16Samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < tag.length; i += 1) {
      view.setUint8(offset + i, tag.charCodeAt(i));
    }
  };
  writeTag(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16_000, true);
  view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, "data");
  view.setUint32(40, dataBytes, true);
  for (let i = 0; i < pcm16Samples.length; i += 1) {
    view.setInt16(44 + i * 2, pcm16Samples[i]!, true);
  }
  return new Uint8Array(buffer);
}

it.effect(
  "uses CloudSpeech.transcribeBestAvailable with BYO reuse, speechHints, WAV decode, and falls back to local SpeechService on cloud error",
  () =>
    Effect.gen(function* () {
      const seenOptions: Array<SpeechTranscriptionOptions> = [];
      const seenReuseOpts: Array<boolean | undefined> = [];
      const localSeenByteLengths: Array<number> = [];
      let cloudShouldFail = false;

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        cloudSpeech: {
          configured: Effect.succeed({ openai: false, xai: false, groq: false }),
          transcribe: () => Effect.die("unexpected legacy transcribe"),
          bestAvailableProvider: (opts) => {
            seenReuseOpts.push(opts?.reuseProviderCredentials);
            return Effect.succeed("gemini" as const);
          },
          transcribeBestAvailable: (_pcm, options, opts) => {
            seenOptions.push(options);
            seenReuseOpts.push(opts?.reuseProviderCredentials);
            if (cloudShouldFail) {
              return Effect.fail(
                new CloudSpeechError({ provider: "openai", reason: "rate-limit" }),
              );
            }
            return Effect.succeed({ text: "stop", provider: "gemini" as const });
          },
        },
        speech: {
          status: Effect.succeed({
            supported: true as const,
            state: "ready" as const,
            modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
            model: "Qwen3 ASR",
            size: 100,
            supportsStreaming: false,
            supportsTranslation: false,
            acceleration: "auto" as const,
            benchmarkTier: "cpu" as const,
            modelUnloadTimeout: "min_15" as const,
            gpuDevices: [],
          }),
          transcribe: (pcmBytes) =>
            Effect.sync(() => {
              localSeenByteLengths.push(pcmBytes.byteLength);
              return "calendar";
            }),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({ type: "start", language: "id", voiceReply: false });
      const ready = yield* harness.nextTextEvent();
      expect(ready).toMatchObject({ type: "ready", sttAvailable: true });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      // 1. Compressed/container audio (audio/wav) decodes to 16kHz mono float32 and calls transcribeBestAvailable
      const wavBytes = makeMonoWavBytes([1000, -1000, 2000, -2000]);
      yield* harness.sendBinary(wavBytes);
      yield* harness.sendJson({ type: "audio_commit", turnId: 1, mimeType: "audio/wav" });
      const cloudFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(seenReuseOpts).toEqual([true, true]);
      expect(seenOptions).toHaveLength(1);
      expect(seenOptions[0]?.speechHints).toEqual(
        expect.arrayContaining([
          "Orbis",
          "catat",
          "rekap",
          "jadwal",
          "buka",
          "cek",
          "push",
          "commit",
        ]),
      );
      expect(cloudFrames).toContainEqual({
        kind: "text",
        event: { type: "user_transcript", turnId: 1, text: "stop", final: true },
      });

      // 2. Cloud failure falls through cleanly to local SpeechService
      cloudShouldFail = true;
      const pcm16 = float32ToPcm16(new Float32Array([0.1, -0.1, 0.2, -0.2]));
      yield* harness.sendBinary(pcm16);
      yield* harness.sendJson({ type: "audio_commit", turnId: 2 });
      const fallbackFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(localSeenByteLengths).toEqual([pcm16.byteLength * 2]);
      expect(fallbackFrames).toContainEqual({
        kind: "text",
        event: { type: "user_transcript", turnId: 2, text: "calendar", final: true },
      });
    }),
);

it.effect(
  "drops hallucinated transcripts cleanly (wake_miss when requireWakeWord: true via local STT, silent listening otherwise)",
  () =>
    Effect.gen(function* () {
      const pcm16 = float32ToPcm16(new Float32Array([0.1, -0.1, 0.2, -0.2]));
      let nextTranscript = "Terima kasih telah menonton.";

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        cloudSpeech: {
          configured: Effect.succeed({ openai: false, xai: false, groq: true }),
          transcribe: () => Effect.sync(() => nextTranscript),
        },
        speech: {
          status: Effect.succeed({
            supported: true as const,
            state: "ready" as const,
            modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
            model: "Qwen3 ASR",
            size: 100,
            supportsStreaming: false,
            supportsTranslation: false,
            acceleration: "auto" as const,
            benchmarkTier: "cpu" as const,
            modelUnloadTimeout: "min_15" as const,
            gpuDevices: [],
          }),
          transcribe: () => Effect.sync(() => nextTranscript),
        },
      };

      // Case 1: requireWakeWord: true -> wake_miss + listening, no user_transcript or assistant_delta
      const wakeHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(wakeHarness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* wakeHarness.sendJson({
        type: "start",
        language: "id",
        voiceReply: false,
        requireWakeWord: true,
      });
      yield* wakeHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* wakeHarness.sendBinary(pcm16);
      yield* wakeHarness.sendJson({ type: "audio_commit", turnId: 1 });
      const wakeFrames = yield* wakeHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(wakeFrames).toContainEqual({ kind: "text", event: { type: "wake_miss", turnId: 1 } });
      expect(
        wakeFrames.some(
          (f) =>
            f.kind === "text" &&
            (f.event.type === "user_transcript" || f.event.type === "assistant_delta"),
        ),
      ).toBe(false);

      // Case 2: requireWakeWord: false -> silent listening without wake_miss or assistant_delta
      nextTranscript = "Terima kasih telah menonton.";
      const pttHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(pttHarness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* pttHarness.sendJson({
        type: "start",
        language: "id",
        voiceReply: false,
        requireWakeWord: false,
      });
      yield* pttHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* pttHarness.sendBinary(pcm16);
      yield* pttHarness.sendJson({ type: "audio_commit", turnId: 2 });
      const pttFrames = yield* pttHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(
        pttFrames.some(
          (f) =>
            f.kind === "text" &&
            (f.event.type === "wake_miss" ||
              f.event.type === "user_transcript" ||
              f.event.type === "assistant_delta" ||
              f.event.type === "turn_done"),
        ),
      ).toBe(false);
    }),
);

it.effect(
  "forwards context_update into Tier-3 dispatchVoiceTask, streams agent_thread/tool_pill, and resolves mid-run approval without cancelling",
  () =>
    Effect.gen(function* () {
      const dispatchInputs: Array<VoiceAgentDispatchInput> = [];
      const approvalDecisions: Array<"accept" | "decline"> = [];
      const pendingApprovalRef = yield* Ref.make(false);
      const approvalReady = yield* Deferred.make<void>();
      const approvalResolved = yield* Deferred.make<void>();
      const synthesizedTexts: Array<string> = [];

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        tts: {
          synthesize: (input) =>
            Effect.sync(() => {
              synthesizedTexts.push(input.text);
              return {
                bytes: new TextEncoder().encode(`tts:${input.text}`),
                mimeType: "audio/mpeg",
                fileName: "voice.mp3",
                isOpus: false,
                engine: "edge",
                language: "id",
                voiceId: "id-ID-GadisNeural",
              };
            }),
        },
        orbisVoiceAgent: {
          hasPendingApproval: Ref.get(pendingApprovalRef),
          respondToPendingApproval: (decision) =>
            Effect.gen(function* () {
              approvalDecisions.push(decision);
              yield* Ref.set(pendingApprovalRef, false);
              yield* Deferred.succeed(approvalResolved, undefined).pipe(Effect.ignore);
              return {
                handled: true,
                spokenReply:
                  decision === "accept"
                    ? "Disetujui, melanjutkan eksekusi."
                    : "Ditolak, aksi dibatalkan.",
              };
            }),
          interruptActiveRun: () => Effect.succeed({ interrupted: false, message: "none" }),
          dispatchVoiceTask: (input) =>
            Effect.gen(function* () {
              dispatchInputs.push(input);
              if (input.onThreadBound) {
                yield* input.onThreadBound({
                  projectId: "proj-2",
                  threadId: "thread-2",
                  projectTitle: "T3 Code",
                  runId: "run-99",
                });
              }
              if (input.onToolPill) {
                yield* input.onToolPill({ label: "Running: git status", status: "running" });
              }
              yield* Ref.set(pendingApprovalRef, true);
              if (input.onApprovalPrompt) {
                yield* input.onApprovalPrompt({
                  requestId: "req-1",
                  summary: "Agen meminta izin menjalankan git push.",
                  risk: "high",
                });
              }
              yield* Deferred.succeed(approvalReady, undefined).pipe(Effect.ignore);
              yield* Deferred.await(approvalResolved);
              return {
                spokenSummary: "Semua perubahan sudah dicek dan dipush.",
                threadRef: {
                  projectId: "proj-2",
                  threadId: "thread-2",
                  projectTitle: "T3 Code",
                  runId: "run-99",
                },
                status: "completed" as const,
              };
            }),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({
        type: "start",
        language: "id",
        voiceReply: true,
        activeProjectId: "proj-1",
        activeThreadId: "thread-1",
      });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* harness.sendJson({
        type: "context_update",
        activeProjectId: "proj-2",
        activeThreadId: "thread-2",
      });

      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 1,
        text: "tolong kerjakan cek git status dan push",
      });

      yield* Deferred.await(approvalReady);

      // Mid-run voice approval while Turn 1 is still awaiting approvalResolved
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 2,
        text: "iya lanjut",
      });

      // Wait for both Turn 2 approval confirmation and Turn 1 completion (concurrent fibers)
      let sawTurn1Done = false;
      let sawTurn2Done = false;
      const frames: Array<RecordedFrame> = [];
      while (!sawTurn1Done || !sawTurn2Done) {
        const frame = yield* harness.nextFrame();
        frames.push(frame);
        if (
          frame.kind === "text" &&
          frame.event.type === "state" &&
          frame.event.phase === "listening" &&
          frame.event.turnId === 1
        ) {
          sawTurn1Done = true;
        }
        if (frame.kind === "text" && frame.event.type === "turn_done" && frame.event.turnId === 2) {
          sawTurn2Done = true;
        }
      }

      expect(dispatchInputs).toHaveLength(1);
      expect(dispatchInputs[0]?.activeProjectId).toBe("proj-2");
      expect(dispatchInputs[0]?.activeThreadId).toBe("thread-2");
      expect(approvalDecisions).toEqual(["accept"]);

      expect(frames).toContainEqual({
        kind: "text",
        event: {
          type: "agent_thread",
          turnId: 1,
          projectId: "proj-2",
          threadId: "thread-2",
          projectTitle: "T3 Code",
          runId: "run-99",
        },
      });
      expect(frames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 1, label: "Running: git status", status: "running" },
      });
      expect(frames).toContainEqual({
        kind: "text",
        event: {
          type: "approval_prompt",
          turnId: 1,
          requestId: "req-1",
          summary: "Agen meminta izin menjalankan git push.",
          risk: "high",
        },
      });
      expect(frames).toContainEqual({
        kind: "text",
        event: {
          type: "follow_up_window",
          turnId: 1,
          durationMs: 12_000,
        },
      });
      expect(frames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 2, label: "Approval", status: "done" },
      });
      expect(frames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 2,
          text: "Disetujui, melanjutkan eksekusi.",
          final: true,
        },
      });
      expect(frames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 1,
          text: "Semua perubahan sudah dicek dan dipush.",
          final: true,
        },
      });
      const turn1Done = frames.find(
        (f): f is Extract<RecordedFrame, { kind: "text" }> =>
          f.kind === "text" && f.event.type === "turn_done" && f.event.turnId === 1,
      );
      expect(turn1Done?.event).toMatchObject({ type: "turn_done", turnId: 1, fastPath: false });
      expect(synthesizedTexts).toContain("Semua perubahan sudah dicek dan dipush.");
    }),
);

it.effect(
  "stop interrupts both osControl and orbisVoiceAgent, and clipboard query reads EphemeralClipboardService.latest",
  () =>
    Effect.gen(function* () {
      let osAborts = 0;
      let agentInterrupts = 0;
      let clipboardCalls = 0;

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        osControl: {
          abortAll: () =>
            Effect.sync(() => {
              osAborts += 1;
              return { aborted: true };
            }),
        },
        orbisVoiceAgent: {
          hasPendingApproval: Effect.succeed(false),
          respondToPendingApproval: () => Effect.succeed({ handled: false, spokenReply: "" }),
          dispatchVoiceTask: () =>
            Effect.succeed({ spokenSummary: "", threadRef: null, status: "completed" as const }),
          interruptActiveRun: () =>
            Effect.sync(() => {
              agentInterrupts += 1;
              return { interrupted: true, message: "Interrupted." };
            }),
        },
        ephemeralClipboard: {
          push: () => Effect.die("unused"),
          latest: () =>
            Effect.sync(() => {
              clipboardCalls += 1;
              return {
                items: [
                  {
                    id: TrimmedNonEmptyString.make("clip_1"),
                    text: "pnpm test --filter server",
                    sourceDevice: "MacBook Pro",
                    redactedCategories: [],
                    createdAt: "2026-12-23T05:00:00.000Z",
                    expiresAt: "2026-12-23T05:15:00.000Z",
                  },
                ],
              };
            }),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({ type: "start", language: "id", voiceReply: false });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* harness.sendJson({ type: "utterance_text", turnId: 1, text: "cek clipboard" });
      const clipFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(clipboardCalls).toBe(1);
      expect(clipFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 1, label: "Clipboard", status: "done" },
      });
      expect(clipFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 1,
          text: "Isi clipboard terbaru: pnpm test --filter server",
          final: true,
        },
      });

      yield* harness.sendJson({ type: "utterance_text", turnId: 2, text: "stop" });
      yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(osAborts).toBe(1);
      expect(agentInterrupts).toBe(1);
    }),
);

it.live(
  "POST /api/voice/bootstrap-wake-model returns provider: cloud when bestAvailableProvider returns gemini and defaults to Qwen3-ASR",
  () =>
    Effect.gen(function* () {
      let bestProvider: "gemini" | null = "gemini";
      const downloadedModels: Array<string> = [];

      const speechLayer = Layer.succeed(SpeechService.SpeechService, {
        status: Effect.succeed({
          supported: true as const,
          state: "missing-model" as const,
          modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
          model: "Qwen3 ASR",
          size: 100,
          supportsStreaming: false,
          supportsTranslation: false,
          acceleration: "auto" as const,
          benchmarkTier: "cpu" as const,
          modelUnloadTimeout: "min_15" as const,
          gpuDevices: [],
        }),
        models: () => Effect.succeed({ models: [] }),
        downloadModel: (modelId) =>
          Effect.sync(() => {
            downloadedModels.push(modelId);
            return { models: [], cancelled: false };
          }),
        selectModel: () => Effect.succeed({ models: [] }),
        cancelDownload: () => Effect.succeed({ models: [] }),
        removeModel: () => Effect.succeed({ models: [] }),
        linkModels: () => Effect.succeed({ models: [] }),
        prepareModel: Effect.void,
        transcribe: () => Effect.succeed(""),
        startStream: () => Effect.die("unused"),
        updateAcceleration: () => Effect.die("unused"),
        updateModelUnloadTimeout: () => Effect.die("unused"),
      });

      const cloudSpeechLayer = Layer.mock(CloudSpeech.CloudSpeech)({
        configured: Effect.succeed({ openai: false, xai: false, groq: false }),
        transcribe: () => Effect.succeed(""),
        bestAvailableProvider: () => Effect.sync(() => bestProvider),
      });

      const authLayer = makeBootstrapTestAuthLayer((header) =>
        header === "Bearer operate" ? [AuthOrchestrationOperateScope] : null,
      );

      const routes = orbisVoiceRouteLayer.pipe(
        Layer.provide(
          Layer.mergeAll(
            authLayer,
            speechLayer,
            cloudSpeechLayer,
            Layer.mock(ServerSettings.ServerSettingsService)({
              getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        yield* Layer.build(
          HttpRouter.serve(routes, { disableLogger: true, disableListenLog: true }),
        );
        const server = yield* HttpServer.HttpServer;
        const address = server.address as NetAddress.InetAddress;
        const host = address._tag === "InetAddressV6" ? "[::1]" : "127.0.0.1";
        const url = `http://${host}:${address.port}/api/voice/bootstrap-wake-model`;

        // 1. Gemini BYO key active -> provider: "cloud"
        const cloudRes = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer operate" },
          }),
        );
        expect(cloudRes.status).toBe(200);
        expect(yield* Effect.promise(() => cloudRes.json())).toEqual({
          ready: true,
          provider: "cloud",
          downloading: false,
          modelId: null,
        });

        // 2. No cloud key -> defaults to DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID ("handy-computer/Qwen3-ASR-0.6B-gguf")
        bestProvider = null;
        const localRes = yield* Effect.promise(() =>
          fetch(url, {
            method: "POST",
            headers: { authorization: "Bearer operate" },
          }),
        );
        expect(localRes.status).toBe(200);
        expect(yield* Effect.promise(() => localRes.json())).toEqual({
          ready: false,
          provider: "local",
          downloading: true,
          modelId: "handy-computer/Qwen3-ASR-0.6B-gguf",
        });
        yield* Effect.yieldNow;
        expect(downloadedModels).toEqual(["handy-computer/Qwen3-ASR-0.6B-gguf"]);
      }).pipe(
        Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer)),
        Effect.scoped,
      );
    }),
);

it.effect(
  "resolves BYO OpenAI and Gemini keys for TTS, reports ttsEngine in ready, and respects reuseProviderCredentials: false",
  () =>
    Effect.gen(function* () {
      const seenTtsInputs: Array<TtsSynthesizeInput> = [];
      const seenResolveCalls: Array<{
        readonly provider: "openai" | "gemini";
        readonly reuse: boolean | undefined;
      }> = [];
      let reuseProviderCredentials = true;
      let mockOpenAiKey: string | undefined = "sk-byo-openai";
      let mockGeminiKey: string | undefined = "AIza-byo-gemini";

      const makeDeps = (): OrbisVoiceSocketDeps => ({
        serverSettings: {
          getSettings: Effect.sync(() => ({
            ...DEFAULT_SERVER_SETTINGS,
            orbisVoice: {
              ...DEFAULT_SERVER_SETTINGS.orbisVoice,
              reuseProviderCredentials,
            },
          })),
        },
        cloudSpeech: {
          configured: Effect.succeed({ openai: true, xai: false, groq: false }),
          transcribe: () => Effect.succeed(""),
          resolveProviderApiKey: (provider, reuse) =>
            Effect.sync(() => {
              seenResolveCalls.push({ provider, reuse });
              if (reuse === false) {
                return provider === "openai" ? undefined : undefined;
              }
              return provider === "openai" ? mockOpenAiKey : mockGeminiKey;
            }),
        },
        calendar: {
          getUpcoming: () =>
            Effect.succeed({
              events: [],
              lastSyncedAt: "2026-12-23T05:00:00.000Z",
              briefSummary: "Meeting at noon.",
            }),
        },
        tts: {
          synthesize: (input) =>
            Effect.sync(() => {
              seenTtsInputs.push(input);
              return {
                bytes: new TextEncoder().encode("audio"),
                mimeType: "audio/mpeg",
                fileName: "voice.mp3",
                isOpus: false,
                engine: input.openAiApiKey ? "openai" : input.geminiApiKey ? "gemini" : "edge",
                language: "en",
                voiceId: "coral",
              };
            }),
        },
      });

      // 1. OpenAI + Gemini keys resolved -> ready.ttsEngine === "openai", both keys passed to tts.synthesize
      const openAiHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(openAiHarness.socket, makeDeps()).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* openAiHarness.sendJson({ type: "start", language: "en", voiceReply: true });
      const readyOpenAi = yield* openAiHarness.nextTextEvent();
      expect(readyOpenAi).toMatchObject({ type: "ready", ttsEngine: "openai" });
      yield* openAiHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* openAiHarness.sendJson({ type: "utterance_text", turnId: 1, text: "calendar" });
      yield* openAiHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(seenTtsInputs[0]).toMatchObject({
        openAiApiKey: "sk-byo-openai",
        geminiApiKey: "AIza-byo-gemini",
      });

      // 2. Only Gemini key resolved -> ready.ttsEngine === "gemini", only geminiApiKey passed
      mockOpenAiKey = undefined;
      const geminiHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(geminiHarness.socket, makeDeps()).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* geminiHarness.sendJson({ type: "start", language: "en", voiceReply: true });
      const readyGemini = yield* geminiHarness.nextTextEvent();
      expect(readyGemini).toMatchObject({ type: "ready", ttsEngine: "gemini" });
      yield* geminiHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* geminiHarness.sendJson({ type: "utterance_text", turnId: 2, text: "calendar" });
      yield* geminiHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(seenTtsInputs[1]?.openAiApiKey).toBeUndefined();
      expect(seenTtsInputs[1]?.geminiApiKey).toBe("AIza-byo-gemini");

      // 3. reuseProviderCredentials: false passes false and skips provider credentials -> ready.ttsEngine === "edge"
      reuseProviderCredentials = false;
      const disabledHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(disabledHarness.socket, makeDeps()).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* disabledHarness.sendJson({ type: "start", language: "en", voiceReply: true });
      const readyDisabled = yield* disabledHarness.nextTextEvent();
      expect(readyDisabled).toMatchObject({ type: "ready", ttsEngine: "edge" });
      yield* disabledHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* disabledHarness.sendJson({ type: "utterance_text", turnId: 3, text: "calendar" });
      yield* disabledHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 3,
      );
      expect(seenTtsInputs[2]?.openAiApiKey).toBeUndefined();
      expect(seenTtsInputs[2]?.geminiApiKey).toBeUndefined();
      expect(seenResolveCalls.some((c) => c.reuse === false)).toBe(true);
    }),
);

it.effect(
  "hard standby privacy gate never uploads to cloudSpeech when requireWakeWord: true or localOnly: true and emits wake_miss when local STT is unavailable",
  () =>
    Effect.gen(function* () {
      const pcm16 = float32ToPcm16(new Float32Array([0.1, -0.1, 0.2, -0.2]));
      let cloudCalls = 0;

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        cloudSpeech: {
          configured: Effect.succeed({ openai: false, xai: false, groq: true }),
          transcribe: () =>
            Effect.sync(() => {
              cloudCalls += 1;
              return "should never upload";
            }),
          bestAvailableProvider: () => Effect.succeed("relay" as const),
          transcribeBestAvailable: () =>
            Effect.sync(() => {
              cloudCalls += 1;
              return { text: "should never upload", provider: "relay" as const };
            }),
        },
        speech: {
          status: Effect.succeed({
            supported: true as const,
            state: "missing-model" as const,
            modelId: DEFAULT_ORBIS_WAKE_LOCAL_MODEL_ID,
            model: "Qwen3 ASR",
            size: 100,
            supportsStreaming: false,
            supportsTranslation: false,
            acceleration: "auto" as const,
            benchmarkTier: "cpu" as const,
            modelUnloadTimeout: "min_15" as const,
            gpuDevices: [],
          }),
          transcribe: () => Effect.succeed(""),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);
      yield* harness.sendJson({
        type: "start",
        language: "id",
        voiceReply: false,
        requireWakeWord: true,
      });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      // 1. requireWakeWord: true with missing local model -> silent wake_miss, zero cloud calls
      yield* harness.sendBinary(pcm16);
      yield* harness.sendJson({ type: "audio_commit", turnId: 1 });
      const wakeFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(wakeFrames).toContainEqual({ kind: "text", event: { type: "wake_miss", turnId: 1 } });
      expect(wakeFrames.some((f) => f.kind === "text" && f.event.type === "error")).toBe(false);
      expect(cloudCalls).toBe(0);

      // 2. localOnly: true overrides requireWakeWord: false -> still silent wake_miss, zero cloud calls
      yield* harness.sendBinary(pcm16);
      yield* harness.sendJson({
        type: "audio_commit",
        turnId: 2,
        requireWakeWord: false,
        localOnly: true,
      });
      const localOnlyFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(localOnlyFrames).toContainEqual({
        kind: "text",
        event: { type: "wake_miss", turnId: 2 },
      });
      expect(localOnlyFrames.some((f) => f.kind === "text" && f.event.type === "error")).toBe(
        false,
      );
      expect(cloudCalls).toBe(0);
    }),
);

it.effect(
  "utterance_text supports per-message requireWakeWord (wake_miss, wake_ack, and immediate trailing command execution)",
  () =>
    Effect.gen(function* () {
      const captureInputs: Array<LifeCaptureAddInput> = [];
      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        lifeCapture: {
          capture: (input) =>
            Effect.sync(() => {
              captureInputs.push(input);
              return {
                entry: {
                  id: LifeCaptureId.make("cap-utt-wake"),
                  kind: "expense",
                  title: "Beli bakso",
                  rawText: input.text,
                  amount: 20_000,
                  currency: "IDR",
                  category: "food",
                  projectName: null,
                  dueAt: null,
                  obsidianPath: "Finance/2026-12.md",
                  confidence: 0.95,
                  source: "http_voice",
                  scheduledTaskId: null,
                  undoneAt: null,
                  createdAt: "2026-12-24T00:00:00.000Z",
                },
                createdReminderId: null,
                summary: "expense | Beli bakso | 20000 IDR",
                needsConfirmation: false,
              };
            }),
          recap: () => Effect.die("unused"),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);
      yield* harness.sendJson({
        type: "start",
        language: "id",
        voiceReply: false,
        requireWakeWord: false,
      });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      // 1. Ambient utterance with requireWakeWord: true -> wake_miss
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 1,
        text: "catat beli bakso 20rb",
        requireWakeWord: true,
        source: "native_speech",
      });
      const missFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(missFrames).toContainEqual({ kind: "text", event: { type: "wake_miss", turnId: 1 } });
      expect(captureInputs).toHaveLength(0);

      // 2. Standalone wake -> wake_ack
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 2,
        text: "Hey Orbis",
        requireWakeWord: true,
        source: "browser_speech",
      });
      const ackFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(ackFrames).toContainEqual({
        kind: "text",
        event: { type: "wake_ack", turnId: 2, matchedPhrase: "Hey Orbis" },
      });
      expect(captureInputs).toHaveLength(0);

      // 3. Wake + trailing command -> wake_ack + immediate command execution
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 3,
        text: "Orbis, catat beli bakso 20rb",
        requireWakeWord: true,
        source: "native_speech",
      });
      const cmdFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 3,
      );
      expect(cmdFrames).toContainEqual({
        kind: "text",
        event: { type: "wake_ack", turnId: 3, matchedPhrase: "Orbis" },
      });
      expect(cmdFrames).toContainEqual({
        kind: "text",
        event: {
          type: "user_transcript",
          turnId: 3,
          text: "catat beli bakso 20rb",
          final: true,
        },
      });
      expect(captureInputs).toEqual([{ text: "catat beli bakso 20rb", source: "http_voice" }]);
    }),
);

it.effect(
  "handles approval_reply messages directly via respondToPendingApproval and speaks concise bilingual confirmation",
  () =>
    Effect.gen(function* () {
      const decisions: Array<{
        readonly decision: "accept" | "decline";
        readonly lang: "id" | "en";
      }> = [];
      const spokenTexts: Array<string> = [];

      const makeDeps = (): OrbisVoiceSocketDeps => ({
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        tts: {
          synthesize: (input) =>
            Effect.sync(() => {
              spokenTexts.push(input.text);
              return {
                bytes: new TextEncoder().encode(`tts:${input.text}`),
                mimeType: "audio/mpeg",
                fileName: "voice.mp3",
                isOpus: false,
                engine: "edge",
                language: input.language === "id" ? "id" : "en",
                voiceId: "en-US-AvaMultilingualNeural",
              };
            }),
        },
        orbisVoiceAgent: {
          hasPendingApproval: Effect.succeed(true),
          respondToPendingApproval: (decision, language) =>
            Effect.sync(() => {
              decisions.push({ decision, lang: language });
              return { handled: true, spokenReply: "handled" };
            }),
          dispatchVoiceTask: () =>
            Effect.succeed({ spokenSummary: "", threadRef: null, status: "completed" as const }),
          interruptActiveRun: () => Effect.succeed({ interrupted: false, message: "" }),
        },
      });

      // Indonesian approve
      const idHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(idHarness.socket, makeDeps()).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* idHarness.sendJson({ type: "start", language: "id", voiceReply: true });
      yield* idHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* idHarness.sendJson({
        type: "approval_reply",
        turnId: 5,
        requestId: "req-approve",
        decision: "approve",
      });
      const idFrames = yield* idHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 5,
      );
      expect(decisions[0]).toEqual({ decision: "accept", lang: "id" });
      expect(idFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 5,
          text: "Oke, dilanjutkan.",
          final: true,
        },
      });
      expect(spokenTexts).toContain("Oke, dilanjutkan.");

      // English deny
      const enHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(enHarness.socket, makeDeps()).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* enHarness.sendJson({ type: "start", language: "en", voiceReply: true });
      yield* enHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* enHarness.sendJson({
        type: "approval_reply",
        turnId: 6,
        requestId: "req-deny",
        decision: "deny",
      });
      const enFrames = yield* enHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 6,
      );
      expect(decisions[1]).toEqual({ decision: "decline", lang: "en" });
      expect(enFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 6,
          text: "Okay, cancelled.",
          final: true,
        },
      });
      expect(spokenTexts).toContain("Okay, cancelled.");
    }),
);

it.effect(
  "retains 10-turn sliding conversation memory across turns and reconnects and expires after 5 minutes",
  () =>
    Effect.gen(function* () {
      resetOrbisConversationHistoriesForTest();
      const seenPrompts: Array<string> = [];
      let replyIndex = 0;

      const makeDeps = (sessionId: string): OrbisVoiceSocketDeps => ({
        sessionId,
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        textGeneration: {
          generateTranscriptionPostProcessing: (input) =>
            Effect.sync(() => {
              seenPrompts.push(input.prompt);
              replyIndex += 1;
              return { transcription: `Reply-${replyIndex}` };
            }),
        },
      });

      const harness1 = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness1.socket, makeDeps("sess-memory-1")).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* harness1.sendJson({ type: "start", language: "en", voiceReply: false });
      yield* harness1.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      // Run 11 turns so turn 1 is evicted by the 10-turn sliding window on turn 12.
      for (let i = 1; i <= 11; i += 1) {
        yield* harness1.sendJson({
          type: "utterance_text",
          turnId: i,
          text: `Question-${i}`,
        });
        yield* harness1.collectUntil(
          (f) =>
            f.kind === "text" &&
            f.event.type === "state" &&
            f.event.phase === "listening" &&
            f.event.turnId === i,
        );
      }

      // Reconnect with same sessionId -> history is preserved (turns 2..11 only, turn 1 evicted)
      const harness2 = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness2.socket, makeDeps("sess-memory-1")).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* harness2.sendJson({ type: "start", language: "en", voiceReply: false });
      yield* harness2.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* harness2.sendJson({ type: "utterance_text", turnId: 12, text: "Question-12" });
      yield* harness2.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 12,
      );

      const reconnectPrompt = seenPrompts[11]!;
      expect(reconnectPrompt).toContain("<conversation_history>");
      expect(reconnectPrompt).not.toContain("User: Question-1\n");
      expect(reconnectPrompt).toContain("User: Question-2");
      expect(reconnectPrompt).toContain("Orbis: Reply-11");

      // After 5+ minutes TTL, history expires on reconnect
      yield* TestClock.adjust("6 minutes");
      const harness3 = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness3.socket, makeDeps("sess-memory-1")).pipe(
        Effect.scoped,
        Effect.forkScoped,
      );
      yield* harness3.sendJson({ type: "start", language: "en", voiceReply: false });
      yield* harness3.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* harness3.sendJson({ type: "utterance_text", turnId: 13, text: "Fresh start" });
      yield* harness3.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 13,
      );
      expect(seenPrompts[12]).not.toContain("<conversation_history>");
    }),
);

it.effect(
  "auto-reuses logged-in AI provider when speechPostProcessing/defaultModelSelection is unset or default provider is unauthenticated",
  () =>
    Effect.gen(function* () {
      const seenSelections: Array<{ readonly instanceId: string; readonly model: string }> = [];

      const unauthCodex: ServerProvider = {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        enabled: true,
        installed: false,
        version: null,
        status: "error",
        auth: { status: "unauthenticated" },
        checkedAt: "2026-12-24T00:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [],
      };
      const authAntigravity: ServerProvider = {
        instanceId: ProviderInstanceId.make("antigravity"),
        driver: ProviderDriverKind.make("antigravity"),
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-24T00:00:00.000Z",
        models: [
          {
            slug: TrimmedNonEmptyString.make("antigravity-default"),
            name: TrimmedNonEmptyString.make("Antigravity Default"),
            isCustom: false,
            isDefault: true,
            capabilities: null,
          },
        ],
        slashCommands: [],
        skills: [],
      };

      // Unit check with snapshots
      const picked = resolveOrbisChatModelSelection(DEFAULT_SERVER_SETTINGS, [
        unauthCodex,
        authAntigravity,
      ]);
      expect(picked).toEqual({
        instanceId: ProviderInstanceId.make("antigravity"),
        model: "antigravity-default",
      });

      // Unit check without snapshots when codex is disabled and opencode is enabled in providerInstances
      const pickedFromSettings = resolveOrbisChatModelSelection({
        ...DEFAULT_SERVER_SETTINGS,
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
          },
          [ProviderInstanceId.make("opencode")]: {
            driver: ProviderDriverKind.make("opencode"),
            enabled: true,
          },
        },
      });
      expect(pickedFromSettings).toEqual({
        instanceId: ProviderInstanceId.make("opencode"),
        model: "opencode/big-pickle",
      });

      // End-to-end socket check using ProviderInstanceRegistry snapshots
      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, {
        sessionId: "sess-auto-provider",
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        providerInstanceRegistry: {
          listInstances: Effect.succeed([
            { snapshot: { getSnapshot: Effect.succeed(unauthCodex) } },
            { snapshot: { getSnapshot: Effect.succeed(authAntigravity) } },
          ] as unknown as ReadonlyArray<never>),
        },
        textGeneration: {
          generateTranscriptionPostProcessing: (input) =>
            Effect.sync(() => {
              seenSelections.push({
                instanceId: input.modelSelection.instanceId,
                model: input.modelSelection.model,
              });
              return { transcription: "Halo dari Antigravity." };
            }),
        },
      }).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({ type: "start", language: "id", voiceReply: false });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );
      yield* harness.sendJson({ type: "utterance_text", turnId: 1, text: "ceritakan kabar" });
      const frames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );

      expect(seenSelections).toEqual([{ instanceId: "antigravity", model: "antigravity-default" }]);
      expect(frames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 1,
          text: "Halo dari Antigravity.",
          final: true,
        },
      });
    }),
);

it.effect(
  "concurrent pipelined clause TTS synthesizes up to 2 clauses concurrently while strictly preserving sequential seq order",
  () =>
    Effect.gen(function* () {
      const clause1Gate = yield* Deferred.make<void>();
      const clause2Started = yield* Deferred.make<void>();
      const startedClauses: Array<string> = [];

      const deps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        calendar: {
          getUpcoming: () =>
            Effect.succeed({
              events: [],
              lastSyncedAt: "2026-12-24T00:00:00.000Z",
              briefSummary: "Clause one. Clause two. Clause three.",
            }),
        },
        tts: {
          synthesize: (input) =>
            Effect.gen(function* () {
              startedClauses.push(input.text);
              if (input.text === "Clause one.") {
                yield* Deferred.await(clause1Gate);
              } else if (input.text === "Clause two.") {
                // Clause 2 resolves IMMEDIATELY before Clause 1, proving concurrency AND ordered emission!
                yield* Deferred.succeed(clause2Started, undefined).pipe(Effect.ignore);
              }
              return {
                bytes: new TextEncoder().encode(`audio:${input.text}`),
                mimeType: "audio/mpeg",
                fileName: "voice.mp3",
                isOpus: false,
                engine: "edge",
                language: "en",
                voiceId: "en-US-AvaMultilingualNeural",
              };
            }),
        },
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, deps).pipe(Effect.scoped, Effect.forkScoped);
      yield* harness.sendJson({ type: "start", language: "en", voiceReply: true });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* harness.sendJson({ type: "utterance_text", turnId: 9, text: "calendar" });
      // Wait until Clause 2 has started (and resolved) BEFORE releasing Clause 1!
      yield* Deferred.await(clause2Started);
      expect(startedClauses).toEqual(["Clause one.", "Clause two."]);

      // Clause 2 must NOT have been emitted before Clause 1
      expect(harness.recorded.some((f) => f.kind === "binary")).toBe(false);

      // Release Clause 1 -> Clause 1, 2, 3 all emit in strict seq 0, 1, 2 order
      yield* Deferred.succeed(clause1Gate, undefined);
      const frames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 9,
      );

      const metas = frames
        .filter(
          (f): f is Extract<RecordedFrame, { kind: "text" }> =>
            f.kind === "text" && f.event.type === "audio_meta",
        )
        .map((f) => (f.event.type === "audio_meta" ? f.event.seq : -1));
      expect(metas).toEqual([0, 1, 2]);

      const binaries = frames
        .filter((f): f is Extract<RecordedFrame, { kind: "binary" }> => f.kind === "binary")
        .map((f) => new TextDecoder().decode(decodeTurnAudioFrame(f.bytes)!.payload));
      expect(binaries).toEqual(["audio:Clause one.", "audio:Clause two.", "audio:Clause three."]);
    }),
);

it.effect(
  "dispatches workflow and WhatsApp bot mode intents via Tier-1 fast-path with bilingual replies and graceful fallbacks",
  () =>
    Effect.gen(function* () {
      const workflowQueries: Array<string> = [];
      const botCalls: Array<{
        readonly action: "pause" | "resume" | "away";
        readonly durationMinutes?: number;
      }> = [];
      const spokenTexts: Array<string> = [];
      let llmCalls = 0;

      const boundDeps: OrbisVoiceSocketDeps = {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        textGeneration: {
          generateTranscriptionPostProcessing: () =>
            Effect.sync(() => {
              llmCalls += 1;
              return { transcription: "unexpected llm" };
            }),
        },
        tts: {
          synthesize: (input) =>
            Effect.sync(() => {
              spokenTexts.push(input.text);
              return {
                bytes: new TextEncoder().encode(`tts:${input.text}`),
                mimeType: "audio/mpeg",
                fileName: "voice.mp3",
                isOpus: false,
                engine: "edge",
                language: input.language === "id" ? "id" : "en",
                voiceId: "en-US-AvaMultilingualNeural",
              };
            }),
        },
        runAutomationFlowByName: (query) =>
          Effect.sync(() => {
            workflowQueries.push(query);
            if (query === "unknown flow") {
              return null;
            }
            return { matchedName: "Morning Brief", status: "running" };
          }),
        controlWhatsAppBot: (input) =>
          Effect.sync(() => {
            botCalls.push(input);
            if (input.action === "pause") {
              return { summary: "Bot WhatsApp dijeda." };
            }
            if (input.action === "away") {
              return {
                summary:
                  input.durationMinutes !== undefined
                    ? `Mode away WhatsApp aktif selama ${input.durationMinutes} menit.`
                    : "Mode away WhatsApp aktif.",
              };
            }
            return { summary: "WhatsApp bot resumed." };
          }),
      };

      const harness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(harness.socket, boundDeps).pipe(Effect.scoped, Effect.forkScoped);

      yield* harness.sendJson({ type: "start", language: "auto", voiceReply: true });
      yield* harness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      // 1. Indonesian workflow trigger (even when name matches "morning brief")
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 1,
        text: "jalankan workflow morning brief",
      });
      const wfIdFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(workflowQueries[0]).toBe("morning brief");
      expect(wfIdFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 1, label: "Workflow", status: "done" },
      });
      expect(wfIdFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 1,
          text: "Workflow Morning Brief dijalankan, status running.",
          final: true,
        },
      });
      expect(wfIdFrames).toContainEqual(
        expect.objectContaining({
          kind: "text",
          event: expect.objectContaining({ type: "turn_done", turnId: 1, fastPath: true }),
        }),
      );

      // 2. Unmatched workflow fallback (English)
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 2,
        text: "run workflow unknown flow",
      });
      const wfUnmatchedFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(workflowQueries[1]).toBe("unknown flow");
      expect(wfUnmatchedFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 2, label: "Workflow", status: "done" },
      });
      expect(wfUnmatchedFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 2,
          text: "No workflow matched unknown flow.",
          final: true,
        },
      });

      // 3. WhatsApp bot pause (Indonesian)
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 3,
        text: "matikan bot wa",
      });
      const pauseFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 3,
      );
      expect(botCalls[0]).toEqual({ action: "pause" });
      expect(pauseFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 3, label: "WhatsApp Bot", status: "done" },
      });
      expect(pauseFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 3,
          text: "Bot WhatsApp dijeda.",
          final: true,
        },
      });

      // 4. WhatsApp away mode with duration (Indonesian)
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 4,
        text: "nyalakan mode away wa 2 jam",
      });
      const awayFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 4,
      );
      expect(botCalls[1]).toEqual({ action: "away", durationMinutes: 120 });
      expect(awayFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 4,
          text: "Mode away WhatsApp aktif selama 120 menit.",
          final: true,
        },
      });

      // 5. WhatsApp resume (English)
      yield* harness.sendJson({
        type: "utterance_text",
        turnId: 5,
        text: "resume whatsapp bot",
      });
      const resumeFrames = yield* harness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 5,
      );
      expect(botCalls[2]).toEqual({ action: "resume" });
      expect(resumeFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 5,
          text: "WhatsApp bot resumed.",
          final: true,
        },
      });

      expect(llmCalls).toBe(0);
      expect(spokenTexts).toContain("Workflow Morning Brief dijalankan, status running.");
      expect(spokenTexts).toContain("Mode away WhatsApp aktif selama 120 menit.");

      // 6. Unbound services fallback gracefully without crashing or hitting LLM
      const unboundHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(unboundHarness.socket, {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
      }).pipe(Effect.scoped, Effect.forkScoped);

      yield* unboundHarness.sendJson({ type: "start", language: "auto", voiceReply: false });
      yield* unboundHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* unboundHarness.sendJson({
        type: "utterance_text",
        turnId: 1,
        text: "jalankan workflow daily digest",
      });
      const unboundWfFrames = yield* unboundHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(unboundWfFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 1, label: "Workflow", status: "done" },
      });
      expect(unboundWfFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 1,
          text: "Layanan automasi workflow belum aktif.",
          final: true,
        },
      });

      yield* unboundHarness.sendJson({
        type: "utterance_text",
        turnId: 2,
        text: "pause whatsapp bot",
      });
      const unboundBotFrames = yield* unboundHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(unboundBotFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 2, label: "WhatsApp Bot", status: "done" },
      });
      expect(unboundBotFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 2,
          text: "WhatsApp bot control service is unavailable.",
          final: true,
        },
      });

      // 7. Callback error fallback emits error tool_pill and graceful bilingual reply
      const failingHarness = yield* makeMockSocketHarness();
      yield* runOrbisVoiceSocket(failingHarness.socket, {
        serverSettings: { getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS) },
        runAutomationFlowByName: () => Effect.fail({ _tag: "WorkflowTestError", message: "boom" }),
        controlWhatsAppBot: () =>
          Effect.fail({ _tag: "WhatsAppTestError", message: "gateway offline" }),
      }).pipe(Effect.scoped, Effect.forkScoped);

      yield* failingHarness.sendJson({ type: "start", language: "auto", voiceReply: false });
      yield* failingHarness.collectUntil(
        (f) => f.kind === "text" && f.event.type === "state" && f.event.phase === "listening",
      );

      yield* failingHarness.sendJson({
        type: "utterance_text",
        turnId: 1,
        text: "trigger automation pr diagnose",
      });
      const failWfFrames = yield* failingHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 1,
      );
      expect(failWfFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 1, label: "Workflow", status: "error" },
      });
      expect(failWfFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 1,
          text: "Unable to run workflow pr diagnose right now.",
          final: true,
        },
      });

      yield* failingHarness.sendJson({
        type: "utterance_text",
        turnId: 2,
        text: "matikan bot wa",
      });
      const failBotFrames = yield* failingHarness.collectUntil(
        (f) =>
          f.kind === "text" &&
          f.event.type === "state" &&
          f.event.phase === "listening" &&
          f.event.turnId === 2,
      );
      expect(failBotFrames).toContainEqual({
        kind: "text",
        event: { type: "tool_pill", turnId: 2, label: "WhatsApp Bot", status: "error" },
      });
      expect(failBotFrames).toContainEqual({
        kind: "text",
        event: {
          type: "assistant_delta",
          turnId: 2,
          text: "Gagal mengubah status bot WhatsApp.",
          final: true,
        },
      });
    }),
);
