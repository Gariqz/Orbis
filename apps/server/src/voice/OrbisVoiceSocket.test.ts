import {
  DEFAULT_SERVER_SETTINGS,
  LifeCaptureId,
  ORBIS_VOICE_MAX_AUDIO_BYTES,
  OrbisVoiceServerEvent,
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
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Socket from "effect/socket/Socket";
import { expect } from "vite-plus/test";
import { type OrbisVoiceSocketDeps, runOrbisVoiceSocket } from "./OrbisVoiceSocket.ts";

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
