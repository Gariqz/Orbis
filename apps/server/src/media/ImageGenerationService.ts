import * as NodeServices from "@effect/platform-node/NodeServices";
import { parseUrl } from "@t3tools/shared/url";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import { inferImageExtension, parseBase64DataUrl } from "../imageMime.ts";

export const MAX_GENERATED_IMAGE_BYTES = 15 * 1024 * 1024;

const CLOUD_TIMEOUT = Duration.seconds(45);
const LOCAL_TIMEOUT = Duration.seconds(90);
const MAX_ERROR_DETAIL_LENGTH = 300;
const MAX_BASE64_CHARS = Math.ceil(MAX_GENERATED_IMAGE_BYTES / 3) * 4 + 4;
const ALLOWED_LOCAL_ENDPOINTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

export type ImageGenProviderName =
  | "auto"
  | "cloudflare"
  | "gemini"
  | "pollinations"
  | "openai"
  | "local";

export type ConcreteImageGenProviderName = Exclude<ImageGenProviderName, "auto">;
export type ImageAspectRatio = "1:1" | "16:9" | "9:16" | "4:3";

export interface ImageDimensions {
  readonly width: number;
  readonly height: number;
}

export interface ImageGenerationCredentials {
  readonly cloudflareAccountId?: string | undefined;
  readonly cloudflareApiToken?: string | undefined;
  readonly geminiApiKey?: string | undefined;
  readonly openaiApiKey?: string | undefined;
  readonly allowKeylessPollinations?: boolean | undefined;
  readonly localEndpointOrBin?: string | undefined;
}

export interface ImageGenerateInput {
  readonly prompt: string;
  readonly provider?: ImageGenProviderName | undefined;
  readonly aspectRatio?: ImageAspectRatio | undefined;
  readonly credentials?: ImageGenerationCredentials | undefined;
}

export interface ImageGenerateResult {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly fileName: string;
  readonly provider: ConcreteImageGenProviderName;
}

export interface LocalCliRunInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly outputPath: string;
}

export type LocalImageCliRunner = (
  input: LocalCliRunInput,
) => Effect.Effect<Uint8Array, ImageGenerationError>;

export interface ImageGenerationTestOptions {
  readonly httpClient?: HttpClient.HttpClient | undefined;
  readonly fetch?: typeof fetch | undefined;
  readonly runLocalCli?: LocalImageCliRunner | undefined;
}

