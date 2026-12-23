import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  EnvironmentAuthInvalidError,
  EnvironmentInternalError,
  EnvironmentScopeRequiredError,
  LifeCaptureAddInput,
  LifeCaptureError,
  LifeCaptureRecapInput,
  LifeCaptureUndoInput,
  type AuthEnvironmentScope,
  type LifeCaptureAddResult,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import {
  HttpIncomingMessage,
  HttpRouter,
  HttpServerRequest,
  HttpServerRespondable,
  HttpServerResponse,
  Multipart,
} from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import {
  failEnvironmentAuthInvalid,
  failEnvironmentInternal,
  failEnvironmentScopeRequired,
} from "../auth/http.ts";
import * as LifeCaptureService from "../life/LifeCaptureService.ts";
import { requestUrl } from "../requestUrl.ts";
import {
  decodeAudioTo16kMonoFloat32Pcm,
  MAX_AUDIO_DECODE_INPUT_BYTES,
} from "../speech/audioDecode.ts";
import * as SpeechService from "../speech/SpeechService.ts";

const JSON_MAX_BODY_BYTES = 256 * 1024;
const MULTIPART_MAX_OVERHEAD_BYTES = 64 * 1024;

const VOICE_UPLOAD_LIMITS = Multipart.limitsServices({
  maxParts: 8,
  maxFileSize: MAX_AUDIO_DECODE_INPUT_BYTES,
  maxTotalSize: MAX_AUDIO_DECODE_INPUT_BYTES + MULTIPART_MAX_OVERHEAD_BYTES,
  fieldMimeTypes: [],
});

const decodeCaptureAddInput = Schema.decodeUnknownEffect(LifeCaptureAddInput);
const decodeCaptureUndoInput = Schema.decodeUnknownEffect(LifeCaptureUndoInput);
const decodeCaptureRecapInput = Schema.decodeUnknownEffect(LifeCaptureRecapInput);
const decodeJsonString = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const authenticate = Effect.fn("capture.http.authenticate")(function* (
  requiredScope: AuthEnvironmentScope,
) {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
  const session = yield* serverAuth.authenticateHttpRequest(request).pipe(
    Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, (error) =>
      failEnvironmentAuthInvalid(
        EnvironmentAuth.serverAuthCredentialReason(error),
        EnvironmentAuth.serverAuthDpopFailureReason(error),
      ),
    ),
    Effect.catchIf(EnvironmentAuth.isServerAuthInternalError, (error) =>
      failEnvironmentInternal("internal_error", error),
    ),
  );
  if (!session.scopes.includes(requiredScope)) {
    return yield* failEnvironmentScopeRequired(requiredScope);
  }
  return session;
});

type RouteError =
  | EnvironmentAuthInvalidError
  | EnvironmentInternalError
  | EnvironmentScopeRequiredError
  | LifeCaptureError
  | PlatformError.PlatformError;

const mapAuthAndUnexpectedErrors = <R>(
  effect: Effect.Effect<HttpServerResponse.HttpServerResponse, RouteError, R>,
) =>
  effect.pipe(
    Effect.catchTags({
      EnvironmentAuthInvalidError: HttpServerRespondable.toResponse,
      EnvironmentInternalError: HttpServerRespondable.toResponse,
      EnvironmentScopeRequiredError: HttpServerRespondable.toResponse,
      LifeCaptureError: (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: "life_capture_error", message: error.message },
            { status: error.cause === undefined ? 400 : 500 },
          ),
        ),
    }),
    Effect.catch((error) =>
      Effect.succeed(HttpServerResponse.jsonUnsafe({ error: String(error) }, { status: 500 })),
    ),
  );

