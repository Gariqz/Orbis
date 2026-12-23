// @effect-diagnostics nodeBuiltinImport:off -- Mock child process and WebSocket fixtures use node:events and node:stream in unit tests.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import type * as NodeChildProcess from "node:child_process";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import {
  buildEdgeSsml,
  buildEdgeTtsWsUrl,
  detectSpeechLanguage,
  escapeXmlForSsml,
  makeLayerForTest,
  resolveEdgeVoice,
  sanitizeTextForSpeech,
  TtsError,
  TtsService,
  type EdgeWebSocketLike,
  type SpawnTtsProcess,
} from "./TtsService.ts";

function buildEdgeAudioFrame(audioPayload: Uint8Array, header = "Path:audio\r\n"): Uint8Array {
  const headerBytes = new TextEncoder().encode(header);
  const frame = new Uint8Array(2 + headerBytes.byteLength + audioPayload.byteLength);
  const view = new DataView(frame.buffer);
  view.setUint16(0, headerBytes.byteLength, false);
  frame.set(headerBytes, 2);
  frame.set(audioPayload, 2 + headerBytes.byteLength);
  return frame;
}

class MockEdgeWebSocket extends NodeEvents.EventEmitter implements EdgeWebSocketLike {
  readyState = 1;
  binaryType = "arraybuffer";
  readonly sentFrames: Array<string> = [];
  closed = false;

  send = vi.fn((data: string) => {
    this.sentFrames.push(data);
  });

  close = vi.fn(() => {
    this.closed = true;
  });

  terminate = vi.fn(() => {
    this.closed = true;
  });
}

function makeMockChild(options?: {
  readonly exitCode?: number;
  readonly stdout?: Uint8Array;
  readonly onSpawn?: (env: NodeJS.ProcessEnv | undefined) => void;
}) {
  const emitter = new NodeEvents.EventEmitter() as NodeEvents.EventEmitter & {
    stdin: NodeStream.PassThrough;
    stdout: NodeStream.PassThrough;
    stderr: NodeStream.PassThrough;
    exitCode: number | null;
    signalCode: NodeJS.Signals | null;
    kill: ReturnType<typeof vi.fn>;
  };
  emitter.stdin = new NodeStream.PassThrough();
  emitter.stdout = new NodeStream.PassThrough();
  emitter.stderr = new NodeStream.PassThrough();
  emitter.exitCode = null;
  emitter.signalCode = null;
  emitter.kill = vi.fn(() => true);

  queueMicrotask(() => {
    if (options?.stdout) {
      emitter.stdout.end(options.stdout);
    } else {
      emitter.stdout.end();
    }
    const code = options?.exitCode ?? 0;
    emitter.exitCode = code;
    emitter.emit("close", code, null);
  });

  return emitter as unknown as NodeChildProcess.ChildProcess;
}

