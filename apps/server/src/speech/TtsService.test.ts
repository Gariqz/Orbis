// @effect-diagnostics nodeBuiltinImport:off -- Mock child process and WebSocket fixtures use node:events and node:stream in unit tests.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import type * as NodeChildProcess from "node:child_process";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as TestClock from "effect/testing/TestClock";

import { generateEdgeSecMsGecV2 } from "./edgeDrm.ts";
import {
  buildEdgeSsml,
  buildEdgeTtsWsUrl,
  detectSpeechLanguage,
  escapeXmlForSsml,
  makeLayerForTest,
  resolveEdgeVoice,
  sanitizeTextForSpeech,
  selectDarwinVoice,
  TtsError,
  TtsService,
  wrapPcm16AsWav,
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

  it("escapes XML special characters, generates v2 Sec-MS-GEC, and builds Edge SSML", () => {
    expect(escapeXmlForSsml(`Tom & Jerry <"friends"> 'forever'`)).toBe(
      "Tom &amp; Jerry &lt;&quot;friends&quot;&gt; &apos;forever&apos;",
    );
    expect(resolveEdgeVoice("id")).toBe("id-ID-GadisNeural");
    expect(resolveEdgeVoice("en")).toBe("en-US-AvaMultilingualNeural");
    expect(resolveEdgeVoice("mixed")).toBe("en-US-AvaMultilingualNeural");
    expect(resolveEdgeVoice("id", "id-ID-ArdiNeural")).toBe("id-ID-ArdiNeural");

    expect(buildEdgeSsml("Halo & selamat <pagi>", "id-ID-GadisNeural", "id")).toBe(
      "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='id-ID'><voice name='id-ID-GadisNeural'><prosody rate='+16%'>Halo &amp; selamat &lt;pagi&gt;</prosody></voice></speak>",
    );
    expect(buildEdgeSsml("Hello world", "en-US-AvaMultilingualNeural", "en")).toBe(
      "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='en-US-AvaMultilingualNeural'><prosody rate='+12%'>Hello world</prosody></voice></speak>",
    );
    expect(buildEdgeSsml("Bro gua udah fix bug ini.", "en-US-AvaMultilingualNeural", "mixed")).toBe(
      "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'><voice name='en-US-AvaMultilingualNeural'><prosody rate='+12%'>Bro gua udah fix bug ini.</prosody></voice></speak>",
    );

    // Golden vector verified against Python rany2/edge-tts drm.py generate_sec_ms_gec_v2
    expect(generateEdgeSecMsGecV2(1_700_000_123_000)).toBe(
      "0919602B5750900A-EC9DD394F23CB5635CF62A0E8E24136DCD32B26D10C543B10082E482D7516397",
    );
    expect(generateEdgeSecMsGecV2(1_700_000_400_000)).toBe(
      "73C7C85FE76CF347-452672184D494A9F80E179C2FBFEE2E98480C4D4AAFC1F4A577E43B023BEEEC9",
    );
    // Same 300s bucket produces identical token; next bucket changes it.
    expect(generateEdgeSecMsGecV2(1_700_000_100_000)).toBe(
      generateEdgeSecMsGecV2(1_700_000_123_456),
    );
    expect(generateEdgeSecMsGecV2(1_700_000_400_000)).not.toBe(
      generateEdgeSecMsGecV2(1_700_000_123_456),
    );

    const wsUrl = new URL(buildEdgeTtsWsUrl(1_700_000_123_456, "abc123"));
    expect(wsUrl.searchParams.get("TrustedClientToken")).toBe("6A5AA1D4EAFF4E9FB37E23D68491D6F4");
    expect(wsUrl.searchParams.get("Sec-MS-GEC-Version")).toBe("2-143.0.3650.75");
    expect(wsUrl.searchParams.get("ConnectionId")).toBe("abc123");
    expect(wsUrl.searchParams.get("Sec-MS-GEC")).toMatch(/^[0-9A-F]{16}-[0-9A-F]{64}$/);
    expect(buildEdgeTtsWsUrl(1_700_000_100_000, "abc123")).toBe(
      buildEdgeTtsWsUrl(1_700_000_123_456, "abc123"),
    );
    expect(buildEdgeTtsWsUrl(1_700_000_400_000, "abc123")).not.toBe(
      buildEdgeTtsWsUrl(1_700_000_123_456, "abc123"),
    );
  });

  it("wraps PCM16 mono bytes in a valid 44-byte RIFF/WAVE header and selects best macOS voice", () => {
    const pcm = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
    const wav = wrapPcm16AsWav(pcm, 24_000, 1);
    expect(wav.byteLength).toBe(48);
    expect(new TextDecoder().decode(wav.subarray(0, 4))).toBe("RIFF");
    expect(new TextDecoder().decode(wav.subarray(8, 16))).toBe("WAVEfmt ");
    expect(new TextDecoder().decode(wav.subarray(36, 40))).toBe("data");
    const view = new DataView(wav.buffer, wav.byteOffset, wav.byteLength);
    expect(view.getUint32(4, true)).toBe(40);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(24_000);
    expect(view.getUint32(28, true)).toBe(48_000);
    expect(view.getUint16(32, true)).toBe(2);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(4);
    expect(wav.subarray(44)).toEqual(pcm);

    const sampleVoices = [
      "Damayanti (Indonesian (Indonesia)) id_ID    # Halo",
      "Damayanti (Enhanced) id_ID                  # Halo",
      "Samantha (English (US)) en_US               # Hello",
      "Ava (Premium)       en_US                   # Hello",
      "Zoe (Siri)          en_US                   # Hello",
    ].join("\n");
    expect(selectDarwinVoice(sampleVoices, "id")).toBe("Damayanti (Enhanced)");
    expect(selectDarwinVoice(sampleVoices, "en")).toBe("Zoe (Siri)");
    expect(selectDarwinVoice(sampleVoices, "en", "Daniel")).toBe("Daniel");
    expect(
      selectDarwinVoice(
        "Samantha (English (US)) en_US\nDamayanti (Indonesian (Indonesia)) id_ID",
        "en",
      ),
    ).toBe("Samantha");
    expect(
      selectDarwinVoice(
        "Samantha (English (US)) en_US\nDamayanti (Indonesian (Indonesia)) id_ID",
        "id",
      ),
    ).toBe("Damayanti");
  });
});

