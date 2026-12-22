// @effect-diagnostics-next-line nodeBuiltinImport:off -- Spawns ffmpeg to transcode compressed voice notes into 16 kHz mono Float32 PCM.
import * as NodeChildProcess from "node:child_process";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { MAX_SPEECH_BYTES } from "./SpeechService.ts";

export const MAX_AUDIO_DECODE_INPUT_BYTES = 15 * 1024 * 1024;
const TARGET_SAMPLE_RATE = 16_000;
const FFMPEG_TIMEOUT_MS = 20_000;
const MAX_FFMPEG_STDERR_BYTES = 4 * 1024;

const FFMPEG_ARGS = [
  "-hide_banner",
  "-loglevel",
  "error",
  "-i",
  "pipe:0",
  "-ac",
  "1",
  "-ar",
  String(TARGET_SAMPLE_RATE),
  "-f",
  "f32le",
  "pipe:1",
] as const;

const WAV_MIME_TYPES = new Set(["audio/wav", "audio/x-wav", "audio/wave", "audio/vnd.wave"]);

const FFMPEG_MIME_TYPES = new Set([
  "audio/ogg",
  "audio/opus",
  "application/ogg",
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
  "audio/webm",
  "video/webm",
  "audio/mpeg",
  "audio/mp3",
  "audio/flac",
  "audio/x-flac",
  "audio/amr",
  "audio/3gpp",
  "application/octet-stream",
]);

export type AudioDecodeErrorReason =
  | "empty"
  | "input_too_large"
  | "output_too_large"
  | "invalid_wav"
  | "unsupported_format"
  | "ffmpeg_missing"
  | "ffmpeg_timeout"
  | "ffmpeg_failed";

export class AudioDecodeError extends Schema.TaggedError<AudioDecodeError>()("AudioDecodeError", {
  reason: Schema.Literals([
    "empty",
    "input_too_large",
    "output_too_large",
    "invalid_wav",
    "unsupported_format",
    "ffmpeg_missing",
    "ffmpeg_timeout",
    "ffmpeg_failed",
  ]),
  message: Schema.String,
}) {}

export type SpawnAudioDecoder = (
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnOptions,
) => NodeChildProcess.ChildProcess;

export interface DecodeAudioOptions {
  readonly ffmpegCommand?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly spawn?: SpawnAudioDecoder | undefined;
}

function normalizeMimeType(mimeType: string | undefined): string {
  if (!mimeType) return "";
  return mimeType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function readAsciiTag(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset]!,
    bytes[offset + 1]!,
    bytes[offset + 2]!,
    bytes[offset + 3]!,
  );
}

function hasRiffWaveHeader(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 && readAsciiTag(bytes, 0) === "RIFF" && readAsciiTag(bytes, 8) === "WAVE"
  );
}

function clampUnit(sample: number): number {
  if (!Number.isFinite(sample)) return 0;
  if (sample < -1) return -1;
  if (sample > 1) return 1;
  return sample;
}