function optionalTrimmedField(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function formatSpokenReply(result: LifeCaptureAddResult): string {
  const { entry } = result;
  const parts: Array<string> = [];
  if (entry.kind === "expense" || entry.kind === "income") {
    const verb = entry.kind === "expense" ? "Logged expense" : "Logged income";
    const amountText =
      entry.amount !== null ? ` ${entry.amount} ${entry.currency ?? ""}`.trimEnd() : "";
    parts.push(`${verb}: ${entry.title}${amountText}.`);
  } else if (entry.kind === "schedule") {
    parts.push(`Scheduled: ${entry.title}.`);
    if (result.createdReminderId !== null) {
      parts.push("Reminder set.");
    }
  } else {
    parts.push(`Saved ${entry.kind.replace("_", " ")}: ${entry.title}.`);
  }
  if (result.needsConfirmation) {
    parts.push("Please confirm if this needs adjustment.");
  }
  return parts.join(" ");
}

function normalizeContentType(header: string | undefined): string {
  if (!header) return "";
  return header.split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function isBodyTooLargeError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const reason = (error as { readonly reason?: { readonly _tag?: string } }).reason;
  if (
    reason?._tag === "TooLarge" ||
    reason?._tag === "FileTooLarge" ||
    reason?._tag === "FieldTooLarge" ||
    reason?._tag === "MaxBodySize"
  ) {
    return true;
  }
  const message = (error as { readonly message?: unknown }).message;
  return typeof message === "string" && /max(?:imum)?\s*body\s*size|too\s*large/i.test(message);
}

const textCaptureRoute = HttpRouter.add(
  "POST",
  "/api/capture/text",
  Effect.gen(function* () {
    yield* authenticate(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawBody = yield* request.json.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
      Effect.mapError(() => ({ _tag: "InvalidJsonBody" as const })),
    );
    const bodyWithSource =
      typeof rawBody === "object" && rawBody !== null && !Array.isArray(rawBody)
        ? { source: "http_text", ...rawBody }
        : rawBody;
    const parsed = yield* decodeCaptureAddInput(bodyWithSource).pipe(
      Effect.mapError((error) => ({ _tag: "InvalidInput" as const, message: error.message })),
    );
    const lifeCapture = yield* LifeCaptureService.LifeCaptureService;
    const result = yield* lifeCapture.capture(parsed);
    return HttpServerResponse.jsonUnsafe(result, { status: 200 });
  }).pipe(
    Effect.catchIf(
      (
        error,
      ): error is
        | { readonly _tag: "InvalidJsonBody" }
        | { readonly _tag: "InvalidInput"; readonly message: string } =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        (error._tag === "InvalidJsonBody" || error._tag === "InvalidInput"),
      (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            {
              error: "invalid_request",
              message:
                error._tag === "InvalidJsonBody"
                  ? "Request body must be valid JSON."
                  : error.message,
            },
            { status: 400 },
          ),
        ),
    ),
    mapAuthAndUnexpectedErrors,
  ),
);

