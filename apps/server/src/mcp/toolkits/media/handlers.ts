import {
  OrchestratorMcpFailure,
  settingsSecretLiteral,
  type SettingsSecretValue,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../../../config.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import { inferImageExtension } from "../../../imageMime.ts";
import * as ImageGenerationService from "../../../media/ImageGenerationService.ts";
import { requireSettingsSecret } from "../../../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as TtsService from "../../../speech/TtsService.ts";
import * as ChannelGatewayService from "../../../workspace/ChannelGatewayService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { MediaToolkit } from "./tools.ts";

const resolveSecretValue = Effect.fn("MediaToolkit.resolveSecretValue")(function* (
  value: SettingsSecretValue | undefined,
) {
  if (value === undefined) return "";
  const resolverOpt = yield* Effect.serviceOption(SecretResolver.SecretResolver);
  if (Option.isSome(resolverOpt)) {
    return yield* requireSettingsSecret(resolverOpt.value, value).pipe(
      Effect.map((secret) => secret.trim()),
      Effect.orElseSucceed(() => ""),
    );
  }
  return settingsSecretLiteral(value).trim();
});

const deliverToCallingOrigin = Effect.fn("MediaToolkit.deliverToCallingOrigin")(function* (input: {
  readonly kind: "voice" | "image";
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly fileName: string;
  readonly caption?: string | undefined;
}) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  if (scope.client?.access === "read-only") {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "Read-only MCP clients cannot deliver media to messaging channels.",
    });
  }
  const threadId = scope.thread?.threadId;
  if (threadId === undefined) {
    return { delivered: false, message: "No calling thread to resolve gateway origin." };
  }
  const gateway = yield* ChannelGatewayService.ChannelGatewayService;
  const origin = yield* gateway.resolveOriginForThread(threadId);
  if (origin === null) {
    return { delivered: false, message: "Calling thread has no bound messaging gateway origin." };
  }
  const result = yield* gateway.deliverMedia({
    channel: origin.channel,
    conversationId: origin.conversationId,
    kind: input.kind,
    bytes: input.bytes,
    mimeType: input.mimeType,
    fileName: input.fileName,
    ...(input.caption !== undefined ? { caption: input.caption } : {}),
    threadId,
  });
  return result.delivered
    ? { delivered: true }
    : { delivered: false, ...(result.error ? { message: result.error } : {}) };
});

const handlers = {
  t3_media_generate_image: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const settings = yield* serverSettings.getSettings.pipe(Effect.mapError(unavailable));
      const imgCfg = settings.messagingGateways.imageGeneration;
      const [cloudflareApiToken, geminiApiKey, openaiApiKey] = yield* Effect.all([
        resolveSecretValue(imgCfg.cloudflareApiToken),
        resolveSecretValue(imgCfg.geminiApiKey),
        resolveSecretValue(imgCfg.openaiApiKey),
      ]);

      const imageGen = yield* ImageGenerationService.ImageGenerationService;
      const generated = yield* imageGen
        .generate({
          prompt: input.prompt,
          provider: imgCfg.provider,
          ...(input.aspectRatio !== undefined ? { aspectRatio: input.aspectRatio } : {}),
          credentials: {
            cloudflareAccountId: imgCfg.cloudflareAccountId,
            cloudflareApiToken,
            geminiApiKey,
            openaiApiKey,
            allowKeylessPollinations: imgCfg.allowKeylessPollinations,
            localEndpointOrBin: imgCfg.localEndpointOrBin,
          },
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: err.message,
              }),
          ),
        );

      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const secureRandom = yield* SecureRandom.SecureRandom;
      const ext = inferImageExtension({
        mimeType: generated.mimeType,
        fileName: generated.fileName,
      });
      const generatedDir = path.join(config.attachmentsDir, "generated");
      const outPath = path.join(generatedDir, `${yield* secureRandom.uuidV4()}${ext}`);
      const savedPath = yield* fs.makeDirectory(generatedDir, { recursive: true }).pipe(
        Effect.andThen(fs.writeFile(outPath, generated.bytes)),
        Effect.as(outPath),
        Effect.orElseSucceed(() => undefined),
      );

      let delivered = false;
      let deliveryMessage: string | undefined;
      if (input.deliverToOrigin === true) {
        const res = yield* deliverToCallingOrigin({
          kind: "image",
          bytes: generated.bytes,
          mimeType: generated.mimeType,
          fileName: generated.fileName,
          ...(input.caption !== undefined ? { caption: input.caption } : {}),
        });
        delivered = res.delivered;
        deliveryMessage = res.message;
      }

      return {
        ok: true,
        provider: generated.provider,
        mimeType: generated.mimeType,
        sizeBytes: generated.bytes.byteLength,
        fileName: generated.fileName,
        ...(savedPath !== undefined ? { filePath: savedPath } : {}),
        delivered,
        ...(deliveryMessage !== undefined ? { message: deliveryMessage } : {}),
      };
    }),
  ),

  t3_media_render_visual: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const htmlRender = yield* HtmlRender.HtmlRender;
      const preview = yield* htmlRender
        .preview({
          html: input.html,
          threadId: scope.thread?.threadId,
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: err.message,
              }),
          ),
        );

      const bytes = Uint8Array.from(Buffer.from(preview.png, "base64"));
      let delivered = false;
      let deliveryMessage: string | undefined;
      if (input.deliverToOrigin === true) {
        const caption = input.caption ?? input.title;
        const res = yield* deliverToCallingOrigin({
          kind: "image",
          bytes,
          mimeType: "image/png",
          fileName: "visual.png",
          ...(caption !== undefined ? { caption } : {}),
        });
        delivered = res.delivered;
        deliveryMessage = res.message;
      }

      return {
        ok: true,
        width: preview.width,
        height: preview.capturedHeight,
        sizeBytes: bytes.byteLength,
        delivered,
        ...(deliveryMessage !== undefined ? { message: deliveryMessage } : {}),
      };
    }),
  ),

  t3_media_speak: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const settings = yield* serverSettings.getSettings.pipe(Effect.mapError(unavailable));
      const gw = settings.messagingGateways;
      const openAiApiKey =
        (yield* resolveSecretValue(settings.cloudSpeechCredentials.openai)) ||
        (yield* resolveSecretValue(gw.imageGeneration.openaiApiKey));

      const tts = yield* TtsService.TtsService;
      const synthesized = yield* tts
        .synthesize({
          text: input.text,
          engine: gw.tts.engine,
          language: input.language ?? gw.tts.language,
          voiceId: gw.tts.voiceId.trim() || undefined,
          openAiApiKey: openAiApiKey || undefined,
          format: "ogg-opus",
        })
        .pipe(
          Effect.mapError(
            (err) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: err.message,
              }),
          ),
        );

      let delivered = false;
      let deliveryMessage: string | undefined;
      if (input.deliverToOrigin === true) {
        const res = yield* deliverToCallingOrigin({
          kind: "voice",
          bytes: synthesized.bytes,
          mimeType: synthesized.mimeType,
          fileName: synthesized.fileName,
        });
        delivered = res.delivered;
        deliveryMessage = res.message;
      }

      return {
        ok: true,
        engine: synthesized.engine,
        language: synthesized.language,
        voiceId: synthesized.voiceId,
        mimeType: synthesized.mimeType,
        sizeBytes: synthesized.bytes.byteLength,
        delivered,
        ...(deliveryMessage !== undefined ? { message: deliveryMessage } : {}),
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof MediaToolkit.tools>;

export const layer = McpToolAccess.toLayer(MediaToolkit, handlers);