function decodeRiffWav(bytes: Uint8Array): EitherWav {
  if (!hasRiffWaveHeader(bytes)) {
    return {
      ok: false,
      error: new AudioDecodeError({
        reason: "invalid_wav",
        message: "Invalid RIFF/WAVE audio header.",
      }),
    };
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let audioFormat: number | null = null;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataLength = 0;

  let offset = 12;
  while (offset + 8 <= bytes.byteLength) {
    const chunkId = readAsciiTag(bytes, offset);
    const chunkSize = view.getUint32(offset + 4, true);
    const payloadOffset = offset + 8;
    const availableSize = Math.min(chunkSize, bytes.byteLength - payloadOffset);

    if (chunkId === "fmt " && availableSize >= 16) {
      audioFormat = view.getUint16(payloadOffset, true);
      numChannels = view.getUint16(payloadOffset + 2, true);
      sampleRate = view.getUint32(payloadOffset + 4, true);
      bitsPerSample = view.getUint16(payloadOffset + 14, true);
    } else if (chunkId === "data") {
      dataOffset = payloadOffset;
      dataLength = availableSize;
    }

    const paddedSize = chunkSize + (chunkSize & 1);
    const nextOffset = payloadOffset + paddedSize;
    if (nextOffset <= offset) break;
    offset = nextOffset;
  }

  if (audioFormat === null || dataOffset < 0) {
    return {
      ok: false,
      error: new AudioDecodeError({
        reason: "invalid_wav",
        message: "WAV file is missing required fmt or data chunks.",
      }),
    };
  }

  if (audioFormat !== 1 || bitsPerSample !== 16) {
    return {
      ok: false,
      error: new AudioDecodeError({
        reason: "invalid_wav",
        message: `Unsupported WAV encoding (format=${audioFormat}, bitsPerSample=${bitsPerSample}). Only 16-bit PCM WAV is supported natively.`,
      }),
    };
  }

  if (numChannels < 1 || numChannels > 8 || sampleRate < 1000 || sampleRate > 384_000) {
    return {
      ok: false,
      error: new AudioDecodeError({
        reason: "invalid_wav",
        message: `Unsupported WAV stream parameters (channels=${numChannels}, sampleRate=${sampleRate}).`,
      }),
    };
  }

  const bytesPerFrame = numChannels * 2;
  const frameCount = Math.floor(dataLength / bytesPerFrame);
  if (frameCount === 0) {
    return {
      ok: false,
      error: new AudioDecodeError({
        reason: "empty",
        message: "WAV audio contains no PCM samples.",
      }),
    };
  }

  const outFrames =
    sampleRate === TARGET_SAMPLE_RATE
      ? frameCount
      : Math.max(1, Math.round((frameCount * TARGET_SAMPLE_RATE) / sampleRate));
  const outByteLength = outFrames * Float32Array.BYTES_PER_ELEMENT;
  if (outByteLength > MAX_SPEECH_BYTES) {
    return {
      ok: false,
      error: new AudioDecodeError({
        reason: "output_too_large",
        message: "Decoded audio exceeds the 5-minute speech duration limit.",
      }),
    };
  }

  const mono = new Float32Array(frameCount);
  const scale = 1 / (numChannels * 32768);
  for (let frame = 0; frame < frameCount; frame += 1) {
    const base = dataOffset + frame * bytesPerFrame;
    let sum = 0;
    for (let ch = 0; ch < numChannels; ch += 1) {
      sum += view.getInt16(base + ch * 2, true);
    }
    mono[frame] = clampUnit(sum * scale);
  }

  const outBytes = new Uint8Array(outByteLength);
  const outView = new DataView(outBytes.buffer, outBytes.byteOffset, outBytes.byteLength);
  if (sampleRate === TARGET_SAMPLE_RATE) {
    for (let i = 0; i < outFrames; i += 1) {
      outView.setFloat32(i * 4, mono[i]!, true);
    }
  } else {
    const ratio = sampleRate / TARGET_SAMPLE_RATE;
    for (let i = 0; i < outFrames; i += 1) {
      const srcPos = i * ratio;
      const idx0 = Math.min(frameCount - 1, Math.floor(srcPos));
      const idx1 = Math.min(frameCount - 1, idx0 + 1);
      const frac = srcPos - idx0;
      const sample = mono[idx0]! * (1 - frac) + mono[idx1]! * frac;
      outView.setFloat32(i * 4, clampUnit(sample), true);
    }
  }

  return { ok: true, pcmBytes: outBytes };
}

type EitherWav =
  | { readonly ok: true; readonly pcmBytes: Uint8Array }
  | { readonly ok: false; readonly error: AudioDecodeError };

function sanitizeDecodedF32Le(bytes: Uint8Array): Uint8Array {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sampleCount = Math.floor(bytes.byteLength / 4);
  for (let i = 0; i < sampleCount; i += 1) {
    const offset = i * 4;
    const sample = view.getFloat32(offset, true);
    const clamped = clampUnit(sample);
    if (clamped !== sample || Number.isNaN(sample)) {
      view.setFloat32(offset, clamped, true);
    }
  }
  return bytes;
}

function decodeViaFfmpeg(
  bytes: Uint8Array,
  options: DecodeAudioOptions | undefined,
): Effect.Effect<Uint8Array, AudioDecodeError> {
  const command = options?.ffmpegCommand?.trim() || "ffmpeg";
  const timeoutMs = options?.timeoutMs ?? FFMPEG_TIMEOUT_MS;
  const spawnFn: SpawnAudioDecoder = options?.spawn ?? NodeChildProcess.spawn;

  const spawnEffect = Effect.callback<Uint8Array, AudioDecodeError>((resume) => {
    let settled = false;
    let totalStdout = 0;
    const stdoutChunks: Array<Uint8Array> = [];
    let stderrText = "";

    let child: NodeChildProcess.ChildProcess;
    try {
      child = spawnFn(command, FFMPEG_ARGS, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException | undefined)?.code;
      resume(
        Effect.fail(
          new AudioDecodeError({
            reason: code === "ENOENT" ? "ffmpeg_missing" : "ffmpeg_failed",
            message:
              code === "ENOENT"
                ? "ffmpeg is not installed or not found on PATH. Install ffmpeg to decode compressed voice notes locally."
                : `Failed to spawn ffmpeg: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
        ),
      );
      return Effect.void;
    }

    const killChild = () => {
      try {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
        }
      } catch {
        // Ignore already-exited child errors.
      }
    };

    const fail = (error: AudioDecodeError) => {
      if (settled) return;
      settled = true;
      killChild();
      resume(Effect.fail(error));
    };

    const succeed = (pcm: Uint8Array) => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed(pcm));
    };

    child.stdin?.on("error", () => {
      // Ignore EPIPE when ffmpeg exits before stdin finishes draining.
    });

    child.stdout?.on("data", (chunk: Uint8Array) => {
      if (settled) return;
      totalStdout += chunk.byteLength;
      if (totalStdout > MAX_SPEECH_BYTES) {
        fail(
          new AudioDecodeError({
            reason: "output_too_large",
            message: "Decoded audio exceeds the 5-minute speech duration limit.",
          }),
        );
        return;
      }
      stdoutChunks.push(chunk);
    });

    child.stderr?.on("data", (chunk: Uint8Array) => {
      if (stderrText.length >= MAX_FFMPEG_STDERR_BYTES) return;
      const piece = Buffer.from(chunk).toString("utf8");
      stderrText = (stderrText + piece).slice(0, MAX_FFMPEG_STDERR_BYTES);
    });

    child.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") {
        fail(
          new AudioDecodeError({
            reason: "ffmpeg_missing",
            message:
              "ffmpeg is not installed or not found on PATH. Install ffmpeg to decode compressed voice notes locally.",
          }),
        );
        return;
      }
      fail(
        new AudioDecodeError({
          reason: "ffmpeg_failed",
          message: `ffmpeg failed to execute: ${err.message}`,
        }),
      );
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      if (code !== 0) {
        const detail = stderrText.trim();
        fail(
          new AudioDecodeError({
            reason: "ffmpeg_failed",
            message:
              detail.length > 0
                ? `ffmpeg failed (${code ?? signal ?? "unknown"}): ${detail}`
                : `ffmpeg exited with ${code !== null ? `code ${code}` : `signal ${signal ?? "unknown"}`}.`,
          }),
        );
        return;
      }
      if (totalStdout === 0 || totalStdout % Float32Array.BYTES_PER_ELEMENT !== 0) {
        fail(
          new AudioDecodeError({
            reason: "ffmpeg_failed",
            message: "ffmpeg produced empty or misaligned PCM output.",
          }),
        );
        return;
      }
      const merged = new Uint8Array(totalStdout);
      let offset = 0;
      for (const chunk of stdoutChunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      succeed(sanitizeDecodedF32Le(merged));
    });

    child.stdin?.end(bytes);

    return Effect.sync(() => {
      settled = true;
      killChild();
    });
  });

  return spawnEffect.pipe(
    Effect.timeoutOrElse({
      duration: Duration.millis(timeoutMs),
      orElse: () =>
        Effect.fail(
          new AudioDecodeError({
            reason: "ffmpeg_timeout",
            message: `ffmpeg audio decoding timed out after ${Math.round(timeoutMs / 1000)}s.`,
          }),
        ),
    }),
  );
}

export const decodeAudioTo16kMonoFloat32Pcm = Effect.fn(
  "audioDecode.decodeAudioTo16kMonoFloat32Pcm",
)(function* (
  bytes: Uint8Array,
  mimeType?: string,
  options?: DecodeAudioOptions,
): Effect.fn.Return<Uint8Array, AudioDecodeError> {
  if (bytes.byteLength === 0) {
    return yield* new AudioDecodeError({
      reason: "empty",
      message: "Inbound audio payload is empty.",
    });
  }
  if (bytes.byteLength > MAX_AUDIO_DECODE_INPUT_BYTES) {
    return yield* new AudioDecodeError({
      reason: "input_too_large",
      message: "Inbound audio exceeds the 15 MiB size limit.",
    });
  }

  const normalizedMime = normalizeMimeType(mimeType);
  if (hasRiffWaveHeader(bytes) || WAV_MIME_TYPES.has(normalizedMime)) {
    const wavResult = decodeRiffWav(bytes);
    if (!wavResult.ok) {
      return yield* wavResult.error;
    }
    return wavResult.pcmBytes;
  }

  const isSupportedAudioMime =
    normalizedMime.length === 0 ||
    normalizedMime.startsWith("audio/") ||
    FFMPEG_MIME_TYPES.has(normalizedMime);
  if (!isSupportedAudioMime) {
    return yield* new AudioDecodeError({
      reason: "unsupported_format",
      message: `Unsupported audio MIME type: ${mimeType ?? "unknown"}.`,
    });
  }

  return yield* decodeViaFfmpeg(bytes, options);
});