export class ImageGenerationError extends Schema.TaggedError<ImageGenerationError>()(
  "ImageGenerationError",
  {
    message: Schema.String,
    provider: Schema.optional(Schema.String),
    status: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const isImageGenerationError = Schema.is(ImageGenerationError);

const GeminiInlineDataSchema = Schema.Struct({
  data: Schema.optional(Schema.String),
  mimeType: Schema.optional(Schema.String),
  mime_type: Schema.optional(Schema.String),
});

const GeminiResponseSchema = Schema.Struct({
  candidates: Schema.optional(
    Schema.Array(
      Schema.Struct({
        content: Schema.optional(
          Schema.Struct({
            parts: Schema.optional(
              Schema.Array(
                Schema.Struct({
                  inlineData: Schema.optional(GeminiInlineDataSchema),
                  inline_data: Schema.optional(GeminiInlineDataSchema),
                }),
              ),
            ),
          }),
        ),
      }),
    ),
  ),
});

const CloudflareResponseSchema = Schema.Struct({
  success: Schema.optional(Schema.Boolean),
  result: Schema.optional(
    Schema.NullOr(
      Schema.Struct({
        image: Schema.optional(Schema.String),
      }),
    ),
  ),
});

const OpenAiImageResponseSchema = Schema.Struct({
  data: Schema.optional(
    Schema.Array(
      Schema.Struct({
        b64_json: Schema.optional(Schema.String),
      }),
    ),
  ),
});

const UpstreamErrorJsonSchema = Schema.fromJsonString(
  Schema.Struct({
    error: Schema.optional(
      Schema.Struct({
        message: Schema.optional(Schema.String),
      }),
    ),
    errors: Schema.optional(
      Schema.Array(
        Schema.Struct({
          message: Schema.optional(Schema.String),
        }),
      ),
    ),
    message: Schema.optional(Schema.String),
  }),
);
const decodeUpstreamErrorJson = Schema.decodeUnknownOption(UpstreamErrorJsonSchema);

function hasNonEmpty(value: string | undefined): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export function aspectRatioToDimensions(aspectRatio?: ImageAspectRatio): ImageDimensions {
  switch (aspectRatio) {
    case "16:9":
      return { width: 1280, height: 720 };
    case "9:16":
      return { width: 720, height: 1280 };
    case "4:3":
      return { width: 1024, height: 768 };
    case "1:1":
    case undefined:
      return { width: 1024, height: 1024 };
  }
}

function openAiSizeForAspectRatio(
  aspectRatio?: ImageAspectRatio,
): "1024x1024" | "1536x1024" | "1024x1536" {
  switch (aspectRatio) {
    case "16:9":
    case "4:3":
      return "1536x1024";
    case "9:16":
      return "1024x1536";
    case "1:1":
    case undefined:
      return "1024x1024";
  }
}

export function validateLocalImageEndpoint(rawUrl: string): URL {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    throw new ImageGenerationError({
      provider: "local",
      message: "Local image endpoint URL must not be empty.",
    });
  }
  const schemeSeparator = trimmed.indexOf("://");
  if (schemeSeparator !== -1) {
    const afterScheme = trimmed.slice(schemeSeparator + 3);
    const authorityEnd = afterScheme.search(/[/?#]/);
    const authority = authorityEnd === -1 ? afterScheme : afterScheme.slice(0, authorityEnd);
    if (authority.includes("@")) {
      throw new ImageGenerationError({
        provider: "local",
        message: "Local image endpoint must not contain embedded credentials.",
      });
    }
  }
  const parsed = parseUrl(trimmed);
  if (parsed === null) {
    throw new ImageGenerationError({
      provider: "local",
      message: "Local image endpoint must be a valid http or https URL.",
    });
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new ImageGenerationError({
      provider: "local",
      message: "Local image endpoint must use http or https.",
    });
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    throw new ImageGenerationError({
      provider: "local",
      message: "Local image endpoint must not contain embedded credentials.",
    });
  }
  if (!ALLOWED_LOCAL_ENDPOINTS.has(parsed.hostname.toLowerCase())) {
    throw new ImageGenerationError({
      provider: "local",
      message: "Local image endpoint must target localhost, 127.0.0.1, or [::1].",
    });
  }
  return parsed;
}

export function selectImageGenProviders(
  requested: ImageGenProviderName = "auto",
  creds: ImageGenerationCredentials = {},
): ReadonlyArray<ConcreteImageGenProviderName> {
  if (requested !== "auto") {
    return [requested];
  }
  const providers: Array<ConcreteImageGenProviderName> = [];
  if (hasNonEmpty(creds.geminiApiKey)) {
    providers.push("gemini");
  }
  if (hasNonEmpty(creds.cloudflareAccountId) && hasNonEmpty(creds.cloudflareApiToken)) {
    providers.push("cloudflare");
  }
  if (hasNonEmpty(creds.openaiApiKey)) {
    providers.push("openai");
  }
  if (hasNonEmpty(creds.localEndpointOrBin)) {
    providers.push("local");
  }
  if (creds.allowKeylessPollinations === true) {
    providers.push("pollinations");
  }
  return providers;
}

function collectSecrets(creds: ImageGenerationCredentials | undefined): ReadonlyArray<string> {
  if (!creds) {
    return [];
  }
  return [creds.geminiApiKey, creds.cloudflareApiToken, creds.openaiApiKey]
    .map((value) => value?.trim() ?? "")
    .filter((value) => value.length > 0)
    .toSorted((left, right) => right.length - left.length);
}

function truncateCleanly(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }
  const end = (value.codePointAt(maxLength - 1) ?? 0) > 0xffff ? maxLength - 1 : maxLength;
  return value.slice(0, end);
}

function sanitizeErrorText(raw: string, secrets: ReadonlyArray<string>): string {
  let sanitized = raw;
  for (const secret of secrets) {
    sanitized = sanitized.split(secret).join("[REDACTED]");
  }
  sanitized = sanitized
    .replace(/Bearer\s+[A-Za-z0-9._\-+/=]+/gi, "Bearer [REDACTED]")
    .replace(/([?&](?:key|api_key|token|access_token)=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[REDACTED]")
    .replace(/\bAIza[A-Za-z0-9_-]{10,}\b/g, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  return truncateCleanly(sanitized, MAX_ERROR_DETAIL_LENGTH);
}

function extractUpstreamErrorMessage(rawBody: string, secrets: ReadonlyArray<string>): string {
  const parsed = decodeUpstreamErrorJson(rawBody);
  const candidate = Option.isSome(parsed)
    ? (parsed.value.error?.message ?? parsed.value.errors?.[0]?.message ?? parsed.value.message)
    : undefined;
  return sanitizeErrorText(candidate ?? rawBody, secrets);
}

function normalizeMimeType(contentType: string | undefined): string | null {
  if (!contentType) {
    return null;
  }
  const mimeType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mimeType.length > 0 ? mimeType : null;
}

function buildResult(
  provider: ConcreteImageGenProviderName,
  bytes: Uint8Array,
  mimeType: string,
): ImageGenerateResult {
  const extension = inferImageExtension({ mimeType });
  return {
    bytes,
    mimeType,
    fileName: `generated-${provider}${extension}`,
    provider,
  };
}

function validateByteBounds(
  provider: ConcreteImageGenProviderName,
  bytes: Uint8Array,
  status?: number,
): Effect.Effect<Uint8Array, ImageGenerationError> {
  if (bytes.byteLength === 0) {
    return Effect.fail(
      new ImageGenerationError({
        provider,
        ...(status !== undefined ? { status } : {}),
        message: `${provider} returned an empty image.`,
      }),
    );
  }
  if (bytes.byteLength > MAX_GENERATED_IMAGE_BYTES) {
    return Effect.fail(
      new ImageGenerationError({
        provider,
        ...(status !== undefined ? { status } : {}),
        message: `Generated image from ${provider} exceeds the ${MAX_GENERATED_IMAGE_BYTES} byte limit.`,
      }),
    );
  }
  return Effect.succeed(bytes);
}

function decodeBase64Image(
  provider: ConcreteImageGenProviderName,
  rawBase64: string,
  defaultMimeType = "image/png",
): Effect.Effect<{ readonly bytes: Uint8Array; readonly mimeType: string }, ImageGenerationError> {
  const parsedDataUrl = rawBase64.trim().startsWith("data:") ? parseBase64DataUrl(rawBase64) : null;
  const mimeType = parsedDataUrl?.mimeType ?? defaultMimeType;
  const payload = (parsedDataUrl?.base64 ?? rawBase64).replace(/\s+/g, "");
  if (payload.length === 0) {
    return Effect.fail(
      new ImageGenerationError({
        provider,
        message: `${provider} returned an empty image payload.`,
      }),
    );
  }
  if (payload.length > MAX_BASE64_CHARS) {
    return Effect.fail(
      new ImageGenerationError({
        provider,
        message: `Generated image from ${provider} exceeds the ${MAX_GENERATED_IMAGE_BYTES} byte limit.`,
      }),
    );
  }
  if (payload.length % 4 === 1 || !/^[A-Za-z0-9+/=]+$/.test(payload)) {
    return Effect.fail(
      new ImageGenerationError({
        provider,
        message: `${provider} returned malformed base64 image data.`,
      }),
    );
  }
  const bytes = Uint8Array.from(Buffer.from(payload, "base64"));
  return validateByteBounds(provider, bytes).pipe(
    Effect.map((validBytes) => ({ bytes: validBytes, mimeType })),
  );
}

function resolveLocalEndpointUrl(baseUrl: URL): string {
  const resolved = new URL(baseUrl.toString());
  const trimmedPath = resolved.pathname.replace(/\/+$/, "");
  if (trimmedPath === "") {
    resolved.pathname = "/v1/images/generations";
  } else if (trimmedPath.endsWith("/v1")) {
    resolved.pathname = `${trimmedPath}/images/generations`;
  } else if (!trimmedPath.endsWith("/images/generations")) {
    resolved.pathname = `${trimmedPath}/v1/images/generations`;
  }
  return resolved.toString();
}

function buildLocalCliArgs(
  pathService: Path.Path,
  command: string,
  prompt: string,
  dimensions: ImageDimensions,
  outputPath: string,
): ReadonlyArray<string> {
  const base = pathService.basename(command).toLowerCase();
  if (base === "sd" || base.startsWith("sd-")) {
    return [
      "-p",
      prompt,
      "-W",
      String(dimensions.width),
      "-H",
      String(dimensions.height),
      "-o",
      outputPath,
    ];
  }
  return [
    "--prompt",
    prompt,
    "--width",
    String(dimensions.width),
    "--height",
    String(dimensions.height),
    "--output",
    outputPath,
  ];
}

export class ImageGenerationService extends Context.Service<
  ImageGenerationService,
  {
    readonly generate: (
      input: ImageGenerateInput,
    ) => Effect.Effect<ImageGenerateResult, ImageGenerationError>;
  }
>()("t3/media/ImageGenerationService") {}

const makeDefaultCliRunner = (
  fileSystem: FileSystem.FileSystem,
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
): LocalImageCliRunner =>
  Effect.fn("ImageGenerationService.runLocalCli")(function* ({ command, args, outputPath }) {
    const child = yield* spawner.spawn(ChildProcess.make(command, args, { stdin: "ignore" })).pipe(
      Effect.mapError(
        (cause) =>
          new ImageGenerationError({
            provider: "local",
            message: `Failed to start local image generator '${command}'.`,
            cause,
          }),
      ),
    );
    const { stderr, exitCode } = yield* Effect.all(
      {
        stderr: child.stderr.pipe(Stream.decodeText(), Stream.mkString),
        exitCode: child.exitCode,
      },
      { concurrency: "unbounded" },
    ).pipe(
      Effect.mapError(
        (cause) =>
          new ImageGenerationError({
            provider: "local",
            message: `Local image generator '${command}' failed while running.`,
            cause,
          }),
      ),
    );
    const code = Number(exitCode);
    if (code !== 0) {
      const detail = sanitizeErrorText(stderr, []);
      return yield* new ImageGenerationError({
        provider: "local",
        message: detail
          ? `Local image generator '${command}' exited with code ${code}: ${detail}`
          : `Local image generator '${command}' exited with code ${code}.`,
      });
    }
    return yield* fileSystem.readFile(outputPath).pipe(
      Effect.mapError(
        (cause) =>
          new ImageGenerationError({
            provider: "local",
            message: `Local image generator '${command}' did not produce an output image.`,
            cause,
          }),
      ),
    );
  }, Effect.scoped);

const makeService = (deps: {
  readonly http: HttpClient.HttpClient;
  readonly fileSystem: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly runLocalCli: LocalImageCliRunner;
}): ImageGenerationService["Service"] => {
  const executeRequest = Effect.fn("ImageGenerationService.executeRequest")(function* (
    provider: ConcreteImageGenProviderName,
    request: HttpClientRequest.HttpClientRequest,
    secrets: ReadonlyArray<string>,
    timeoutDuration: Duration.Input,
  ) {
    const response = yield* deps.http.execute(request).pipe(
      // Disallow redirects so credentials and local requests cannot be bounced to unintended hosts.
      Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
      Effect.provideService(HttpClient.TracerPropagationEnabled, false),
      Effect.mapError(
        (cause) =>
          new ImageGenerationError({
            provider,
            message: `${provider} image request failed.`,
            cause,
          }),
      ),
      Effect.timeoutOrElse({
        duration: timeoutDuration,
        orElse: () =>
          Effect.fail(
            new ImageGenerationError({
              provider,
              message: `${provider} image request timed out.`,
            }),
          ),
      }),
    );

    if (response.status < 200 || response.status >= 300) {
      const rawErrorText = yield* response.text.pipe(Effect.orElseSucceed(() => ""));
      const detail = extractUpstreamErrorMessage(rawErrorText, secrets);
      return yield* new ImageGenerationError({
        provider,
        status: response.status,
        message: detail
          ? `${provider} returned HTTP ${response.status}: ${detail}`
          : `${provider} returned HTTP ${response.status}.`,
      });
    }

    return response;
  });

  const readBinaryResponse = Effect.fn("ImageGenerationService.readBinaryResponse")(function* (
    provider: ConcreteImageGenProviderName,
    response: HttpClientResponse.HttpClientResponse,
    defaultMimeType = "image/png",
  ) {
    const contentLengthHeader = response.headers["content-length"];
    if (contentLengthHeader !== undefined) {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > MAX_GENERATED_IMAGE_BYTES) {
        return yield* new ImageGenerationError({
          provider,
          status: response.status,
          message: `Generated image from ${provider} exceeds the ${MAX_GENERATED_IMAGE_BYTES} byte limit.`,
        });
      }
    }
    const buffer = yield* response.arrayBuffer.pipe(
      Effect.mapError(
        (cause) =>
          new ImageGenerationError({
            provider,
            status: response.status,
            message: `Failed to read binary image response from ${provider}.`,
            cause,
          }),
      ),
    );
    const bytes = yield* validateByteBounds(provider, new Uint8Array(buffer), response.status);
    const mimeType = normalizeMimeType(response.headers["content-type"]) ?? defaultMimeType;
    return buildResult(provider, bytes, mimeType);
  });

  const decodeJsonResponse = Effect.fn("ImageGenerationService.decodeJsonResponse")(function* <
    S extends Schema.Top,
  >(
    provider: ConcreteImageGenProviderName,
    response: HttpClientResponse.HttpClientResponse,
    schema: S,
  ) {
    const contentLengthHeader = response.headers["content-length"];
    if (contentLengthHeader !== undefined) {
      const declaredLength = Number(contentLengthHeader);
      if (Number.isFinite(declaredLength) && declaredLength > MAX_BASE64_CHARS + 1024 * 1024) {
        return yield* new ImageGenerationError({
          provider,
          status: response.status,
          message: `Generated image from ${provider} exceeds the ${MAX_GENERATED_IMAGE_BYTES} byte limit.`,
        });
      }
    }
    return yield* HttpClientResponse.schemaBodyJson(schema)(response).pipe(
      Effect.mapError(
        (cause) =>
          new ImageGenerationError({
            provider,
            status: response.status,
            message: `${provider} returned an unreadable JSON response.`,
            cause,
          }),
      ),
    );
  });

  const generateGemini = Effect.fn("ImageGenerationService.gemini")(function* (
    input: ImageGenerateInput,
    secrets: ReadonlyArray<string>,
  ) {
    const apiKey = input.credentials?.geminiApiKey?.trim();
    if (!apiKey) {
      return yield* new ImageGenerationError({
        provider: "gemini",
        message: "Gemini API key is not configured.",
      });
    }
    const request = HttpClientRequest.post(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent",
    ).pipe(
      HttpClientRequest.setHeader("x-goog-api-key", apiKey),
      HttpClientRequest.bodyJsonUnsafe({
        contents: [{ parts: [{ text: input.prompt }] }],
        generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
      }),
    );
    const response = yield* executeRequest("gemini", request, secrets, CLOUD_TIMEOUT);
    const body = yield* decodeJsonResponse("gemini", response, GeminiResponseSchema);
    for (const candidate of body.candidates ?? []) {
      for (const part of candidate.content?.parts ?? []) {
        const inline = part.inlineData ?? part.inline_data;
        if (inline?.data) {
          const decoded = yield* decodeBase64Image(
            "gemini",
            inline.data,
            normalizeMimeType(inline.mimeType ?? inline.mime_type) ?? "image/png",
          );
          return buildResult("gemini", decoded.bytes, decoded.mimeType);
        }
      }
    }
    return yield* new ImageGenerationError({
      provider: "gemini",
      message: "Gemini response did not include an image part.",
    });
  });

  const generateCloudflare = Effect.fn("ImageGenerationService.cloudflare")(function* (
    input: ImageGenerateInput,
    secrets: ReadonlyArray<string>,
  ) {
    const accountId = input.credentials?.cloudflareAccountId?.trim();
    const apiToken = input.credentials?.cloudflareApiToken?.trim();
    if (!accountId || !apiToken) {
      return yield* new ImageGenerationError({
        provider: "cloudflare",
        message: "Cloudflare account ID and API token are not configured.",
      });
    }
    const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(accountId)}/ai/run/@cf/black-forest-labs/flux-1-schnell`;
    const request = HttpClientRequest.post(endpoint).pipe(
      HttpClientRequest.bearerToken(apiToken),
      HttpClientRequest.bodyJsonUnsafe({
        prompt: input.prompt,
        num_steps: 4,
      }),
    );
    const response = yield* executeRequest("cloudflare", request, secrets, CLOUD_TIMEOUT);
    const contentType = normalizeMimeType(response.headers["content-type"]);
    if (contentType?.startsWith("image/")) {
      return yield* readBinaryResponse("cloudflare", response, contentType);
    }
    const body = yield* decodeJsonResponse("cloudflare", response, CloudflareResponseSchema);
    const imageBase64 = body.result?.image;
    if (!imageBase64) {
      return yield* new ImageGenerationError({
        provider: "cloudflare",
        message: "Cloudflare response did not include generated image data.",
      });
    }
    const decoded = yield* decodeBase64Image("cloudflare", imageBase64, "image/png");
    return buildResult("cloudflare", decoded.bytes, decoded.mimeType);
  });

  const generateOpenAi = Effect.fn("ImageGenerationService.openai")(function* (
    input: ImageGenerateInput,
    secrets: ReadonlyArray<string>,
  ) {
    const apiKey = input.credentials?.openaiApiKey?.trim();
    if (!apiKey) {
      return yield* new ImageGenerationError({
        provider: "openai",
        message: "OpenAI API key is not configured.",
      });
    }
    const request = HttpClientRequest.post("https://api.openai.com/v1/images/generations").pipe(
      HttpClientRequest.bearerToken(apiKey),
      HttpClientRequest.bodyJsonUnsafe({
        model: "gpt-image-1",
        prompt: input.prompt,
        size: openAiSizeForAspectRatio(input.aspectRatio),
      }),
    );
    const response = yield* executeRequest("openai", request, secrets, CLOUD_TIMEOUT);
    const body = yield* decodeJsonResponse("openai", response, OpenAiImageResponseSchema);
    const b64 = body.data?.[0]?.b64_json;
    if (!b64) {
      return yield* new ImageGenerationError({
        provider: "openai",
        message: "OpenAI response did not include base64 image data.",
      });
    }
    const decoded = yield* decodeBase64Image("openai", b64, "image/png");
    return buildResult("openai", decoded.bytes, decoded.mimeType);
  });

  const generatePollinations = Effect.fn("ImageGenerationService.pollinations")(function* (
    input: ImageGenerateInput,
    secrets: ReadonlyArray<string>,
  ) {
    const optedIn =
      input.provider === "pollinations" || input.credentials?.allowKeylessPollinations === true;
    if (!optedIn) {
      return yield* new ImageGenerationError({
        provider: "pollinations",
        message: "Pollinations requires explicit opt-in.",
      });
    }
    const { width, height } = aspectRatioToDimensions(input.aspectRatio);
    const url = `https://image.pollinations.ai/prompt/${encodeURIComponent(input.prompt)}?width=${width}&height=${height}&nologo=true`;
    const response = yield* executeRequest(
      "pollinations",
      HttpClientRequest.get(url),
      secrets,
      CLOUD_TIMEOUT,
    );
    const contentType = normalizeMimeType(response.headers["content-type"]);
    if (!contentType || !contentType.startsWith("image/")) {
      return yield* new ImageGenerationError({
        provider: "pollinations",
        status: response.status,
        message: "Pollinations did not return an image content-type.",
      });
    }
    return yield* readBinaryResponse("pollinations", response, contentType);
  });

  const generateLocal = Effect.fn("ImageGenerationService.local")(function* (
    input: ImageGenerateInput,
    secrets: ReadonlyArray<string>,
  ) {
    const target = input.credentials?.localEndpointOrBin?.trim();
    if (!target) {
      return yield* new ImageGenerationError({
        provider: "local",
        message: "Local image endpoint or binary path is not configured.",
      });
    }
    const dimensions = aspectRatioToDimensions(input.aspectRatio);
    const lowerTarget = target.toLowerCase();
    if (
      lowerTarget.startsWith("http://") ||
      lowerTarget.startsWith("https://") ||
      target.includes("://")
    ) {
      const endpointUrl = yield* Effect.try({
        try: () => validateLocalImageEndpoint(target),
        catch: (error) =>
          isImageGenerationError(error)
            ? error
            : new ImageGenerationError({
                provider: "local",
                message: "Local image endpoint validation failed.",
                cause: error,
              }),
      });
      const request = HttpClientRequest.post(resolveLocalEndpointUrl(endpointUrl)).pipe(
        HttpClientRequest.bodyJsonUnsafe({
          prompt: input.prompt,
          size: `${dimensions.width}x${dimensions.height}`,
          response_format: "b64_json",
        }),
      );
      const response = yield* executeRequest("local", request, secrets, LOCAL_TIMEOUT);
      const contentType = normalizeMimeType(response.headers["content-type"]);
      if (contentType?.startsWith("image/")) {
        return yield* readBinaryResponse("local", response, contentType);
      }
      const body = yield* decodeJsonResponse("local", response, OpenAiImageResponseSchema);
      const b64 = body.data?.[0]?.b64_json;
      if (!b64) {
        return yield* new ImageGenerationError({
          provider: "local",
          message: "Local endpoint response did not include base64 image data.",
        });
      }
      const decoded = yield* decodeBase64Image("local", b64, "image/png");
      return buildResult("local", decoded.bytes, decoded.mimeType);
    }

    return yield* Effect.scoped(
      Effect.gen(function* () {
        const tempDir = yield* deps.fileSystem
          .makeTempDirectoryScoped({ prefix: "t3-image-gen-" })
          .pipe(
            Effect.mapError(
              (cause) =>
                new ImageGenerationError({
                  provider: "local",
                  message: "Failed to create temporary directory for local image generation.",
                  cause,
                }),
            ),
          );
        const outputPath = deps.path.join(tempDir, "output.png");
        const args = buildLocalCliArgs(deps.path, target, input.prompt, dimensions, outputPath);
        const rawBytes = yield* deps.runLocalCli({
          command: target,
          args,
          outputPath,
        });
        const validBytes = yield* validateByteBounds("local", rawBytes);
        return buildResult("local", validBytes, "image/png");
      }),
    ).pipe(
      Effect.timeoutOrElse({
        duration: LOCAL_TIMEOUT,
        orElse: () =>
          Effect.fail(
            new ImageGenerationError({
              provider: "local",
              message: "local image generator timed out.",
            }),
          ),
      }),
    );
  });

  const runProvider = (
    provider: ConcreteImageGenProviderName,
    input: ImageGenerateInput,
    secrets: ReadonlyArray<string>,
  ): Effect.Effect<ImageGenerateResult, ImageGenerationError> => {
    switch (provider) {
      case "gemini":
        return generateGemini(input, secrets);
      case "cloudflare":
        return generateCloudflare(input, secrets);
      case "openai":
        return generateOpenAi(input, secrets);
      case "pollinations":
        return generatePollinations(input, secrets);
      case "local":
        return generateLocal(input, secrets);
    }
  };

  const generate = Effect.fn("ImageGenerationService.generate")(function* (
    input: ImageGenerateInput,
  ) {
    if (input.prompt.trim().length === 0) {
      return yield* new ImageGenerationError({
        message: "Image generation prompt must not be empty.",
      });
    }

    const providers = selectImageGenProviders(input.provider, input.credentials);
    if (providers.length === 0) {
      return yield* new ImageGenerationError({
        message:
          "No image generation provider is configured. Configure a Gemini API key, Cloudflare Account ID and API token (FLUX free tier), OpenAI API key, a local endpoint/binary, or enable keyless Pollinations.",
      });
    }

    const secrets = collectSecrets(input.credentials);
    const failures: Array<ImageGenerationError> = [];

    for (const provider of providers) {
      const attempt = yield* Effect.result(runProvider(provider, input, secrets));
      if (attempt._tag === "Success") {
        return attempt.success;
      }
      failures.push(attempt.failure);
    }

    if (failures.length === 1) {
      return yield* failures[0]!;
    }

    const lastFailure = failures.at(-1)!;
    const summary = failures
      .map((failure) =>
        failure.provider ? `[${failure.provider}] ${failure.message}` : failure.message,
      )
      .join("; ");
    return yield* new ImageGenerationError({
      message: `All configured image generation providers failed: ${sanitizeErrorText(summary, secrets)}`,
      ...(lastFailure.status !== undefined ? { status: lastFailure.status } : {}),
      cause: lastFailure,
    });
  });

  return ImageGenerationService.of({ generate });
};

const make = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  return makeService({
    http,
    fileSystem,
    path,
    runLocalCli: makeDefaultCliRunner(fileSystem, spawner),
  });
});

export const layer = Layer.effect(ImageGenerationService, make);

export const makeLayerForTest = (
  options?: ImageGenerationTestOptions,
): Layer.Layer<ImageGenerationService> => {
  const httpLayer = options?.httpClient
    ? Layer.succeed(HttpClient.HttpClient, options.httpClient)
    : options?.fetch
      ? FetchHttpClient.layer.pipe(
          Layer.provide(Layer.succeed(FetchHttpClient.Fetch, options.fetch)),
        )
      : FetchHttpClient.layer;

  return Layer.effect(
    ImageGenerationService,
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      return makeService({
        http,
        fileSystem,
        path,
        runLocalCli: options?.runLocalCli ?? makeDefaultCliRunner(fileSystem, spawner),
      });
    }),
  ).pipe(Layer.provide(Layer.mergeAll(httpLayer, NodeServices.layer)));
};
