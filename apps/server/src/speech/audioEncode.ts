// @effect-diagnostics-next-line nodeBuiltinImport:off -- Spawns ffmpeg to transcode synthesized TTS audio into Ogg/Opus.
import * as NodeChildProcess from "node:child_process";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

export const MAX_TTS_AUDIO_BYTES = 10 * 1024 * 1024;
const DEFAULT_FFMPEG_TIMEOUT_MS = 20_000;
const MAX_FFMPEG_STDERR_BYTES = 4 * 1024;

const FFMPEG_OGG_OPUS_ARGS = [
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
] as const;

export interface EncodedAudioResult {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly isOpus: boolean;
}

export type SpawnAudioEncoder = (
  command: string,
  args: ReadonlyArray<string>,
  options: NodeChildProcess.SpawnOptions,
) => NodeChildProcess.ChildProcess;

export interface EncodeAudioOptions {
  readonly ffmpegPath?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly spawn?: SpawnAudioEncoder | undefined;
}

export function isOggStream(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 4 &&
    bytes[0] === 0x4f &&
    bytes[1] === 0x67 &&
    bytes[2] === 0x67 &&
    bytes[3] === 0x53
  );
}

function transcodeViaFfmpeg(
  bytes: Uint8Array,
  options: EncodeAudioOptions | undefined,
): Effect.Effect<Uint8Array, string> {
  const command = options?.ffmpegPath?.trim() || "ffmpeg";
  const timeoutMs = options?.timeoutMs ?? DEFAULT_FFMPEG_TIMEOUT_MS;
  const spawnFn: SpawnAudioEncoder = options?.spawn ?? NodeChildProcess.spawn;

  const spawnEffect = Effect.callback<Uint8Array, string>((resume) => {
    let settled = false;
    let totalStdout = 0;
    const stdoutChunks: Array<Uint8Array> = [];
    let stderrText = "";

    let child: NodeChildProcess.ChildProcess;
    try {
      child = spawnFn(command, FFMPEG_OGG_OPUS_ARGS, {
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
    } catch (cause) {
      const code = (cause as NodeJS.ErrnoException | undefined)?.code;
      resume(
        Effect.fail(
          code === "ENOENT"
            ? "ffmpeg binary not found"
            : `failed to spawn ffmpeg (${cause instanceof Error ? cause.message : String(cause)})`,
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

    const fail = (reason: string) => {
      if (settled) return;
      settled = true;
      killChild();
      resume(Effect.fail(reason));
    };

    const succeed = (out: Uint8Array) => {
      if (settled) return;
      settled = true;
      resume(Effect.succeed(out));
    };

    child.stdin?.on("error", () => {
      // Ignore EPIPE when ffmpeg exits before stdin finishes draining.
    });

    child.stdout?.on("data", (chunk: Uint8Array) => {
      if (settled) return;
      totalStdout += chunk.byteLength;
      if (totalStdout > MAX_TTS_AUDIO_BYTES) {
        fail("encoded Ogg/Opus output exceeds 10 MiB limit");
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
      fail(err.code === "ENOENT" ? "ffmpeg binary not found" : `ffmpeg error (${err.message})`);
    });

    child.on("close", (code, signal) => {
      if (settled) return;
      if (code !== 0) {
        const detail = stderrText.trim();
        fail(
          detail.length > 0
            ? `ffmpeg exited (${code ?? signal ?? "unknown"}): ${detail}`
            : `ffmpeg exited with ${code !== null ? `code ${code}` : `signal ${signal ?? "unknown"}`}`,
        );
        return;
      }
      if (totalStdout === 0) {
        fail("ffmpeg produced empty output");
        return;
      }
      const merged = new Uint8Array(totalStdout);
      let offset = 0;
      for (const chunk of stdoutChunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
      }
      succeed(merged);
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
      orElse: () => Effect.fail(`ffmpeg transcode timed out after ${timeoutMs}ms`),
    }),
  );
}

export const encodeAudioToOggOpus = Effect.fn("audioEncode.encodeAudioToOggOpus")(function* (
  bytes: Uint8Array,
  inputMimeType?: string,
  options?: EncodeAudioOptions,
): Effect.fn.Return<EncodedAudioResult> {
  const fallbackMimeType = inputMimeType?.trim() || "audio/mpeg";
  if (bytes.byteLength === 0) {
    return { bytes, mimeType: fallbackMimeType, isOpus: false };
  }

  if (inputMimeType?.toLowerCase().includes("ogg") && isOggStream(bytes)) {
    return { bytes, mimeType: "audio/ogg; codecs=opus", isOpus: true };
  }

  const transcoded = yield* transcodeViaFfmpeg(bytes, options).pipe(
    Effect.map((out): EncodedAudioResult => ({
      bytes: out,
      mimeType: "audio/ogg; codecs=opus",
      isOpus: true,
    })),
    Effect.catch((reason) =>
      Effect.logWarning(
        `TTS Ogg/Opus transcode unavailable (${reason}); falling back to ${fallbackMimeType}.`,
      ).pipe(
        Effect.as<EncodedAudioResult>({
          bytes,
          mimeType: fallbackMimeType,
          isOpus: false,
        }),
      ),
    ),
  );

  return transcoded;
});