const voiceCaptureRoute = HttpRouter.add(
  "POST",
  "/api/capture/voice",
  Effect.gen(function* () {
    yield* authenticate(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const fs = yield* FileSystem.FileSystem;
    const contentType = normalizeContentType(request.headers["content-type"]);

    let audioBytes: Uint8Array;
    let audioMimeType: string | undefined;
    let projectHint: string | undefined;
    let currencyOverride: string | undefined;
    let timeZone: string | undefined;

    if (contentType === "multipart/form-data") {
      const contentLength = Number(request.headers["content-length"] ?? "0");
      if (
        Number.isFinite(contentLength) &&
        contentLength > MAX_AUDIO_DECODE_INPUT_BYTES + MULTIPART_MAX_OVERHEAD_BYTES
      ) {
        return HttpServerResponse.jsonUnsafe(
          { error: "payload_too_large", message: "Audio payload exceeds the 15 MiB limit." },
          { status: 413 },
        );
      }
      const parts = yield* request.multipart.pipe(
        Effect.provideContext(VOICE_UPLOAD_LIMITS),
        Effect.mapError((error) =>
          isBodyTooLargeError(error)
            ? { _tag: "VoiceTooLarge" as const }
            : { _tag: "VoiceBadRequest" as const, message: "Invalid multipart form payload." },
        ),
      );
      const audioPart = parts.audio;
      const firstFile = Array.isArray(audioPart)
        ? audioPart.find(Multipart.isPersistedFile)
        : undefined;
      if (firstFile === undefined) {
        return HttpServerResponse.jsonUnsafe(
          {
            error: "missing_audio",
            message: "Multipart request must include an 'audio' file part.",
          },
          { status: 400 },
        );
      }
      audioBytes = yield* fs.readFile(firstFile.path);
      audioMimeType = firstFile.contentType || undefined;
      projectHint = optionalTrimmedField(parts.projectHint);
      currencyOverride = optionalTrimmedField(parts.currencyOverride);
      timeZone = optionalTrimmedField(parts.timeZone);
    } else if (
      contentType.length === 0 ||
      contentType.startsWith("audio/") ||
      contentType === "application/octet-stream"
    ) {
      const contentLength = Number(request.headers["content-length"] ?? "0");
      if (Number.isFinite(contentLength) && contentLength > MAX_AUDIO_DECODE_INPUT_BYTES) {
        return HttpServerResponse.jsonUnsafe(
          { error: "payload_too_large", message: "Audio payload exceeds the 15 MiB limit." },
          { status: 413 },
        );
      }
      const buffer = yield* request.arrayBuffer.pipe(
        Effect.provideService(
          HttpIncomingMessage.MaxBodySize,
          ByteSize.bytes(MAX_AUDIO_DECODE_INPUT_BYTES),
        ),
        Effect.mapError((error) =>
          isBodyTooLargeError(error)
            ? { _tag: "VoiceTooLarge" as const }
            : { _tag: "VoiceBadRequest" as const, message: "Failed to read audio body." },
        ),
      );
      audioBytes = new Uint8Array(buffer);
      audioMimeType = contentType.length > 0 ? contentType : undefined;
    } else {
      return HttpServerResponse.jsonUnsafe(
        {
          error: "unsupported_media_type",
          message: `Unsupported Content-Type "${contentType}". Send multipart/form-data or raw audio bytes.`,
        },
        { status: 415 },
      );
    }

    const pcmBytes = yield* decodeAudioTo16kMonoFloat32Pcm(audioBytes, audioMimeType).pipe(
      Effect.mapError((error) =>
        error.reason === "input_too_large" || error.reason === "output_too_large"
          ? { _tag: "VoiceTooLarge" as const, message: error.message }
          : { _tag: "VoiceDecodeError" as const, message: error.message },
      ),
    );

    const speech = yield* SpeechService.SpeechService;
    const transcript = (yield* speech
      .transcribe(pcmBytes, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS)
      .pipe(
        Effect.mapError((error) => ({
          _tag: "VoiceSpeechError" as const,
          message: error.message,
        })),
      )).trim();

    if (transcript.length === 0) {
      return HttpServerResponse.jsonUnsafe(
        { error: "empty_transcript", message: "No speech detected in audio." },
        { status: 400 },
      );
    }

    const lifeCapture = yield* LifeCaptureService.LifeCaptureService;
    const capture = yield* lifeCapture.capture({
      text: transcript,
      source: "http_voice",
      ...(projectHint !== undefined ? { projectHint } : {}),
      ...(currencyOverride !== undefined ? { currencyOverride } : {}),
      ...(timeZone !== undefined ? { timeZone } : {}),
    });

    return HttpServerResponse.jsonUnsafe(
      {
        transcript,
        capture,
        spokenReply: formatSpokenReply(capture),
      },
      { status: 200 },
    );
  }).pipe(
    Effect.catchIf(
      (
        error,
      ): error is
        | { readonly _tag: "VoiceTooLarge"; readonly message?: string }
        | { readonly _tag: "VoiceBadRequest"; readonly message: string }
        | { readonly _tag: "VoiceDecodeError"; readonly message: string }
        | { readonly _tag: "VoiceSpeechError"; readonly message: string } =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        (error._tag === "VoiceTooLarge" ||
          error._tag === "VoiceBadRequest" ||
          error._tag === "VoiceDecodeError" ||
          error._tag === "VoiceSpeechError"),
      (error) => {
        if (error._tag === "VoiceTooLarge") {
          return Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              {
                error: "payload_too_large",
                message: error.message ?? "Audio payload exceeds the 15 MiB limit.",
              },
              { status: 413 },
            ),
          );
        }
        if (error._tag === "VoiceSpeechError") {
          return Effect.succeed(
            HttpServerResponse.jsonUnsafe(
              { error: "speech_transcription_failed", message: error.message },
              { status: 422 },
            ),
          );
        }
        return Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: "invalid_audio", message: error.message },
            { status: 400 },
          ),
        );
      },
    ),
    mapAuthAndUnexpectedErrors,
  ),
);