describe("TtsService pure helpers", () => {
  it("sanitizes markdown, code fences, links, and truncates cleanly", () => {
    expect(sanitizeTextForSpeech("   \n\t  ")).toBe("");
    expect(sanitizeTextForSpeech("```ts\nconst a = 1;\n```")).toBe("Code snippet sent in text.");
    expect(
      sanitizeTextForSpeech(
        "# Summary\nHere is `my_func_name` in [the docs](https://example.com/a?b=1).\n- **Done** *fast* and _cleanly_\n> Note: see https://example.com/raw",
      ),
    ).toBe("Summary Here is my_func_name in the docs. Done fast and cleanly Note: see");

    expect(
      sanitizeTextForSpeech(
        "First sentence ends here. Second sentence continues onward much longer.",
        30,
      ),
    ).toBe("First sentence ends here.");

    const wordTruncated = sanitizeTextForSpeech("alpha bravo charlie delta echo foxtrot", 20);
    expect(wordTruncated.length).toBeLessThanOrEqual(20);
    expect(wordTruncated).toBe("alpha bravo charlie");
  });

  it("detects Indonesian vs English including mixed utterances", () => {
    expect(detectSpeechLanguage("Please check the server logs and verify this fix is done.")).toBe(
      "en",
    );
    expect(
      detectSpeechLanguage("Tolong cek log server ini dan pastikan perbaikan sudah selesai."),
    ).toBe("id");
    expect(
      detectSpeechLanguage("Bro gua udah deploy fix ini ke production, tapi cek lagi ya."),
    ).toBe("id");
    expect(detectSpeechLanguage("Gua lagi debug React component yang error dari kemarin.")).toBe(
      "id",
    );
    expect(detectSpeechLanguage("The PR is ready for review with updated tests.")).toBe("en");
  });

  it("escapes XML special characters and builds Edge SSML", () => {
    expect(escapeXmlForSsml(`Tom & Jerry <"friends"> 'forever'`)).toBe(
      "Tom &amp; Jerry &lt;&quot;friends&quot;&gt; &apos;forever&apos;",
    );
    expect(resolveEdgeVoice("id")).toBe("id-ID-GadisNeural");
    expect(resolveEdgeVoice("en")).toBe("en-US-AndrewNeural");
    expect(resolveEdgeVoice("id", "id-ID-ArdiNeural")).toBe("id-ID-ArdiNeural");

    const ssml = buildEdgeSsml("Halo & selamat <pagi>", "id-ID-GadisNeural", "id");
    expect(ssml).toBe(
      "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='id-ID'><voice name='id-ID-GadisNeural'>Halo &amp; selamat &lt;pagi&gt;</voice></speak>",
    );

    const wsUrl = new URL(buildEdgeTtsWsUrl(1_700_000_123_456, "abc123"));
    expect(wsUrl.searchParams.get("TrustedClientToken")).toBe("6A5AA1D4EAFF4E9FB37E23D68491D6F4");
    expect(wsUrl.searchParams.get("Sec-MS-GEC-Version")).toBe("1-143.0.3650.75");
    expect(wsUrl.searchParams.get("ConnectionId")).toBe("abc123");
    expect(wsUrl.searchParams.get("Sec-MS-GEC")).toMatch(/^[0-9A-F]{64}$/);
    // Same 300s bucket produces identical Sec-MS-GEC; different bucket changes it.
    expect(buildEdgeTtsWsUrl(1_700_000_100_000, "abc123")).toBe(
      buildEdgeTtsWsUrl(1_700_000_123_456, "abc123"),
    );
    expect(buildEdgeTtsWsUrl(1_700_000_400_000, "abc123")).not.toBe(
      buildEdgeTtsWsUrl(1_700_000_123_456, "abc123"),
    );
  });
});

