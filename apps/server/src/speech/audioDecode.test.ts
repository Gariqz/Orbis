// @effect-diagnostics nodeBuiltinImport:off -- Mock child process streams use node:events and node:stream in unit tests.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import type * as NodeChildProcess from "node:child_process";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  AudioDecodeError,
  decodeAudioTo16kMonoFloat32Pcm,
  MAX_AUDIO_DECODE_INPUT_BYTES,
  type SpawnAudioDecoder,
} from "./audioDecode.ts";
import { decodeSpeechPcm } from "./SpeechService.ts";

function buildPcm16Wav(input: {
  readonly sampleRate: number;
  readonly channels: number;
  readonly samples: ReadonlyArray<number>;
  readonly audioFormat?: number;
  readonly bitsPerSample?: number;
  readonly extraChunkBeforeData?: boolean;
}): Uint8Array {
  const bitsPerSample = input.bitsPerSample ?? 16;
  const audioFormat = input.audioFormat ?? 1;
  const bytesPerSample = Math.ceil(bitsPerSample / 8);
  const dataBytes = input.samples.length * bytesPerSample;
  const junkChunkBytes = input.extraChunkBeforeData ? 12 : 0;
  const totalBytes = 12 + 24 + junkChunkBytes + 8 + dataBytes;
  const buffer = new ArrayBuffer(totalBytes);
  const view = new DataView(buffer);
  const writeTag = (offset: number, tag: string) => {
    for (let i = 0; i < 4; i += 1) {
      view.setUint8(offset + i, tag.charCodeAt(i));
    }
  };

  let cursor = 0;
  writeTag(cursor, "RIFF");
  view.setUint32(cursor + 4, totalBytes - 8, true);
  writeTag(cursor + 8, "WAVE");
  cursor += 12;

  writeTag(cursor, "fmt ");
  view.setUint32(cursor + 4, 16, true);
  view.setUint16(cursor + 8, audioFormat, true);
  view.setUint16(cursor + 10, input.channels, true);
  view.setUint32(cursor + 12, input.sampleRate, true);
  view.setUint32(cursor + 16, input.sampleRate * input.channels * bytesPerSample, true);
  view.setUint16(cursor + 20, input.channels * bytesPerSample, true);
  view.setUint16(cursor + 22, bitsPerSample, true);
  cursor += 24;

  if (input.extraChunkBeforeData) {
    writeTag(cursor, "JUNK");
    view.setUint32(cursor + 4, 4, true);
    view.setUint32(cursor + 8, 0, true);
    cursor += 12;
  }

  writeTag(cursor, "data");
  view.setUint32(cursor + 4, dataBytes, true);
  cursor += 8;

  for (let i = 0; i < input.samples.length; i += 1) {
    view.setInt16(cursor + i * 2, input.samples[i]!, true);
  }
  return new Uint8Array(buffer);
}