describe("TtsService", () => {
  it.effect("synthesizes speech via Edge WS client and builds speech.config + ssml frames", () =>
    Effect.gen(function* () {
      let socket: MockEdgeWebSocket | undefined;
      const createWebSocket = vi.fn((url: string, headers: Readonly<Record<string, string>>) => {
        expect(url).toContain("TrustedClientToken=6A5AA1D4EAFF4E9FB37E23D68491D6F4");
        expect(url).toContain("Sec-MS-GEC=");
        expect(url).toContain("Sec-MS-GEC-Version=2-143.0.3650.75");
        expect(url).toContain("ConnectionId=");
        expect(headers.Origin).toContain("chrome-extension://");
        expect(headers["Accept-Language"]).toBe("en-US,en;q=0.9");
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
      expect(socket?.sentFrames[1]).toContain(
        "<prosody rate='+16%'>Halo bro, ini sudah aman.</prosody>",
      );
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
    "selects en-US-AvaMultilingualNeural (+12%) for mixed Indonesian+English text and respects explicit voiceId override",
    () =>
      Effect.gen(function* () {
        const sentSsml: Array<string> = [];
        const createWebSocket = vi.fn(() => {
          const socket = new MockEdgeWebSocket();
          const origSend = socket.send;
          socket.send = vi.fn((data: string) => {
            origSend(data);
            if (data.includes("Path:ssml")) {
              sentSsml.push(data);
            }
          });
          queueMicrotask(() => {
            socket.emit("open");
            socket.emit("message", buildEdgeAudioFrame(new Uint8Array([1, 2, 3])), true);
            socket.emit("message", "X-RequestId:1\r\nPath:turn.end\r\n\r\n{}", false);
          });
          return socket;
        });

        const layer = makeLayerForTest({
          createWebSocket,
          ffmpegPath: "t3code-nonexistent-ffmpeg-in-test",
        });

        yield* Effect.gen(function* () {
          const tts = yield* TtsService;

          const mixed = yield* tts.synthesize({
            text: "Gua udah fix bug di React component ini dan check tests.",
            format: "raw",
          });
          expect(mixed.voiceId).toBe("en-US-AvaMultilingualNeural");
          expect(sentSsml[0]).toContain("en-US-AvaMultilingualNeural");
          expect(sentSsml[0]).toContain("<prosody rate='+12%'>");

          const overridden = yield* tts.synthesize({
            text: "Halo ini teks Indonesia.",
            language: "id",
            voiceId: "id-ID-ArdiNeural",
            format: "raw",
          });
          expect(overridden.voiceId).toBe("id-ID-ArdiNeural");
          expect(sentSsml[1]).toContain("id-ID-ArdiNeural");
        }).pipe(Effect.provide(layer));
      }),
  );

  it.effect(
    "prefers OpenAI BYOK first in auto cascade (mp3 for raw, opus for ogg-opus) and supports Gemini TTS with 3-minute circuit breaker falling back to Edge v2",
    () =>
      Effect.gen(function* () {
        let edgeCalls = 0;
        const createWebSocket = vi.fn(() => {
          edgeCalls += 1;
          const socket = new MockEdgeWebSocket();
          queueMicrotask(() => {
            socket.emit("open");
            socket.emit("message", buildEdgeAudioFrame(new Uint8Array([9, 8, 7])), true);
            socket.emit("message", "X-RequestId:1\r\nPath:turn.end\r\n\r\n{}", false);
          });
          return socket;
        });

        const mp3Payload = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]);
        const oggPayload = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 10, 20, 30]);
        const pcm24k = new Uint8Array([0x10, 0x00, 0xf0, 0xff]);
        let geminiStatus = 200;
        let geminiCalls = 0;

        const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
          const url = String(input);
          expect(init?.method).toBe("POST");
          const headers = init?.headers as Record<string, string>;

          if (url.includes("api.openai.com")) {
            expect(headers.Authorization).toBe("Bearer sk-test-secret");
            const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
            expect(body).toEqual({
              model: "gpt-4o-mini-tts",
              voice: "coral",
              input: "Your build is green.",
              response_format: body.response_format,
              instructions:
                "Speak warmly, naturally, and at a crisp conversational pace like a helpful human assistant.",
              speed: 1.08,
            });
            if (body.response_format === "mp3") {
              return new Response(mp3Payload, {
                status: 200,
                headers: { "Content-Type": "audio/mpeg" },
              });
            }
            return new Response(oggPayload, {
              status: 200,
              headers: { "Content-Type": "audio/ogg" },
            });
          }

          geminiCalls += 1;
          expect(url).toContain("gemini-2.5-flash-preview-tts:generateContent");
          expect(headers["x-goog-api-key"]).toBe("AIza-test-key");
          const body = JSON.parse(String(init?.body)) as {
            generationConfig?: {
              speechConfig?: { voiceConfig?: { prebuiltVoiceConfig?: { voiceName?: string } } };
            };
          };
          expect(
            body.generationConfig?.speechConfig?.voiceConfig?.prebuiltVoiceConfig?.voiceName,
          ).toBe("Aoede");
          if (geminiStatus !== 200) {
            return new Response("quota exceeded", { status: geminiStatus });
          }
          return new Response(
            JSON.stringify({
              candidates: [
                {
                  content: {
                    parts: [
                      {
                        inlineData: {
                          mimeType: "audio/L16;rate=24000",
                          data: Buffer.from(pcm24k).toString("base64"),
                        },
                      },
                    ],
                  },
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }) as unknown as typeof globalThis.fetch;

        const layer = makeLayerForTest({
          platform: "linux",
          createWebSocket,
          fetch: fetchMock,
          ffmpegPath: "t3code-nonexistent-ffmpeg-in-test",
        });

        yield* Effect.gen(function* () {
          const tts = yield* TtsService;

          // 1. OpenAI runs first in auto cascade without touching Edge or Gemini.
          const openAiRaw = yield* tts.synthesize({
            text: "Your build is green.",
            openAiApiKey: "sk-test-secret",
            geminiApiKey: "AIza-test-key",
            format: "raw",
          });
          expect(openAiRaw).toEqual({
            bytes: mp3Payload,
            mimeType: "audio/mpeg",
            fileName: "voice.mp3",
            isOpus: false,
            engine: "openai",
            language: "en",
            voiceId: "coral",
          });
          expect(edgeCalls).toBe(0);
          expect(geminiCalls).toBe(0);

          const openAiOpus = yield* tts.synthesize({
            text: "Your build is green.",
            openAiApiKey: "sk-test-secret",
          });
          expect(openAiOpus).toEqual({
            bytes: oggPayload,
            mimeType: "audio/ogg; codecs=opus",
            fileName: "voice.ogg",
            isOpus: true,
            engine: "openai",
            language: "en",
            voiceId: "coral",
          });

          // 2. Gemini runs second when only geminiApiKey is provided, wrapping L16 24kHz PCM as WAV.
          const geminiOk = yield* tts.synthesize({
            text: "Your build is green.",
            geminiApiKey: "AIza-test-key",
            format: "raw",
          });
          expect(geminiOk.engine).toBe("gemini");
          expect(geminiOk.voiceId).toBe("Aoede");
          expect(geminiOk.mimeType).toBe("audio/wav");
          expect(geminiOk.fileName).toBe("voice.wav");
          expect(geminiOk.isOpus).toBe(false);
          expect(geminiOk.bytes).toEqual(wrapPcm16AsWav(pcm24k, 24_000, 1));
          expect(geminiCalls).toBe(1);
          expect(edgeCalls).toBe(0);

          // 3. Gemini HTTP 429 trips 3-minute circuit breaker and falls back cleanly to Edge v2.
          geminiStatus = 429;
          const fallback1 = yield* tts.synthesize({
            text: "Your build is green.",
            geminiApiKey: "AIza-test-key",
            format: "raw",
          });
          expect(fallback1.engine).toBe("edge");
          expect(geminiCalls).toBe(2);
          expect(edgeCalls).toBe(1);

          // 4. Within 3 minutes, Gemini is skipped immediately via circuit breaker.
          const fallback2 = yield* tts.synthesize({
            text: "Your build is green.",
            geminiApiKey: "AIza-test-key",
            format: "raw",
          });
          expect(fallback2.engine).toBe("edge");
          expect(geminiCalls).toBe(2);
          expect(edgeCalls).toBe(2);

          // 5. After 3 minutes, Gemini circuit closes and succeeds again.
          yield* TestClock.adjust("3 minutes");
          geminiStatus = 200;
          const recovered = yield* tts.synthesize({
            text: "Your build is green.",
            geminiApiKey: "AIza-test-key",
            format: "raw",
          });
          expect(recovered.engine).toBe("gemini");
          expect(geminiCalls).toBe(3);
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
          "-r",
          "212",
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
      expect(winArgs.join(" ")).toContain("$s.Rate = 2;");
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
