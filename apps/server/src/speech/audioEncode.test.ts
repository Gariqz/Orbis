// @effect-diagnostics nodeBuiltinImport:off -- Mock child process streams use node:events and node:stream in unit tests.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import type * as NodeChildProcess from "node:child_process";
import { describe, expect, it, vi } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import {
  encodeAudioToOggOpus,
  isOggStream,
  MAX_TTS_AUDIO_BYTES,
  type SpawnAudioEncoder,
} from "./audioEncode.ts";

function makeMockChild() {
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
}

describe("audioEncode", () => {
  it("detects OggS magic bytes via isOggStream", () => {
    expect(isOggStream(new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0x00]))).toBe(true);
    expect(isOggStream(new Uint8Array([0x4f, 0x67, 0x67]))).toBe(false);
    expect(isOggStream(new Uint8Array([0x49, 0x44, 0x33, 0x04]))).toBe(false);
    expect(isOggStream(new Uint8Array(0))).toBe(false);
  });

  it("exports 10 MiB MAX_TTS_AUDIO_BYTES constant", () => {
    expect(MAX_TTS_AUDIO_BYTES).toBe(10 * 1024 * 1024);
  });

  it.effect("returns empty input unchanged without spawning ffmpeg", () =>
    Effect.gen(function* () {
      const spawnSpy = vi.fn<SpawnAudioEncoder>();
      const empty = new Uint8Array(0);
      const result = yield* encodeAudioToOggOpus(empty, "audio/wav", { spawn: spawnSpy });
      expect(spawnSpy).not.toHaveBeenCalled();
      expect(result).toEqual({
        bytes: empty,
        mimeType: "audio/wav",
        isOpus: false,
      });

      const defaultMimeResult = yield* encodeAudioToOggOpus(empty, undefined, { spawn: spawnSpy });
      expect(defaultMimeResult.mimeType).toBe("audio/mpeg");
      expect(defaultMimeResult.isOpus).toBe(false);
    }),
  );

  it.effect("passes through Ogg/Opus payloads directly with zero spawn", () =>
    Effect.gen(function* () {
      const spawnSpy = vi.fn<SpawnAudioEncoder>();
      const oggBytes = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 1, 2, 3, 4]);
      const result = yield* encodeAudioToOggOpus(oggBytes, "audio/ogg", { spawn: spawnSpy });
      expect(spawnSpy).not.toHaveBeenCalled();
      expect(result).toEqual({
        bytes: oggBytes,
        mimeType: "audio/ogg; codecs=opus",
        isOpus: true,
      });
    }),
  );

  it.effect("falls back gracefully when ffmpeg binary is missing (ENOENT)", () =>
    Effect.gen(function* () {
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 1, 2, 3]);
      const result = yield* encodeAudioToOggOpus(mp3Bytes, "audio/mpeg", {
        ffmpegPath: "t3code-nonexistent-ffmpeg-encode-check",
      });
      expect(result).toEqual({
        bytes: mp3Bytes,
        mimeType: "audio/mpeg",
        isOpus: false,
      });
    }),
  );

  it.effect("spawns ffmpeg with Opus encoding args and handles failure and timeout fallbacks", () =>
    Effect.gen(function* () {
      const inputBytes = new Uint8Array([0x52, 0x49, 0x46, 0x46, 9, 8, 7]);
      const encodedOut = new Uint8Array([0x4f, 0x67, 0x67, 0x53, 0xaa, 0xbb]);

      const child1 = makeMockChild();
      const spawnOk = vi.fn<SpawnAudioEncoder>((_cmd) => {
        queueMicrotask(() => {
          child1.stdout.end(encodedOut);
          child1.exitCode = 0;
          child1.emit("close", 0, null);
        });
        return child1 as unknown as NodeChildProcess.ChildProcess;
      });

      const okResult = yield* encodeAudioToOggOpus(inputBytes, "audio/aiff", { spawn: spawnOk });
      expect(spawnOk).toHaveBeenCalledWith(
        "ffmpeg",
        [
          "-hide_banner",
          "-loglevel",
          "error",
          "-i",
          "pipe:0",
          "-c:a",
          "libopus",
          "-b:a",
          "32k",
          "-ar",
          "48000",
          "-ac",
          "1",
          "-vbr",
          "on",
          "-application",
          "voip",
          "-f",
          "ogg",
          "pipe:1",
        ],
        expect.objectContaining({ windowsHide: true }),
      );
      expect(okResult.mimeType).toBe("audio/ogg; codecs=opus");
      expect(okResult.isOpus).toBe(true);
      expect(okResult.bytes).toEqual(encodedOut);

      // Non-zero exit falls back gracefully to original input.
      const childErr = makeMockChild();
      const spawnErr = vi.fn<SpawnAudioEncoder>(() => {
        queueMicrotask(() => {
          childErr.stderr.end("codec error");
          childErr.exitCode = 1;
          childErr.emit("close", 1, null);
        });
        return childErr as unknown as NodeChildProcess.ChildProcess;
      });
      const errFallback = yield* encodeAudioToOggOpus(inputBytes, "audio/aiff", {
        spawn: spawnErr,
      });
      expect(errFallback).toEqual({
        bytes: inputBytes,
        mimeType: "audio/aiff",
        isOpus: false,
      });

      // Hung ffmpeg hits timeout, kills child, and falls back gracefully.
      const childHang = makeMockChild();
      const spawnHang = vi.fn<SpawnAudioEncoder>(
        () => childHang as unknown as NodeChildProcess.ChildProcess,
      );
      const fiber = yield* encodeAudioToOggOpus(inputBytes, "audio/wav", {
        spawn: spawnHang,
      }).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      yield* TestClock.adjust("20 seconds");
      const timeoutFallback = yield* Fiber.join(fiber);
      expect(childHang.kill).toHaveBeenCalledWith("SIGKILL");
      expect(timeoutFallback).toEqual({
        bytes: inputBytes,
        mimeType: "audio/wav",
        isOpus: false,
      });
    }),
  );
});