describe("TtsService", () => {
  it.effect("synthesizes speech via Edge WS client and builds speech.config + ssml frames", () =>
    Effect.gen(function* () {
      let socket: MockEdgeWebSocket | undefined;
      const createWebSocket = vi.fn((url: string, headers: Readonly<Record<string, string>>) => {
        expect(url).toContain("TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4");
        expect(url).toContain("Sec-MS-GEC=");
        expect(url).toContain("Sec-MS-GEC-Version=1-143.0.3650.75");
        expect(url).toContain("ConnectionId=");
        expect(headers.Origin).toContain("chrome-extension://");
        expect(headers.Cookie).toMatch(/^muid=[0-9A-F]{32};$/);
        expect(headers["User-Agent"]).toContain("Edg/143.0.0.0");
        socket = new MockEdgeWebSocket();
        queueMicrotask(() => {
          socket?.emit("open");
          socket?.emit("message", buildEdgeAudioFrame(new Uint8Array([1, 2, 3])), true);
          socket?.emit("message", buildEdgeAudioFrame(new Uint8Array([4, 5])), true);
          socket?.emit("message", "X-RequestId:1\r\nPath:turn.end\r\n\r\n{}", false);
        });
        return socket;
      });

      const layer = makeLayerForTest({
        createWebSocket,
        ffmpegPath: "t3code-nonexistent-ffmpeg-in-test",
      });

      const result = yield* Effect.gen(function* () {
        const tts = yield* TtsService;
        return yield* tts.synthesize({
          text: "Halo **bro**, ini sudah *aman*.",
          format: "raw",
        });
      }).pipe(Effect.provide(layer));

      expect(createWebSocket).toHaveBeenCalledTimes(1);
      expect(socket?.sentFrames).toHaveLength(2);
      expect(socket?.sentFrames[0]).toContain("Path:speech.config");
      expect(socket?.sentFrames[1]).toContain("Path:ssml");
      expect(socket?.sentFrames[1]).toContain("id-ID-GadisNeural");
      expect(socket?.sentFrames[1]).toContain("Halo bro, ini sudah aman.");
      expect(result).toEqual({
        bytes: new Uint8Array([1, 2, 3, 4, 5]),
        mimeType: "audio/mpeg",
        fileName: "voice.mp3",
        isOpus: false,
        engine: "edge",
        language: "id",
        voiceId: "id-ID-GadisNeural",
      });
    }),
  );

  it.effect(
    "trips 5-minute Edge circuit breaker on HTTP 429 and cascades to OpenAI BYOK without ffmpeg",
    () =>
      Effect.gen(function* () {
        const createWebSocket = vi.fn(() => {
          const socket = new MockEdgeWebSocket();
          queueMicrotask(() => {
            socket.emit("unexpected-response", {}, { statusCode: 429 });
          });
          return socket;
        });

        const oggPayload = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 10, 20, 30]);
        const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
          expect(init?.method).toBe("POST");
          const headers = init?.headers as Record<string, string>;
          expect(headers.Authorization).toBe("Bearer sk-test-secret");
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          expect(body).toEqual({
            model: "gpt-4o-mini-tts",
            voice: "alloy",
            input: "Your build is green.",
            response_format: "opus",
          });
          return new Response(oggPayload, {
            status: 200,
            headers: { "Content-Type": "audio/ogg" },
          });
        }) as unknown as typeof globalThis.fetch;

        const layer = makeLayerForTest({
          platform: "linux",
          createWebSocket,
          fetch: fetchMock,
          ffmpegPath: "t3code-nonexistent-ffmpeg-in-test",
        });

        yield* Effect.gen(function* () {
          const tts = yield* TtsService;

          // First call hits Edge 429 -> trips circuit -> falls back to OpenAI.
          const first = yield* tts.synthesize({
            text: "Your build is green.",
            openAiApiKey: "sk-test-secret",
          });
          expect(first.engine).toBe("openai");
          expect(first.isOpus).toBe(true);
          expect(first.mimeType).toBe("audio/ogg; codecs=opus");
          expect(first.fileName).toBe("voice.ogg");
          expect(first.bytes).toEqual(oggPayload);
          expect(createWebSocket).toHaveBeenCalledTimes(1);
          expect(fetchMock).toHaveBeenCalledTimes(1);

          // Second call within 5 minutes skips Edge completely due to circuit breaker.
          const second = yield* tts.synthesize({
            text: "Your build is green.",
            openAiApiKey: "sk-test-secret",
          });
          expect(second.engine).toBe("openai");
          expect(createWebSocket).toHaveBeenCalledTimes(1);
          expect(fetchMock).toHaveBeenCalledTimes(2);

          // After 5 minutes, Edge circuit closes and attempts Edge again.
          yield* TestClock.adjust("5 minutes");
          const third = yield* tts.synthesize({
            text: "Your build is green.",
            openAiApiKey: "sk-test-secret",
          });
          expect(third.engine).toBe("openai");
          expect(createWebSocket).toHaveBeenCalledTimes(2);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "uses local-onnx piper when Edge fails and model exists, otherwise cascades to OS",
    () =>
      Effect.gen(function* () {
        const createWebSocket = vi.fn(() => {
          const socket = new MockEdgeWebSocket();
          queueMicrotask(() => {
            socket.emit("unexpected-response", {}, { statusCode: 403 });
          });
          return socket;
        });

        const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3]);
        const spawnSpy = vi.fn<SpawnTtsProcess>((_cmd, _args, _opts) => makeMockChild());

        const withModelLayer = makeLayerForTest({
          platform: "linux",
          stateDir: "/mock/state",
          localBinaryPath: "/usr/local/bin/piper",
          createWebSocket,
          fileExists: async (path) =>
            path === "/mock/state/speech/models/tts/en_US-lessac-medium.onnx",
          readFile: async () => wavBytes,
          removeFile: async () => {},
          spawn: spawnSpy,
        });

        const piperResult = yield* Effect.gen(function* () {
          const tts = yield* TtsService;
          return yield* tts.synthesize({
            text: "The tests are passing.",
            format: "raw",
          });
        }).pipe(Effect.provide(withModelLayer));

        expect(piperResult.engine).toBe("local-onnx");
        expect(piperResult.bytes).toEqual(wavBytes);
        expect(piperResult.mimeType).toBe("audio/wav");
        expect(spawnSpy).toHaveBeenCalledWith(
          "/usr/local/bin/piper",
          expect.arrayContaining([
            "--model",
            "/mock/state/speech/models/tts/en_US-lessac-medium.onnx",
          ]),
          expect.objectContaining({ windowsHide: true }),
        );
      }),
  );

  it.effect("falls back to OS speech on darwin (Damayanti) and win32 (PowerShell env var)", () =>
    Effect.gen(function* () {
      const darwinWavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2]);
      const darwinSpawn = vi.fn<SpawnTtsProcess>((_cmd, args) => {
        if (args[0] === "-v" && args[1] === "?") {
          return makeMockChild({
            stdout: new TextEncoder().encode("Damayanti (Indonesian (Indonesia)) id_ID\n"),
          }) as unknown as NodeChildProcess.ChildProcess;
        }
        return makeMockChild() as unknown as NodeChildProcess.ChildProcess;
      });

      const darwinLayer = makeLayerForTest({
        platform: "darwin",
        createWebSocket: () => {
          const ws = new MockEdgeWebSocket();
          queueMicrotask(() => ws.emit("error", new Error("offline")));
          return ws;
        },
        spawn: darwinSpawn,
        readFile: async () => darwinWavBytes,
        removeFile: async () => {},
      });

      const darwinResult = yield* Effect.gen(function* () {
        const tts = yield* TtsService;
        return yield* tts.synthesize({
          text: "Ini sudah selesai dikerjakan ya.",
          format: "raw",
        });
      }).pipe(Effect.provide(darwinLayer));

      expect(darwinResult.engine).toBe("os");
      expect(darwinResult.voiceId).toBe("Damayanti");
      expect(darwinResult.mimeType).toBe("audio/wav");
      expect(darwinResult.fileName).toBe("voice.wav");
      expect(darwinSpawn).toHaveBeenLastCalledWith(
        "say",
        expect.arrayContaining([
          "-v",
          "Damayanti",
          "--data-format=LEI16@22050",
          "--file-format=WAVE",
          "-f",
          "-",
        ]),
        expect.objectContaining({ windowsHide: true }),
      );

      // Windows PowerShell SAPI uses env vars to avoid injection.
      const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 5]);
      const winSpawn = vi.fn<SpawnTtsProcess>(
        () => makeMockChild() as unknown as NodeChildProcess.ChildProcess,
      );
      const winLayer = makeLayerForTest({
        platform: "win32",
        spawn: winSpawn,
        readFile: async () => wavBytes,
        removeFile: async () => {},
      });

      const dangerousText = `Hello '; Remove-Item -Recurse C:\\ #`;
      const winResult = yield* Effect.gen(function* () {
        const tts = yield* TtsService;
        return yield* tts.synthesize({
          text: dangerousText,
          engine: "os",
          format: "raw",
        });
      }).pipe(Effect.provide(winLayer));

      expect(winResult.engine).toBe("os");
      expect(winResult.mimeType).toBe("audio/wav");
      const [, winArgs, winOpts] = winSpawn.mock.calls[0]!;
      expect(winArgs).toContain("-WindowStyle");
      expect(winArgs).toContain("Hidden");
      expect(winArgs.join(" ")).not.toContain("Remove-Item");
      expect(winOpts.env?.T3_TTS_TEXT).toBe(dangerousText);
    }),
  );

  it.effect(
    "does not crash when ws.terminate emits error on HTTP 403, records clock skew, trips circuit breaker, and falls back to macOS wav",
    () =>
      Effect.gen(function* () {
        const seenUrls: Array<string> = [];
        const createWebSocket = vi.fn((url: string) => {
          seenUrls.push(url);
          const socket = new MockEdgeWebSocket();
          socket.terminate = vi.fn(() => {
            socket.closed = true;
            // Reproduces ws throwing unhandled 'error' if cleanupSocket removes listener before terminate().
            socket.emit(
              "error",
              new Error("WebSocket was closed before the connection was established"),
            );
          });
          queueMicrotask(() => {
            socket.emit(
              "unexpected-response",
              {},
              {
                statusCode: 403,
                headers: { date: "Thu, 01 Jan 1970 00:06:00 GMT" },
              },
            );
          });
          return socket;
        });

        const wavBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 7, 8, 9]);
        const darwinSpawn = vi.fn<SpawnTtsProcess>(
          () => makeMockChild() as unknown as NodeChildProcess.ChildProcess,
        );

        const layer = makeLayerForTest({
          platform: "darwin",
          createWebSocket,
          spawn: darwinSpawn,
          readFile: async () => wavBytes,
          removeFile: async () => {},
          ffmpegPath: "t3code-nonexistent-ffmpeg-in-test",
        });

        yield* Effect.gen(function* () {
          const tts = yield* TtsService;

          const first = yield* tts.synthesize({
            text: "Build finished cleanly.",
            engine: "auto",
            format: "raw",
          });
          expect(first.engine).toBe("os");
          expect(first.mimeType).toBe("audio/wav");
          expect(first.fileName).toBe("voice.wav");
          expect(first.bytes).toEqual(wavBytes);
          expect(createWebSocket).toHaveBeenCalledTimes(1);

          // Circuit breaker skips Edge immediately on the second call.
          const second = yield* tts.synthesize({
            text: "Second message.",
            engine: "auto",
            format: "raw",
          });
          expect(second.engine).toBe("os");
          expect(second.mimeType).toBe("audio/wav");
          expect(createWebSocket).toHaveBeenCalledTimes(1);

          // After circuit cools down, clock skew from the 403 Date header adjusts Sec-MS-GEC.
          yield* TestClock.adjust("5 minutes");
          const third = yield* tts.synthesize({
            text: "Third message.",
            engine: "auto",
            format: "raw",
          });
          expect(third.engine).toBe("os");
          expect(createWebSocket).toHaveBeenCalledTimes(2);
          const gec1 = new URL(seenUrls[0]!).searchParams.get("Sec-MS-GEC");
          const gec2 = new URL(seenUrls[1]!).searchParams.get("Sec-MS-GEC");
          expect(gec1).toBeTruthy();
          expect(gec2).toBeTruthy();
          expect(gec2).not.toBe(gec1);
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect("returns clean TtsError on empty text or failing explicit engine", () =>
    Effect.gen(function* () {
      const layer = makeLayerForTest();
      yield* Effect.gen(function* () {
        const tts = yield* TtsService;

        const emptyRes = yield* tts.synthesize({ text: "   " }).pipe(Effect.result);
        expect(Result.isFailure(emptyRes)).toBe(true);
        if (Result.isFailure(emptyRes)) {
          expect(emptyRes.failure).toBeInstanceOf(TtsError);
          expect(emptyRes.failure.reason).toBe("empty_text");
        }

        const missingKeyRes = yield* tts
          .synthesize({ text: "Hello", engine: "openai" })
          .pipe(Effect.result);
        expect(Result.isFailure(missingKeyRes)).toBe(true);
        if (Result.isFailure(missingKeyRes)) {
          expect(missingKeyRes.failure).toBeInstanceOf(TtsError);
          expect(missingKeyRes.failure.engine).toBe("openai");
          expect(missingKeyRes.failure.reason).toBe("missing_api_key");
        }
      }).pipe(Effect.provide(layer));
    }),
  );
});
