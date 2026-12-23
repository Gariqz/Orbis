import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../../../config.ts";
import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ImageGenerationService from "../../../media/ImageGenerationService.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as TtsService from "../../../speech/TtsService.ts";
import * as ChannelGatewayService from "../../../workspace/ChannelGatewayService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const NonEmptyText = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(4_000));

const MediaAspectRatio = Schema.Literals(["1:1", "16:9", "9:16", "4:3"]);
const MediaLanguage = Schema.Literals(["auto", "id", "en"]);

const MediaGenerateImageInput = Schema.Struct({
  prompt: NonEmptyText.annotate({ description: "Image prompt." }),
  aspectRatio: Schema.optional(MediaAspectRatio),
  deliverToOrigin: Schema.optional(Schema.Boolean),
  caption: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000))),
});

const MediaGenerateImageResult = Schema.Struct({
  ok: Schema.Boolean,
  provider: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Int,
  fileName: Schema.String,
  filePath: Schema.optional(Schema.String),
  delivered: Schema.Boolean,
  message: Schema.optional(Schema.String),
});

const MediaRenderVisualInput = Schema.Struct({
  html: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(512_000)).annotate({
    description: "Self-contained HTML.",
  }),
  title: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  deliverToOrigin: Schema.optional(Schema.Boolean),
  caption: Schema.optional(Schema.String.check(Schema.isMaxLength(1_000))),
});

const MediaRenderVisualResult = Schema.Struct({
  ok: Schema.Boolean,
  width: Schema.Int,
  height: Schema.Int,
  sizeBytes: Schema.Int,
  delivered: Schema.Boolean,
  message: Schema.optional(Schema.String),
});

const MediaSpeakInput = Schema.Struct({
  text: NonEmptyText.annotate({ description: "Text to speak." }),
  language: Schema.optional(MediaLanguage),
  deliverToOrigin: Schema.optional(Schema.Boolean),
});

const MediaSpeakResult = Schema.Struct({
  ok: Schema.Boolean,
  engine: Schema.String,
  language: Schema.String,
  voiceId: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Int,
  delivered: Schema.Boolean,
  message: Schema.optional(Schema.String),
});

const MediaGenerateImageTool = Tool.make("t3_media_generate_image", {
  description: "Generate image, optionally send to gateway chat.",
  parameters: MediaGenerateImageInput,
  success: MediaGenerateImageResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ImageGenerationService.ImageGenerationService,
    ServerSettings.ServerSettingsService,
    ChannelGatewayService.ChannelGatewayService,
    ServerConfig.ServerConfig,
    FileSystem.FileSystem,
    Path.Path,
    SecureRandom.SecureRandom,
  ],
})
  .annotate(Tool.Title, "Generate image")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MediaRenderVisualTool = Tool.make("t3_media_render_visual", {
  description: "Render HTML to PNG, optionally send to gateway chat.",
  parameters: MediaRenderVisualInput,
  success: MediaRenderVisualResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    HtmlRender.HtmlRender,
    ChannelGatewayService.ChannelGatewayService,
  ],
})
  .annotate(Tool.Title, "Render visual")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const MediaSpeakTool = Tool.make("t3_media_speak", {
  description: "Synthesize speech, optionally send voice note.",
  parameters: MediaSpeakInput,
  success: MediaSpeakResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    TtsService.TtsService,
    ServerSettings.ServerSettingsService,
    ChannelGatewayService.ChannelGatewayService,
  ],
})
  .annotate(Tool.Title, "Speak audio")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const MediaToolkit = Toolkit.make(
  MediaGenerateImageTool,
  MediaRenderVisualTool,
  MediaSpeakTool,
);