describe("audioDecode", () => {
  it.effect("decodes 16-bit mono 16 kHz RIFF/WAV natively without external binaries", () =>
    Effect.gen(function* () {
      const wav = buildPcm16Wav({
        sampleRate: 16_000,
        channels: 1,
        samples: [0, 16_384, -16_384, 32_767, -32_768],
      });
      const pcmBytes = yield* decodeAudioTo16kMonoFloat32Pcm(wav, "audio/wav");
      const floatSamples = decodeSpeechPcm(pcmBytes);
      expect(floatSamples).toHaveLength(5);
      expect(floatSamples[0]).toBeCloseTo(0, 5);
      expect(floatSamples[1]).toBeCloseTo(0.5, 4);
      expect(floatSamples[2]).toBeCloseTo(-0.5, 4);
      expect(floatSamples[3]).toBeCloseTo(32_767 / 32_768, 4);
      expect(floatSamples[4]).toBeCloseTo(-1, 5);
    }),
  );

  it.effect("downmixes stereo and linearly resamples 32 kHz WAV to 16 kHz mono Float32", () =>
    Effect.gen(function* () {
      // 4 stereo frames at 32 kHz -> 2 mono frames at 16 kHz.
      const wav = buildPcm16Wav({
        sampleRate: 32_000,
        channels: 2,
        extraChunkBeforeData: true,
        samples: [
          16_384,
          0, // frame 0 avg = 0.25
          0,
          0, // frame 1 avg = 0
          -16_384,
          -16_384, // frame 2 avg = -0.5
          0,
          0, // frame 3 avg = 0
        ],
      });
      const pcmBytes = yield* decodeAudioTo16kMonoFloat32Pcm(wav);
      const floatSamples = decodeSpeechPcm(pcmBytes);
      expect(floatSamples).toHaveLength(2);
      expect(floatSamples[0]).toBeCloseTo(0.25, 4);
      expect(floatSamples[1]).toBeCloseTo(-0.5, 4);
    }),
  );

  it.effect("rejects empty, oversized (> 15 MiB), >5-min WAV, and corrupt WAV payloads", () =>
    Effect.gen(function* () {
      const emptyErr = yield* Effect.flip(decodeAudioTo16kMonoFloat32Pcm(new Uint8Array(0)));
      expect(emptyErr).toBeInstanceOf(AudioDecodeError);
      expect(emptyErr.reason).toBe("empty");

      const tooBig = new Uint8Array(MAX_AUDIO_DECODE_INPUT_BYTES + 1);
      const sizeErr = yield* Effect.flip(decodeAudioTo16kMonoFloat32Pcm(tooBig, "audio/ogg"));
      expect(sizeErr.reason).toBe("input_too_large");

      const badWav = yield* Effect.flip(
        decodeAudioTo16kMonoFloat32Pcm(new Uint8Array([1, 2, 3, 4]), "audio/wav"),
      );
      expect(badWav.reason).toBe("invalid_wav");

      const nonPcmWav = buildPcm16Wav({
        sampleRate: 16_000,
        channels: 1,
        audioFormat: 3,
        samples: [0, 1],
      });
      const formatErr = yield* Effect.flip(decodeAudioTo16kMonoFloat32Pcm(nonPcmWav, "audio/wav"));
      expect(formatErr.reason).toBe("invalid_wav");

      const nonAudioErr = yield* Effect.flip(
        decodeAudioTo16kMonoFloat32Pcm(new Uint8Array([1, 2, 3, 4]), "image/png"),
      );
      expect(nonAudioErr.reason).toBe("unsupported_format");
    }),
  );

  it.effect("rejects decoded WAV output exceeding MAX_SPEECH_BYTES", () =>
    Effect.gen(function* () {
      // 8 kHz 16-bit mono WAV at 5 MiB (2,621,440 frames) resamples 2x to > 5 min at 16 kHz (> 19.2 MB f32le).
      const framesAt8k = 2_500_000;
      const wav = buildPcm16Wav({
        sampleRate: 8_000,
        channels: 1,
        samples: new Array<number>(framesAt8k).fill(0),
      });
      const err = yield* Effect.flip(decodeAudioTo16kMonoFloat32Pcm(wav, "audio/wav"));
      expect(err.reason).toBe("output_too_large");
    }),
  );

  it.effect("returns clean AudioDecodeError when ffmpeg binary is missing", () =>
    Effect.gen(function* () {
      const fakeOgg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]);
      const err = yield* Effect.flip(
        decodeAudioTo16kMonoFloat32Pcm(fakeOgg, "audio/ogg", {
          ffmpegCommand: "t3code-nonexistent-ffmpeg-binary-check",
        }),
      );
      expect(err).toBeInstanceOf(AudioDecodeError);
      expect(err.reason).toBe("ffmpeg_missing");
      expect(err.message.toLowerCase()).toContain("ffmpeg");
    }),
  );

  it.effect("spawns ffmpeg with windowsHide, clamps f32le output, and enforces 20s timeout", () =>
    Effect.gen(function* () {
      const makeMockChild = () => {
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
        emitter.kill = vi.fn(() => {
          emitter.signalCode = "SIGKILL";
          return true;
        });
        return emitter;
      };

      const child1 = makeMockChild();
      const spawnSpy = vi.fn<SpawnAudioDecoder>((_cmd) => {
        queueMicrotask(() => {
          const out = new Float32Array([0.5, 1.05, -1.05]);
          child1.stdout.end(Buffer.from(out.buffer));
          child1.exitCode = 0;
          child1.emit("close", 0, null);
        });
        return child1 as unknown as NodeChildProcess.ChildProcess;
      });

      const fakeOgg = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]);
      const pcmBytes = yield* decodeAudioTo16kMonoFloat32Pcm(fakeOgg, "audio/ogg; codecs=opus", {
        spawn: spawnSpy,
      });
      expect(spawnSpy).toHaveBeenCalledWith(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          "pipe:0",
          "-ac",
          "1",
          "-ar",
          "16000",
          "-f",
          "f32le",
          "pipe:1",
        ],
        expect.objectContaining({ windowsHide: true }),
      );
      const samples = decodeSpeechPcm(pcmBytes);
      expect(samples[0]).toBeCloseTo(0.5, 5);
      expect(samples[1]).toBe(1);
      expect(samples[2]).toBe(-1);

      // Hang child -> 20s strict timeout terminates child and returns ffmpeg_timeout.
      const child2 = makeMockChild();
      const hangSpawn = vi.fn<SpawnAudioDecoder>(
        () => child2 as unknown as NodeChildProcess.ChildProcess,
      );
      const fiber = yield* decodeAudioTo16kMonoFloat32Pcm(fakeOgg, "audio/mp4", {
        spawn: hangSpawn,
      }).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("20 seconds");
      const exit = yield* Fiber.await(fiber);
      expect(Exit.isFailure(exit)).toBe(true);
      if (Exit.isFailure(exit)) {
        const err = Cause.squash(exit.cause);
        expect(err).toBeInstanceOf(AudioDecodeError);
        expect((err as AudioDecodeError).reason).toBe("ffmpeg_timeout");
      }
      expect(child2.kill).toHaveBeenCalledWith("SIGKILL");
    }),
  );
});