const undoCaptureRoute = HttpRouter.add(
  "POST",
  "/api/capture/undo",
  Effect.gen(function* () {
    yield* authenticate(AuthOrchestrationOperateScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const rawText = yield* request.text.pipe(
      Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(JSON_MAX_BODY_BYTES)),
      Effect.orElseSucceed(() => ""),
    );
    const parsedJson =
      rawText.trim().length === 0
        ? {}
        : yield* decodeJsonString(rawText).pipe(
            Effect.mapError(() => ({ _tag: "InvalidJsonBody" as const })),
          );
    const parsed = yield* decodeCaptureUndoInput(parsedJson).pipe(
      Effect.mapError((error) => ({ _tag: "InvalidInput" as const, message: error.message })),
    );
    const lifeCapture = yield* LifeCaptureService.LifeCaptureService;
    const result = yield* lifeCapture.undo(parsed);
    return HttpServerResponse.jsonUnsafe(result, { status: 200 });
  }).pipe(
    Effect.catchIf(
      (
        error,
      ): error is
        | { readonly _tag: "InvalidJsonBody" }
        | { readonly _tag: "InvalidInput"; readonly message: string } =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        (error._tag === "InvalidJsonBody" || error._tag === "InvalidInput"),
      (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            {
              error: "invalid_request",
              message:
                error._tag === "InvalidJsonBody"
                  ? "Request body must be valid JSON."
                  : error.message,
            },
            { status: 400 },
          ),
        ),
    ),
    mapAuthAndUnexpectedErrors,
  ),
);

const recapCaptureRoute = HttpRouter.add(
  "GET",
  "/api/capture/recap",
  Effect.gen(function* () {
    yield* authenticate(AuthOrchestrationReadScope);
    const request = yield* HttpServerRequest.HttpServerRequest;
    const url = requestUrl(request);
    const params = Option.isSome(url) ? url.value.searchParams : new URLSearchParams();
    const rawQuery = {
      period: optionalTrimmedField(params.get("period")) ?? "today",
      ...(optionalTrimmedField(params.get("kind")) !== undefined
        ? { kind: optionalTrimmedField(params.get("kind")) }
        : {}),
      ...(optionalTrimmedField(params.get("projectName")) !== undefined
        ? { projectName: optionalTrimmedField(params.get("projectName")) }
        : {}),
      ...(optionalTrimmedField(params.get("currency")) !== undefined
        ? { currency: optionalTrimmedField(params.get("currency")) }
        : {}),
      ...(optionalTrimmedField(params.get("dateFrom")) !== undefined
        ? { dateFrom: optionalTrimmedField(params.get("dateFrom")) }
        : {}),
      ...(optionalTrimmedField(params.get("dateTo")) !== undefined
        ? { dateTo: optionalTrimmedField(params.get("dateTo")) }
        : {}),
    };
    const parsed = yield* decodeCaptureRecapInput(rawQuery).pipe(
      Effect.mapError((error) => ({ _tag: "InvalidInput" as const, message: error.message })),
    );
    const lifeCapture = yield* LifeCaptureService.LifeCaptureService;
    const result = yield* lifeCapture.recap(parsed);
    return HttpServerResponse.jsonUnsafe(result, { status: 200 });
  }).pipe(
    Effect.catchIf(
      (error): error is { readonly _tag: "InvalidInput"; readonly message: string } =>
        typeof error === "object" &&
        error !== null &&
        "_tag" in error &&
        error._tag === "InvalidInput",
      (error) =>
        Effect.succeed(
          HttpServerResponse.jsonUnsafe(
            { error: "invalid_request", message: error.message },
            { status: 400 },
          ),
        ),
    ),
    mapAuthAndUnexpectedErrors,
  ),
);

export const layer = Layer.mergeAll(
  textCaptureRoute,
  voiceCaptureRoute,
  undoCaptureRoute,
  recapCaptureRoute,
);
