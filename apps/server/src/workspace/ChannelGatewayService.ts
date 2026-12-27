// @effect-diagnostics nodeBuiltinImport:off -- Constant-time pairing code verification uses node:crypto and non-executing Baileys driver probe uses node:fs/node:module/node:path/node:url.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import {
  type ChatAttachment,
  ChatAttachmentId,
  CommandId,
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  isSecretReference,
  LifeCaptureId,
  LifeCaptureKind,
  type LifeCapturePeriod,
  MAX_GATEWAY_ALLOWLIST_ENTRIES,
  MessageId,
  type MessagingGatewayActionInput,
  type MessagingGatewayActionResult,
  type MessagingGatewayChannel,
  type MessagingGatewayChannelStatus,
  type MessagingGatewayConnectionState,
  MessagingGatewayError,
  type MessagingGatewaysStatusResult,
  type MessagingGatewayTestMessageInput,
  type OrchestrationV2DomainEvent,
  ProjectId,
  type RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  type ScheduledTaskSchedule,
  type ServerSettings as ServerSettingsData,
  settingsSecretLiteral,
  type SettingsSecretValue,
  ThreadId,
  TrimmedNonEmptyString,
  type WhatsAppInboxMessageType,
} from "@t3tools/contracts";
import * as SecretResolver from "@t3tools/secret-provider-core/server/SecretResolver";
import {
  isBlockedPrivateOrMetadataUrl,
  isVoiceStopPhrase,
} from "../../../../packages/shared/src/autonomyPolicy.ts";
import {
  buildPipelineOrchestrationPrompt,
  buildRoleScopedPrompt,
  DEFAULT_ROLE_PIPELINES,
  findRolePipeline,
  parseLeadingRoleOrPipelineDirective,
} from "@t3tools/shared/agentRolePipelines";
import { findConfiguredAgentRole } from "@t3tools/shared/agentRoles";
import { classifyApprovalRisk } from "@t3tools/shared/approvalGateway";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  buildGoalAutopilotPrompt,
  parseGoalAutopilotDirective,
} from "@t3tools/shared/goalAutopilot";
import { normalizeHostname } from "@t3tools/shared/hostClassification";
import {
  chunkOutboundMessage,
  formatGatewayApprovalPrompt,
  frameRemoteChannelMessage,
  generatePairingCode,
  type GatewaySenderIdentity,
  isSenderAllowed,
  isWhatsAppGroupJid,
  normalizePhoneNumber,
  parseGatewayIncomingCommand,
  parseReminderSpec,
  resolveChannelProjectBinding,
} from "@t3tools/shared/messagingGateways";
import {
  evaluateContactPrivacyZone,
  isPrivacyFirewallPaused,
  scrubSensitiveContent,
} from "@t3tools/shared/privacyFirewall";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import { redactMemorySecrets } from "@t3tools/shared/selfImprovingMemory";
import { parseUrl } from "@t3tools/shared/url";
import { getEnabledVerificationGates } from "@t3tools/shared/verificationGates";
import {
  classifyLifeCaptureHeuristically,
  extractReceiptSnap,
} from "@t3tools/shared/lifeCaptureParser";
import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import {
  attachmentFileExtension,
  attachmentRelativePath,
  createAttachmentId,
  createPendingAttachmentId,
} from "../attachmentStore.ts";
import * as AutomationFlowService from "../automations/AutomationFlowService.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as GitWorkflowService from "../git/GitWorkflowService.ts";
import { inferImageExtension } from "../imageMime.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStoreV2 from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as EventHookService from "../scheduledTasks/EventHookService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as TaskBacklogService from "../scheduledTasks/TaskBacklogService.ts";
import { requireSettingsSecret } from "../secrets/settingsSecretValue.ts";
import * as ServerSettings from "../serverSettings.ts";
import { decodeAudioTo16kMonoFloat32Pcm } from "../speech/audioDecode.ts";
import * as CloudSpeech from "../speech/CloudSpeech.ts";
import * as SpeechService from "../speech/SpeechService.ts";
import * as TtsService from "../speech/TtsService.ts";
import * as LifeCaptureService from "../life/LifeCaptureService.ts";
import * as ProactivePredictionService from "../life/ProactivePredictionService.ts";
import * as TimeTravelRecallService from "../life/TimeTravelRecallService.ts";
import * as OsControlService from "../osControl/OsControlService.ts";
import * as EphemeralClipboardService from "../peer/EphemeralClipboardService.ts";
import * as PrivacyFirewallService from "../privacy/PrivacyFirewallService.ts";
import * as SelfImprovingMemoryService from "./SelfImprovingMemoryService.ts";
import * as VerificationRunner from "./VerificationRunner.ts";
import * as WhatsAppAutoReplyService from "./WhatsAppAutoReplyService.ts";

const CHANNELS: ReadonlyArray<MessagingGatewayChannel> = [
  "telegram",
  "discord",
  "slack",
  "whatsapp",
];

const MAX_AUDIO_BYTES = 15 * 1024 * 1024;
const MAX_FILE_BYTES = 10 * 1024 * 1024;

const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_PAIRING_FAILED_ATTEMPTS = 5;
const MAX_PAIRING_COOLDOWN_ENTRIES = 512;
const PAIRING_COOLDOWN_BASE_MS = 2_000;
const PAIRING_COOLDOWN_MAX_MS = 128_000;
const MAX_RECENT_THREADS = 10;
const MAX_THREAD_ORIGINS = 500;
const MAX_OUTBOX_ROWS = 100;
const MAX_OUTBOX_ATTEMPTS = 5;
const OUTBOX_TTL_HOURS = 24;
const OUTBOX_RETRY_BASE_MS = 5_000;
const MAX_TRACKED_OUTBOUND_IDS = 500;
const MAX_RECENT_WHATSAPP_INBOUND_IDS = 500;
const MAX_DEDUPED_INCOMING_IDS = 250;
const HTTP_TIMEOUT_MS = 10_000;
const MEDIA_DOWNLOAD_TIMEOUT_MS = 20_000;
const MEDIA_UPLOAD_TIMEOUT_MS = 20_000;
const TELEGRAM_POLL_TIMEOUT_MS = 60_000;
const RECONNECT_MIN_DELAY_MS = 2_000;
const RECONNECT_MAX_DELAY_MS = 60_000;
const TELEGRAM_ALLOWED_UPDATES_PARAM = encodeURIComponent('["message","callback_query"]');
const FATAL_DISCORD_CLOSE_CODES = new Set([4004, 4010, 4011, 4012, 4013, 4014]);
const TELEGRAM_CALLBACK_TEXT_MAX_CHARS = 200;
const SLACK_BLOCK_SECTION_TEXT_MAX_CHARS = 3000;
const TELEGRAM_TYPING_INTERVAL_MS = 4_500;
const STREAMING_TYPING_INTERVAL_MS = 8_000;
const STREAMING_EDIT_DEBOUNCE_MS = 1_800;
const MAX_STREAMING_EDITS_PER_RUN = 15;
const VOICE_TTS_MAX_CHARS = 1_200;

let cachedWhatsAppDriverInstalled: boolean | undefined;

function probeWhatsAppDriverInstalled(): boolean {
  if (cachedWhatsAppDriverInstalled !== undefined) {
    return cachedWhatsAppDriverInstalled;
  }
  let installed = false;
  try {
    const bundledWasmPath = NodeURL.fileURLToPath(new URL("./wasm/simd.wasm", import.meta.url));
    if (NodeFS.existsSync(bundledWasmPath)) {
      installed = true;
    }
  } catch {
    // Ignore URL resolution errors in non-file environments.
  }
  if (!installed) {
    try {
      const req = NodeModule.createRequire(import.meta.url);
      try {
        const directWasm = req.resolve("@whiskeysockets/baileys-core/dist/wasm/simd.wasm");
        if (NodeFS.existsSync(directWasm)) {
          installed = true;
        }
      } catch {
        const baileysPkg = req.resolve("@whiskeysockets/baileys/package.json");
        const coreEntry = NodeModule.createRequire(baileysPkg).resolve(
          "@whiskeysockets/baileys-core",
        );
        const wasmPath = NodePath.join(NodePath.dirname(coreEntry), "wasm", "simd.wasm");
        if (NodeFS.existsSync(wasmPath)) {
          installed = true;
        }
      }
    } catch {
      // Baileys driver package is not installed.
    }
  }
  cachedWhatsAppDriverInstalled = installed;
  return installed;
}

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJsonSync = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJsonPretty = Schema.encodeUnknownEffect(fromJsonStringPretty(Schema.Unknown));
const decodeLifeCaptureKindOption = Schema.decodeUnknownOption(LifeCaptureKind);
const isMessagingGatewayError = Schema.is(MessagingGatewayError);

function parseRecapPeriod(raw: string): LifeCapturePeriod {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "minggu" || normalized === "minggu ini" || normalized === "week") {
    return "week";
  }
  if (normalized === "bulan" || normalized === "bulan ini" || normalized === "month") {
    return "month";
  }
  if (normalized === "all" || normalized === "semua") {
    return "all";
  }
  return "today";
}

const CHANNEL_MAX_CHARS: Readonly<Record<MessagingGatewayChannel, number>> = {
  telegram: 4096,
  discord: 2000,
  slack: 4000,
  whatsapp: 4096,
};

export interface GatewayWebSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export type GatewayWebSocketFactory = (url: string) => GatewayWebSocket;

export interface BaileysConnectionUpdate {
  readonly connection?: "open" | "connecting" | "close" | undefined;
  readonly qr?: string | undefined;
  readonly lastDisconnect?:
    | {
        readonly error?: unknown;
      }
    | undefined;
}

export interface BaileysMediaPayload {
  readonly url?: string | null | undefined;
  readonly mimetype?: string | null | undefined;
  readonly fileName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly caption?: string | null | undefined;
  readonly fileLength?: number | string | { readonly low?: number } | null | undefined;
}

export interface BaileysMessageContent {
  readonly conversation?: string | null | undefined;
  readonly extendedTextMessage?: { readonly text?: string | null | undefined } | null | undefined;
  readonly audioMessage?: BaileysMediaPayload | null | undefined;
  readonly imageMessage?: BaileysMediaPayload | null | undefined;
  readonly documentMessage?: BaileysMediaPayload | null | undefined;
  readonly ephemeralMessage?:
    | { readonly message?: BaileysMessageContent | null | undefined }
    | null
    | undefined;
  readonly viewOnceMessage?:
    | { readonly message?: BaileysMessageContent | null | undefined }
    | null
    | undefined;
  readonly viewOnceMessageV2?:
    | { readonly message?: BaileysMessageContent | null | undefined }
    | null
    | undefined;
  readonly viewOnceMessageV2Extension?:
    | { readonly message?: BaileysMessageContent | null | undefined }
    | null
    | undefined;
  readonly editedMessage?:
    | { readonly message?: BaileysMessageContent | null | undefined }
    | null
    | undefined;
  readonly deviceSentMessage?:
    | { readonly message?: BaileysMessageContent | null | undefined }
    | null
    | undefined;
  readonly protocolMessage?:
    | { readonly editedMessage?: BaileysMessageContent | null | undefined }
    | null
    | undefined;
}

export interface BaileysIncomingMessage {
  readonly key?:
    | {
        readonly id?: string | null | undefined;
        readonly remoteJid?: string | null | undefined;
        readonly remoteJidAlt?: string | null | undefined;
        readonly participant?: string | null | undefined;
        readonly fromMe?: boolean | null | undefined;
      }
    | undefined;
  readonly pushName?: string | null | undefined;
  readonly message?: BaileysMessageContent | null | undefined;
}

export interface BaileysMessagesUpsert {
  readonly type: string;
  readonly messages: ReadonlyArray<BaileysIncomingMessage>;
}

export type BaileysOutboundContent =
  | { readonly text: string }
  | {
      readonly audio: Buffer;
      readonly mimetype: string;
      readonly ptt?: boolean | undefined;
    }
  | {
      readonly image: Buffer;
      readonly caption?: string | undefined;
      readonly mimetype?: string | undefined;
    };

export interface BaileysSocketLike {
  readonly user?:
    | {
        readonly id?: string;
        readonly lid?: string;
        readonly name?: string;
      }
    | undefined;
  readonly ev: {
    on(event: "connection.update", listener: (update: BaileysConnectionUpdate) => void): void;
    on(event: "creds.update", listener: () => void): void;
    on(event: "messages.upsert", listener: (upsert: BaileysMessagesUpsert) => void): void;
  };
  sendMessage(
    jid: string,
    content: BaileysOutboundContent,
  ): Promise<
    { readonly key?: { readonly id?: string | null | undefined } | undefined } | undefined
  >;
  presenceSubscribe?(jid: string): Promise<void>;
  sendPresenceUpdate?(
    type: "composing" | "recording" | "paused" | "available",
    jid: string,
  ): Promise<void>;
  logout?(msg?: string): Promise<void>;
  end?(error?: Error | undefined): Promise<void> | void;
}

export interface BaileysModuleLike {
  readonly default?: (config: unknown) => BaileysSocketLike;
  readonly makeWASocket?: (config: unknown) => BaileysSocketLike;
  readonly makeCacheableSignalKeyStore?: (store: unknown, logger?: unknown) => unknown;
  readonly useMultiFileAuthState: (folder: string) => Promise<{
    readonly state: unknown;
    readonly saveCreds: () => Promise<void>;
  }>;
  readonly downloadMediaMessage?: (
    message: BaileysIncomingMessage,
    type: "buffer" | "stream",
    options: unknown,
  ) => Promise<Uint8Array>;
  readonly DisconnectReason?: {
    readonly loggedOut?: number;
    readonly forbidden?: number;
    readonly multideviceMismatch?: number;
    readonly connectionReplaced?: number;
    readonly badSession?: number;
  };
}

export type WhatsAppLoader = () => Promise<BaileysModuleLike>;

export interface GatewayProjectSummary {
  readonly id: ProjectId;
  readonly title: string;
  readonly workspaceRoot: string;
}

export interface GatewayPendingRequestSummary {
  readonly id: RuntimeRequestId;
  readonly kind: string;
  readonly status: string;
}

export interface GatewayPendingRequestDetails {
  readonly requestId: RuntimeRequestId;
  readonly requestKind: string;
  readonly command?: string | null | undefined;
  readonly detail?: string | null | undefined;
  readonly path?: string | null | undefined;
  readonly reason?: string | null | undefined;
  readonly pushHooks?: unknown;
}

export type SpeechTranscriber = (input: {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly fileName: string;
}) => Effect.Effect<string | null, MessagingGatewayError>;

export interface BridgeDispatcher {
  readonly listProjects: () => Effect.Effect<
    ReadonlyArray<GatewayProjectSummary>,
    MessagingGatewayError
  >;
  readonly getThreadProjectId: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectId | null, MessagingGatewayError>;
  readonly sendToThread: (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly text: string;
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
    readonly settings?: ServerSettingsData | undefined;
    readonly runtimeModeCeiling?: "approval-required" | undefined;
  }) => Effect.Effect<{ readonly runId: RunId | null }, MessagingGatewayError>;
  readonly launchThread: (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly text: string;
    readonly title: string;
    readonly settings: ServerSettingsData;
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
    readonly useWorktree?: boolean | undefined;
  }) => Effect.Effect<{ readonly threadId: ThreadId }, MessagingGatewayError>;
  readonly respondToRequest: (input: {
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly decision: "accept" | "decline";
  }) => Effect.Effect<void, MessagingGatewayError>;
  readonly listPendingRequests: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<GatewayPendingRequestSummary>, MessagingGatewayError>;
  readonly readLatestAssistantReply: (input: {
    readonly threadId: ThreadId;
    readonly runId: RunId;
  }) => Effect.Effect<string | null, MessagingGatewayError>;
  readonly readRunFailureDetail?:
    | ((input: {
        readonly threadId: ThreadId;
        readonly runId: RunId;
      }) => Effect.Effect<string | null, MessagingGatewayError>)
    | undefined;
  readonly interruptThread?:
    | ((input: {
        readonly threadId: ThreadId;
        readonly projectId: ProjectId;
      }) => Effect.Effect<
        { readonly interrupted: boolean; readonly message: string },
        MessagingGatewayError
      >)
    | undefined;
  readonly getThreadDiffSummary?:
    | ((input: {
        readonly threadId: ThreadId;
        readonly projectId: ProjectId;
      }) => Effect.Effect<string, MessagingGatewayError>)
    | undefined;
  readonly runVerificationGates?:
    | ((input: {
        readonly threadId: ThreadId;
        readonly projectId: ProjectId;
        readonly settings: ServerSettingsData;
      }) => Effect.Effect<string, MessagingGatewayError>)
    | undefined;
  readonly getPendingRequestDetails?:
    | ((input: {
        readonly threadId: ThreadId;
        readonly requestId: RuntimeRequestId;
      }) => Effect.Effect<GatewayPendingRequestDetails | null, MessagingGatewayError>)
    | undefined;
  readonly listScheduledTasks?:
    | (() => Effect.Effect<
        ReadonlyArray<{
          readonly id: string;
          readonly name: string;
          readonly enabled: boolean;
          readonly scheduleLabel: string;
          readonly nextRunAt: string | null;
          readonly lastRunStatus: string;
        }>,
        MessagingGatewayError
      >)
    | undefined;
  readonly runScheduledTask?:
    | ((taskId: string) => Effect.Effect<void, MessagingGatewayError>)
    | undefined;
  readonly setScheduledTaskEnabled?:
    | ((taskId: string, enabled: boolean) => Effect.Effect<void, MessagingGatewayError>)
    | undefined;
  readonly createReminderTask?:
    | ((input: {
        readonly name: string;
        readonly prompt: string;
        readonly projectId?: ProjectId | undefined;
        readonly schedule:
          | { readonly type: "once"; readonly runAt: string }
          | {
              readonly type: "fixed_time";
              readonly timeOfDay: string;
              readonly weekdays?: ReadonlyArray<number> | undefined;
            };
        readonly channel: MessagingGatewayChannel;
        readonly conversationId: string;
      }) => Effect.Effect<
        { readonly id: string; readonly nextRunAt: string | null },
        MessagingGatewayError
      >)
    | undefined;
  readonly listBacklog?:
    | (() => Effect.Effect<
        ReadonlyArray<{
          readonly id: string;
          readonly title: string;
          readonly status: string;
          readonly priority: number;
        }>,
        MessagingGatewayError
      >)
    | undefined;
  readonly enqueueBacklog?:
    | ((input: {
        readonly title: string;
        readonly prompt: string;
        readonly projectId?: ProjectId | undefined;
      }) => Effect.Effect<{ readonly id: string }, MessagingGatewayError>)
    | undefined;
  readonly cancelBacklog?: ((id: string) => Effect.Effect<void, MessagingGatewayError>) | undefined;
  readonly listHooks?:
    | (() => Effect.Effect<
        ReadonlyArray<{
          readonly id: string;
          readonly name: string;
          readonly kind: string;
          readonly enabled: boolean;
        }>,
        MessagingGatewayError
      >)
    | undefined;
  readonly setHookEnabled?:
    | ((id: string, enabled: boolean) => Effect.Effect<void, MessagingGatewayError>)
    | undefined;
}

export interface GatewayBridgeHooks {
  readonly augmentPrompt?:
    | ((input: {
        readonly channel: MessagingGatewayChannel;
        readonly conversationId: string;
        readonly projectId: ProjectId;
        readonly text: string;
      }) => Effect.Effect<string>)
    | undefined;
  readonly speechTranscriber?: SpeechTranscriber | undefined;
}

export interface ChannelGatewayTestOptions {
  readonly whatsappLoader?: WhatsAppLoader | undefined;
  readonly webSocketFactory?: GatewayWebSocketFactory | undefined;
  readonly bridge?: BridgeDispatcher | undefined;
  readonly hooks?: GatewayBridgeHooks | undefined;
  readonly speechTranscriber?: SpeechTranscriber | undefined;
  readonly whatsappDriverInstalled?: boolean | undefined;
  readonly domainEvents?: Stream.Stream<OrchestrationV2DomainEvent> | undefined;
}

interface RecentThreadEntry {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly updatedAt: string;
}

interface ConversationBinding {
  readonly channel: MessagingGatewayChannel;
  readonly conversationId: string;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  readonly title?: string | null | undefined;
  readonly useWorktree?: boolean | undefined;
  readonly recentThreads?: ReadonlyArray<RecentThreadEntry> | undefined;
  readonly updatedAt: string;
}

interface GatewayPersistedState {
  readonly telegramOffset: number;
  readonly recentWhatsAppMessageIds: ReadonlyArray<string>;
  readonly sentWhatsAppMessageIds?: ReadonlyArray<string>;
}

interface GatewayInboundMedia {
  readonly kind: "audio" | "image" | "file";
  readonly fileName: string;
  readonly mimeType: string;
  readonly sizeBytes?: number | undefined;
  readonly downloadUrl?: string | undefined;
  readonly telegramFileId?: string | undefined;
  readonly inlineBytes?: Uint8Array | undefined;
  readonly whatsappMessage?: BaileysIncomingMessage | undefined;
}

interface ChannelRuntimeState {
  state: MessagingGatewayConnectionState;
  accountLabel: string | null;
  qrCode: string | null;
  lastError: string | null;
  updatedAt: string;
  lastInboundAt: string | null;
  lastPairedAt: string | null;
  lastVerifiedAt: string | null;
  userStopped: boolean;
  configKey: string;
  fiber: Fiber.Fiber<void, never> | null;
  closeHandle: (() => void) | null;
}

interface ActivePairingCode {
  readonly code: string;
  readonly expiresAtMs: number;
}

type GatewayQueueEvent =
  | {
      readonly kind: "incoming_message";
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly sender: GatewaySenderIdentity;
      readonly text: string;
      readonly messageId?: string | undefined;
      readonly passiveWorkContextOnly?: boolean | undefined;
      readonly senderName?: string | undefined;
      readonly groupName?: string | undefined;
      readonly slackMessageTs?: string | undefined;
      readonly media?: ReadonlyArray<GatewayInboundMedia> | undefined;
    }
  | {
      readonly kind: "telegram_callback";
      readonly callbackQueryId: string;
      readonly conversationId: string;
      readonly sender: GatewaySenderIdentity;
      readonly data: string;
    }
  | {
      readonly kind: "discord_interaction";
      readonly interactionId: string;
      readonly interactionToken: string;
      readonly conversationId: string;
      readonly sender: GatewaySenderIdentity;
      readonly customId: string;
    }
  | {
      readonly kind: "slack_interaction";
      readonly conversationId: string;
      readonly sender: GatewaySenderIdentity;
      readonly actionId: string;
      readonly responseUrl?: string | undefined;
    }
  | {
      readonly kind: "channel_state";
      readonly channel: MessagingGatewayChannel;
      readonly state: MessagingGatewayConnectionState;
      readonly accountLabel?: string | null | undefined;
      readonly qrCode?: string | null | undefined;
      readonly lastError?: string | null | undefined;
    };

export interface GatewayInlineAction {
  readonly label: string;
  readonly callbackData: string;
}

export interface GatewayThreadOrigin {
  readonly channel: MessagingGatewayChannel;
  readonly conversationId: string;
}

export interface DeliverMediaInput {
  readonly channel: MessagingGatewayChannel;
  readonly conversationId?: string | undefined;
  readonly kind: "voice" | "image";
  readonly bytes: Uint8Array;
  readonly mimeType: string;
  readonly fileName?: string | undefined;
  readonly caption?: string | undefined;
  readonly replyToMessageId?: string | undefined;
  readonly threadId?: ThreadId | undefined;
}

interface OutboxRow {
  readonly id: string;
  readonly channel: MessagingGatewayChannel;
  readonly conversationId: string;
  readonly text: string;
  readonly threadId: string | null;
  readonly attempts: number;
  readonly nextAttemptAt: string;
  readonly createdAt: string;
}

export class ChannelGatewayService extends Context.Service<
  ChannelGatewayService,
  {
    readonly getStatus: Effect.Effect<MessagingGatewaysStatusResult>;
    readonly performAction: (
      input: MessagingGatewayActionInput,
    ) => Effect.Effect<MessagingGatewayActionResult, MessagingGatewayError>;
    readonly sendTestMessage: (
      input: MessagingGatewayTestMessageInput,
    ) => Effect.Effect<MessagingGatewayActionResult, MessagingGatewayError>;
    readonly startRuntime: Effect.Effect<void, never, Scope.Scope>;
    readonly deliverMessage: (input: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId?: string | undefined;
      readonly text: string;
      readonly threadId?: ThreadId | undefined;
      readonly inlineActions?: ReadonlyArray<GatewayInlineAction> | undefined;
    }) => Effect.Effect<{
      readonly delivered: boolean;
      readonly queued?: boolean | undefined;
      readonly error?: string | undefined;
    }>;
    readonly deliverMedia: (input: DeliverMediaInput) => Effect.Effect<{
      readonly delivered: boolean;
      readonly error?: string | undefined;
    }>;
    readonly resolveOriginForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<GatewayThreadOrigin | null>;
    readonly sendWhatsAppReply: (
      jid: string,
      text: string,
      options?: { readonly asVoice?: boolean | undefined },
    ) => Effect.Effect<{ readonly delivered: boolean; readonly error?: string | undefined }>;
    readonly sendWhatsAppTyping: (jid: string) => Effect.Effect<void>;
    readonly sendWhatsAppSelfNotification: (text: string) => Effect.Effect<void>;
  }
>()("t3/workspace/ChannelGatewayService") {}

function bindingMapKey(channel: MessagingGatewayChannel, conversationId: string): string {
  return `${channel}:${conversationId}`;
}

function sanitizeGatewayError(raw: string, secrets: ReadonlyArray<string>): string {
  let cleaned = raw;
  for (const secret of secrets) {
    const trimmed = secret.trim();
    if (trimmed.length > 0) {
      cleaned = cleaned.split(trimmed).join("[REDACTED]");
    }
  }
  cleaned = cleaned.replace(/bot\d+:[A-Za-z0-9_-]+/gi, "bot[REDACTED]");
  cleaned = cleaned.replace(/\bxox[abp]-[A-Za-z0-9-]+\b/g, "[REDACTED]");
  cleaned = cleaned.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
  return cleaned;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "Unknown error";
}

function appendAllowlistUnique(
  current: ReadonlyArray<string>,
  value: string | null | undefined,
): ReadonlyArray<string> {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0) return current;
  if (current.some((entry) => entry.trim() === trimmed)) return current;
  return [...current, trimmed].slice(-MAX_GATEWAY_ALLOWLIST_ENTRIES);
}

function createDefaultWebSocket(url: string): GatewayWebSocket {
  return new globalThis.WebSocket(url) as unknown as GatewayWebSocket;
}

async function defaultWhatsAppLoader(): Promise<BaileysModuleLike> {
  return (await import("@whiskeysockets/baileys")) as unknown as BaileysModuleLike;
}

function createSilentBaileysLogger() {
  const logger: {
    level: string;
    child: () => typeof logger;
    trace: () => void;
    debug: () => void;
    info: () => void;
    warn: () => void;
    error: () => void;
  } = {
    level: "silent",
    child: () => logger,
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
  };
  return logger;
}

function extractMessageEventData(event: unknown): string | null {
  if (typeof event === "string") return event;
  if (event !== null && typeof event === "object" && "data" in event) {
    const data = (event as { readonly data: unknown }).data;
    if (typeof data === "string") return data;
    if (data instanceof ArrayBuffer) {
      return new TextDecoder().decode(new Uint8Array(data));
    }
    if (ArrayBuffer.isView(data)) {
      const copy = new Uint8Array(data.byteLength);
      copy.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      return new TextDecoder().decode(copy);
    }
  }
  return null;
}

function secretConfigKeyPart(
  raw: SettingsSecretValue | undefined,
  resolved: string | null,
): string {
  const rawKey = isSecretReference(raw)
    ? `ref:${raw.provider}:${raw.reference}`
    : `lit:${raw ?? ""}`;
  if (resolved !== null && resolved.length > 0) {
    const digest = NodeCrypto.createHash("sha256").update(resolved).digest("hex").slice(0, 16);
    return `${rawKey}:${digest}`;
  }
  return rawKey;
}

function trackBoundedSet(set: Set<string>, value: string, maxSize: number): void {
  if (set.has(value)) {
    set.delete(value);
    set.add(value);
    return;
  }
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(value);
}

function unwrapWhatsAppMessage(
  raw: BaileysMessageContent | null | undefined,
): BaileysMessageContent | null | undefined {
  let current = raw;
  for (let depth = 0; depth < 8 && current != null; depth += 1) {
    const next =
      current.ephemeralMessage?.message ??
      current.viewOnceMessage?.message ??
      current.viewOnceMessageV2?.message ??
      current.viewOnceMessageV2Extension?.message ??
      current.editedMessage?.message ??
      current.deviceSentMessage?.message ??
      current.protocolMessage?.editedMessage;
    if (next == null) break;
    current = next;
  }
  return current;
}

function formatTelegramConversationId(chatId: string, messageThreadId?: number): string {
  if (
    typeof messageThreadId === "number" &&
    Number.isInteger(messageThreadId) &&
    messageThreadId > 0
  ) {
    return `${chatId}:topic:${messageThreadId}`;
  }
  return chatId;
}

function parseTelegramConversationTarget(conversationId: string): {
  readonly chatId: string;
  readonly messageThreadId?: number;
} {
  const match = /^(.+):topic:(\d+)$/.exec(conversationId);
  if (match !== null) {
    const messageThreadId = Number.parseInt(match[2]!, 10);
    if (Number.isSafeInteger(messageThreadId) && messageThreadId > 0) {
      return { chatId: match[1]!, messageThreadId };
    }
  }
  return { chatId: conversationId };
}

function formatSlackConversationId(channelId: string, threadTs?: string): string {
  const trimmed = threadTs?.trim() ?? "";
  return trimmed.length > 0 ? `${channelId}:thread:${trimmed}` : channelId;
}

function parseSlackConversationTarget(conversationId: string): {
  readonly channel: string;
  readonly threadTs?: string;
} {
  const match = /^(.+):thread:([^:]+)$/.exec(conversationId);
  if (match !== null) {
    return { channel: match[1]!, threadTs: match[2]! };
  }
  return { channel: conversationId };
}

function formatThreadTitle(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (firstLine.length === 0) return "Remote chat";
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
}

function constantTimeCodeEquals(submitted: string, expected: string): boolean {
  const left = NodeCrypto.createHash("sha256").update(submitted.trim().toUpperCase()).digest();
  const right = NodeCrypto.createHash("sha256").update(expected.trim().toUpperCase()).digest();
  return NodeCrypto.timingSafeEqual(left, right);
}

function computeReconnectDelayMs(attempt: number): number {
  const base = Math.min(
    RECONNECT_MAX_DELAY_MS,
    RECONNECT_MIN_DELAY_MS * 2 ** Math.min(attempt, 10),
  );
  const hash = Math.imul((Math.trunc(attempt) + 1) | 0, 0x9e3779b1) >>> 0;
  const jitter = 0.8 + (hash / 0x1_0000_0000) * 0.4;
  return Math.max(
    RECONNECT_MIN_DELAY_MS,
    Math.min(RECONNECT_MAX_DELAY_MS, Math.round(base * jitter)),
  );
}

function archiveRecentThread(
  existing: ReadonlyArray<RecentThreadEntry> | undefined,
  entry: RecentThreadEntry,
): ReadonlyArray<RecentThreadEntry> {
  const filtered = (existing ?? []).filter((item) => item.threadId !== entry.threadId);
  return [entry, ...filtered].slice(0, MAX_RECENT_THREADS);
}

function parseBaileysFileLength(
  value: number | string | { readonly low?: number } | null | undefined,
): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
  if (typeof value === "string") {
    const parsed = Number.parseInt(value, 10);
    if (Number.isFinite(parsed) && parsed >= 0) return parsed;
  }
  if (value !== null && typeof value === "object" && typeof value.low === "number") {
    return value.low >= 0 ? value.low : undefined;
  }
  return undefined;
}

function classifyMediaKind(mimeType: string, fileName: string): "audio" | "image" | "file" {
  const mimeLower = mimeType.toLowerCase();
  if (
    mimeLower.startsWith("audio/") ||
    /\.(ogg|oga|opus|mp3|wav|m4a|aac|flac|webm)$/i.test(fileName)
  ) {
    return "audio";
  }
  if (mimeLower.startsWith("image/") || /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(fileName)) {
    return "image";
  }
  return "file";
}

function isSlackOutboundHostname(hostname: string): boolean {
  return hostname === "slack.com" || hostname.endsWith(".slack.com");
}

export function validateChannelOutboundUrl(
  rawUrl: string,
  channel: MessagingGatewayChannel,
): string | null {
  const trimmed = rawUrl.trim();
  const parsed = parseUrl(trimmed);
  if (parsed === null || parsed.protocol !== "https:") {
    return null;
  }
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return null;
  }
  if (parsed.hostname.endsWith("..") || isBlockedPrivateOrMetadataUrl(trimmed, false)) {
    return null;
  }
  const hostname = normalizeHostname(parsed.hostname);
  if (hostname.length === 0) {
    return null;
  }
  switch (channel) {
    case "slack":
      return isSlackOutboundHostname(hostname) ? parsed.toString() : null;
    case "discord":
      return hostname === "cdn.discordapp.com" ||
        hostname === "media.discordapp.net" ||
        hostname === "discord.com"
        ? parsed.toString()
        : null;
    case "telegram":
      return hostname === "api.telegram.org" ? parsed.toString() : null;
    case "whatsapp":
      return null;
  }
}

function formatScheduleLabel(schedule: ScheduledTaskSchedule): string {
  switch (schedule.type) {
    case "interval": {
      const minutes = Math.round(schedule.everyMs / 60_000);
      return schedule.everyMs % 60_000 === 0 && minutes >= 1
        ? `every ${minutes}m`
        : `every ${schedule.everyMs}ms`;
    }
    case "fixed_time": {
      const days = schedule.weekdays;
      if (days === undefined || days.length === 0 || days.length === 7) {
        return `daily ${schedule.timeOfDay}`;
      }
      const key = [...days].toSorted((a, b) => a - b).join(",");
      return key === "1,2,3,4,5"
        ? `weekdays ${schedule.timeOfDay}`
        : `days[${key}] ${schedule.timeOfDay}`;
    }
    case "cron":
      return `cron(${schedule.expression})`;
    case "once":
      return `once(${schedule.runAt})`;
    case "webhook":
      return "webhook";
    case "url_watch":
      return `watch(${schedule.url})`;
    case "digest":
      return `digest(${schedule.expression ?? schedule.timeOfDay ?? "auto"})`;
  }
}

function makeProductionBridge(input: {
  readonly threadsOpt: Option.Option<ThreadManagementService.ThreadManagementService["Service"]>;
  readonly launchesOpt: Option.Option<ThreadLaunchService.ThreadLaunchService["Service"]>;
  readonly projectsOpt: Option.Option<ProjectStoreV2.ProjectStoreV2["Service"]>;
  readonly gitWorkflowOpt: Option.Option<GitWorkflowService.GitWorkflowService["Service"]>;
  readonly verificationRunnerOpt: Option.Option<VerificationRunner.VerificationRunner["Service"]>;
  readonly scheduledTaskOpt: Option.Option<ScheduledTaskService.ScheduledTaskService["Service"]>;
  readonly taskBacklogOpt: Option.Option<TaskBacklogService.TaskBacklogService["Service"]>;
  readonly eventHookOpt: Option.Option<EventHookService.EventHookService["Service"]>;
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly nextUuid: Effect.Effect<string>;
}): BridgeDispatcher {
  const requireThreads = Effect.fnUntraced(function* () {
    if (Option.isNone(input.threadsOpt)) {
      return yield* new MessagingGatewayError({
        message: "Thread management service is unavailable.",
      });
    }
    return input.threadsOpt.value;
  });

  const requireLaunches = Effect.fnUntraced(function* () {
    if (Option.isNone(input.launchesOpt)) {
      return yield* new MessagingGatewayError({
        message: "Thread launch service is unavailable.",
      });
    }
    return input.launchesOpt.value;
  });

  const requireProjects = Effect.fnUntraced(function* () {
    if (Option.isNone(input.projectsOpt)) {
      return yield* new MessagingGatewayError({
        message: "Project store is unavailable.",
      });
    }
    return input.projectsOpt.value;
  });

  const requireScheduledTasks = Effect.fnUntraced(function* () {
    if (Option.isNone(input.scheduledTaskOpt)) {
      return yield* new MessagingGatewayError({
        message: "Scheduled task service is unavailable.",
      });
    }
    return input.scheduledTaskOpt.value;
  });

  const requireTaskBacklog = Effect.fnUntraced(function* () {
    if (Option.isNone(input.taskBacklogOpt)) {
      return yield* new MessagingGatewayError({
        message: "Task backlog service is unavailable.",
      });
    }
    return input.taskBacklogOpt.value;
  });

  const requireEventHooks = Effect.fnUntraced(function* () {
    if (Option.isNone(input.eventHookOpt)) {
      return yield* new MessagingGatewayError({
        message: "Event hook service is unavailable.",
      });
    }
    return input.eventHookOpt.value;
  });

  const resolveAutomationProjectId = Effect.fnUntraced(function* (
    explicitProjectId: ProjectId | undefined,
    settings: ServerSettingsData,
  ): Effect.fn.Return<ProjectId, MessagingGatewayError> {
    if (explicitProjectId !== undefined) return explicitProjectId;
    if (settings.messagingGateways.defaultProjectId !== null) {
      return settings.messagingGateways.defaultProjectId;
    }
    const store = yield* requireProjects();
    const rows = yield* store
      .list()
      .pipe(
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({ message: `Failed to list projects: ${cause.message}` }),
        ),
      );
    const active = rows.find((row) => row.archivedAt === null && row.deletedAt === null);
    if (active === undefined) {
      return yield* new MessagingGatewayError({
        message: "No active projects found. Create a project in Orbis first.",
      });
    }
    return active.projectId;
  });

  const resolveThreadCwd = Effect.fnUntraced(function* (
    threadId: ThreadId,
    projectId: ProjectId,
  ): Effect.fn.Return<string, MessagingGatewayError> {
    if (Option.isSome(input.threadsOpt)) {
      const shell = yield* input.threadsOpt.value
        .getThreadShell(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (shell?.worktreePath) {
        return shell.worktreePath;
      }
    }
    const store = yield* requireProjects();
    const projectOpt = yield* store.get(projectId).pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(projectOpt)) {
      return yield* new MessagingGatewayError({
        message: `Project ${projectId} was not found.`,
      });
    }
    return projectOpt.value.workspaceRoot;
  });

  const resolveWorktreeBaseRef = Effect.fnUntraced(function* (cwd: string) {
    const conventional = ["main", "master"];
    if (Option.isSome(input.gitWorkflowOpt)) {
      const git = input.gitWorkflowOpt.value;
      const remoteName = yield* git
        .resolvePrimaryRemoteName(cwd)
        .pipe(Effect.orElseSucceed(() => null));
      if (remoteName !== null) {
        const remoteDefault = yield* git
          .resolveDefaultBranchName(cwd, remoteName)
          .pipe(Effect.orElseSucceed(() => null));
        for (const branch of remoteDefault === null
          ? conventional
          : [remoteDefault, ...conventional]) {
          if (
            yield* git
              .hasRefNamed({ cwd, refName: `refs/remotes/${remoteName}/${branch}` })
              .pipe(Effect.orElseSucceed(() => false))
          ) {
            return `${remoteName}/${branch}`;
          }
        }
      }
      for (const branch of conventional) {
        if (
          yield* git
            .hasRefNamed({ cwd, refName: `refs/heads/${branch}` })
            .pipe(Effect.orElseSucceed(() => false))
        ) {
          return branch;
        }
      }
      const current = yield* git.currentBranch(cwd).pipe(Effect.orElseSucceed(() => null));
      if (current !== null && current.trim().length > 0) return current;
    }
    return "main";
  });

  return {
    listProjects: Effect.fn("ChannelGatewayService.bridge.listProjects")(function* () {
      const store = yield* requireProjects();
      const rows = yield* store
        .list()
        .pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({ message: `Failed to list projects: ${cause.message}` }),
          ),
        );
      const active = rows.filter((row) => row.archivedAt === null && row.deletedAt === null);
      return active.map((row) => ({
        id: row.projectId,
        title: row.title,
        workspaceRoot: row.workspaceRoot,
      }));
    }),
    getThreadProjectId: Effect.fn("ChannelGatewayService.bridge.getThreadProjectId")(
      function* (threadId) {
        const threads = yield* requireThreads();
        const shell = yield* threads
          .getThreadShell(threadId)
          .pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({ message: `Failed to read thread: ${cause.message}` }),
            ),
          );
        if (shell === null || shell.deletedAt !== null) return null;
        return shell.projectId;
      },
    ),
    sendToThread: Effect.fn("ChannelGatewayService.bridge.sendToThread")(function* (sendInput) {
      const threads = yield* requireThreads();
      const requireApproval =
        sendInput.runtimeModeCeiling === "approval-required" ||
        sendInput.settings?.messagingGateways.requireApprovalForRemoteTools === true;
      if (requireApproval) {
        const shell = yield* threads
          .getThreadShell(sendInput.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        if (shell !== null && shell.runtimeMode === "full-access") {
          const modeToken = yield* input.nextUuid;
          yield* threads
            .dispatch({
              type: "thread.runtime-mode.set",
              commandId: CommandId.make(`gateway-mode:${modeToken}`),
              threadId: sendInput.threadId,
              runtimeMode: "approval-required",
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new MessagingGatewayError({
                    message: `Refusing remote dispatch while thread is in full-access mode: ${errorMessage(cause)}`,
                  }),
              ),
            );
        }
      }
      const token = yield* input.nextUuid;
      const result = yield* threads
        .sendToThread({
          projectId: sendInput.projectId,
          commandId: CommandId.make(`gateway-send:${token}`),
          threadId: sendInput.threadId,
          messageId: MessageId.make(`gateway-msg:${token}`),
          text: sendInput.text,
          attachments: sendInput.attachments ?? [],
          mode: "auto",
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to dispatch message: ${errorMessage(cause)}`,
              }),
          ),
        );
      return { runId: result.run.id };
    }),
    launchThread: Effect.fn("ChannelGatewayService.bridge.launchThread")(function* (launchInput) {
      const launches = yield* requireLaunches();
      const projectRow = Option.isSome(input.projectsOpt)
        ? yield* input.projectsOpt.value
            .get(launchInput.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none()))
        : Option.none();
      const resolved = resolveProjectSettings(
        launchInput.settings,
        launchInput.projectId,
        Option.getOrUndefined(projectRow),
      );
      const modelSelection =
        resolved.settings.defaultModelSelection ??
        resolved.settings.fallbackModelSelection ??
        resolved.settings.textGenerationModelSelection;
      const runtimeMode = launchInput.settings.messagingGateways.requireApprovalForRemoteTools
        ? ("approval-required" as const)
        : resolved.settings.defaultRuntimeMode;
      const workspaceStrategy =
        launchInput.useWorktree && Option.isSome(projectRow)
          ? {
              type: "worktree" as const,
              baseRef: yield* resolveWorktreeBaseRef(projectRow.value.workspaceRoot),
              startFromOrigin: true,
            }
          : { type: "root" as const };
      const token = yield* input.nextUuid;
      const result = yield* launches
        .launch({
          commandId: CommandId.make(`gateway-launch:${token}`),
          threadId: launchInput.threadId,
          projectId: launchInput.projectId,
          title: launchInput.title,
          generateTitle: true,
          modelSelection,
          runtimeMode,
          interactionMode: "default",
          workspaceStrategy,
          initialMessage: {
            messageId: MessageId.make(`gateway-msg:${token}`),
            text: launchInput.text,
            attachments: launchInput.attachments ?? [],
          },
          createdBy: "user",
          creationSource: "server",
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to launch thread: ${errorMessage(cause)}`,
              }),
          ),
        );
      return { threadId: result.threadId };
    }),
    respondToRequest: Effect.fn("ChannelGatewayService.bridge.respondToRequest")(function* (req) {
      const threads = yield* requireThreads();
      const token = yield* input.nextUuid;
      yield* threads
        .dispatch({
          type: "runtime-request.respond",
          commandId: CommandId.make(`gateway-resp:${token}`),
          threadId: req.threadId,
          requestId: req.requestId,
          decision: req.decision,
        })
        .pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to respond to approval request: ${errorMessage(cause)}`,
              }),
          ),
        );
    }),
    listPendingRequests: Effect.fn("ChannelGatewayService.bridge.listPendingRequests")(
      function* (threadId) {
        const threads = yield* requireThreads();
        const records = yield* threads.getThreadRecords(threadId, ["runtimeRequests"]).pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to load pending requests: ${errorMessage(cause)}`,
              }),
          ),
        );
        return records.runtimeRequests
          .filter((request) => request.status === "pending")
          .map((request) => ({
            id: request.id,
            kind: request.kind,
            status: request.status,
          }));
      },
    ),
    readLatestAssistantReply: Effect.fn("ChannelGatewayService.bridge.readLatestAssistantReply")(
      function* (replyInput) {
        const threads = yield* requireThreads();
        const records = yield* threads.getThreadRecords(replyInput.threadId, ["messages"]).pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to read assistant reply: ${errorMessage(cause)}`,
              }),
          ),
        );
        const matchingRun = records.messages.findLast(
          (message) =>
            message.role === "assistant" &&
            message.runId === replyInput.runId &&
            message.text.trim().length > 0,
        );
        if (replyInput.runId != null && String(replyInput.runId).length > 0) {
          return matchingRun?.text ?? null;
        }
        const latest = records.messages.findLast(
          (message) => message.role === "assistant" && message.text.trim().length > 0,
        );
        return latest?.text ?? null;
      },
    ),
    readRunFailureDetail: Effect.fn("ChannelGatewayService.bridge.readRunFailureDetail")(
      function* (failureInput) {
        if (Option.isNone(input.threadsOpt)) {
          return null;
        }
        const threads = input.threadsOpt.value;
        const records = yield* threads
          .getThreadRecords(failureInput.threadId, ["turnItems"], {
            runIds: [failureInput.runId],
            turnItemTypes: ["error"],
          })
          .pipe(Effect.orElseSucceed(() => null));
        const errorItem = records?.turnItems.findLast(
          (item) =>
            item.type === "error" && (item.runId === null || item.runId === failureInput.runId),
        );
        if (errorItem?.type === "error") {
          const msg = errorItem.failure.message.trim();
          const title = errorItem.title?.trim() ?? "";
          if (msg.length > 0 && title.length > 0 && !msg.includes(title)) {
            return `${title}: ${msg}`;
          }
          if (msg.length > 0) return msg;
          if (title.length > 0) return title;
        }
        const shell = yield* threads
          .getThreadShell(failureInput.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const shellError = shell?.lastError?.trim();
        return shellError && shellError.length > 0 ? shellError : null;
      },
    ),
    interruptThread: Effect.fn("ChannelGatewayService.bridge.interruptThread")(
      function* (interruptInput) {
        const threads = yield* requireThreads();
        const token = yield* input.nextUuid;
        const outcome = yield* threads
          .interruptThread({
            projectId: interruptInput.projectId,
            commandId: CommandId.make(`gateway-interrupt:${token}`),
            threadId: interruptInput.threadId,
            reason: "Interrupted from messaging gateway.",
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Failed to interrupt thread: ${errorMessage(cause)}`,
                }),
            ),
          );
        switch (outcome.type) {
          case "interrupt_requested":
            return {
              interrupted: true,
              message: `Interrupted active run ${outcome.run.id}.`,
            };
          case "no_active_run":
            return {
              interrupted: false,
              message: "No active run is currently executing on this thread.",
            };
          case "already_terminal":
            return {
              interrupted: false,
              message: `Run ${outcome.run.id} already ended (${outcome.run.status}).`,
            };
        }
      },
    ),
    getThreadDiffSummary: Effect.fn("ChannelGatewayService.bridge.getThreadDiffSummary")(
      function* (diffInput) {
        if (Option.isNone(input.gitWorkflowOpt)) {
          return "Git status service is unavailable.";
        }
        const cwd = yield* resolveThreadCwd(diffInput.threadId, diffInput.projectId);
        const status = yield* input.gitWorkflowOpt.value.status({ cwd }).pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to read git status: ${errorMessage(cause)}`,
              }),
          ),
        );
        if (!status.isRepo) {
          return "Workspace is not a Git repository.";
        }
        const header = `Branch: ${status.refName ?? "detached"}`;
        if (!status.hasWorkingTreeChanges && status.workingTree.files.length === 0) {
          return `${header}\nWorking tree is clean.`;
        }
        const maxFiles = 25;
        const shownFiles = status.workingTree.files
          .slice(0, maxFiles)
          .map((file) => `- ${file.path} (+${file.insertions}/-${file.deletions})`);
        const remaining = status.workingTree.files.length - shownFiles.length;
        return [
          header,
          `Changes: ${status.workingTree.files.length} file(s), +${status.workingTree.insertions}/-${status.workingTree.deletions}`,
          ...shownFiles,
          ...(remaining > 0 ? [`... and ${remaining} more file(s)`] : []),
        ].join("\n");
      },
    ),
    runVerificationGates: Effect.fn("ChannelGatewayService.bridge.runVerificationGates")(
      function* (verifyInput) {
        if (Option.isNone(input.verificationRunnerOpt)) {
          return "Verification runner is unavailable.";
        }
        const projectRow = Option.isSome(input.projectsOpt)
          ? yield* input.projectsOpt.value
              .get(verifyInput.projectId)
              .pipe(Effect.orElseSucceed(() => Option.none()))
          : Option.none();
        const resolved = resolveProjectSettings(
          verifyInput.settings,
          verifyInput.projectId,
          Option.getOrUndefined(projectRow),
        );
        const gatesConfig = resolved.settings.verificationGates;
        if (!gatesConfig.enabled) {
          return "Verification gates are disabled in settings.";
        }
        const enabledGates = getEnabledVerificationGates(gatesConfig.commands);
        if (enabledGates.length === 0) {
          return "No enabled verification gates are configured.";
        }
        const cwd = yield* resolveThreadCwd(verifyInput.threadId, verifyInput.projectId);
        const runResult = yield* input.verificationRunnerOpt.value
          .runGates({
            cwd,
            commands: gatesConfig.commands,
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Verification gates failed to run: ${errorMessage(cause)}`,
                }),
            ),
          );
        const lines = [
          `Verification ${runResult.passed ? "PASSED" : "FAILED"} (${runResult.totalDurationMs}ms)`,
        ];
        for (const item of runResult.results) {
          if (item.status === "skipped") continue;
          const statusTag = item.status.toUpperCase();
          lines.push(`- [${statusTag}] ${item.label} (${item.durationMs}ms)`);
          if (item.status !== "passed" && item.output.trim().length > 0) {
            const tail = item.output.trim().split(/\r?\n/).slice(-5).join("\n");
            lines.push(tail);
          }
        }
        return lines.join("\n");
      },
    ),
    getPendingRequestDetails: Effect.fn("ChannelGatewayService.bridge.getPendingRequestDetails")(
      function* (reqInput) {
        if (Option.isNone(input.threadsOpt)) {
          return null;
        }
        const records = yield* input.threadsOpt.value
          .getThreadRecords(reqInput.threadId, ["runtimeRequests", "turnItems"], {
            turnItemTypes: ["approval_request", "command_execution", "file_change"],
          })
          .pipe(Effect.orElseSucceed(() => null));
        if (records === null) return null;
        const approvalItem = records.turnItems?.find(
          (item) => item.type === "approval_request" && item.requestId === reqInput.requestId,
        );
        const runtimeRequest = records.runtimeRequests?.find(
          (req) => req.id === reqInput.requestId,
        );
        const relatedCommand = records.turnItems?.findLast(
          (item) =>
            item.type === "command_execution" &&
            (approvalItem === undefined || item.nodeId === approvalItem.nodeId),
        );
        const relatedFile = records.turnItems?.findLast(
          (item) =>
            item.type === "file_change" &&
            (approvalItem === undefined || item.nodeId === approvalItem.nodeId),
        );
        const command =
          relatedCommand?.type === "command_execution" ? relatedCommand.input : undefined;
        const filePath = relatedFile?.type === "file_change" ? relatedFile.fileName : undefined;
        if (approvalItem?.type === "approval_request") {
          return {
            requestId: reqInput.requestId,
            requestKind: approvalItem.requestKind,
            command: command ?? null,
            detail: approvalItem.prompt ?? approvalItem.reason ?? filePath ?? null,
            path: filePath ?? null,
            reason: approvalItem.reason ?? null,
            pushHooks: approvalItem.pushHooks,
          };
        }
        if (runtimeRequest !== undefined) {
          return {
            requestId: reqInput.requestId,
            requestKind: runtimeRequest.kind,
            command: command ?? null,
            detail: filePath ?? null,
            path: filePath ?? null,
            reason: null,
          };
        }
        return null;
      },
    ),
    listScheduledTasks: Effect.fn("ChannelGatewayService.bridge.listScheduledTasks")(function* () {
      const scheduledTasks = yield* requireScheduledTasks();
      const { tasks } = yield* scheduledTasks.list().pipe(
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({
              message: `Failed to list scheduled tasks: ${cause.message}`,
            }),
        ),
      );
      return tasks.map((task) => ({
        id: task.id,
        name: task.title,
        enabled: task.enabled,
        scheduleLabel: formatScheduleLabel(task.schedule),
        nextRunAt: task.nextRunAt,
        lastRunStatus: task.lastRunStatus,
      }));
    }),
    runScheduledTask: Effect.fn("ChannelGatewayService.bridge.runScheduledTask")(
      function* (taskId) {
        const scheduledTasks = yield* requireScheduledTasks();
        yield* scheduledTasks.runNow({ id: ScheduledTaskId.make(taskId) }).pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to run scheduled task: ${cause.message}`,
              }),
          ),
        );
      },
    ),
    setScheduledTaskEnabled: Effect.fn("ChannelGatewayService.bridge.setScheduledTaskEnabled")(
      function* (taskId, enabled) {
        const scheduledTasks = yield* requireScheduledTasks();
        yield* scheduledTasks.setEnabled({ id: ScheduledTaskId.make(taskId), enabled }).pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to update scheduled task: ${cause.message}`,
              }),
          ),
        );
      },
    ),
    createReminderTask: Effect.fn("ChannelGatewayService.bridge.createReminderTask")(
      function* (reminderInput) {
        const scheduledTasks = yield* requireScheduledTasks();
        const settings = yield* input.serverSettings.getSettings.pipe(
          Effect.mapError(
            () => new MessagingGatewayError({ message: "Could not read server settings." }),
          ),
        );
        const projectId = yield* resolveAutomationProjectId(reminderInput.projectId, settings);
        const projectRow = Option.isSome(input.projectsOpt)
          ? yield* input.projectsOpt.value
              .get(projectId)
              .pipe(Effect.orElseSucceed(() => Option.none()))
          : Option.none();
        const resolved = resolveProjectSettings(
          settings,
          projectId,
          Option.getOrUndefined(projectRow),
        );
        const modelSelection =
          resolved.settings.defaultModelSelection ??
          resolved.settings.fallbackModelSelection ??
          resolved.settings.textGenerationModelSelection;
        const runtimeMode = settings.messagingGateways.requireApprovalForRemoteTools
          ? ("approval-required" as const)
          : resolved.settings.defaultRuntimeMode;
        const trimmedConvId = reminderInput.conversationId.trim();
        const { task } = yield* scheduledTasks
          .upsert({
            title: TrimmedNonEmptyString.make(reminderInput.name),
            prompt: TrimmedNonEmptyString.make(reminderInput.prompt),
            enabled: true,
            schedule:
              reminderInput.schedule.type === "once"
                ? {
                    type: "once",
                    runAt: TrimmedNonEmptyString.make(reminderInput.schedule.runAt),
                  }
                : {
                    type: "fixed_time",
                    timeOfDay: TrimmedNonEmptyString.make(reminderInput.schedule.timeOfDay),
                    ...(reminderInput.schedule.weekdays !== undefined
                      ? { weekdays: [...reminderInput.schedule.weekdays] }
                      : {}),
                  },
            projectId,
            threadId: null,
            threadMode: "new_thread",
            workspaceStrategy: { type: "root" },
            modelSelection,
            runtimeMode,
            interactionMode: "default",
            createdBy: "user",
            creationSource: "server",
            delivery: {
              targets: [
                {
                  kind: "channel",
                  channel: reminderInput.channel,
                  ...(trimmedConvId.length > 0
                    ? { conversationId: TrimmedNonEmptyString.make(trimmedConvId) }
                    : {}),
                },
              ],
            },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Failed to schedule reminder: ${cause.message}`,
                }),
            ),
          );
        return { id: task.id, nextRunAt: task.nextRunAt };
      },
    ),
    listBacklog: Effect.fn("ChannelGatewayService.bridge.listBacklog")(function* () {
      const backlog = yield* requireTaskBacklog();
      const { items } = yield* backlog.list().pipe(
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({
              message: `Failed to list backlog tasks: ${cause.message}`,
            }),
        ),
      );
      return items.map((item) => ({
        id: item.id,
        title: item.title,
        status: item.status,
        priority: item.priority,
      }));
    }),
    enqueueBacklog: Effect.fn("ChannelGatewayService.bridge.enqueueBacklog")(
      function* (backlogInput) {
        const backlog = yield* requireTaskBacklog();
        const settings = yield* input.serverSettings.getSettings.pipe(
          Effect.mapError(
            () => new MessagingGatewayError({ message: "Could not read server settings." }),
          ),
        );
        const projectId = yield* resolveAutomationProjectId(backlogInput.projectId, settings);
        const item = yield* backlog
          .enqueue({
            projectId,
            title: TrimmedNonEmptyString.make(backlogInput.title),
            prompt: TrimmedNonEmptyString.make(backlogInput.prompt),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Failed to enqueue backlog task: ${cause.message}`,
                }),
            ),
          );
        return { id: item.id };
      },
    ),
    cancelBacklog: Effect.fn("ChannelGatewayService.bridge.cancelBacklog")(function* (id) {
      const backlog = yield* requireTaskBacklog();
      const result = yield* backlog.cancel({ id: TrimmedNonEmptyString.make(id) }).pipe(
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({
              message: `Failed to cancel backlog task: ${cause.message}`,
            }),
        ),
      );
      if (!result.cancelled) {
        return yield* new MessagingGatewayError({
          message:
            result.item === null
              ? `Backlog task ${id} was not found.`
              : `Backlog task ${id} cannot be cancelled (status: ${result.item.status}).`,
        });
      }
    }),
    listHooks: Effect.fn("ChannelGatewayService.bridge.listHooks")(function* () {
      const hooksService = yield* requireEventHooks();
      const { hooks } = yield* hooksService.list().pipe(
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({
              message: `Failed to list event hooks: ${cause.message}`,
            }),
        ),
      );
      return hooks.map((hook) => ({
        id: hook.id,
        name: `${hook.kind} (${hook.projectId})`,
        kind: hook.kind,
        enabled: hook.enabled,
      }));
    }),
    setHookEnabled: Effect.fn("ChannelGatewayService.bridge.setHookEnabled")(
      function* (id, enabled) {
        const hooksService = yield* requireEventHooks();
        const { hooks } = yield* hooksService.list().pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to list event hooks: ${cause.message}`,
              }),
          ),
        );
        const target = hooks.find((hook) => hook.id === id);
        if (target === undefined) {
          return yield* new MessagingGatewayError({
            message: `Event hook ${id} was not found.`,
          });
        }
        yield* hooksService
          .upsert({
            id: target.id,
            projectId: target.projectId,
            kind: target.kind,
            enabled,
            promptTemplate: target.promptTemplate,
            useWorktree: target.useWorktree,
            ...(target.delivery !== undefined ? { delivery: target.delivery } : {}),
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Failed to update event hook: ${cause.message}`,
                }),
            ),
          );
      },
    ),
  };
}

const makeWithOptions = Effect.fnUntraced(function* (options: ChannelGatewayTestOptions = {}) {
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const serverConfig = yield* ServerConfig.ServerConfig;
  const httpClient = yield* HttpClient.HttpClient;
  const milestoneHub = yield* MilestoneHub.MilestoneHub;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secureRandom = yield* SecureRandom.SecureRandom;
  const nextUuid = secureRandom.uuidV4();
  const threadsOpt = yield* Effect.serviceOption(ThreadManagementService.ThreadManagementService);
  const launchesOpt = yield* Effect.serviceOption(ThreadLaunchService.ThreadLaunchService);
  const projectsOpt = yield* Effect.serviceOption(ProjectStoreV2.ProjectStoreV2);
  const selfImprovingMemoryOpt = yield* Effect.serviceOption(
    SelfImprovingMemoryService.SelfImprovingMemoryService,
  );
  const gitWorkflowOpt = yield* Effect.serviceOption(GitWorkflowService.GitWorkflowService);
  const verificationRunnerOpt = yield* Effect.serviceOption(VerificationRunner.VerificationRunner);
  const cloudSpeechOpt = yield* Effect.serviceOption(CloudSpeech.CloudSpeech);
  const speechServiceOpt = yield* Effect.serviceOption(SpeechService.SpeechService);
  const ttsServiceOpt = yield* Effect.serviceOption(TtsService.TtsService);
  const secretResolverOpt = yield* Effect.serviceOption(SecretResolver.SecretResolver);
  const scheduledTaskOpt = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
  const taskBacklogOpt = yield* Effect.serviceOption(TaskBacklogService.TaskBacklogService);
  const eventHookOpt = yield* Effect.serviceOption(EventHookService.EventHookService);
  const lifeCaptureOpt = yield* Effect.serviceOption(LifeCaptureService.LifeCaptureService);
  const timeTravelRecallOpt = yield* Effect.serviceOption(
    TimeTravelRecallService.TimeTravelRecallService,
  );
  const ephemeralClipboardOpt = yield* Effect.serviceOption(
    EphemeralClipboardService.EphemeralClipboardService,
  );
  const proactivePredictionsOpt = yield* Effect.serviceOption(
    ProactivePredictionService.ProactivePredictionService,
  );
  const osControlOpt = yield* Effect.serviceOption(OsControlService.OsControlService);
  const privacyFirewallOpt = yield* Effect.serviceOption(
    PrivacyFirewallService.PrivacyFirewallService,
  );
  const whatsAppAutoReplyOpt = yield* Effect.serviceOption(
    WhatsAppAutoReplyService.WhatsAppAutoReplyService,
  );
  const sqlOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
  const envIdentityOpt = yield* Effect.serviceOption(ServerEnvironment.ServerEnvironmentIdentity);
  const automationFlowsOpt = yield* Effect.serviceOption(
    AutomationFlowService.AutomationFlowService,
  );

  const bridge =
    options.bridge ??
    makeProductionBridge({
      threadsOpt,
      launchesOpt,
      projectsOpt,
      gitWorkflowOpt,
      verificationRunnerOpt,
      scheduledTaskOpt,
      taskBacklogOpt,
      eventHookOpt,
      serverSettings,
      nextUuid,
    });
  const whatsappLoader = options.whatsappLoader ?? defaultWhatsAppLoader;
  const webSocketFactory = options.webSocketFactory ?? createDefaultWebSocket;
  const whatsappDriverInstalled = options.whatsappDriverInstalled ?? probeWhatsAppDriverInstalled();

  const resolveGatewaySecret = Effect.fnUntraced(function* (
    value: SettingsSecretValue | undefined,
  ): Effect.fn.Return<string, MessagingGatewayError> {
    if (value === undefined) return "";
    if (Option.isSome(secretResolverOpt)) {
      const resolved = yield* requireSettingsSecret(secretResolverOpt.value, value).pipe(
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({
              message: errorMessage(cause),
            }),
        ),
      );
      return resolved.trim();
    }
    return settingsSecretLiteral(value).trim();
  });

  const resolveConfiguredSecrets = Effect.fnUntraced(function* (settings: ServerSettingsData) {
    const gw = settings.messagingGateways;
    const raw = [gw.telegram.botToken, gw.discord.botToken, gw.slack.botToken, gw.slack.appToken];
    return yield* Effect.forEach(raw, (entry) =>
      resolveGatewaySecret(entry).pipe(Effect.orElseSucceed(() => settingsSecretLiteral(entry))),
    );
  });

  const buildChannelConfigKey = Effect.fnUntraced(function* (
    channel: MessagingGatewayChannel,
    settings: ServerSettingsData,
  ) {
    const gw = settings.messagingGateways;
    switch (channel) {
      case "telegram": {
        const resolved = yield* resolveGatewaySecret(gw.telegram.botToken).pipe(
          Effect.orElseSucceed(() => null),
        );
        return `${gw.enabled}:${gw.telegram.enabled}:${secretConfigKeyPart(gw.telegram.botToken, resolved)}`;
      }
      case "discord": {
        const resolved = yield* resolveGatewaySecret(gw.discord.botToken).pipe(
          Effect.orElseSucceed(() => null),
        );
        return `${gw.enabled}:${gw.discord.enabled}:${secretConfigKeyPart(gw.discord.botToken, resolved)}`;
      }
      case "slack": {
        const [botResolved, appResolved] = yield* Effect.all([
          resolveGatewaySecret(gw.slack.botToken).pipe(Effect.orElseSucceed(() => null)),
          resolveGatewaySecret(gw.slack.appToken).pipe(Effect.orElseSucceed(() => null)),
        ]);
        return `${gw.enabled}:${gw.slack.enabled}:${secretConfigKeyPart(gw.slack.botToken, botResolved)}:${secretConfigKeyPart(gw.slack.appToken, appResolved)}`;
      }
      case "whatsapp":
        return `${gw.enabled}:${gw.whatsapp.enabled}`;
    }
  });

  const bindings = new Map<string, ConversationBinding>();
  const threadOrigins = new Map<string, GatewayThreadOrigin>();
  const memoryOutbox: Array<OutboxRow> = [];
  const transientErrors = new WeakSet<MessagingGatewayError>();
  const bindingsLock = yield* Semaphore.make(1);
  const stateLock = yield* Semaphore.make(1);
  const outboxLock = yield* Semaphore.make(1);
  const channelOpLocks = new Map<MessagingGatewayChannel, Semaphore.Semaphore>(
    yield* Effect.forEach(CHANNELS, (channel) =>
      Semaphore.make(1).pipe(Effect.map((sem) => [channel, sem] as const)),
    ),
  );
  const pendingStateWrites = new Set<Fiber.Fiber<unknown, unknown>>();
  const serviceScope = yield* Scope.make();
  // Close serviceScope last (LIFO) after awaiting in-flight state writes and locks.
  yield* Effect.addFinalizer(() => Scope.close(serviceScope, Exit.void));
  yield* Effect.addFinalizer(() =>
    Effect.forEach([...pendingStateWrites], (fiber) => Fiber.await(fiber), { discard: true }).pipe(
      Effect.andThen(bindingsLock.withPermits(1)(Effect.void)),
      Effect.andThen(stateLock.withPermits(1)(Effect.void)),
      Effect.andThen(outboxLock.withPermits(1)(Effect.void)),
      Effect.andThen(
        Effect.forEach(CHANNELS, (channel) =>
          channelOpLocks.get(channel)!.withPermits(1)(Effect.void),
        ),
      ),
      Effect.ignore,
    ),
  );
  const gatewaysDir = path.join(serverConfig.stateDir, "gateways");
  const bindingsPath = path.join(gatewaysDir, "bindings.json");
  const statePath = path.join(gatewaysDir, "state.json");
  const whatsappAuthDir = path.join(gatewaysDir, "whatsapp-auth");

  const pairingCodes = new Map<MessagingGatewayChannel, ActivePairingCode>();
  const pairingFailedAttemptsByChannel = new Map<MessagingGatewayChannel, number>();
  const pairingCooldownBySender = new Map<
    string,
    { readonly failures: number; readonly lockedUntilMs: number }
  >();
  const pendingRequestByThread = new Map<ThreadId, RuntimeRequestId>();
  const threadByPendingRequest = new Map<RuntimeRequestId, ThreadId>();
  interface ActiveRunStreamState {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly slackMessageTs: string | null;
    preferVoiceReply: boolean;
    threadId: ThreadId;
    runId: RunId | null;
    placeholderMessageId: string | null;
    placeholderChannelId: string | null;
    editsMade: number;
    latestText: string;
    hasAssistantText: boolean;
    dirty: boolean;
    debounceFiber: Fiber.Fiber<void, never> | null;
    typingFiber: Fiber.Fiber<void, never> | null;
    retryAfterUntilMs: number;
    settled: boolean;
  }
  const activeRuns = new Map<ThreadId, Map<string, ActiveRunStreamState>>();
  const pendingVoiceReplyByThread = new Map<ThreadId, boolean>();
  const sentWhatsAppIds = new Set<string>();
  const recentWhatsAppInboundIds = new Set<string>();
  const seenSlackEventIds = new Set<string>();
  const whatsappPresenceSubscribedJids = new Set<string>();

  const initialIso = DateTime.formatIso(yield* DateTime.now);
  const channelStates = new Map<MessagingGatewayChannel, ChannelRuntimeState>(
    CHANNELS.map((channel) => [
      channel,
      {
        state: "disconnected",
        accountLabel: null,
        qrCode: null,
        lastError: null,
        updatedAt: initialIso,
        lastInboundAt: null,
        lastPairedAt: null,
        lastVerifiedAt: null,
        userStopped: false,
        configKey: "",
        fiber: null,
        closeHandle: null,
      },
    ]),
  );

  let whatsappSocket: BaileysSocketLike | null = null;
  let activeWhatsAppFlushCreds: (() => Promise<void>) | null = null;
  let bindingsLoaded = false;
  let stateLoaded = false;
  let persistedTelegramOffset = 0;
  const channelActionEpochs = new Map<MessagingGatewayChannel, number>(
    CHANNELS.map((channel) => [channel, 0]),
  );
  const bumpChannelActionEpoch = (channel: MessagingGatewayChannel): void => {
    channelActionEpochs.set(channel, (channelActionEpochs.get(channel) ?? 0) + 1);
  };

  const stateQueue =
    yield* Queue.unbounded<Extract<GatewayQueueEvent, { readonly kind: "channel_state" }>>();
  const channelQueues = new Map<
    MessagingGatewayChannel,
    Queue.Queue<Exclude<GatewayQueueEvent, { readonly kind: "channel_state" }>>
  >(
    yield* Effect.forEach(CHANNELS, (channel) =>
      Queue.unbounded<Exclude<GatewayQueueEvent, { readonly kind: "channel_state" }>>().pipe(
        Effect.map((q) => [channel, q] as const),
      ),
    ),
  );

  const enqueueGatewayEvent = (event: GatewayQueueEvent): void => {
    if (event.kind === "channel_state") {
      Queue.offerUnsafe(stateQueue, event);
      return;
    }
    const channel: MessagingGatewayChannel =
      event.kind === "incoming_message"
        ? event.channel
        : event.kind === "telegram_callback"
          ? "telegram"
          : event.kind === "discord_interaction"
            ? "discord"
            : "slack";
    const queue = channelQueues.get(channel);
    if (queue !== undefined) {
      Queue.offerUnsafe(queue, event);
    }
  };

  const nowIso = Effect.fnUntraced(function* () {
    return DateTime.formatIso(yield* DateTime.now);
  });

  const recordThreadOrigin = (
    threadId: ThreadId,
    channel: MessagingGatewayChannel,
    conversationId: string,
  ): void => {
    const existing = threadOrigins.get(threadId);
    if (existing !== undefined) {
      threadOrigins.delete(threadId);
      threadOrigins.set(threadId, existing);
      return;
    }
    while (threadOrigins.size >= MAX_THREAD_ORIGINS) {
      const oldest = threadOrigins.keys().next().value;
      if (oldest === undefined) break;
      threadOrigins.delete(oldest);
    }
    threadOrigins.set(threadId, { channel, conversationId });
  };

  const loadBindings = Effect.fn("ChannelGatewayService.loadBindings")(function* () {
    if (bindingsLoaded) return;
    bindingsLoaded = true;
    const exists = yield* fs.exists(bindingsPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return;
    const raw = yield* fs.readFileString(bindingsPath).pipe(Effect.orElseSucceed(() => ""));
    if (raw.trim().length === 0) return;
    const parsedOpt = decodeUnknownJsonOption(raw);
    if (Option.isNone(parsedOpt) || parsedOpt.value === null) return;

    const rawBindings: ReadonlyArray<unknown> = Array.isArray(parsedOpt.value)
      ? parsedOpt.value
      : typeof parsedOpt.value === "object" &&
          "bindings" in parsedOpt.value &&
          Array.isArray((parsedOpt.value as { readonly bindings?: unknown }).bindings)
        ? ((parsedOpt.value as { readonly bindings: ReadonlyArray<unknown> }).bindings ?? [])
        : [];

    for (const entry of rawBindings) {
      if (entry === null || typeof entry !== "object") continue;
      const record = entry as Partial<ConversationBinding>;
      if (
        (record.channel === "telegram" ||
          record.channel === "discord" ||
          record.channel === "slack" ||
          record.channel === "whatsapp") &&
        typeof record.conversationId === "string" &&
        record.conversationId.length > 0
      ) {
        const recentThreads: Array<RecentThreadEntry> = [];
        if (Array.isArray(record.recentThreads)) {
          for (const item of record.recentThreads) {
            if (item === null || typeof item !== "object") continue;
            const rawItem = item as Partial<RecentThreadEntry>;
            if (
              typeof rawItem.threadId === "string" &&
              rawItem.threadId.length > 0 &&
              typeof rawItem.projectId === "string" &&
              rawItem.projectId.length > 0
            ) {
              recentThreads.push({
                threadId: ThreadId.make(rawItem.threadId),
                title:
                  typeof rawItem.title === "string" && rawItem.title.length > 0
                    ? rawItem.title
                    : "Remote chat",
                projectId: ProjectId.make(rawItem.projectId),
                updatedAt: typeof rawItem.updatedAt === "string" ? rawItem.updatedAt : initialIso,
              });
            }
            if (recentThreads.length >= MAX_RECENT_THREADS) break;
          }
        }
        bindings.set(bindingMapKey(record.channel, record.conversationId), {
          channel: record.channel,
          conversationId: record.conversationId,
          projectId: typeof record.projectId === "string" ? ProjectId.make(record.projectId) : null,
          threadId: typeof record.threadId === "string" ? ThreadId.make(record.threadId) : null,
          ...(typeof record.title === "string" ? { title: record.title } : {}),
          ...(typeof record.useWorktree === "boolean" ? { useWorktree: record.useWorktree } : {}),
          ...(recentThreads.length > 0 ? { recentThreads } : {}),
          updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : initialIso,
        });
      }
    }

    if (
      !Array.isArray(parsedOpt.value) &&
      typeof parsedOpt.value === "object" &&
      "threadOrigins" in parsedOpt.value
    ) {
      const rawOrigins = (parsedOpt.value as { readonly threadOrigins?: unknown }).threadOrigins;
      if (rawOrigins !== null && rawOrigins !== undefined && typeof rawOrigins === "object") {
        for (const [tid, val] of Object.entries(rawOrigins as Record<string, unknown>)) {
          if (tid.length === 0 || val === null || typeof val !== "object") continue;
          const origin = val as { readonly channel?: unknown; readonly conversationId?: unknown };
          if (
            (origin.channel === "telegram" ||
              origin.channel === "discord" ||
              origin.channel === "slack" ||
              origin.channel === "whatsapp") &&
            typeof origin.conversationId === "string" &&
            origin.conversationId.length > 0
          ) {
            recordThreadOrigin(ThreadId.make(tid), origin.channel, origin.conversationId);
          }
        }
      }
    }
  });

  const loadState = Effect.fn("ChannelGatewayService.loadState")(function* () {
    if (stateLoaded) return;
    stateLoaded = true;
    const exists = yield* fs.exists(statePath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return;
    const raw = yield* fs.readFileString(statePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw.trim().length === 0) return;
    const parsedOpt = decodeUnknownJsonOption(raw);
    if (
      Option.isNone(parsedOpt) ||
      parsedOpt.value === null ||
      typeof parsedOpt.value !== "object"
    ) {
      return;
    }
    const record = parsedOpt.value as Partial<GatewayPersistedState>;
    if (
      typeof record.telegramOffset === "number" &&
      Number.isInteger(record.telegramOffset) &&
      record.telegramOffset >= 0
    ) {
      persistedTelegramOffset = record.telegramOffset;
    }
    if (Array.isArray(record.recentWhatsAppMessageIds)) {
      for (const id of record.recentWhatsAppMessageIds) {
        if (typeof id === "string" && id.length > 0) {
          trackBoundedSet(recentWhatsAppInboundIds, id, MAX_RECENT_WHATSAPP_INBOUND_IDS);
        }
      }
    }
    if (Array.isArray(record.sentWhatsAppMessageIds)) {
      for (const id of record.sentWhatsAppMessageIds) {
        if (typeof id === "string" && id.length > 0) {
          trackBoundedSet(sentWhatsAppIds, id, MAX_TRACKED_OUTBOUND_IDS);
        }
      }
    }
  });

  const saveState = Effect.fn("ChannelGatewayService.saveState")(function* () {
    const payload = yield* encodeUnknownJsonPretty({
      telegramOffset: persistedTelegramOffset,
      recentWhatsAppMessageIds: [...recentWhatsAppInboundIds],
      sentWhatsAppMessageIds: [...sentWhatsAppIds],
    } satisfies GatewayPersistedState).pipe(
      Effect.mapError(
        (cause) =>
          new MessagingGatewayError({
            message: `Failed to serialize gateway state: ${errorMessage(cause)}`,
          }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: statePath,
      contents: payload,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.andThen(fs.chmod(statePath, 0o600).pipe(Effect.ignore)),
      Effect.mapError(
        (cause) =>
          new MessagingGatewayError({
            message: `Failed to persist gateway state: ${errorMessage(cause)}`,
          }),
      ),
    );
  });

  const persistTelegramOffset = Effect.fn("ChannelGatewayService.persistTelegramOffset")(function* (
    offset: number,
  ) {
    yield* stateLock.withPermits(1)(
      Effect.gen(function* () {
        yield* loadState();
        if (offset <= persistedTelegramOffset) return;
        persistedTelegramOffset = offset;
        yield* saveState();
      }),
    );
  });

  const persistWhatsAppInboundIds = Effect.fn("ChannelGatewayService.persistWhatsAppInboundIds")(
    function* (ids: ReadonlyArray<string>) {
      if (ids.length === 0) return;
      yield* stateLock.withPermits(1)(
        Effect.gen(function* () {
          yield* loadState();
          for (const id of ids) {
            trackBoundedSet(recentWhatsAppInboundIds, id, MAX_RECENT_WHATSAPP_INBOUND_IDS);
          }
          yield* saveState();
        }),
      );
    },
  );

  const persistWhatsAppOutboundIds = Effect.fn("ChannelGatewayService.persistWhatsAppOutboundIds")(
    function* (ids: ReadonlyArray<string>) {
      if (ids.length === 0) return;
      yield* stateLock.withPermits(1)(
        Effect.gen(function* () {
          yield* loadState();
          for (const id of ids) {
            trackBoundedSet(sentWhatsAppIds, id, MAX_TRACKED_OUTBOUND_IDS);
          }
          yield* saveState();
        }),
      );
    },
  );

  const saveBindings = Effect.fn("ChannelGatewayService.saveBindings")(function* () {
    const payload = yield* encodeUnknownJsonPretty({
      bindings: [...bindings.values()],
      threadOrigins: Object.fromEntries(threadOrigins),
    }).pipe(
      Effect.mapError(
        (cause) =>
          new MessagingGatewayError({
            message: `Failed to serialize gateway bindings: ${errorMessage(cause)}`,
          }),
      ),
    );
    yield* writeFileStringAtomically({
      filePath: bindingsPath,
      contents: payload,
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.andThen(fs.chmod(bindingsPath, 0o600).pipe(Effect.ignore)),
      Effect.mapError(
        (cause) =>
          new MessagingGatewayError({
            message: `Failed to persist gateway bindings: ${errorMessage(cause)}`,
          }),
      ),
    );
  });

  const upsertBinding = Effect.fn("ChannelGatewayService.upsertBinding")(function* (
    binding: ConversationBinding,
    originThreadId?: ThreadId,
  ) {
    yield* bindingsLock.withPermits(1)(
      Effect.gen(function* () {
        yield* loadBindings();
        if (originThreadId !== undefined) {
          recordThreadOrigin(originThreadId, binding.channel, binding.conversationId);
        }
        bindings.set(bindingMapKey(binding.channel, binding.conversationId), binding);
        yield* saveBindings();
      }),
    );
  });

  const persistThreadOrigin = Effect.fn("ChannelGatewayService.persistThreadOrigin")(function* (
    threadId: ThreadId,
    channel: MessagingGatewayChannel,
    conversationId: string,
  ) {
    yield* bindingsLock.withPermits(1)(
      Effect.gen(function* () {
        yield* loadBindings();
        if (threadOrigins.has(threadId)) return;
        recordThreadOrigin(threadId, channel, conversationId);
        yield* saveBindings();
      }),
    );
  });

  const setChannelState = Effect.fnUntraced(function* (
    channel: MessagingGatewayChannel,
    patch: {
      readonly state?: MessagingGatewayConnectionState | undefined;
      readonly accountLabel?: string | null | undefined;
      readonly qrCode?: string | null | undefined;
      readonly lastError?: string | null | undefined;
      readonly lastInboundAt?: string | null | undefined;
      readonly lastPairedAt?: string | null | undefined;
      readonly lastVerifiedAt?: string | null | undefined;
    },
  ) {
    const current = channelStates.get(channel)!;
    const timestamp = yield* nowIso();
    if (patch.state !== undefined) current.state = patch.state;
    if (patch.accountLabel !== undefined) current.accountLabel = patch.accountLabel;
    if (patch.qrCode !== undefined) current.qrCode = patch.qrCode;
    if (patch.lastError !== undefined) current.lastError = patch.lastError;
    if (patch.lastInboundAt !== undefined) current.lastInboundAt = patch.lastInboundAt;
    if (patch.lastPairedAt !== undefined) current.lastPairedAt = patch.lastPairedAt;
    if (patch.lastVerifiedAt !== undefined) {
      current.lastVerifiedAt = patch.lastVerifiedAt;
    } else if (patch.state === "connected") {
      current.lastVerifiedAt = timestamp;
    }
    current.updatedAt = timestamp;
  });

  const buildChannelStatus = Effect.fnUntraced(function* (
    channel: MessagingGatewayChannel,
    settings: ServerSettingsData,
  ): Effect.fn.Return<MessagingGatewayChannelStatus> {
    yield* loadBindings();
    const runtime = channelStates.get(channel)!;
    const nowMs = yield* Clock.currentTimeMillis;
    const pairing = pairingCodes.get(channel);
    let pairingCode: string | null = null;
    if (pairing !== undefined) {
      if (pairing.expiresAtMs > nowMs) {
        pairingCode = pairing.code;
      } else {
        pairingCodes.delete(channel);
      }
    }
    let activeMappings = 0;
    for (const entry of bindings.values()) {
      if (entry.channel === channel && (entry.threadId !== null || entry.projectId !== null)) {
        activeMappings += 1;
      }
    }
    return {
      channel,
      enabled: settings.messagingGateways[channel].enabled,
      state: runtime.state,
      accountLabel: runtime.accountLabel,
      qrCode: runtime.qrCode,
      pairingCode,
      lastError: runtime.lastError,
      activeMappings,
      updatedAt: runtime.updatedAt,
      lastInboundAt: runtime.lastInboundAt,
      lastPairedAt: runtime.lastPairedAt,
      lastVerifiedAt: runtime.lastVerifiedAt,
    };
  });

  const executeJsonHttp = Effect.fn("ChannelGatewayService.executeJsonHttp")(function* (input: {
    readonly method: "GET" | "POST" | "PATCH";
    readonly url: string;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly body?: unknown;
    readonly timeoutMs?: number | undefined;
    readonly secrets: ReadonlyArray<string>;
  }): Effect.fn.Return<
    {
      readonly status: number;
      readonly headers: Readonly<Record<string, string | undefined>>;
      readonly json: unknown;
      readonly rawText: string;
    },
    MessagingGatewayError
  > {
    let request =
      input.method === "GET"
        ? HttpClientRequest.get(input.url)
        : input.method === "PATCH"
          ? HttpClientRequest.patch(input.url)
          : HttpClientRequest.post(input.url);
    if (input.headers !== undefined) {
      request = request.pipe(HttpClientRequest.setHeaders(input.headers));
    }
    if (input.body !== undefined) {
      const serialized = yield* encodeUnknownJson(input.body).pipe(
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({
              message: sanitizeGatewayError(errorMessage(cause), input.secrets),
            }),
        ),
      );
      request = request.pipe(HttpClientRequest.bodyText(serialized, "application/json"));
    }

    const timeoutMs = input.timeoutMs ?? HTTP_TIMEOUT_MS;
    const responseResult = yield* Effect.gen(function* () {
      const response = yield* httpClient.execute(request);
      const rawText = yield* response.text;
      return {
        status: response.status,
        headers: response.headers as Readonly<Record<string, string | undefined>>,
        rawText,
      };
    }).pipe(
      Effect.timeoutOption(timeoutMs),
      Effect.mapError((cause) => {
        const message = sanitizeGatewayError(errorMessage(cause), input.secrets);
        const err = new MessagingGatewayError({ message });
        transientErrors.add(err);
        return err;
      }),
    );

    if (Option.isNone(responseResult)) {
      const err = new MessagingGatewayError({
        message: `Request timed out after ${timeoutMs}ms.`,
      });
      transientErrors.add(err);
      return yield* err;
    }

    const { status, headers, rawText } = responseResult.value;
    const parsed =
      rawText.trim().length > 0 ? Option.getOrNull(decodeUnknownJsonOption(rawText)) : null;
    return { status, headers, json: parsed, rawText };
  });

  interface SentMessageRef {
    readonly messageId?: string | undefined;
    readonly channelId?: string | undefined;
  }

  const recordSentWhatsAppId = Effect.fnUntraced(function* (sentId: string | null | undefined) {
    // Track before returning so a synchronous or immediate self-chat upsert echo is ignored.
    if (typeof sentId !== "string" || sentId.length === 0) return;
    trackBoundedSet(sentWhatsAppIds, sentId, MAX_TRACKED_OUTBOUND_IDS);
    const writeFiber = yield* persistWhatsAppOutboundIds([sentId]).pipe(
      Effect.ignore,
      Effect.forkIn(serviceScope),
    );
    pendingStateWrites.add(writeFiber);
    yield* Fiber.await(writeFiber).pipe(
      Effect.ensuring(Effect.sync(() => pendingStateWrites.delete(writeFiber))),
      Effect.ignore,
      Effect.forkIn(serviceScope),
    );
  });

  const sendChannelChunk = Effect.fn("ChannelGatewayService.sendChannelChunk")(function* (input: {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly text: string;
    readonly settings: ServerSettingsData;
    readonly inlineActions?: ReadonlyArray<GatewayInlineAction> | undefined;
  }): Effect.fn.Return<SentMessageRef | undefined, MessagingGatewayError> {
    const secrets = yield* resolveConfiguredSecrets(input.settings);
    const gw = input.settings.messagingGateways;
    const actions = input.inlineActions;

    switch (input.channel) {
      case "telegram": {
        const token = yield* resolveGatewaySecret(gw.telegram.botToken);
        if (token.length === 0) {
          return yield* new MessagingGatewayError({
            message: "Telegram bot token is not configured.",
          });
        }
        const target = parseTelegramConversationTarget(input.conversationId);
        const payload: Record<string, unknown> = {
          chat_id: target.chatId,
          text: input.text,
          ...(target.messageThreadId !== undefined
            ? { message_thread_id: target.messageThreadId }
            : {}),
        };
        if (actions !== undefined && actions.length > 0) {
          payload.reply_markup = {
            inline_keyboard: [
              actions.map((action) => ({
                text: action.label,
                callback_data: action.callbackData,
              })),
            ],
          };
        }
        const res = yield* executeJsonHttp({
          method: "POST",
          url: `https://api.telegram.org/bot${token}/sendMessage`,
          body: payload,
          secrets,
        });
        const body = res.json as {
          readonly ok?: boolean;
          readonly description?: string;
          readonly result?: { readonly message_id?: number };
        } | null;
        if (res.status < 200 || res.status >= 300 || body?.ok === false) {
          const detail = sanitizeGatewayError(
            body?.description ?? `Telegram HTTP ${res.status}`,
            secrets,
          );
          const err = new MessagingGatewayError({ message: detail });
          if (res.status === 429 || res.status >= 500) {
            transientErrors.add(err);
          }
          return yield* err;
        }
        const messageId =
          typeof body?.result?.message_id === "number" ? String(body.result.message_id) : undefined;
        return messageId !== undefined ? { messageId } : undefined;
      }

      case "discord": {
        const token = yield* resolveGatewaySecret(gw.discord.botToken);
        if (token.length === 0) {
          return yield* new MessagingGatewayError({
            message: "Discord bot token is not configured.",
          });
        }
        const payload: Record<string, unknown> = {
          content: input.text,
        };
        if (actions !== undefined && actions.length > 0) {
          payload.components = [
            {
              type: 1,
              components: actions.slice(0, 5).map((action) => ({
                type: 2,
                style: action.callbackData.startsWith("deny:")
                  ? 4
                  : action.callbackData.startsWith("approve:")
                    ? 3
                    : 1,
                label: action.label,
                custom_id: action.callbackData,
              })),
            },
          ];
        }
        const res = yield* executeJsonHttp({
          method: "POST",
          url: `https://discord.com/api/v10/channels/${encodeURIComponent(input.conversationId)}/messages`,
          headers: { Authorization: `Bot ${token}` },
          body: payload,
          secrets,
        });
        const body = res.json as { readonly id?: string; readonly message?: string } | null;
        if (res.status < 200 || res.status >= 300) {
          const err = new MessagingGatewayError({
            message: sanitizeGatewayError(body?.message ?? `Discord HTTP ${res.status}`, secrets),
          });
          if (res.status === 429 || res.status >= 500) {
            transientErrors.add(err);
          }
          return yield* err;
        }
        const messageId = typeof body?.id === "string" && body.id.length > 0 ? body.id : undefined;
        return messageId !== undefined ? { messageId } : undefined;
      }

      case "slack": {
        const token = yield* resolveGatewaySecret(gw.slack.botToken);
        if (token.length === 0) {
          return yield* new MessagingGatewayError({
            message: "Slack bot token is not configured.",
          });
        }
        const target = parseSlackConversationTarget(input.conversationId);
        const bodyPayload: Record<string, unknown> = {
          channel: target.channel,
          text: input.text,
          ...(target.threadTs !== undefined ? { thread_ts: target.threadTs } : {}),
        };
        if (actions !== undefined && actions.length > 0) {
          const sectionText =
            input.text.length > SLACK_BLOCK_SECTION_TEXT_MAX_CHARS
              ? `${input.text.slice(0, SLACK_BLOCK_SECTION_TEXT_MAX_CHARS - 3)}...`
              : input.text;
          bodyPayload.blocks = [
            {
              type: "section",
              text: { type: "mrkdwn", text: sectionText },
            },
            {
              type: "actions",
              elements: actions.slice(0, 25).map((action) => {
                const colonIdx = action.callbackData.indexOf(":");
                const value =
                  colonIdx >= 0 ? action.callbackData.slice(colonIdx + 1) : action.callbackData;
                return {
                  type: "button",
                  text: { type: "plain_text", text: action.label.slice(0, 75) },
                  ...(action.callbackData.startsWith("approve:")
                    ? { style: "primary" }
                    : action.callbackData.startsWith("deny:")
                      ? { style: "danger" }
                      : {}),
                  action_id: action.callbackData,
                  value,
                };
              }),
            },
          ];
        }
        const res = yield* executeJsonHttp({
          method: "POST",
          url: "https://slack.com/api/chat.postMessage",
          headers: { Authorization: `Bearer ${token}` },
          body: bodyPayload,
          secrets,
        });
        const body = res.json as {
          readonly ok?: boolean;
          readonly error?: string;
          readonly ts?: string;
          readonly channel?: string;
        } | null;
        if (res.status < 200 || res.status >= 300 || body?.ok === false) {
          const err = new MessagingGatewayError({
            message: sanitizeGatewayError(body?.error ?? `Slack HTTP ${res.status}`, secrets),
          });
          if (
            res.status === 429 ||
            res.status >= 500 ||
            body?.error === "ratelimited" ||
            body?.error === "internal_error" ||
            body?.error === "service_unavailable"
          ) {
            transientErrors.add(err);
          }
          return yield* err;
        }
        const messageId = typeof body?.ts === "string" && body.ts.length > 0 ? body.ts : undefined;
        const channelId =
          typeof body?.channel === "string" && body.channel.length > 0
            ? body.channel
            : target.channel;
        return messageId !== undefined ? { messageId, channelId } : undefined;
      }

      case "whatsapp": {
        if (whatsappSocket === null) {
          const err = new MessagingGatewayError({
            message: "WhatsApp socket is not connected.",
          });
          transientErrors.add(err);
          return yield* err;
        }
        const targetJid = input.conversationId.includes("@")
          ? input.conversationId
          : `${normalizePhoneNumber(input.conversationId)}@s.whatsapp.net`;
        if (targetJid === "@s.whatsapp.net") {
          return yield* new MessagingGatewayError({
            message: "Invalid WhatsApp recipient identifier.",
          });
        }
        const socket = whatsappSocket;
        const sent = yield* Effect.tryPromise({
          try: () => socket.sendMessage(targetJid, { text: input.text }),
          catch: (cause) => {
            const err = new MessagingGatewayError({
              message: `WhatsApp send failed: ${errorMessage(cause)}`,
            });
            transientErrors.add(err);
            return err;
          },
        });
        const sentId = sent?.key?.id;
        yield* recordSentWhatsAppId(sentId);
        return undefined;
      }
    }
  });

  const parseRetryAfterMs = (
    bodyRetryAfterSeconds: unknown,
    headerValue: string | undefined,
  ): number => {
    if (
      typeof bodyRetryAfterSeconds === "number" &&
      Number.isFinite(bodyRetryAfterSeconds) &&
      bodyRetryAfterSeconds > 0
    ) {
      return Math.max(500, Math.min(120_000, Math.ceil(bodyRetryAfterSeconds * 1000)));
    }
    if (headerValue !== undefined) {
      const parsed = Number.parseFloat(headerValue);
      if (Number.isFinite(parsed) && parsed > 0) {
        return Math.max(500, Math.min(120_000, Math.ceil(parsed * 1000)));
      }
    }
    return 5_000;
  };

  type EditMessageOutcome =
    | { readonly ok: true }
    | { readonly ok: false; readonly retryAfterMs?: number | undefined; readonly fatal: boolean };

  const editChannelMessage = Effect.fn("ChannelGatewayService.editChannelMessage")(
    function* (input: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly messageId: string;
      readonly placeholderChannelId?: string | null | undefined;
      readonly text: string;
      readonly settings: ServerSettingsData;
    }): Effect.fn.Return<EditMessageOutcome> {
      const secrets = yield* resolveConfiguredSecrets(input.settings);
      const gw = input.settings.messagingGateways;

      switch (input.channel) {
        case "telegram": {
          const token = yield* resolveGatewaySecret(gw.telegram.botToken).pipe(
            Effect.orElseSucceed(() => ""),
          );
          const messageIdNum = Number.parseInt(input.messageId, 10);
          if (token.length === 0 || !Number.isSafeInteger(messageIdNum)) {
            return { ok: false, fatal: true };
          }
          const target = parseTelegramConversationTarget(input.conversationId);
          const res = yield* executeJsonHttp({
            method: "POST",
            url: `https://api.telegram.org/bot${token}/editMessageText`,
            body: {
              chat_id: target.chatId,
              message_id: messageIdNum,
              text: input.text,
            },
            secrets,
          }).pipe(
            Effect.map((response) => ({ ok: true as const, response })),
            Effect.orElseSucceed(() => ({ ok: false as const })),
          );
          if (!res.ok) return { ok: false, fatal: false };
          const body = res.response.json as {
            readonly ok?: boolean;
            readonly error_code?: number;
            readonly description?: string;
            readonly parameters?: { readonly retry_after?: number };
          } | null;
          if (res.response.status === 429 || body?.error_code === 429) {
            return {
              ok: false,
              retryAfterMs: parseRetryAfterMs(
                body?.parameters?.retry_after,
                res.response.headers["retry-after"],
              ),
              fatal: false,
            };
          }
          if (
            body?.ok === false &&
            typeof body.description === "string" &&
            body.description.toLowerCase().includes("message is not modified")
          ) {
            return { ok: true };
          }
          if (res.response.status < 200 || res.response.status >= 300 || body?.ok === false) {
            return {
              ok: false,
              fatal: res.response.status >= 400 && res.response.status < 500,
            };
          }
          return { ok: true };
        }

        case "discord": {
          const token = yield* resolveGatewaySecret(gw.discord.botToken).pipe(
            Effect.orElseSucceed(() => ""),
          );
          if (token.length === 0 || input.messageId.length === 0) {
            return { ok: false, fatal: true };
          }
          const res = yield* executeJsonHttp({
            method: "PATCH",
            url: `https://discord.com/api/v10/channels/${encodeURIComponent(input.conversationId)}/messages/${encodeURIComponent(input.messageId)}`,
            headers: { Authorization: `Bot ${token}` },
            body: { content: input.text },
            secrets,
          }).pipe(
            Effect.map((response) => ({ ok: true as const, response })),
            Effect.orElseSucceed(() => ({ ok: false as const })),
          );
          if (!res.ok) return { ok: false, fatal: false };
          if (res.response.status === 429) {
            const body = res.response.json as { readonly retry_after?: number } | null;
            return {
              ok: false,
              retryAfterMs: parseRetryAfterMs(
                body?.retry_after,
                res.response.headers["retry-after"],
              ),
              fatal: false,
            };
          }
          if (res.response.status < 200 || res.response.status >= 300) {
            return {
              ok: false,
              fatal: res.response.status >= 400 && res.response.status < 500,
            };
          }
          return { ok: true };
        }

        case "slack": {
          const token = yield* resolveGatewaySecret(gw.slack.botToken).pipe(
            Effect.orElseSucceed(() => ""),
          );
          if (token.length === 0 || input.messageId.length === 0) {
            return { ok: false, fatal: true };
          }
          const target = parseSlackConversationTarget(input.conversationId);
          const res = yield* executeJsonHttp({
            method: "POST",
            url: "https://slack.com/api/chat.update",
            headers: { Authorization: `Bearer ${token}` },
            body: {
              channel: input.placeholderChannelId ?? target.channel,
              ts: input.messageId,
              text: input.text,
            },
            secrets,
          }).pipe(
            Effect.map((response) => ({ ok: true as const, response })),
            Effect.orElseSucceed(() => ({ ok: false as const })),
          );
          if (!res.ok) return { ok: false, fatal: false };
          const body = res.response.json as {
            readonly ok?: boolean;
            readonly error?: string;
            readonly retry_after?: number;
          } | null;
          if (res.response.status === 429 || body?.error === "ratelimited") {
            return {
              ok: false,
              retryAfterMs: parseRetryAfterMs(
                body?.retry_after,
                res.response.headers["retry-after"],
              ),
              fatal: false,
            };
          }
          if (res.response.status < 200 || res.response.status >= 300 || body?.ok === false) {
            return {
              ok: false,
              fatal: res.response.status >= 400 && res.response.status < 500,
            };
          }
          return { ok: true };
        }

        case "whatsapp":
          return { ok: false, fatal: true };
      }
    },
  );

  const sendOutboundText = Effect.fn("ChannelGatewayService.sendOutboundText")(function* (input: {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly text: string;
    readonly approvalRequestId?: RuntimeRequestId | undefined;
    readonly inlineActions?: ReadonlyArray<GatewayInlineAction> | undefined;
  }): Effect.fn.Return<SentMessageRef | undefined, MessagingGatewayError> {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () => new MessagingGatewayError({ message: "Could not read server settings." }),
      ),
    );
    const redactedText = redactMemorySecrets(input.text);
    const chunks = chunkOutboundMessage(redactedText, CHANNEL_MAX_CHARS[input.channel]);
    const effectiveActions: ReadonlyArray<GatewayInlineAction> | undefined =
      input.inlineActions !== undefined && input.inlineActions.length > 0
        ? input.inlineActions
        : input.approvalRequestId !== undefined
          ? [
              { label: "Approve", callbackData: `approve:${input.approvalRequestId}` },
              { label: "Deny", callbackData: `deny:${input.approvalRequestId}` },
            ]
          : undefined;
    let lastSent: SentMessageRef | undefined;
    for (let index = 0; index < chunks.length; index += 1) {
      const isLast = index === chunks.length - 1;
      lastSent = yield* sendChannelChunk({
        channel: input.channel,
        conversationId: input.conversationId,
        text: chunks[index]!,
        settings,
        ...(isLast && effectiveActions !== undefined ? { inlineActions: effectiveActions } : {}),
      });
    }
    return lastSent;
  });

  const buildThreadDeepLink = Effect.fnUntraced(function* (
    threadId: string | null | undefined,
  ): Effect.fn.Return<string | null> {
    if (!threadId) return null;
    const envId = Option.isSome(envIdentityOpt)
      ? yield* envIdentityOpt.value.getEnvironmentId.pipe(Effect.orElseSucceed(() => "local"))
      : "local";
    return `t3code://threads/${encodeURIComponent(envId)}/${encodeURIComponent(threadId)}`;
  });

  const resolveTargetConversationId = (input: {
    readonly channel: MessagingGatewayChannel;
    readonly explicitId?: string | undefined;
    readonly threadId?: ThreadId | undefined;
    readonly settings: ServerSettingsData;
  }): string => {
    const explicit = input.explicitId?.trim() ?? "";
    if (explicit.length > 0) return explicit;

    if (input.threadId !== undefined) {
      const origin = threadOrigins.get(input.threadId);
      if (origin !== undefined && origin.channel === input.channel) {
        return origin.conversationId;
      }
      for (const entry of bindings.values()) {
        if (entry.channel === input.channel && entry.threadId === input.threadId) {
          return entry.conversationId;
        }
      }
    }

    const gw = input.settings.messagingGateways;
    let resolved = "";
    switch (input.channel) {
      case "telegram":
        resolved = gw.telegram.allowedChatIds[0]?.trim() ?? "";
        break;
      case "discord":
        resolved = gw.discord.allowedChannelIds[0]?.trim() ?? "";
        break;
      case "slack":
        resolved = gw.slack.allowedChannelIds[0]?.trim() ?? "";
        break;
      case "whatsapp": {
        const ownId = whatsappSocket?.user?.id;
        if (gw.whatsapp.selfChatOnly && ownId) {
          const digits = normalizePhoneNumber(ownId);
          resolved = digits.length > 0 ? `${digits}@s.whatsapp.net` : "";
        } else {
          const firstPhone = normalizePhoneNumber(gw.whatsapp.allowedPhoneNumbers[0] ?? "");
          resolved = firstPhone.length > 0 ? `${firstPhone}@s.whatsapp.net` : "";
        }
        break;
      }
    }
    if (resolved.length > 0) return resolved;

    for (const entry of bindings.values()) {
      if (entry.channel === input.channel) {
        return entry.conversationId;
      }
    }
    return "";
  };

  const enqueueMemoryOutbox = (row: OutboxRow, cutoffIso: string): void => {
    for (let i = memoryOutbox.length - 1; i >= 0; i -= 1) {
      const item = memoryOutbox[i]!;
      if (item.createdAt < cutoffIso || item.attempts >= MAX_OUTBOX_ATTEMPTS) {
        memoryOutbox.splice(i, 1);
      }
    }
    while (memoryOutbox.length >= MAX_OUTBOX_ROWS) {
      memoryOutbox.shift();
    }
    memoryOutbox.push(row);
  };

  const enqueueOutbox = Effect.fn("ChannelGatewayService.enqueueOutbox")(function* (input: {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly text: string;
    readonly threadId: ThreadId | null;
    readonly attempts: number;
  }) {
    const id = `gw-outbox:${yield* nextUuid}`;
    const now = yield* DateTime.now;
    const nowStr = DateTime.formatIso(now);
    const cutoffIso = DateTime.formatIso(DateTime.subtract(now, { hours: OUTBOX_TTL_HOURS }));
    const row: OutboxRow = {
      id,
      channel: input.channel,
      conversationId: input.conversationId,
      text: input.text,
      threadId: input.threadId,
      attempts: input.attempts,
      nextAttemptAt: nowStr,
      createdAt: nowStr,
    };

    yield* outboxLock.withPermits(1)(
      Effect.gen(function* () {
        if (Option.isSome(sqlOpt)) {
          const sql = sqlOpt.value;
          const sqlStored = yield* Effect.gen(function* () {
            yield* sql`
              DELETE FROM gateway_outbox
              WHERE created_at < ${cutoffIso} OR attempts >= ${MAX_OUTBOX_ATTEMPTS}
            `;
            const countRows = yield* sql<{ readonly cnt: number }>`
              SELECT COUNT(*) AS cnt FROM gateway_outbox
            `;
            const count = Number(countRows[0]?.cnt ?? 0);
            if (count >= MAX_OUTBOX_ROWS) {
              const excess = count - MAX_OUTBOX_ROWS + 1;
              yield* sql`
                DELETE FROM gateway_outbox
                WHERE id IN (
                  SELECT id FROM gateway_outbox
                  ORDER BY created_at ASC
                  LIMIT ${excess}
                )
              `;
            }
            yield* sql`
              INSERT INTO gateway_outbox (
                id,
                channel,
                conversation_id,
                text,
                thread_id,
                attempts,
                next_attempt_at,
                created_at
              ) VALUES (
                ${row.id},
                ${row.channel},
                ${row.conversationId},
                ${row.text},
                ${row.threadId},
                ${row.attempts},
                ${row.nextAttemptAt},
                ${row.createdAt}
              )
            `;
          }).pipe(
            Effect.as(true),
            Effect.orElseSucceed(() => false),
          );
          if (sqlStored) return;
        }
        enqueueMemoryOutbox(row, cutoffIso);
      }),
    );
  });

  const flushOutbox = Effect.fn("ChannelGatewayService.flushOutbox")(function* (
    channel: MessagingGatewayChannel,
  ) {
    const runtime = channelStates.get(channel)!;
    if (runtime.state !== "connected") return;
    if (channel === "whatsapp" && whatsappSocket === null) return;

    yield* outboxLock.withPermits(1)(
      Effect.gen(function* () {
        const now = yield* DateTime.now;
        const nowStr = DateTime.formatIso(now);
        const nowMs = DateTime.toEpochMillis(now);
        const cutoffIso = DateTime.formatIso(DateTime.subtract(now, { hours: OUTBOX_TTL_HOURS }));

        let usingSql = Option.isSome(sqlOpt);
        let rows: ReadonlyArray<OutboxRow> = [];

        if (Option.isSome(sqlOpt)) {
          const sql = sqlOpt.value;
          const sqlRows = yield* Effect.gen(function* () {
            yield* sql`
              DELETE FROM gateway_outbox
              WHERE created_at < ${cutoffIso} OR attempts >= ${MAX_OUTBOX_ATTEMPTS}
            `;
            const rawRows = yield* sql<{
              readonly id: string;
              readonly channel: string;
              readonly conversation_id: string;
              readonly text: string;
              readonly thread_id: string | null;
              readonly attempts: number;
              readonly next_attempt_at: string;
              readonly created_at: string;
            }>`
              SELECT
                id,
                channel,
                conversation_id,
                text,
                thread_id,
                attempts,
                next_attempt_at,
                created_at
              FROM gateway_outbox
              WHERE channel = ${channel} AND next_attempt_at <= ${nowStr}
              ORDER BY created_at ASC
            `;
            return rawRows.map((r): OutboxRow => ({
              id: r.id,
              channel: channel,
              conversationId: r.conversation_id,
              text: r.text,
              threadId: r.thread_id,
              attempts: r.attempts,
              nextAttemptAt: r.next_attempt_at,
              createdAt: r.created_at,
            }));
          }).pipe(Effect.option);
          if (Option.isSome(sqlRows)) {
            rows = sqlRows.value;
          } else {
            usingSql = false;
          }
        }

        if (!usingSql) {
          for (let i = memoryOutbox.length - 1; i >= 0; i -= 1) {
            const item = memoryOutbox[i]!;
            if (item.createdAt < cutoffIso || item.attempts >= MAX_OUTBOX_ATTEMPTS) {
              memoryOutbox.splice(i, 1);
            }
          }
          rows = memoryOutbox.filter(
            (item) => item.channel === channel && item.nextAttemptAt <= nowStr,
          );
        }

        const deleteRow = Effect.fnUntraced(function* (id: string) {
          if (usingSql && Option.isSome(sqlOpt)) {
            yield* sqlOpt.value`DELETE FROM gateway_outbox WHERE id = ${id}`.pipe(Effect.ignore);
          } else {
            const idx = memoryOutbox.findIndex((item) => item.id === id);
            if (idx >= 0) memoryOutbox.splice(idx, 1);
          }
        });

        const updateRowAttempt = Effect.fnUntraced(function* (
          id: string,
          nextAttempts: number,
          nextAttemptAt: string,
        ) {
          if (usingSql && Option.isSome(sqlOpt)) {
            yield* sqlOpt.value`
              UPDATE gateway_outbox
              SET attempts = ${nextAttempts}, next_attempt_at = ${nextAttemptAt}
              WHERE id = ${id}
            `.pipe(Effect.ignore);
          } else {
            const idx = memoryOutbox.findIndex((item) => item.id === id);
            if (idx >= 0) {
              memoryOutbox[idx] = {
                ...memoryOutbox[idx]!,
                attempts: nextAttempts,
                nextAttemptAt,
              };
            }
          }
        });

        for (const row of rows) {
          if (runtime.state !== "connected") break;
          if (channel === "whatsapp" && whatsappSocket === null) break;

          const sendResult = yield* sendOutboundText({
            channel,
            conversationId: row.conversationId,
            text: row.text,
          }).pipe(
            Effect.as({ ok: true as const }),
            Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
          );

          if (sendResult.ok) {
            yield* deleteRow(row.id);
            continue;
          }

          if (!transientErrors.has(sendResult.error)) {
            yield* Effect.logWarning("Dropping outbox message due to non-transient error", {
              channel,
              id: row.id,
              reason: sendResult.error.message,
            });
            yield* deleteRow(row.id);
            continue;
          }

          const nextAttempts = row.attempts + 1;
          if (nextAttempts >= MAX_OUTBOX_ATTEMPTS) {
            yield* Effect.logWarning("Dropping outbox message after max attempts", {
              channel,
              id: row.id,
              attempts: nextAttempts,
            });
            yield* deleteRow(row.id);
            continue;
          }

          const delayMs = OUTBOX_RETRY_BASE_MS * 2 ** (nextAttempts - 1);
          const nextAttemptAt = DateTime.formatIso(DateTime.makeUnsafe(nowMs + delayMs));
          yield* updateRowAttempt(row.id, nextAttempts, nextAttemptAt);
        }
      }),
    );
  });

  type PresenceAction = "typing" | "record_voice" | "upload_photo" | "paused";

  const sendWhatsAppPresence = Effect.fnUntraced(function* (
    conversationId: string,
    action: PresenceAction,
  ) {
    if (whatsappSocket === null) return;
    const targetJid = conversationId.includes("@")
      ? conversationId
      : `${normalizePhoneNumber(conversationId)}@s.whatsapp.net`;
    if (targetJid === "@s.whatsapp.net") return;
    const socket = whatsappSocket;
    if (
      action !== "paused" &&
      socket.presenceSubscribe !== undefined &&
      !whatsappPresenceSubscribedJids.has(targetJid)
    ) {
      whatsappPresenceSubscribedJids.add(targetJid);
      yield* Effect.tryPromise({
        try: () => socket.presenceSubscribe!(targetJid),
        catch: () => undefined,
      }).pipe(Effect.ignoreCause);
    }
    if (socket.sendPresenceUpdate === undefined) return;
    const mapped: "composing" | "recording" | "paused" =
      action === "record_voice" ? "recording" : action === "paused" ? "paused" : "composing";
    yield* Effect.tryPromise({
      try: () => socket.sendPresenceUpdate!(mapped, targetJid),
      catch: () => undefined,
    }).pipe(Effect.ignoreCause);
  });

  const sendPresenceAction = Effect.fn("ChannelGatewayService.sendPresenceAction")(function* (
    channel: MessagingGatewayChannel,
    conversationId: string,
    action: PresenceAction,
    settings: ServerSettingsData,
    presenceOptions?: { readonly slackMessageTs?: string | undefined },
  ) {
    const secrets = yield* resolveConfiguredSecrets(settings);
    const gw = settings.messagingGateways;
    switch (channel) {
      case "telegram": {
        if (action === "paused") return;
        const token = yield* resolveGatewaySecret(gw.telegram.botToken).pipe(
          Effect.orElseSucceed(() => ""),
        );
        if (token.length === 0) return;
        const target = parseTelegramConversationTarget(conversationId);
        yield* executeJsonHttp({
          method: "POST",
          url: `https://api.telegram.org/bot${token}/sendChatAction`,
          body: {
            chat_id: target.chatId,
            action,
            ...(target.messageThreadId !== undefined
              ? { message_thread_id: target.messageThreadId }
              : {}),
          },
          secrets,
        }).pipe(Effect.catchCause(() => Effect.void));
        return;
      }
      case "discord": {
        if (action === "paused") return;
        const token = yield* resolveGatewaySecret(gw.discord.botToken).pipe(
          Effect.orElseSucceed(() => ""),
        );
        if (token.length === 0) return;
        yield* executeJsonHttp({
          method: "POST",
          url: `https://discord.com/api/v10/channels/${encodeURIComponent(conversationId)}/typing`,
          headers: { Authorization: `Bot ${token}` },
          secrets,
        }).pipe(Effect.catchCause(() => Effect.void));
        return;
      }
      case "whatsapp": {
        yield* sendWhatsAppPresence(conversationId, action);
        return;
      }
      case "slack": {
        const messageTs = presenceOptions?.slackMessageTs;
        if (!messageTs) return;
        const token = yield* resolveGatewaySecret(gw.slack.botToken).pipe(
          Effect.orElseSucceed(() => ""),
        );
        if (token.length === 0) return;
        const target = parseSlackConversationTarget(conversationId);
        const endpoint = action === "paused" ? "reactions.remove" : "reactions.add";
        yield* executeJsonHttp({
          method: "POST",
          url: `https://slack.com/api/${endpoint}`,
          headers: { Authorization: `Bearer ${token}` },
          body: {
            channel: target.channel,
            name: "hourglass_flowing_sand",
            timestamp: messageTs,
          },
          secrets,
        }).pipe(Effect.catchCause(() => Effect.void));
        return;
      }
    }
  });

  const downloadBoundedBytes = Effect.fn("ChannelGatewayService.downloadBoundedBytes")(
    function* (input: {
      readonly url: string;
      readonly channel: MessagingGatewayChannel;
      readonly maxBytes: number;
      readonly headers?: Readonly<Record<string, string>> | undefined;
      readonly secrets: ReadonlyArray<string>;
      readonly label: string;
    }): Effect.fn.Return<Uint8Array, MessagingGatewayError> {
      const safeUrl = validateChannelOutboundUrl(input.url, input.channel);
      if (safeUrl === null) {
        return yield* new MessagingGatewayError({
          message: `Refusing to download ${input.label} from an unsupported URL.`,
        });
      }
      let request = HttpClientRequest.get(safeUrl);
      if (input.headers !== undefined) {
        request = request.pipe(HttpClientRequest.setHeaders(input.headers));
      }
      const result = yield* Effect.gen(function* () {
        const response = yield* httpClient.execute(request);
        if (response.status < 200 || response.status >= 300) {
          return yield* new MessagingGatewayError({
            message: `Failed to download ${input.label} (HTTP ${response.status}).`,
          });
        }
        const headerLength = Number.parseInt(response.headers["content-length"] ?? "", 10);
        if (Number.isFinite(headerLength) && headerLength > input.maxBytes) {
          return yield* new MessagingGatewayError({
            message: `${input.label} exceeds the ${Math.round(input.maxBytes / (1024 * 1024))} MiB limit.`,
          });
        }
        let total = 0;
        const chunks: Array<Uint8Array> = [];
        yield* response.stream.pipe(
          Stream.runForEach((chunk) => {
            total += chunk.byteLength;
            if (total > input.maxBytes) {
              return Effect.fail(
                new MessagingGatewayError({
                  message: `${input.label} exceeds the ${Math.round(input.maxBytes / (1024 * 1024))} MiB limit.`,
                }),
              );
            }
            chunks.push(chunk);
            return Effect.void;
          }),
        );
        const merged = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          merged.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return merged;
      }).pipe(
        Effect.timeoutOption(MEDIA_DOWNLOAD_TIMEOUT_MS),
        Effect.mapError((cause) =>
          isMessagingGatewayError(cause)
            ? cause
            : new MessagingGatewayError({
                message: sanitizeGatewayError(errorMessage(cause), input.secrets),
              }),
        ),
      );
      if (Option.isNone(result)) {
        return yield* new MessagingGatewayError({
          message: `Downloading ${input.label} timed out.`,
        });
      }
      return result.value;
    },
  );

  let activeWhatsAppDownloadMedia:
    | ((
        message: BaileysIncomingMessage,
        type: "buffer" | "stream",
        options: unknown,
      ) => Promise<Uint8Array>)
    | null = null;

  const downloadMediaPayload = Effect.fn("ChannelGatewayService.downloadMediaPayload")(function* (
    media: GatewayInboundMedia,
    channel: MessagingGatewayChannel,
    settings: ServerSettingsData,
  ): Effect.fn.Return<Uint8Array, MessagingGatewayError> {
    const maxBytes = media.kind === "audio" ? MAX_AUDIO_BYTES : MAX_FILE_BYTES;
    if (media.sizeBytes !== undefined && media.sizeBytes > maxBytes) {
      return yield* new MessagingGatewayError({
        message: `${media.fileName} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB limit.`,
      });
    }
    if (media.inlineBytes !== undefined) {
      if (media.inlineBytes.byteLength > maxBytes) {
        return yield* new MessagingGatewayError({
          message: `${media.fileName} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB limit.`,
        });
      }
      return media.inlineBytes;
    }

    const secrets = yield* resolveConfiguredSecrets(settings);
    if (channel === "telegram" && media.telegramFileId !== undefined) {
      const token = yield* resolveGatewaySecret(settings.messagingGateways.telegram.botToken);
      if (token.length === 0) {
        return yield* new MessagingGatewayError({
          message: "Telegram bot token is not configured.",
        });
      }
      const metaRes = yield* executeJsonHttp({
        method: "GET",
        url: `https://api.telegram.org/bot${token}/getFile?file_id=${encodeURIComponent(media.telegramFileId)}`,
        secrets,
      });
      const metaBody = metaRes.json as {
        readonly ok?: boolean;
        readonly description?: string;
        readonly result?: { readonly file_path?: string; readonly file_size?: number };
      } | null;
      if (
        metaRes.status < 200 ||
        metaRes.status >= 300 ||
        metaBody?.ok !== true ||
        !metaBody.result?.file_path
      ) {
        return yield* new MessagingGatewayError({
          message: sanitizeGatewayError(
            metaBody?.description ?? `Telegram getFile HTTP ${metaRes.status}`,
            secrets,
          ),
        });
      }
      if (typeof metaBody.result.file_size === "number" && metaBody.result.file_size > maxBytes) {
        return yield* new MessagingGatewayError({
          message: `${media.fileName} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB limit.`,
        });
      }
      return yield* downloadBoundedBytes({
        url: `https://api.telegram.org/file/bot${token}/${metaBody.result.file_path}`,
        channel: "telegram",
        maxBytes,
        secrets,
        label: media.fileName,
      });
    }

    if (
      channel === "whatsapp" &&
      media.whatsappMessage !== undefined &&
      activeWhatsAppDownloadMedia !== null
    ) {
      const downloadFn = activeWhatsAppDownloadMedia;
      const waMessage = media.whatsappMessage;
      const bytes = yield* Effect.tryPromise({
        try: () => downloadFn(waMessage, "buffer", {}),
        catch: (cause) =>
          new MessagingGatewayError({
            message: `WhatsApp media download failed: ${errorMessage(cause)}`,
          }),
      });
      const uint8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
      if (uint8.byteLength > maxBytes) {
        return yield* new MessagingGatewayError({
          message: `${media.fileName} exceeds the ${Math.round(maxBytes / (1024 * 1024))} MiB limit.`,
        });
      }
      return uint8;
    }

    if (media.downloadUrl !== undefined) {
      const safeUrl = validateChannelOutboundUrl(media.downloadUrl, channel);
      if (safeUrl === null) {
        return yield* new MessagingGatewayError({
          message: `Refusing to download ${media.fileName} from an unsupported URL.`,
        });
      }
      const parsedSafe = parseUrl(safeUrl);
      const isSlackHost =
        parsedSafe !== null && isSlackOutboundHostname(normalizeHostname(parsedSafe.hostname));
      const slackToken =
        channel === "slack" && isSlackHost
          ? yield* resolveGatewaySecret(settings.messagingGateways.slack.botToken)
          : "";
      const headers =
        channel === "slack" && isSlackHost && slackToken.length > 0
          ? {
              Authorization: `Bearer ${slackToken}`,
            }
          : undefined;
      return yield* downloadBoundedBytes({
        url: safeUrl,
        channel,
        maxBytes,
        headers,
        secrets,
        label: media.fileName,
      });
    }

    return yield* new MessagingGatewayError({
      message: `No downloadable source available for ${media.fileName}.`,
    });
  });

  const liveSpeechTranscriber: SpeechTranscriber = Effect.fn(
    "ChannelGatewayService.liveSpeechTranscriber",
  )(function* (audioInput) {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null) return null;

    const mode = settings.messagingGateways.voiceTranscriptionMode;
    if (mode === "off") return null;

    const resolveCred = Effect.fnUntraced(function* (
      source: ServerSettingsData["cloudSpeechCredentials"]["openai"],
    ) {
      if (!source) return null;
      if (Option.isSome(secretResolverOpt)) {
        return yield* requireSettingsSecret(secretResolverOpt.value, source).pipe(
          Effect.orElseSucceed(() => null),
        );
      }
      const literal = settingsSecretLiteral(source).trim();
      return literal.length > 0 ? literal : null;
    });

    const openaiKey = yield* resolveCred(settings.cloudSpeechCredentials.openai);
    const xaiKey = yield* resolveCred(settings.cloudSpeechCredentials.xai);
    const selectedProvider = openaiKey ? "openai" : xaiKey ? "xai" : null;
    const selectedKey = openaiKey ?? xaiKey;
    const normalizedMime = audioInput.mimeType.trim().toLowerCase().split(";", 1)[0] ?? "";

    const cloudConfiguredViaService =
      selectedProvider === null && Option.isSome(cloudSpeechOpt) && normalizedMime === "audio/pcm"
        ? yield* cloudSpeechOpt.value.configured.pipe(
            Effect.map((keys) => Boolean(keys.openai || keys.xai)),
            Effect.orElseSucceed(() => false),
          )
        : false;
    const hasCloudConfigured =
      (selectedProvider !== null && selectedKey !== null) || cloudConfiguredViaService;

    const tryLocalSpeech = Effect.fnUntraced(function* (): Effect.fn.Return<{
      readonly available: boolean;
      readonly text: string | null;
      readonly error?: MessagingGatewayError | undefined;
      readonly sizeError?: boolean | undefined;
    }> {
      if (Option.isNone(speechServiceOpt)) {
        return { available: false, text: null };
      }
      const speechService = speechServiceOpt.value;
      const statusOpt = yield* speechService.status.pipe(Effect.option);
      if (
        Option.isNone(statusOpt) ||
        !statusOpt.value.supported ||
        statusOpt.value.state === "missing-model"
      ) {
        return { available: false, text: null };
      }

      let pcmBytes: Uint8Array;
      if (normalizedMime === "audio/pcm") {
        pcmBytes = audioInput.bytes;
      } else {
        const decoded = yield* decodeAudioTo16kMonoFloat32Pcm(
          audioInput.bytes,
          audioInput.mimeType,
        ).pipe(
          Effect.map((pcm) => ({ ok: true as const, pcm })),
          Effect.catch((err) => Effect.succeed({ ok: false as const, err })),
        );
        if (!decoded.ok) {
          return {
            available: true,
            text: null,
            sizeError:
              decoded.err.reason === "input_too_large" || decoded.err.reason === "output_too_large",
            error: new MessagingGatewayError({ message: decoded.err.message }),
          };
        }
        pcmBytes = decoded.pcm;
      }

      const transcribed = yield* speechService
        .transcribe(pcmBytes, {
          ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
          speechCustomWords: settings.speechProjectCustomWords,
        })
        .pipe(
          Effect.map((text) => ({ ok: true as const, text: text.trim() })),
          Effect.catch((cause) =>
            Effect.succeed({
              ok: false as const,
              error: new MessagingGatewayError({
                message: `Local speech transcription failed: ${errorMessage(cause)}`,
              }),
            }),
          ),
        );
      if (!transcribed.ok) {
        return { available: true, text: null, error: transcribed.error };
      }
      return {
        available: true,
        text: transcribed.text.length > 0 ? transcribed.text : null,
      };
    });

    if (mode === "local" || mode === "auto") {
      const localResult = yield* tryLocalSpeech();
      if (localResult.text !== null) {
        return localResult.text;
      }
      if (localResult.error !== undefined) {
        if (mode === "local" || localResult.sizeError || !hasCloudConfigured) {
          return yield* localResult.error;
        }
      }
      if (mode === "local") {
        return null;
      }
    }

    if (selectedProvider !== null && selectedKey !== null) {
      const endpoint =
        selectedProvider === "openai"
          ? "https://api.openai.com/v1/audio/transcriptions"
          : "https://api.x.ai/v1/stt";
      const model = selectedProvider === "openai" ? "gpt-transcribe" : "grok-voice-transcribe-2.0";
      const form = new FormData();
      form.set("model", model);
      const copy = new Uint8Array(audioInput.bytes.byteLength);
      copy.set(audioInput.bytes);
      form.set("file", new Blob([copy], { type: audioInput.mimeType }), audioInput.fileName);

      const request = HttpClientRequest.post(endpoint).pipe(
        HttpClientRequest.setHeaders({ Authorization: `Bearer ${selectedKey}` }),
        HttpClientRequest.bodyFormData(form),
      );
      const response = yield* Effect.gen(function* () {
        const res = yield* httpClient.execute(request);
        const text = yield* res.text;
        return { status: res.status, text };
      }).pipe(
        Effect.timeoutOption(MEDIA_DOWNLOAD_TIMEOUT_MS),
        Effect.mapError(
          (cause) =>
            new MessagingGatewayError({
              message: `Speech transcription request failed: ${sanitizeGatewayError(errorMessage(cause), [selectedKey])}`,
            }),
        ),
      );
      if (Option.isNone(response)) {
        return yield* new MessagingGatewayError({
          message: "Speech transcription request timed out.",
        });
      }
      if (response.value.status < 200 || response.value.status >= 300) {
        return yield* new MessagingGatewayError({
          message: `Speech transcription failed (HTTP ${response.value.status}).`,
        });
      }
      const parsed = Option.getOrNull(decodeUnknownJsonOption(response.value.text)) as {
        readonly text?: unknown;
      } | null;
      return typeof parsed?.text === "string" && parsed.text.trim().length > 0
        ? parsed.text.trim()
        : null;
    }

    if (Option.isSome(cloudSpeechOpt) && normalizedMime === "audio/pcm") {
      const configuredKeys = yield* cloudSpeechOpt.value.configured.pipe(
        Effect.orElseSucceed(() => ({ openai: false, xai: false, openrouter: false })),
      );
      const provider = configuredKeys.openai ? "openai" : configuredKeys.xai ? "xai" : null;
      if (provider !== null) {
        return yield* cloudSpeechOpt.value
          .transcribe(provider, audioInput.bytes, {
            ...DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
            speechCustomWords: settings.speechProjectCustomWords,
          })
          .pipe(
            Effect.map((text) => (text.trim().length > 0 ? text.trim() : null)),
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Speech transcription failed: ${errorMessage(cause)}`,
                }),
            ),
          );
      }
    }

    return null;
  });

  const speechTranscriber: SpeechTranscriber =
    options.speechTranscriber ?? options.hooks?.speechTranscriber ?? liveSpeechTranscriber;

  const persistInboundAttachment = Effect.fn("ChannelGatewayService.persistInboundAttachment")(
    function* (input: {
      readonly threadId: ThreadId;
      readonly media: GatewayInboundMedia;
      readonly bytes: Uint8Array;
    }): Effect.fn.Return<ChatAttachment | null, MessagingGatewayError> {
      const safeName = input.media.fileName.trim().slice(0, 255) || "attachment.bin";
      if (input.media.kind === "image" && /^image\//i.test(input.media.mimeType)) {
        const ext = inferImageExtension({
          mimeType: input.media.mimeType,
          fileName: safeName,
        });
        const rawId = createAttachmentId(input.threadId, ext) ?? createPendingAttachmentId(ext);
        const attachment: ChatAttachment = {
          type: "image",
          id: ChatAttachmentId.make(rawId),
          name: safeName,
          mimeType: input.media.mimeType,
          sizeBytes: input.bytes.byteLength,
        };
        const relPath = attachmentRelativePath(attachment);
        if (relPath !== null) {
          yield* fs.makeDirectory(serverConfig.attachmentsDir, { recursive: true }).pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Failed to prepare attachments dir: ${errorMessage(cause)}`,
                }),
            ),
          );
          yield* fs.writeFile(path.join(serverConfig.attachmentsDir, relPath), input.bytes).pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: `Failed to write attachment ${safeName}: ${errorMessage(cause)}`,
                }),
            ),
          );
        }
        return attachment;
      }

      if (input.bytes.byteLength === 0) {
        return null;
      }
      const ext = attachmentFileExtension(safeName);
      const rawId = createAttachmentId(input.threadId, ext) ?? createPendingAttachmentId(ext);
      const attachment: ChatAttachment = {
        type: "file",
        id: ChatAttachmentId.make(rawId),
        name: safeName,
        mimeType: input.media.mimeType.trim().slice(0, 100) || "application/octet-stream",
        sizeBytes: input.bytes.byteLength,
      };
      const relPath = attachmentRelativePath(attachment);
      if (relPath !== null) {
        yield* fs.makeDirectory(serverConfig.attachmentsDir, { recursive: true }).pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to prepare attachments dir: ${errorMessage(cause)}`,
              }),
          ),
        );
        yield* fs.writeFile(path.join(serverConfig.attachmentsDir, relPath), input.bytes).pipe(
          Effect.mapError(
            (cause) =>
              new MessagingGatewayError({
                message: `Failed to write attachment ${safeName}: ${errorMessage(cause)}`,
              }),
          ),
        );
      }
      return attachment;
    },
  );

  const replyQuietly = Effect.fn("ChannelGatewayService.replyQuietly")(function* (
    channel: MessagingGatewayChannel,
    conversationId: string,
    text: string,
    approvalRequestId?: RuntimeRequestId,
  ): Effect.fn.Return<SentMessageRef | undefined> {
    return yield* sendOutboundText({
      channel,
      conversationId,
      text,
      ...(approvalRequestId !== undefined ? { approvalRequestId } : {}),
    }).pipe(
      Effect.catch((error) =>
        Effect.gen(function* () {
          yield* Effect.logWarning("Failed to send gateway message", {
            channel,
            reason: error.message,
          });
          return undefined;
        }),
      ),
    );
  });

  const tryDeliverVoiceReply = Effect.fn("ChannelGatewayService.tryDeliverVoiceReply")(
    function* (voiceInput: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly text: string;
      readonly settings: ServerSettingsData;
      readonly slackMessageTs?: string | undefined;
    }): Effect.fn.Return<boolean> {
      if (Option.isNone(ttsServiceOpt)) return false;
      yield* sendPresenceAction(
        voiceInput.channel,
        voiceInput.conversationId,
        "record_voice",
        voiceInput.settings,
        voiceInput.slackMessageTs !== undefined
          ? { slackMessageTs: voiceInput.slackMessageTs }
          : undefined,
      );
      const gw = voiceInput.settings.messagingGateways;
      const openAiApiKey =
        (yield* resolveGatewaySecret(voiceInput.settings.cloudSpeechCredentials.openai).pipe(
          Effect.orElseSucceed(() => ""),
        )) ||
        (yield* resolveGatewaySecret(gw.imageGeneration.openaiApiKey).pipe(
          Effect.orElseSucceed(() => ""),
        ));
      const ttsResult = yield* ttsServiceOpt.value
        .synthesize({
          text: voiceInput.text,
          engine: gw.tts.engine,
          language: gw.tts.language,
          voiceId: gw.tts.voiceId.trim() || undefined,
          openAiApiKey: openAiApiKey || undefined,
          format: "ogg-opus",
        })
        .pipe(
          Effect.map((result) => ({ ok: true as const, result })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
        );

      let voiceDelivered = false;
      if (ttsResult.ok) {
        const hasCodeBlocks = /```|~~~/.test(voiceInput.text);
        const needsFullText = voiceInput.text.length > VOICE_TTS_MAX_CHARS || hasCodeBlocks;
        const mediaRes = yield* deliverMedia({
          channel: voiceInput.channel,
          conversationId: voiceInput.conversationId,
          kind: "voice",
          bytes: ttsResult.result.bytes,
          mimeType: ttsResult.result.mimeType,
          fileName: ttsResult.result.fileName,
        });
        if (mediaRes.delivered) {
          voiceDelivered = true;
          if (needsFullText) {
            yield* deliverMessage({
              channel: voiceInput.channel,
              conversationId: voiceInput.conversationId,
              text: voiceInput.text,
            });
          }
        } else {
          yield* Effect.logWarning("Voice note delivery failed; falling back to text", {
            channel: voiceInput.channel,
            reason: mediaRes.error,
          });
        }
      } else {
        yield* Effect.logWarning("TTS synthesis failed; falling back to text", {
          channel: voiceInput.channel,
          reason: ttsResult.error.message,
        });
      }

      if (voiceInput.channel === "whatsapp") {
        yield* sendWhatsAppPresence(voiceInput.conversationId, "paused").pipe(
          Effect.timeoutOption(Duration.millis(1_000)),
          Effect.ignoreCause,
        );
      }

      return voiceDelivered;
    },
  );

  const replyWithOptionalVoice = Effect.fn("ChannelGatewayService.replyWithOptionalVoice")(
    function* (replyInput: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly text: string;
      readonly settings: ServerSettingsData;
      readonly preferVoiceReply: boolean;
      readonly slackMessageTs?: string | undefined;
    }) {
      if (replyInput.preferVoiceReply) {
        const voiceDelivered = yield* tryDeliverVoiceReply({
          channel: replyInput.channel,
          conversationId: replyInput.conversationId,
          text: replyInput.text,
          settings: replyInput.settings,
          slackMessageTs: replyInput.slackMessageTs,
        });
        if (voiceDelivered) return;
      }
      yield* sendPresenceAction(
        replyInput.channel,
        replyInput.conversationId,
        "paused",
        replyInput.settings,
        replyInput.slackMessageTs !== undefined
          ? { slackMessageTs: replyInput.slackMessageTs }
          : undefined,
      );
      yield* replyQuietly(replyInput.channel, replyInput.conversationId, replyInput.text);
    },
  );

  const clipStreamingText = (text: string, channel: MessagingGatewayChannel): string => {
    const limit = CHANNEL_MAX_CHARS[channel];
    if (text.length <= limit) return text;
    return `${text.slice(0, Math.max(0, limit - 3))}...`;
  };

  const stopRunStreamState = Effect.fnUntraced(function* (state: ActiveRunStreamState) {
    if (state.settled) return;
    state.settled = true;
    if (state.typingFiber !== null) {
      const typingFiber = state.typingFiber;
      state.typingFiber = null;
      yield* Fiber.interrupt(typingFiber);
    }
    if (state.debounceFiber !== null) {
      const debounceFiber = state.debounceFiber;
      state.debounceFiber = null;
      yield* Fiber.interrupt(debounceFiber);
    }
    if (state.channel === "whatsapp") {
      yield* sendWhatsAppPresence(state.conversationId, "paused").pipe(
        Effect.timeoutOption(Duration.millis(1_000)),
        Effect.ignoreCause,
      );
    } else if (state.channel === "slack" && state.slackMessageTs !== null) {
      const slackMessageTs = state.slackMessageTs;
      yield* serverSettings.getSettings.pipe(
        Effect.flatMap((latestSettings) =>
          sendPresenceAction("slack", state.conversationId, "paused", latestSettings, {
            slackMessageTs,
          }),
        ),
        Effect.timeoutOption(Duration.millis(1_000)),
        Effect.ignoreCause,
      );
    }
  });

  const stopActiveRunForConversation = Effect.fnUntraced(function* (
    channel: MessagingGatewayChannel,
    conversationId: string,
    threadId?: ThreadId | null,
  ) {
    const mapKey = bindingMapKey(channel, conversationId);
    if (threadId !== undefined && threadId !== null) {
      const perThread = activeRuns.get(threadId);
      const existing = perThread?.get(mapKey);
      if (existing !== undefined) {
        perThread!.delete(mapKey);
        if (perThread!.size === 0) activeRuns.delete(threadId);
        yield* stopRunStreamState(existing);
      }
      return;
    }
    for (const [tid, perThread] of activeRuns) {
      const existing = perThread.get(mapKey);
      if (existing !== undefined) {
        perThread.delete(mapKey);
        if (perThread.size === 0) activeRuns.delete(tid);
        yield* stopRunStreamState(existing);
      }
    }
  });

  const stopActiveRunsForThread = Effect.fnUntraced(function* (threadId: ThreadId) {
    const perThread = activeRuns.get(threadId);
    if (perThread === undefined) return undefined;
    activeRuns.delete(threadId);
    for (const state of perThread.values()) {
      yield* stopRunStreamState(state);
    }
    return perThread;
  });

  const stopBoundThreadRun = Effect.fnUntraced(function* (stopInput: {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly binding: ConversationBinding | undefined;
  }) {
    const boundThreadId = stopInput.binding?.threadId ?? null;
    yield* stopActiveRunForConversation(stopInput.channel, stopInput.conversationId, boundThreadId);
    if (boundThreadId === null) {
      return { kind: "no_thread" as const };
    }
    const projectId =
      stopInput.binding?.projectId ??
      (yield* bridge.getThreadProjectId(boundThreadId).pipe(Effect.orElseSucceed(() => null)));
    if (projectId === null) {
      return { kind: "not_found" as const };
    }
    if (bridge.interruptThread === undefined) {
      return { kind: "unavailable" as const };
    }
    const message = yield* bridge.interruptThread({ threadId: boundThreadId, projectId }).pipe(
      Effect.map((outcome) => outcome.message),
      Effect.catch((error) => Effect.succeed(error.message)),
    );
    return { kind: "interrupted" as const, message };
  });

  const startActiveRunStream = Effect.fn("ChannelGatewayService.startActiveRunStream")(
    function* (input: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly slackMessageTs?: string | null | undefined;
      readonly preferVoiceReply?: boolean | undefined;
      readonly threadId: ThreadId;
      readonly runId: RunId | null;
      readonly placeholder: SentMessageRef | undefined;
      readonly settings: ServerSettingsData;
    }) {
      yield* stopActiveRunForConversation(input.channel, input.conversationId);
      const state: ActiveRunStreamState = {
        channel: input.channel,
        conversationId: input.conversationId,
        slackMessageTs: input.slackMessageTs ?? null,
        preferVoiceReply: input.preferVoiceReply ?? false,
        threadId: input.threadId,
        runId: input.runId,
        placeholderMessageId: input.placeholder?.messageId ?? null,
        placeholderChannelId: input.placeholder?.channelId ?? null,
        editsMade: 0,
        latestText: "",
        hasAssistantText: false,
        dirty: false,
        debounceFiber: null,
        typingFiber: null,
        retryAfterUntilMs: 0,
        settled: false,
      };
      let perThread = activeRuns.get(input.threadId);
      if (perThread === undefined) {
        perThread = new Map();
        activeRuns.set(input.threadId, perThread);
      }
      perThread.set(bindingMapKey(input.channel, input.conversationId), state);

      if (
        input.channel === "telegram" ||
        input.channel === "discord" ||
        input.channel === "whatsapp"
      ) {
        const pulseIntervalMs =
          input.channel === "telegram" ? TELEGRAM_TYPING_INTERVAL_MS : STREAMING_TYPING_INTERVAL_MS;
        state.typingFiber = yield* Effect.gen(function* () {
          while (!state.settled) {
            yield* Effect.sleep(Duration.millis(pulseIntervalMs));
            if (state.settled) break;
            const latestSettings = yield* serverSettings.getSettings.pipe(
              Effect.orElseSucceed(() => input.settings),
            );
            if (state.settled) break;
            const runtime = channelStates.get(input.channel);
            if (runtime?.state !== "connected") continue;
            yield* sendPresenceAction(
              input.channel,
              input.conversationId,
              "typing",
              latestSettings,
            );
          }
        }).pipe(Effect.ignoreCause, Effect.forkIn(serviceScope));
      }
      return state;
    },
  );

  const scheduleStreamingEditFlush = Effect.fnUntraced(function* (
    state: ActiveRunStreamState,
    delayMs: number,
  ): Effect.fn.Return<void> {
    if (
      state.settled ||
      state.editsMade >= MAX_STREAMING_EDITS_PER_RUN ||
      state.debounceFiber !== null
    ) {
      return;
    }
    const fiber = yield* Effect.gen(function* () {
      yield* Effect.sleep(Duration.millis(Math.max(0, delayMs)));
      state.debounceFiber = null;
      if (state.settled || !state.dirty || state.editsMade >= MAX_STREAMING_EDITS_PER_RUN) {
        return;
      }
      const latestSettings = yield* serverSettings.getSettings.pipe(
        Effect.orElseSucceed(() => null),
      );
      if (
        latestSettings === null ||
        (!latestSettings.messagingGateways.streamingProgress &&
          latestSettings.messagingGateways.progressMode !== "compact")
      ) {
        return;
      }
      const runtime = channelStates.get(state.channel);
      if (runtime?.state !== "connected") {
        return;
      }
      const nowMs = yield* Clock.currentTimeMillis;
      if (state.retryAfterUntilMs > nowMs) {
        yield* scheduleStreamingEditFlush(state, state.retryAfterUntilMs - nowMs);
        return;
      }

      const textToSend = state.latestText;
      state.dirty = false;

      if (state.placeholderMessageId === null) {
        const posted = yield* sendChannelChunk({
          channel: state.channel,
          conversationId: state.conversationId,
          text: textToSend,
          settings: latestSettings,
        }).pipe(Effect.option, Effect.map(Option.getOrUndefined));
        if (posted?.messageId !== undefined) {
          state.placeholderMessageId = posted.messageId;
          state.placeholderChannelId = posted.channelId ?? null;
          state.editsMade += 1;
        }
      } else {
        const editRes = yield* editChannelMessage({
          channel: state.channel,
          conversationId: state.conversationId,
          messageId: state.placeholderMessageId,
          placeholderChannelId: state.placeholderChannelId,
          text: textToSend,
          settings: latestSettings,
        });
        if (editRes.ok) {
          state.editsMade += 1;
        } else if (editRes.retryAfterMs !== undefined && !state.settled) {
          state.dirty = true;
          const retryAt = (yield* Clock.currentTimeMillis) + editRes.retryAfterMs;
          state.retryAfterUntilMs = Math.max(state.retryAfterUntilMs, retryAt);
          yield* scheduleStreamingEditFlush(state, editRes.retryAfterMs);
          return;
        }
      }

      if (state.dirty && !state.settled && state.editsMade < MAX_STREAMING_EDITS_PER_RUN) {
        yield* scheduleStreamingEditFlush(state, STREAMING_EDIT_DEBOUNCE_MS);
      }
    }).pipe(Effect.ignoreCause, Effect.forkIn(serviceScope));
    state.debounceFiber = fiber;
  });

  const extractStreamingProgress = (
    event: OrchestrationV2DomainEvent,
  ): {
    readonly threadId: ThreadId;
    readonly runId: RunId | null;
    readonly text: string;
    readonly isAssistantText: boolean;
  } | null => {
    switch (event.type) {
      case "message.updated": {
        if (event.payload.role !== "assistant") return null;
        const text = event.payload.text.trim();
        if (text.length === 0) return null;
        return {
          threadId: event.threadId,
          runId: event.payload.runId,
          text,
          isAssistantText: true,
        };
      }
      case "turn-item.updated": {
        const item = event.payload;
        switch (item.type) {
          case "assistant_message": {
            const text = item.text.trim();
            if (text.length === 0) return null;
            return {
              threadId: event.threadId,
              runId: item.runId,
              text,
              isAssistantText: true,
            };
          }
          case "command_execution": {
            const cmd = item.input.trim().split(/\r?\n/, 1)[0]?.slice(0, 120) ?? "";
            if (cmd.length === 0) return null;
            return {
              threadId: event.threadId,
              runId: item.runId,
              text: `Running command: ${cmd}`,
              isAssistantText: false,
            };
          }
          case "file_change":
            return {
              threadId: event.threadId,
              runId: item.runId,
              text: `Editing ${item.fileName}...`,
              isAssistantText: false,
            };
          case "subagent": {
            const progress = item.progress?.trim() ?? "";
            if (progress.length === 0) return null;
            return {
              threadId: event.threadId,
              runId: item.runId,
              text: progress,
              isAssistantText: false,
            };
          }
          default:
            return null;
        }
      }
      default:
        return null;
    }
  };

  const handleDomainProgressEvent = Effect.fn("ChannelGatewayService.handleDomainProgressEvent")(
    function* (event: OrchestrationV2DomainEvent) {
      const progress = extractStreamingProgress(event);
      if (progress === null) return;
      const perThread = activeRuns.get(progress.threadId);
      if (perThread === undefined || perThread.size === 0) return;

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null) return;
      const wantsStreaming = settings.messagingGateways.streamingProgress;
      const wantsCompact = !wantsStreaming && settings.messagingGateways.progressMode === "compact";
      if (!wantsStreaming && !wantsCompact) return;
      const nowMs = yield* Clock.currentTimeMillis;

      for (const state of perThread.values()) {
        if (state.settled || state.channel === "whatsapp") continue;
        if (state.runId !== null && progress.runId !== null && progress.runId !== state.runId) {
          continue;
        }
        if (state.runId === null && progress.runId !== null) {
          state.runId = progress.runId;
        }
        if (wantsCompact) {
          if (
            state.placeholderMessageId !== null ||
            state.editsMade > 0 ||
            state.debounceFiber !== null
          ) {
            continue;
          }
          state.latestText = "…";
          state.dirty = true;
          yield* scheduleStreamingEditFlush(state, 0);
          continue;
        }
        if (!progress.isAssistantText && state.hasAssistantText) {
          continue;
        }
        if (progress.isAssistantText) {
          state.hasAssistantText = true;
        }
        const redacted = clipStreamingText(redactMemorySecrets(progress.text), state.channel);
        if (redacted.length === 0 || redacted === state.latestText) continue;
        state.latestText = redacted;
        state.dirty = true;
        if (state.editsMade >= MAX_STREAMING_EDITS_PER_RUN || state.debounceFiber !== null) {
          continue;
        }
        const retryWaitMs = Math.max(0, state.retryAfterUntilMs - nowMs);
        yield* scheduleStreamingEditFlush(state, Math.max(STREAMING_EDIT_DEBOUNCE_MS, retryWaitMs));
      }
    },
  );

  const handleApprovalDecision = Effect.fn("ChannelGatewayService.handleApprovalDecision")(
    function* (input: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly requestId: string | null;
      readonly decision: "accept" | "decline";
    }): Effect.fn.Return<string> {
      yield* loadBindings();
      const binding = bindings.get(bindingMapKey(input.channel, input.conversationId));
      let requestId = input.requestId !== null ? RuntimeRequestId.make(input.requestId) : undefined;
      let threadId = binding?.threadId ?? undefined;

      if (requestId === undefined && threadId !== undefined) {
        requestId = pendingRequestByThread.get(threadId);
        if (requestId === undefined) {
          const pending = yield* bridge
            .listPendingRequests(threadId)
            .pipe(Effect.orElseSucceed(() => []));
          const candidate = pending.at(-1);
          if (candidate !== undefined) {
            requestId = candidate.id;
          }
        }
      }
      if (threadId === undefined && requestId !== undefined) {
        threadId = threadByPendingRequest.get(requestId);
      }

      if (requestId === undefined) {
        return "No pending approval request found.";
      }
      if (threadId === undefined) {
        return "No active thread is bound to this chat.";
      }

      const responded = yield* bridge
        .respondToRequest({
          threadId,
          requestId,
          decision: input.decision,
        })
        .pipe(
          Effect.as({ ok: true as const }),
          Effect.catch((error) => Effect.succeed({ ok: false as const, message: error.message })),
        );

      if (!responded.ok) {
        return responded.message;
      }

      if (pendingRequestByThread.get(threadId) === requestId) {
        pendingRequestByThread.delete(threadId);
      }
      threadByPendingRequest.delete(requestId);

      return input.decision === "accept"
        ? `Approved request ${requestId}.`
        : `Denied request ${requestId}.`;
    },
  );

  const handlePairCommand = Effect.fn("ChannelGatewayService.handlePairCommand")(function* (input: {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly sender: GatewaySenderIdentity;
    readonly code: string;
    readonly settings: ServerSettingsData;
  }) {
    if (input.code.trim().length === 0) {
      yield* replyQuietly(input.channel, input.conversationId, "Usage: /pair <code>");
      return;
    }
    const senderId =
      input.sender.userId ??
      input.sender.chatId ??
      input.sender.senderPhone ??
      input.conversationId;
    const senderKey = `${input.channel}:${senderId}`;
    const nowMs = yield* Clock.currentTimeMillis;

    const cooldown = pairingCooldownBySender.get(senderKey);
    if (cooldown !== undefined && cooldown.lockedUntilMs > nowMs) {
      const waitSeconds = Math.max(1, Math.ceil((cooldown.lockedUntilMs - nowMs) / 1000));
      yield* replyQuietly(
        input.channel,
        input.conversationId,
        `Too many failed pairing attempts. Please wait ${waitSeconds}s before trying again.`,
      );
      return;
    }

    const active = pairingCodes.get(input.channel);
    if (active === undefined || active.expiresAtMs <= nowMs) {
      pairingCodes.delete(input.channel);
      pairingFailedAttemptsByChannel.delete(input.channel);
      yield* replyQuietly(
        input.channel,
        input.conversationId,
        "No active pairing code or the code has expired. Generate a new code in Orbis settings.",
      );
      return;
    }

    if (!constantTimeCodeEquals(input.code, active.code)) {
      const channelFailures = (pairingFailedAttemptsByChannel.get(input.channel) ?? 0) + 1;
      const senderFailures = (cooldown?.failures ?? 0) + 1;
      const cooldownMs = Math.min(
        PAIRING_COOLDOWN_MAX_MS,
        PAIRING_COOLDOWN_BASE_MS * 2 ** Math.min(senderFailures - 1, 6),
      );
      for (const [key, entry] of pairingCooldownBySender) {
        if (entry.lockedUntilMs <= nowMs) {
          pairingCooldownBySender.delete(key);
        }
      }
      pairingCooldownBySender.delete(senderKey);
      while (pairingCooldownBySender.size >= MAX_PAIRING_COOLDOWN_ENTRIES) {
        const oldest = pairingCooldownBySender.keys().next().value;
        if (oldest === undefined) break;
        pairingCooldownBySender.delete(oldest);
      }
      pairingCooldownBySender.set(senderKey, {
        failures: senderFailures,
        lockedUntilMs: nowMs + cooldownMs,
      });

      if (channelFailures >= MAX_PAIRING_FAILED_ATTEMPTS) {
        pairingCodes.delete(input.channel);
        pairingFailedAttemptsByChannel.delete(input.channel);
        yield* replyQuietly(
          input.channel,
          input.conversationId,
          "Too many failed pairing attempts. The active pairing code has been invalidated; generate a new code in Orbis settings.",
        );
        return;
      }

      pairingFailedAttemptsByChannel.set(input.channel, channelFailures);
      yield* replyQuietly(input.channel, input.conversationId, "Invalid pairing code.");
      return;
    }

    pairingCodes.delete(input.channel);
    pairingFailedAttemptsByChannel.delete(input.channel);
    pairingCooldownBySender.delete(senderKey);

    const gw = input.settings.messagingGateways;
    let nextGateways = gw;

    switch (input.channel) {
      case "telegram":
        nextGateways = {
          ...gw,
          telegram: {
            ...gw.telegram,
            allowedChatIds: appendAllowlistUnique(
              gw.telegram.allowedChatIds,
              input.sender.chatId ?? input.conversationId,
            ),
          },
        };
        break;
      case "discord":
        nextGateways = {
          ...gw,
          discord: {
            ...gw.discord,
            allowedUserIds: appendAllowlistUnique(gw.discord.allowedUserIds, input.sender.userId),
            allowedChannelIds: appendAllowlistUnique(
              gw.discord.allowedChannelIds,
              input.sender.channelId ?? input.conversationId,
            ),
          },
        };
        break;
      case "slack":
        nextGateways = {
          ...gw,
          slack: {
            ...gw.slack,
            allowedUserIds: appendAllowlistUnique(gw.slack.allowedUserIds, input.sender.userId),
            allowedChannelIds: appendAllowlistUnique(
              gw.slack.allowedChannelIds,
              input.sender.channelId ?? input.conversationId,
            ),
          },
        };
        break;
      case "whatsapp": {
        const senderNorm = normalizePhoneNumber(
          input.sender.senderPhone ?? input.sender.chatId ?? input.conversationId,
        );
        const ownNorm = normalizePhoneNumber(input.sender.ownPhone ?? "");
        const isSelfChat = Boolean(
          input.sender.isFromMe &&
          ownNorm.length > 0 &&
          (senderNorm.length === 0 || senderNorm === ownNorm),
        );
        nextGateways = {
          ...gw,
          whatsapp: {
            ...gw.whatsapp,
            selfChatOnly: isSelfChat ? true : gw.whatsapp.selfChatOnly,
            allowedPhoneNumbers: isSelfChat
              ? gw.whatsapp.allowedPhoneNumbers
              : appendAllowlistUnique(gw.whatsapp.allowedPhoneNumbers, senderNorm),
          },
        };
        break;
      }
    }

    const saved = yield* serverSettings.updateSettings({ messagingGateways: nextGateways }).pipe(
      Effect.as({ ok: true as const }),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    );
    if (!saved.ok) {
      yield* Effect.logError("Failed to persist gateway pairing allowlist", {
        channel: input.channel,
        conversationId: input.conversationId,
        reason: errorMessage(saved.error),
      });
      yield* replyQuietly(
        input.channel,
        input.conversationId,
        "Pairing failed: could not save authorization settings. Please try again.",
      );
      return;
    }

    const pairedAt = yield* nowIso();
    yield* setChannelState(input.channel, {
      lastPairedAt: pairedAt,
      lastInboundAt: pairedAt,
    });

    yield* replyQuietly(
      input.channel,
      input.conversationId,
      "Paired successfully. This chat is now authorized to control Orbis.",
    );
  });

  const resolveScheduledTaskTarget = (
    tasks: ReadonlyArray<{
      readonly id: string;
      readonly name: string;
      readonly enabled: boolean;
      readonly scheduleLabel: string;
      readonly nextRunAt: string | null;
      readonly lastRunStatus: string;
    }>,
    target: string,
  ) => {
    const trimmed = target.trim();
    if (/^\d+$/.test(trimmed)) {
      const index = Number.parseInt(trimmed, 10) - 1;
      if (index >= 0 && index < tasks.length) {
        return tasks[index];
      }
    }
    const needle = trimmed.toLowerCase();
    return (
      tasks.find((task) => task.id.toLowerCase() === needle) ??
      tasks.find((task) => task.name.toLowerCase() === needle) ??
      tasks.find(
        (task) =>
          task.id.toLowerCase().includes(needle) || task.name.toLowerCase().includes(needle),
      )
    );
  };

  const handleCallbackAction = Effect.fn("ChannelGatewayService.handleCallbackAction")(
    function* (input: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly actionData: string;
    }): Effect.fn.Return<string> {
      const data = input.actionData;
      if (data.startsWith("approve:") || data.startsWith("deny:")) {
        const isApprove = data.startsWith("approve:");
        const reqId = data.slice(isApprove ? "approve:".length : "deny:".length);
        return yield* handleApprovalDecision({
          channel: input.channel,
          conversationId: input.conversationId,
          requestId: reqId.length > 0 ? reqId : null,
          decision: isApprove ? "accept" : "decline",
        });
      }
      if (data.startsWith("cron_run:")) {
        const taskId = data.slice("cron_run:".length).trim();
        if (taskId.length === 0) return "Invalid scheduled task action.";
        if (bridge.runScheduledTask === undefined) {
          return "Scheduled tasks are unavailable in this environment.";
        }
        return yield* bridge.runScheduledTask(taskId).pipe(
          Effect.as(`Triggered scheduled task ${taskId}.`),
          Effect.catch((error) => Effect.succeed(error.message)),
        );
      }
      if (data.startsWith("cron_pause:") || data.startsWith("cron_resume:")) {
        const enabling = data.startsWith("cron_resume:");
        const taskId = data.slice(enabling ? "cron_resume:".length : "cron_pause:".length).trim();
        if (taskId.length === 0) return "Invalid scheduled task action.";
        if (bridge.setScheduledTaskEnabled === undefined) {
          return "Scheduled tasks are unavailable in this environment.";
        }
        return yield* bridge.setScheduledTaskEnabled(taskId, enabling).pipe(
          Effect.as(`${enabling ? "Resumed" : "Paused"} scheduled task ${taskId}.`),
          Effect.catch((error) => Effect.succeed(error.message)),
        );
      }
      return "Unsupported action.";
    },
  );

  const isSelfChatWhatsApp = (input: {
    readonly conversationId: string;
    readonly sender: GatewaySenderIdentity;
  }): boolean => {
    if (isWhatsAppGroupJid(input.conversationId)) return false;
    const chatLower = input.conversationId.trim().toLowerCase();
    if (chatLower.endsWith("@lid")) {
      const ownLid = (input.sender.ownLid ?? "")
        .trim()
        .toLowerCase()
        .replace(/@lid$/i, "")
        .replace(/:\d+$/, "");
      const chatLid = chatLower.replace(/@lid$/i, "").replace(/:\d+$/, "");
      return ownLid.length > 0 && chatLid === ownLid;
    }
    const ownNorm = normalizePhoneNumber(input.sender.ownPhone ?? "");
    const chatNorm = normalizePhoneNumber(input.conversationId);
    return ownNorm.length > 0 && chatNorm.length > 0 && chatNorm === ownNorm;
  };

  const handleIncomingMessage = Effect.fn("ChannelGatewayService.handleIncomingMessage")(
    function* (input: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly sender: GatewaySenderIdentity;
      readonly text: string;
      readonly messageId?: string | undefined;
      readonly passiveWorkContextOnly?: boolean | undefined;
      readonly senderName?: string | undefined;
      readonly groupName?: string | undefined;
      readonly slackMessageTs?: string | undefined;
      readonly media?: ReadonlyArray<GatewayInboundMedia> | undefined;
    }) {
      const isPassiveWhatsAppGroup =
        input.channel === "whatsapp" &&
        (input.passiveWorkContextOnly === true || isWhatsAppGroupJid(input.conversationId));
      const command = isPassiveWhatsAppGroup ? null : parseGatewayIncomingCommand(input.text);
      const hasMedia = !isPassiveWhatsAppGroup && (input.media?.length ?? 0) > 0;
      if (isPassiveWhatsAppGroup && input.text.trim().length === 0) return;
      if (!isPassiveWhatsAppGroup && command === null && !hasMedia) return;

      const settingsResult = yield* serverSettings.getSettings.pipe(
        Effect.map((settings) => ({ ok: true as const, settings })),
        Effect.orElseSucceed(() => ({ ok: false as const })),
      );
      if (!settingsResult.ok) return;
      const settings = settingsResult.settings;

      if (
        input.channel === "whatsapp" &&
        input.sender.isFromMe === true &&
        !isSelfChatWhatsApp({ conversationId: input.conversationId, sender: input.sender })
      ) {
        if (
          settings.messagingGateways.whatsapp.autoReply.enabled &&
          Option.isSome(whatsAppAutoReplyOpt)
        ) {
          yield* whatsAppAutoReplyOpt.value.recordHumanTakeover(
            input.conversationId,
            input.senderName ?? null,
          );
        }
        return;
      }

      const senderAuthorized =
        !isPassiveWhatsAppGroup &&
        isSenderAllowed(input.channel, settings.messagingGateways, input.sender);

      if (command?.kind === "pair" && !senderAuthorized) {
        if (input.channel === "whatsapp" && settings.privacyFirewall !== undefined) {
          const nowMs = yield* Clock.currentTimeMillis;
          const zoneResult = evaluateContactPrivacyZone({
            senderId: input.sender.senderPhone ?? null,
            chatId: input.sender.chatId ?? input.conversationId,
            senderName: input.senderName ?? null,
            groupName: input.groupName ?? null,
            config: settings.privacyFirewall,
            nowMs,
          });
          if (!zoneResult.allowed && zoneResult.zone === "never_read") {
            if (Option.isSome(privacyFirewallOpt)) {
              yield* privacyFirewallOpt.value
                .scrubAndEvaluate({
                  source: "whatsapp",
                  text: "",
                  senderId: input.sender.senderPhone ?? null,
                  chatId: input.sender.chatId ?? input.conversationId,
                  senderName: input.senderName ?? null,
                  groupName: input.groupName ?? null,
                  isSelfChannel: false,
                })
                .pipe(Effect.ignore);
            }
            return;
          }
        }
        yield* handlePairCommand({
          channel: input.channel,
          conversationId: input.conversationId,
          sender: input.sender,
          code: command.code,
          settings,
        });
        return;
      }

      if (!senderAuthorized) {
        if (input.channel === "whatsapp") {
          const senderId = input.sender.senderPhone ?? null;
          const chatId = input.sender.chatId ?? input.conversationId;
          const nowMs = yield* Clock.currentTimeMillis;
          let privacyPaused = false;
          if (settings.privacyFirewall !== undefined) {
            const zoneResult = evaluateContactPrivacyZone({
              senderId,
              chatId,
              senderName: input.senderName ?? null,
              groupName: input.groupName ?? null,
              config: settings.privacyFirewall,
              nowMs,
            });
            privacyPaused = isPrivacyFirewallPaused(settings.privacyFirewall, nowMs);
            if (!zoneResult.allowed) {
              if (
                Option.isSome(privacyFirewallOpt) &&
                (zoneResult.zone === "never_read" || privacyPaused)
              ) {
                yield* privacyFirewallOpt.value
                  .scrubAndEvaluate({
                    source: "whatsapp",
                    text: "",
                    senderId,
                    chatId,
                    senderName: input.senderName ?? null,
                    groupName: input.groupName ?? null,
                    isSelfChannel: false,
                  })
                  .pipe(Effect.ignore);
              }
              if (zoneResult.zone === "never_read" || privacyPaused) {
                return;
              }
            } else if (input.text.trim().length > 0 && Option.isSome(privacyFirewallOpt)) {
              const evalResult = yield* privacyFirewallOpt.value
                .scrubAndEvaluate({
                  source: "whatsapp",
                  text: input.text,
                  senderId,
                  chatId,
                  senderName: input.senderName ?? null,
                  groupName: input.groupName ?? null,
                  isSelfChannel: false,
                })
                .pipe(Effect.orElseSucceed(() => null));
              if (evalResult === null || !evalResult.allowed) {
                return;
              }
              const chatLabel =
                input.groupName?.trim() ||
                input.senderName?.trim() ||
                input.sender.chatId ||
                input.conversationId;
              const senderLabel =
                input.senderName?.trim() ||
                input.sender.senderPhone ||
                input.sender.chatId ||
                input.conversationId;
              yield* privacyFirewallOpt.value
                .recordWorkContextNote({
                  channel: "whatsapp",
                  chatId: input.conversationId,
                  chatLabel,
                  senderLabel,
                  scrubbedText: evalResult.scrubbedText,
                })
                .pipe(Effect.ignore);
            }
          }

          const autoReplyConfig = settings.messagingGateways.whatsapp.autoReply;
          const isGroup = isWhatsAppGroupJid(input.conversationId);
          if (
            autoReplyConfig.enabled &&
            Option.isSome(whatsAppAutoReplyOpt) &&
            !input.sender.isFromMe &&
            (!isGroup || autoReplyConfig.allowGroups)
          ) {
            let effectiveText = input.text.trim();
            let messageType: WhatsAppInboxMessageType = "text";
            let isVoiceNote = false;
            let mediaSummary: string | null = null;
            const firstAudio = (input.media ?? []).find((item) => item.kind === "audio");
            const firstImage = (input.media ?? []).find((item) => item.kind === "image");
            const firstFile = (input.media ?? []).find((item) => item.kind === "file");

            if (firstAudio !== undefined) {
              messageType = "audio";
              isVoiceNote = true;
              const transcribed = yield* downloadMediaPayload(
                firstAudio,
                "whatsapp",
                settings,
              ).pipe(
                Effect.flatMap((bytes) =>
                  speechTranscriber({
                    bytes,
                    mimeType: firstAudio.mimeType,
                    fileName: firstAudio.fileName,
                  }),
                ),
                Effect.orElseSucceed(() => null),
              );
              if (transcribed !== null && transcribed.trim().length > 0) {
                effectiveText =
                  effectiveText.length > 0
                    ? `${effectiveText}\n${transcribed.trim()}`
                    : transcribed.trim();
                mediaSummary = `Voice note (${firstAudio.mimeType})`;
              } else {
                mediaSummary = `Voice note (${firstAudio.mimeType}, transcription unavailable)`;
              }
            } else if (firstImage !== undefined) {
              messageType = "image";
              mediaSummary = firstImage.fileName;
            } else if (firstFile !== undefined) {
              messageType = "document";
              mediaSummary = firstFile.fileName;
            }

            yield* whatsAppAutoReplyOpt.value.handleIncomingMessage({
              jid: input.conversationId,
              messageId: input.messageId ?? null,
              phone: input.sender.senderPhone ?? null,
              contactName: input.senderName ?? null,
              groupName: input.groupName ?? null,
              isGroup,
              isFromMe: false,
              text: effectiveText.length > 0 ? effectiveText : "[Voice note]",
              messageType,
              mediaSummary,
              isVoiceNote,
            });
          }
        }
        return;
      }

      yield* setChannelState(input.channel, { lastInboundAt: yield* nowIso() });
      if (Option.isSome(automationFlowsOpt) && input.text.trim().length > 0) {
        const senderIdentifier =
          input.sender.userId ??
          input.sender.senderPhone ??
          input.sender.chatId ??
          input.sender.channelId ??
          input.conversationId;
        yield* automationFlowsOpt.value
          .dispatchMessagingEvent({
            channel: input.channel,
            sender: senderIdentifier,
            text: input.text,
            ...(input.senderName !== undefined ? { senderName: input.senderName } : {}),
            isGroup:
              Boolean(input.groupName) ||
              (input.channel === "whatsapp" && isWhatsAppGroupJid(input.conversationId)),
          })
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logDebug("Automation flow messaging trigger dispatch failed", { cause }),
            ),
            Effect.forkIn(serviceScope),
          );
      }
      yield* loadBindings();
      const key = bindingMapKey(input.channel, input.conversationId);
      const existingBinding = bindings.get(key);
      const channelProjectBinding =
        resolveChannelProjectBinding(
          settings.messagingGateways.channelBindings,
          input.channel,
          input.conversationId,
        ) ??
        (input.channel === "telegram" &&
        input.sender.chatId &&
        input.sender.chatId !== input.conversationId
          ? resolveChannelProjectBinding(
              settings.messagingGateways.channelBindings,
              input.channel,
              input.sender.chatId,
            )
          : input.channel === "slack" &&
              input.sender.channelId &&
              input.sender.channelId !== input.conversationId
            ? resolveChannelProjectBinding(
                settings.messagingGateways.channelBindings,
                input.channel,
                input.sender.channelId,
              )
            : null);

      const archiveCurrentThread = (
        binding: ConversationBinding | undefined,
        updatedAt: string,
      ): ReadonlyArray<RecentThreadEntry> | undefined => {
        if (binding?.threadId == null || binding.projectId == null) {
          return binding?.recentThreads;
        }
        return archiveRecentThread(binding.recentThreads, {
          threadId: binding.threadId,
          title: binding.title?.trim() || "Remote chat",
          projectId: binding.projectId,
          updatedAt,
        });
      };

      const hasInboundVoiceNote = (input.media ?? []).some((item) => item.kind === "audio");
      const commandPreferVoiceReply =
        settings.messagingGateways.voiceReplyMode === "always-voice" ||
        (hasInboundVoiceNote && settings.messagingGateways.voiceReplyMode === "mirror");

      let forceVoiceReply = false;
      let voicePromptOverride: string | null = null;
      if (command !== null && command.kind !== "prompt") {
        switch (command.kind) {
          case "help": {
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              [
                "Commands:",
                "/new - Start a new thread on your next message",
                "/threads - List recent threads for this chat",
                "/switch <index|id> - Switch to a recent thread",
                "/stop (/cancel, /interrupt) - Stop the active run",
                "/diff - Show working tree changes for the bound thread",
                "/verify - Run configured verification gates",
                "/worktree [on|off] - Toggle worktree isolation for new threads",
                "/projects - List active projects",
                "/project <name or id> - Switch active project",
                "/cron - List scheduled tasks",
                "/remind <when> <prompt> - Schedule a reminder (e.g. in 15m, daily 08:00)",
                "/run <index|id|query> - Trigger a scheduled task",
                "/pause <index|id|query|all> - Pause scheduled task(s)",
                "/resume <index|id|query|all> - Resume scheduled task(s)",
                "/backlog [add <prompt>|cancel <id>] - Manage task backlog",
                "/hooks [on <id>|off <id>] - Manage event hooks",
                "/approve [requestId] - Approve a pending tool request",
                "/deny [requestId] - Deny a pending tool request",
                "/voice [mirror|always|off|<prompt>] - Configure or trigger voice replies",
                "/rekap [hari|minggu|bulan|all] - Show personal life & finance recap",
                "/undo [id] - Undo latest or specific life capture",
                "/move [id] <kind|project> - Move life capture & learn rule",
                "/recall <query> - Search across Obsidian, life captures, calendar, and threads",
                "/brief - Get your daily brief (text + voice when enabled)",
                "/clip [text] - Push or fetch ephemeral clipboard snippet",
                "/bills - List active recurring bill reminders",
                "/status - Show gateway and bound thread status",
                "/pair <code> - Authorize this chat",
                "/help - Show this message",
              ].join("\n"),
            );
            return;
          }

          case "status": {
            const status = yield* buildChannelStatus(input.channel, settings);
            const threadLine = existingBinding?.threadId ?? "none";
            const projectLine =
              channelProjectBinding?.projectId ??
              existingBinding?.projectId ??
              settings.messagingGateways.defaultProjectId ??
              "auto";
            const worktreeLine =
              (existingBinding?.useWorktree ?? channelProjectBinding?.useWorktree) ? "on" : "off";
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              `Gateway: ${input.channel} (${status.state})\nProject: ${projectLine}\nThread: ${threadLine}\nWorktree: ${worktreeLine}`,
            );
            return;
          }

          case "new_thread": {
            yield* stopActiveRunForConversation(input.channel, input.conversationId);
            const updatedAt = yield* nowIso();
            let projectId = existingBinding?.projectId ?? null;
            if (existingBinding?.threadId && projectId === null) {
              projectId = yield* bridge
                .getThreadProjectId(existingBinding.threadId)
                .pipe(Effect.orElseSucceed(() => null));
            }
            const recentThreads =
              existingBinding?.threadId != null && projectId !== null
                ? archiveRecentThread(existingBinding.recentThreads, {
                    threadId: existingBinding.threadId,
                    title: existingBinding.title?.trim() || "Remote chat",
                    projectId,
                    updatedAt,
                  })
                : existingBinding?.recentThreads;
            yield* upsertBinding({
              channel: input.channel,
              conversationId: input.conversationId,
              projectId,
              threadId: null,
              title: null,
              ...(existingBinding?.useWorktree !== undefined
                ? { useWorktree: existingBinding.useWorktree }
                : {}),
              ...(recentThreads !== undefined ? { recentThreads } : {}),
              updatedAt,
            }).pipe(Effect.ignore);
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              "Started a fresh session. Your next message will create a new thread.",
            );
            return;
          }

          case "threads": {
            const recent = existingBinding?.recentThreads ?? [];
            const lines: Array<string> = [];
            if (existingBinding?.threadId) {
              lines.push(
                `Active: ${existingBinding.title?.trim() || "Remote chat"} (${existingBinding.threadId})`,
              );
            }
            if (recent.length === 0) {
              if (lines.length === 0) {
                yield* replyQuietly(
                  input.channel,
                  input.conversationId,
                  "No recent threads found for this chat.",
                );
                return;
              }
              lines.push("No archived recent threads.");
              yield* replyQuietly(input.channel, input.conversationId, lines.join("\n"));
              return;
            }
            lines.push("Recent threads:");
            recent.forEach((entry, index) => {
              lines.push(`${index + 1}. ${entry.title} (${entry.threadId})`);
            });
            yield* replyQuietly(input.channel, input.conversationId, lines.join("\n"));
            return;
          }

          case "switch_thread": {
            if (command.query.length === 0) {
              yield* replyQuietly(input.channel, input.conversationId, "Usage: /switch <index|id>");
              return;
            }
            const recent = existingBinding?.recentThreads ?? [];
            let target: RecentThreadEntry | undefined;
            if (/^\d+$/.test(command.query)) {
              const index = Number.parseInt(command.query, 10) - 1;
              if (index >= 0 && index < recent.length) {
                target = recent[index];
              }
            }
            if (target === undefined) {
              const needle = command.query.toLowerCase();
              target =
                recent.find((entry) => entry.threadId.toLowerCase() === needle) ??
                recent.find((entry) => entry.threadId.toLowerCase().startsWith(needle));
            }
            const updatedAt = yield* nowIso();
            if (target === undefined) {
              const candidateId = ThreadId.make(command.query);
              const projectId = yield* bridge
                .getThreadProjectId(candidateId)
                .pipe(Effect.orElseSucceed(() => null));
              if (projectId !== null) {
                target = {
                  threadId: candidateId,
                  title: "Remote chat",
                  projectId,
                  updatedAt,
                };
              }
            }
            if (target === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `No thread matched "${command.query}". Use /threads to list recent threads.`,
              );
              return;
            }
            const verifiedProjectId = yield* bridge
              .getThreadProjectId(target.threadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (verifiedProjectId === null) {
              const pruned = recent.filter((entry) => entry.threadId !== target.threadId);
              if (existingBinding !== undefined) {
                yield* upsertBinding({
                  ...existingBinding,
                  recentThreads: pruned,
                  updatedAt,
                }).pipe(Effect.ignore);
              }
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `Thread ${target.threadId} is no longer available.`,
              );
              return;
            }

            let nextRecent: ReadonlyArray<RecentThreadEntry> = recent.filter(
              (entry) => entry.threadId !== target.threadId,
            );
            if (existingBinding?.threadId != null && existingBinding.threadId !== target.threadId) {
              const currentProjectId =
                existingBinding.projectId ??
                (yield* bridge
                  .getThreadProjectId(existingBinding.threadId)
                  .pipe(Effect.orElseSucceed(() => null)));
              if (currentProjectId !== null) {
                nextRecent = archiveRecentThread(nextRecent, {
                  threadId: existingBinding.threadId,
                  title: existingBinding.title?.trim() || "Remote chat",
                  projectId: currentProjectId,
                  updatedAt,
                });
              }
            }

            yield* stopActiveRunForConversation(input.channel, input.conversationId);
            yield* upsertBinding({
              channel: input.channel,
              conversationId: input.conversationId,
              projectId: verifiedProjectId,
              threadId: target.threadId,
              title: target.title,
              ...(existingBinding?.useWorktree !== undefined
                ? { useWorktree: existingBinding.useWorktree }
                : {}),
              recentThreads: nextRecent,
              updatedAt,
            }).pipe(Effect.ignore);

            yield* replyQuietly(
              input.channel,
              input.conversationId,
              `Switched to thread ${target.title} (${target.threadId}).`,
            );
            return;
          }

          case "worktree": {
            if (command.invalid) {
              yield* replyQuietly(input.channel, input.conversationId, "Usage: /worktree [on|off]");
              return;
            }
            if (command.enabled === null) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `Worktree isolation is currently ${existingBinding?.useWorktree ? "on" : "off"}. Usage: /worktree [on|off]`,
              );
              return;
            }
            const updatedAt = yield* nowIso();
            yield* upsertBinding({
              channel: input.channel,
              conversationId: input.conversationId,
              projectId: existingBinding?.projectId ?? null,
              threadId: existingBinding?.threadId ?? null,
              ...(existingBinding?.title !== undefined ? { title: existingBinding.title } : {}),
              ...(existingBinding?.recentThreads !== undefined
                ? { recentThreads: existingBinding.recentThreads }
                : {}),
              useWorktree: command.enabled,
              updatedAt,
            }).pipe(Effect.ignore);
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              command.enabled
                ? "Worktree isolation enabled for new threads in this chat."
                : "Worktree isolation disabled for new threads in this chat.",
            );
            return;
          }

          case "stop": {
            if (Option.isSome(osControlOpt)) {
              yield* osControlOpt.value.abortAll();
            }
            const stopOutcome = yield* stopBoundThreadRun({
              channel: input.channel,
              conversationId: input.conversationId,
              binding: existingBinding,
            });
            const replyText =
              stopOutcome.kind === "no_thread"
                ? "No active thread is bound to this chat."
                : stopOutcome.kind === "not_found"
                  ? "Bound thread was not found."
                  : stopOutcome.kind === "unavailable"
                    ? "Interrupting runs is unavailable in this environment."
                    : stopOutcome.message;
            yield* replyQuietly(input.channel, input.conversationId, replyText);
            return;
          }

          case "diff": {
            const boundThreadId = existingBinding?.threadId ?? null;
            if (boundThreadId === null) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "No active thread is bound to this chat.",
              );
              return;
            }
            const projectId =
              existingBinding?.projectId ??
              (yield* bridge
                .getThreadProjectId(boundThreadId)
                .pipe(Effect.orElseSucceed(() => null)));
            if (projectId === null) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Bound thread was not found.",
              );
              return;
            }
            if (bridge.getThreadDiffSummary === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Diff summary is unavailable in this environment.",
              );
              return;
            }
            const summary = yield* bridge
              .getThreadDiffSummary({ threadId: boundThreadId, projectId })
              .pipe(Effect.catch((error) => Effect.succeed(error.message)));
            yield* replyQuietly(input.channel, input.conversationId, summary);
            return;
          }

          case "verify": {
            const boundThreadId = existingBinding?.threadId ?? null;
            if (boundThreadId === null) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "No active thread is bound to this chat.",
              );
              return;
            }
            const projectId =
              existingBinding?.projectId ??
              (yield* bridge
                .getThreadProjectId(boundThreadId)
                .pipe(Effect.orElseSucceed(() => null)));
            if (projectId === null) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Bound thread was not found.",
              );
              return;
            }
            if (bridge.runVerificationGates === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Verification gates are unavailable in this environment.",
              );
              return;
            }
            const verifySummary = yield* bridge
              .runVerificationGates({ threadId: boundThreadId, projectId, settings })
              .pipe(Effect.catch((error) => Effect.succeed(error.message)));
            yield* replyQuietly(input.channel, input.conversationId, verifySummary);
            return;
          }

          case "list_projects": {
            const projects = yield* bridge
              .listProjects()
              .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<GatewayProjectSummary>));
            if (projects.length === 0) {
              yield* replyQuietly(input.channel, input.conversationId, "No active projects found.");
              return;
            }
            const activeProjectId =
              existingBinding?.projectId ?? settings.messagingGateways.defaultProjectId;
            const lines = projects.map((project) => {
              const marker = project.id === activeProjectId ? "*" : "-";
              return `${marker} ${project.title} (${project.id})`;
            });
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              `Projects:\n${lines.join("\n")}`,
            );
            return;
          }

          case "switch_project": {
            if (command.query.length === 0) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Usage: /project <name or id>",
              );
              return;
            }
            const projects = yield* bridge
              .listProjects()
              .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<GatewayProjectSummary>));
            const needle = command.query.toLowerCase();
            const matched =
              projects.find((project) => project.id.toLowerCase() === needle) ??
              projects.find((project) => project.title.toLowerCase() === needle) ??
              projects.find(
                (project) =>
                  project.title.toLowerCase().includes(needle) ||
                  project.workspaceRoot.toLowerCase().includes(needle),
              );
            if (matched === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `No project matched "${command.query}". Use /projects to list available projects.`,
              );
              return;
            }
            const updatedAt = yield* nowIso();
            yield* stopActiveRunForConversation(input.channel, input.conversationId);
            const recentThreads = archiveCurrentThread(existingBinding, updatedAt);
            yield* upsertBinding({
              channel: input.channel,
              conversationId: input.conversationId,
              projectId: matched.id,
              threadId: null,
              title: null,
              ...(existingBinding?.useWorktree !== undefined
                ? { useWorktree: existingBinding.useWorktree }
                : {}),
              ...(recentThreads !== undefined ? { recentThreads } : {}),
              updatedAt,
            }).pipe(Effect.ignore);
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              `Switched active project to ${matched.title}. Your next message will start a new thread there.`,
            );
            return;
          }

          case "approve":
          case "deny": {
            const reply = yield* handleApprovalDecision({
              channel: input.channel,
              conversationId: input.conversationId,
              requestId: command.requestId,
              decision: command.kind === "approve" ? "accept" : "decline",
            });
            yield* replyQuietly(input.channel, input.conversationId, reply);
            return;
          }

          case "cron_list": {
            if (bridge.listScheduledTasks === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Scheduled tasks are unavailable in this environment.",
              );
              return;
            }
            const tasksResult = yield* bridge.listScheduledTasks().pipe(
              Effect.map((tasks) => ({ ok: true as const, tasks })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!tasksResult.ok) {
              yield* replyQuietly(input.channel, input.conversationId, tasksResult.message);
              return;
            }
            if (tasksResult.tasks.length === 0) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "No scheduled tasks configured.",
              );
              return;
            }
            const lines = tasksResult.tasks.map((task, idx) => {
              const stateTag = task.enabled ? "[ON]" : "[OFF]";
              const nextPart = task.nextRunAt !== null ? `next ${task.nextRunAt}` : "next none";
              return `${idx + 1}. ${stateTag} ${task.name} (${task.scheduleLabel}) | ${nextPart} | last: ${task.lastRunStatus} (${task.id})`;
            });
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              `Scheduled tasks:\n${lines.join("\n")}`,
            );
            return;
          }

          case "remind": {
            const nowMs = yield* Clock.currentTimeMillis;
            const rawSpec = [command.when, command.prompt]
              .filter((part) => part.length > 0)
              .join(" ");
            const parsed = parseReminderSpec(rawSpec, nowMs);
            if (parsed.kind === "error") {
              yield* replyQuietly(input.channel, input.conversationId, parsed.message);
              return;
            }
            if (bridge.createReminderTask === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Reminders are unavailable in this environment.",
              );
              return;
            }
            const projectId =
              channelProjectBinding?.projectId ??
              existingBinding?.projectId ??
              settings.messagingGateways.defaultProjectId ??
              undefined;
            const title = formatThreadTitle(parsed.prompt);
            const created = yield* bridge
              .createReminderTask({
                name: title,
                prompt: parsed.prompt,
                ...(projectId !== undefined ? { projectId } : {}),
                schedule:
                  parsed.kind === "once"
                    ? { type: "once", runAt: parsed.runAtIso }
                    : {
                        type: "fixed_time",
                        timeOfDay: parsed.timeOfDay,
                        ...(parsed.weekdays !== undefined ? { weekdays: parsed.weekdays } : {}),
                      },
                channel: input.channel,
                conversationId: input.conversationId,
              })
              .pipe(
                Effect.map((res) => ({ ok: true as const, res })),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, message: error.message }),
                ),
              );
            if (!created.ok) {
              yield* replyQuietly(input.channel, input.conversationId, created.message);
              return;
            }
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              `Scheduled reminder "${title}" (${created.res.id}). Next run: ${created.res.nextRunAt ?? "pending"}.`,
            );
            return;
          }

          case "cron_run": {
            if (command.target.length === 0) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Usage: /run <index|id|query>",
              );
              return;
            }
            if (bridge.listScheduledTasks === undefined || bridge.runScheduledTask === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Scheduled tasks are unavailable in this environment.",
              );
              return;
            }
            const tasksResult = yield* bridge.listScheduledTasks().pipe(
              Effect.map((tasks) => ({ ok: true as const, tasks })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!tasksResult.ok) {
              yield* replyQuietly(input.channel, input.conversationId, tasksResult.message);
              return;
            }
            const matched = resolveScheduledTaskTarget(tasksResult.tasks, command.target);
            if (matched === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `No scheduled task matched "${command.target}". Use /cron to list tasks.`,
              );
              return;
            }
            const runReply = yield* bridge.runScheduledTask(matched.id).pipe(
              Effect.as(`Triggered scheduled task "${matched.name}" (${matched.id}).`),
              Effect.catch((error) => Effect.succeed(error.message)),
            );
            yield* replyQuietly(input.channel, input.conversationId, runReply);
            return;
          }

          case "cron_pause":
          case "cron_resume": {
            const enabling = command.kind === "cron_resume";
            const cmdName = enabling ? "/resume" : "/pause";
            if (command.target.length === 0) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `Usage: ${cmdName} <index|id|query|all>`,
              );
              return;
            }
            if (
              bridge.listScheduledTasks === undefined ||
              bridge.setScheduledTaskEnabled === undefined
            ) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Scheduled tasks are unavailable in this environment.",
              );
              return;
            }
            const tasksResult = yield* bridge.listScheduledTasks().pipe(
              Effect.map((tasks) => ({ ok: true as const, tasks })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!tasksResult.ok) {
              yield* replyQuietly(input.channel, input.conversationId, tasksResult.message);
              return;
            }
            if (command.target.toLowerCase() === "all") {
              if (tasksResult.tasks.length === 0) {
                yield* replyQuietly(
                  input.channel,
                  input.conversationId,
                  "No scheduled tasks configured.",
                );
                return;
              }
              let updated = 0;
              for (const task of tasksResult.tasks) {
                if (task.enabled !== enabling) {
                  const res = yield* bridge.setScheduledTaskEnabled(task.id, enabling).pipe(
                    Effect.as({ ok: true as const }),
                    Effect.catch((error) =>
                      Effect.succeed({ ok: false as const, message: error.message }),
                    ),
                  );
                  if (!res.ok) {
                    yield* replyQuietly(input.channel, input.conversationId, res.message);
                    return;
                  }
                  updated += 1;
                }
              }
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                enabling
                  ? `Resumed ${updated} scheduled task(s).`
                  : `Paused ${updated} scheduled task(s).`,
              );
              return;
            }
            const matched = resolveScheduledTaskTarget(tasksResult.tasks, command.target);
            if (matched === undefined) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `No scheduled task matched "${command.target}". Use /cron to list tasks.`,
              );
              return;
            }
            const toggleReply = yield* bridge.setScheduledTaskEnabled(matched.id, enabling).pipe(
              Effect.as(
                `${enabling ? "Resumed" : "Paused"} scheduled task "${matched.name}" (${matched.id}).`,
              ),
              Effect.catch((error) => Effect.succeed(error.message)),
            );
            yield* replyQuietly(input.channel, input.conversationId, toggleReply);
            return;
          }

          case "backlog": {
            switch (command.subcommand) {
              case "list": {
                if (command.arg !== undefined && command.arg.length > 0) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Usage: /backlog [list | add <prompt> | cancel <id>]",
                  );
                  return;
                }
                if (bridge.listBacklog === undefined) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Task backlog is unavailable in this environment.",
                  );
                  return;
                }
                const listRes = yield* bridge.listBacklog().pipe(
                  Effect.map((items) => ({ ok: true as const, items })),
                  Effect.catch((error) =>
                    Effect.succeed({ ok: false as const, message: error.message }),
                  ),
                );
                if (!listRes.ok) {
                  yield* replyQuietly(input.channel, input.conversationId, listRes.message);
                  return;
                }
                if (listRes.items.length === 0) {
                  yield* replyQuietly(input.channel, input.conversationId, "Backlog is empty.");
                  return;
                }
                const lines = listRes.items.map(
                  (item, idx) =>
                    `${idx + 1}. [${item.status}] ${item.title} (p${item.priority}, ${item.id})`,
                );
                yield* replyQuietly(
                  input.channel,
                  input.conversationId,
                  `Backlog:\n${lines.join("\n")}`,
                );
                return;
              }
              case "add": {
                const prompt = (command.arg ?? "").trim();
                if (prompt.length === 0) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Usage: /backlog add <prompt>",
                  );
                  return;
                }
                if (bridge.enqueueBacklog === undefined) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Task backlog is unavailable in this environment.",
                  );
                  return;
                }
                const projectId =
                  channelProjectBinding?.projectId ??
                  existingBinding?.projectId ??
                  settings.messagingGateways.defaultProjectId ??
                  undefined;
                const title = formatThreadTitle(prompt);
                const addReply = yield* bridge
                  .enqueueBacklog({
                    title,
                    prompt,
                    ...(projectId !== undefined ? { projectId } : {}),
                  })
                  .pipe(
                    Effect.map((res) => `Queued backlog task "${title}" (${res.id}).`),
                    Effect.catch((error) => Effect.succeed(error.message)),
                  );
                yield* replyQuietly(input.channel, input.conversationId, addReply);
                return;
              }
              case "cancel": {
                const id = (command.arg ?? "").trim();
                if (id.length === 0) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Usage: /backlog cancel <id>",
                  );
                  return;
                }
                if (bridge.cancelBacklog === undefined) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Task backlog is unavailable in this environment.",
                  );
                  return;
                }
                const cancelReply = yield* bridge.cancelBacklog(id).pipe(
                  Effect.as(`Cancelled backlog task ${id}.`),
                  Effect.catch((error) => Effect.succeed(error.message)),
                );
                yield* replyQuietly(input.channel, input.conversationId, cancelReply);
                return;
              }
            }
          }

          case "hooks": {
            switch (command.subcommand) {
              case "list": {
                if (command.target !== undefined && command.target.length > 0) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Usage: /hooks [list | on <id> | off <id>]",
                  );
                  return;
                }
                if (bridge.listHooks === undefined) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Event hooks are unavailable in this environment.",
                  );
                  return;
                }
                const listRes = yield* bridge.listHooks().pipe(
                  Effect.map((hooks) => ({ ok: true as const, hooks })),
                  Effect.catch((error) =>
                    Effect.succeed({ ok: false as const, message: error.message }),
                  ),
                );
                if (!listRes.ok) {
                  yield* replyQuietly(input.channel, input.conversationId, listRes.message);
                  return;
                }
                if (listRes.hooks.length === 0) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "No event hooks configured.",
                  );
                  return;
                }
                const lines = listRes.hooks.map(
                  (hook, idx) =>
                    `${idx + 1}. ${hook.enabled ? "[ON]" : "[OFF]"} ${hook.name} (${hook.kind}, ${hook.id})`,
                );
                yield* replyQuietly(
                  input.channel,
                  input.conversationId,
                  `Event hooks:\n${lines.join("\n")}`,
                );
                return;
              }
              case "on":
              case "off": {
                const enabling = command.subcommand === "on";
                const id = (command.target ?? "").trim();
                if (id.length === 0) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    `Usage: /hooks ${command.subcommand} <id>`,
                  );
                  return;
                }
                if (bridge.setHookEnabled === undefined) {
                  yield* replyQuietly(
                    input.channel,
                    input.conversationId,
                    "Event hooks are unavailable in this environment.",
                  );
                  return;
                }
                const hookReply = yield* bridge.setHookEnabled(id, enabling).pipe(
                  Effect.as(`${enabling ? "Enabled" : "Disabled"} event hook ${id}.`),
                  Effect.catch((error) => Effect.succeed(error.message)),
                );
                yield* replyQuietly(input.channel, input.conversationId, hookReply);
                return;
              }
            }
          }

          case "voice": {
            const arg = command.modeOrPrompt.trim();
            const lowered = arg.toLowerCase();
            const gw = settings.messagingGateways;
            if (arg.length === 0) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                `Voice reply mode: ${gw.voiceReplyMode}\nTTS engine: ${gw.tts.engine}\nTTS language: ${gw.tts.language}\nUsage: /voice [mirror|always|off|<prompt>]`,
              );
              return;
            }
            if (
              lowered === "mirror" ||
              lowered === "always" ||
              lowered === "always-voice" ||
              lowered === "off" ||
              lowered === "text-only"
            ) {
              const nextMode =
                lowered === "always"
                  ? ("always-voice" as const)
                  : lowered === "off"
                    ? ("text-only" as const)
                    : lowered;
              const saved = yield* serverSettings
                .updateSettings({
                  messagingGateways: { ...gw, voiceReplyMode: nextMode },
                })
                .pipe(
                  Effect.as({ ok: true as const }),
                  Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
                );
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                saved.ok
                  ? `Voice reply mode set to ${nextMode}.`
                  : `Failed to update voice reply mode: ${errorMessage(saved.error)}`,
              );
              return;
            }
            forceVoiceReply = true;
            voicePromptOverride = arg;
            break;
          }

          case "recap": {
            if (Option.isNone(lifeCaptureOpt)) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Life capture service is unavailable in this environment.",
              );
              return;
            }
            const period = parseRecapPeriod(command.periodText);
            const recapRes = yield* lifeCaptureOpt.value.recap({ period }).pipe(
              Effect.map((result) => ({ ok: true as const, message: result.markdownSummary })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!recapRes.ok) {
              yield* replyQuietly(input.channel, input.conversationId, recapRes.message);
              return;
            }
            yield* replyWithOptionalVoice({
              channel: input.channel,
              conversationId: input.conversationId,
              text: recapRes.message,
              settings,
              preferVoiceReply: commandPreferVoiceReply,
              slackMessageTs: input.slackMessageTs,
            });
            return;
          }

          case "undo": {
            if (Option.isNone(lifeCaptureOpt)) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Life capture service is unavailable in this environment.",
              );
              return;
            }
            const targetId = command.targetId.trim();
            const undoRes = yield* lifeCaptureOpt.value
              .undo(targetId.length > 0 ? { id: targetId } : {})
              .pipe(
                Effect.map((result) => ({ ok: true as const, message: result.message })),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, message: error.message }),
                ),
              );
            if (!undoRes.ok) {
              yield* replyQuietly(input.channel, input.conversationId, undoRes.message);
              return;
            }
            yield* replyWithOptionalVoice({
              channel: input.channel,
              conversationId: input.conversationId,
              text: undoRes.message,
              settings,
              preferVoiceReply: commandPreferVoiceReply,
              slackMessageTs: input.slackMessageTs,
            });
            return;
          }

          case "move": {
            if (Option.isNone(lifeCaptureOpt)) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Life capture service is unavailable in this environment.",
              );
              return;
            }
            let targetIdStr = command.targetId.trim();
            let dest = command.destination.trim();
            if (targetIdStr.length === 0) {
              const lcMatch = /^(lc_[A-Za-z0-9_-]+)\s+([\s\S]+)$/.exec(dest);
              if (lcMatch !== null) {
                targetIdStr = lcMatch[1]!;
                dest = lcMatch[2]!.trim();
              }
            }
            if (dest.length === 0) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Usage: /move [id] <kind|projectName>",
              );
              return;
            }

            let resolvedId: LifeCaptureId;
            if (targetIdStr.length > 0) {
              resolvedId = LifeCaptureId.make(targetIdStr);
            } else {
              const listed = yield* lifeCaptureOpt.value.list({ limit: 1 }).pipe(
                Effect.map((result) => ({ ok: true as const, entries: result.entries })),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, message: error.message }),
                ),
              );
              if (!listed.ok) {
                yield* replyQuietly(input.channel, input.conversationId, listed.message);
                return;
              }
              const latest = listed.entries[0];
              if (latest === undefined) {
                yield* replyQuietly(
                  input.channel,
                  input.conversationId,
                  "No active life capture found to move.",
                );
                return;
              }
              resolvedId = latest.id;
            }

            const parsedKind = decodeLifeCaptureKindOption(dest.toLowerCase());
            const moveInput = Option.isSome(parsedKind)
              ? { id: resolvedId, targetKind: parsedKind.value }
              : { id: resolvedId, targetProjectName: dest };
            const moveRes = yield* lifeCaptureOpt.value.move(moveInput).pipe(
              Effect.map((result) => {
                const destLabel =
                  result.entry.obsidianPath.length > 0
                    ? result.entry.obsidianPath
                    : result.entry.projectName
                      ? `${result.entry.kind} (${result.entry.projectName})`
                      : result.entry.kind;
                const ruleSuffix =
                  result.learnedRulePattern !== null
                    ? ` Learned rule: "${result.learnedRulePattern}" -> ${result.entry.kind}${result.entry.projectName ? ` (${result.entry.projectName})` : ""}.`
                    : "";
                return {
                  ok: true as const,
                  message: `Moved ${result.entry.id} (${result.entry.kind}) -> ${destLabel}.${ruleSuffix}`,
                };
              }),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!moveRes.ok) {
              yield* replyQuietly(input.channel, input.conversationId, moveRes.message);
              return;
            }
            yield* replyWithOptionalVoice({
              channel: input.channel,
              conversationId: input.conversationId,
              text: moveRes.message,
              settings,
              preferVoiceReply: commandPreferVoiceReply,
              slackMessageTs: input.slackMessageTs,
            });
            return;
          }

          case "recall": {
            if (Option.isNone(timeTravelRecallOpt)) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Time-travel recall service is unavailable in this environment.",
              );
              return;
            }
            const query = command.query.trim();
            if (query.length === 0) {
              yield* replyQuietly(input.channel, input.conversationId, "Usage: /recall <query>");
              return;
            }
            const recallRes = yield* timeTravelRecallOpt.value
              .recall({
                query: TrimmedNonEmptyString.make(query.slice(0, 200)),
                limit: 5,
              })
              .pipe(
                Effect.map((result) => ({ ok: true as const, result })),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, message: error.message }),
                ),
              );
            if (!recallRes.ok) {
              yield* replyQuietly(input.channel, input.conversationId, recallRes.message);
              return;
            }
            const { hits, elapsedMs } = recallRes.result;
            const message =
              hits.length === 0
                ? `No recall matches for "${query}" (${elapsedMs}ms).`
                : [
                    `Recall for "${recallRes.result.query}" (${hits.length} hit${hits.length === 1 ? "" : "s"}, ${elapsedMs}ms):`,
                    ...hits.map((hit, idx) => {
                      const ref = hit.reference ? ` (${hit.reference})` : "";
                      return `${idx + 1}. [${hit.source}] ${hit.title}${ref}: ${hit.snippet}`;
                    }),
                  ].join("\n");
            yield* replyWithOptionalVoice({
              channel: input.channel,
              conversationId: input.conversationId,
              text: message,
              settings,
              preferVoiceReply: commandPreferVoiceReply,
              slackMessageTs: input.slackMessageTs,
            });
            return;
          }

          case "brief": {
            if (Option.isNone(timeTravelRecallOpt)) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Time-travel recall service is unavailable in this environment.",
              );
              return;
            }
            const briefRes = yield* timeTravelRecallOpt.value
              .buildDailyBrief({ hoursAhead: 24 })
              .pipe(
                Effect.map((brief) => ({ ok: true as const, brief })),
                Effect.catch((error) =>
                  Effect.succeed({ ok: false as const, message: error.message }),
                ),
              );
            if (!briefRes.ok) {
              yield* replyQuietly(input.channel, input.conversationId, briefRes.message);
              return;
            }
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              briefRes.brief.markdownSummary,
            );
            if (
              Option.isSome(ttsServiceOpt) &&
              settings.messagingGateways.voiceReplyMode !== "text-only" &&
              briefRes.brief.spokenText.trim().length > 0
            ) {
              yield* tryDeliverVoiceReply({
                channel: input.channel,
                conversationId: input.conversationId,
                text: briefRes.brief.spokenText,
                settings,
                slackMessageTs: input.slackMessageTs,
              });
            }
            return;
          }

          case "clip": {
            if (Option.isNone(ephemeralClipboardOpt)) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Ephemeral clipboard service is unavailable in this environment.",
              );
              return;
            }
            const clipText = command.text.trim();
            if (clipText.length > 0) {
              const pushRes = yield* ephemeralClipboardOpt.value
                .push({
                  text: TrimmedNonEmptyString.make(clipText.slice(0, 32_000)),
                  sourceDevice: TrimmedNonEmptyString.make(input.channel),
                })
                .pipe(
                  Effect.map((result) => ({ ok: true as const, item: result.item })),
                  Effect.catch((error) =>
                    Effect.succeed({ ok: false as const, message: error.message }),
                  ),
                );
              if (!pushRes.ok) {
                yield* replyQuietly(input.channel, input.conversationId, pushRes.message);
                return;
              }
              const { item } = pushRes;
              const redactedNote =
                item.redactedCategories.length > 0
                  ? ` Redacted: ${item.redactedCategories.join(", ")}.`
                  : "";
              yield* replyWithOptionalVoice({
                channel: input.channel,
                conversationId: input.conversationId,
                text: `Clipped (${item.id}) from ${item.sourceDevice} until ${item.expiresAt}.${redactedNote}`,
                settings,
                preferVoiceReply: commandPreferVoiceReply,
                slackMessageTs: input.slackMessageTs,
              });
              return;
            }
            const latestRes = yield* ephemeralClipboardOpt.value.latest({ limit: 1 }).pipe(
              Effect.map((result) => ({ ok: true as const, items: result.items })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!latestRes.ok) {
              yield* replyQuietly(input.channel, input.conversationId, latestRes.message);
              return;
            }
            const latest = latestRes.items[0];
            const latestMessage =
              latest === undefined
                ? "No active clipboard items (empty or expired)."
                : `Latest clip (${latest.id}, from ${latest.sourceDevice}, expires ${latest.expiresAt})${
                    latest.redactedCategories.length > 0
                      ? ` [Redacted: ${latest.redactedCategories.join(", ")}]`
                      : ""
                  }:\n${latest.text}`;
            yield* replyWithOptionalVoice({
              channel: input.channel,
              conversationId: input.conversationId,
              text: latestMessage,
              settings,
              preferVoiceReply: commandPreferVoiceReply,
              slackMessageTs: input.slackMessageTs,
            });
            return;
          }

          case "bills": {
            if (Option.isNone(proactivePredictionsOpt)) {
              yield* replyQuietly(
                input.channel,
                input.conversationId,
                "Proactive prediction service is unavailable in this environment.",
              );
              return;
            }
            const billsRes = yield* proactivePredictionsOpt.value.list({ limit: 10 }).pipe(
              Effect.map((result) => ({ ok: true as const, items: result.items })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
            if (!billsRes.ok) {
              yield* replyQuietly(input.channel, input.conversationId, billsRes.message);
              return;
            }
            const recurringBills = billsRes.items.filter(
              (item) => item.kind === "recurring_bill" && item.dismissedAt === null,
            );
            const message =
              recurringBills.length === 0
                ? "No active recurring bills due."
                : [
                    `Active recurring bills (${recurringBills.length}):`,
                    ...recurringBills.map((item, idx) =>
                      item.detail
                        ? `${idx + 1}. ${item.title} (${item.id}) - ${item.detail}`
                        : `${idx + 1}. ${item.title} (${item.id})`,
                    ),
                  ].join("\n");
            yield* replyWithOptionalVoice({
              channel: input.channel,
              conversationId: input.conversationId,
              text: message,
              settings,
              preferVoiceReply: commandPreferVoiceReply,
              slackMessageTs: input.slackMessageTs,
            });
            return;
          }
        }
      }

      const senderLabel =
        input.sender.userId ??
        input.sender.senderPhone ??
        input.sender.chatId ??
        input.sender.channelId ??
        input.conversationId;

      const boundThreadId = existingBinding?.threadId ?? null;
      let existingProjectId: ProjectId | null = null;
      if (boundThreadId !== null) {
        existingProjectId = yield* bridge
          .getThreadProjectId(boundThreadId)
          .pipe(Effect.orElseSucceed(() => null));
      }

      let targetProject: GatewayProjectSummary | undefined;
      if (existingProjectId === null) {
        const projects = yield* bridge
          .listProjects()
          .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<GatewayProjectSummary>));
        targetProject =
          (channelProjectBinding?.projectId
            ? projects.find((project) => project.id === channelProjectBinding.projectId)
            : undefined) ??
          (existingBinding?.projectId
            ? projects.find((project) => project.id === existingBinding.projectId)
            : undefined) ??
          (settings.messagingGateways.defaultProjectId
            ? projects.find((project) => project.id === settings.messagingGateways.defaultProjectId)
            : undefined) ??
          projects[0];
      }

      const targetThreadId =
        boundThreadId !== null && existingProjectId !== null
          ? boundThreadId
          : ThreadId.make(yield* nextUuid);
      const targetProjectTitle = targetProject?.title;

      yield* sendPresenceAction(input.channel, input.conversationId, "typing", settings, {
        slackMessageTs: input.slackMessageTs,
      });

      const clearStartPresence = () =>
        sendPresenceAction(input.channel, input.conversationId, "paused", settings, {
          slackMessageTs: input.slackMessageTs,
        });

      const rawText =
        voicePromptOverride !== null
          ? voicePromptOverride
          : command?.kind === "prompt"
            ? command.text
            : input.text.trim();
      const transcripts: Array<string> = [];
      const attachments: Array<ChatAttachment> = [];
      let unconfiguredVoiceOnly = false;

      if (hasMedia && input.media !== undefined) {
        for (const item of input.media) {
          const downloaded = yield* downloadMediaPayload(item, input.channel, settings).pipe(
            Effect.map((bytes) => ({ ok: true as const, bytes })),
            Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
          );
          if (!downloaded.ok) {
            yield* clearStartPresence();
            yield* replyQuietly(input.channel, input.conversationId, downloaded.error.message);
            return;
          }
          if (item.kind === "audio") {
            const transcribed = yield* speechTranscriber({
              bytes: downloaded.bytes,
              mimeType: item.mimeType,
              fileName: item.fileName,
            }).pipe(
              Effect.map((value) => ({ ok: true as const, value })),
              Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
            );
            if (!transcribed.ok) {
              yield* clearStartPresence();
              yield* replyQuietly(input.channel, input.conversationId, transcribed.error.message);
              return;
            }
            if (transcribed.value !== null && transcribed.value.trim().length > 0) {
              transcripts.push(transcribed.value.trim());
            } else {
              unconfiguredVoiceOnly = true;
            }
          } else {
            const persisted = yield* persistInboundAttachment({
              threadId: targetThreadId,
              media: item,
              bytes: downloaded.bytes,
            }).pipe(
              Effect.map((attachment) => ({ ok: true as const, attachment })),
              Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
            );
            if (!persisted.ok) {
              yield* clearStartPresence();
              yield* replyQuietly(input.channel, input.conversationId, persisted.error.message);
              return;
            }
            if (persisted.attachment !== null) {
              attachments.push(persisted.attachment);
            }
          }
        }
      }

      if (
        unconfiguredVoiceOnly &&
        transcripts.length === 0 &&
        rawText.length === 0 &&
        attachments.length === 0
      ) {
        yield* clearStartPresence();
        const mode = settings.messagingGateways.voiceTranscriptionMode;
        const setupHint =
          mode === "off"
            ? "Voice note received, but voice speech transcription is turned off in Settings."
            : mode === "local"
              ? "Voice note received, but local speech transcription is not ready. Install a local speech model in Settings -> Speech (and ensure ffmpeg is available for compressed audio), or switch mode to auto."
              : mode === "cloud"
                ? "Voice note received, but cloud speech transcription is not configured. Add an OpenAI or xAI speech key in Settings -> Speech, or switch mode to auto."
                : "Voice note received, but speech transcription is not configured. Install a local speech model or configure an OpenAI/xAI cloud speech key in Settings -> Speech to enable voice transcription.";
        yield* replyQuietly(input.channel, input.conversationId, setupHint);
        return;
      }

      const shouldScrubInboundPii = settings.privacyFirewall.enabled;
      const strictScrubbing = settings.privacyFirewall.strictPiiScrubbing;
      const scrubbedRawText =
        shouldScrubInboundPii && rawText.length > 0
          ? scrubSensitiveContent(rawText, { strict: strictScrubbing }).scrubbedText
          : rawText;
      const scrubbedTranscripts = shouldScrubInboundPii
        ? transcripts.map(
            (transcript) =>
              scrubSensitiveContent(transcript, { strict: strictScrubbing }).scrubbedText,
          )
        : transcripts;

      const combinedParts: Array<string> = [];
      if (scrubbedRawText.length > 0) combinedParts.push(scrubbedRawText);
      for (const transcript of scrubbedTranscripts) {
        combinedParts.push(`[Voice transcript]: ${transcript}`);
      }
      if (unconfiguredVoiceOnly && combinedParts.length > 0) {
        combinedParts.push("[Voice note received: speech transcription is not configured]");
      }
      if (combinedParts.length === 0 && attachments.length > 0) {
        combinedParts.push("Please inspect the attached file(s).");
      }

      const effectiveRawText = combinedParts.join("\n\n");
      if (effectiveRawText.length === 0) {
        yield* clearStartPresence();
        return;
      }

      const voiceReplyMode = settings.messagingGateways.voiceReplyMode;
      const preferVoiceReply =
        forceVoiceReply ||
        voiceReplyMode === "always-voice" ||
        (hasInboundVoiceNote && voiceReplyMode === "mirror");

      const parsedGoal = parseGoalAutopilotDirective(effectiveRawText);
      const parsedDirective =
        parsedGoal === null
          ? parseLeadingRoleOrPipelineDirective(effectiveRawText, settings.agentRoles)
          : null;

      let expandedText: string;
      let rawTitleSource = effectiveRawText;
      let goalUseWorktree = false;

      const captureCandidateText = [scrubbedRawText, ...scrubbedTranscripts]
        .filter((part) => part.length > 0)
        .join("\n")
        .trim();
      if (
        attachments.length === 0 &&
        captureCandidateText.length > 0 &&
        isVoiceStopPhrase(captureCandidateText)
      ) {
        if (Option.isSome(osControlOpt)) {
          yield* osControlOpt.value.abortAll();
        }
        const stopOutcome = yield* stopBoundThreadRun({
          channel: input.channel,
          conversationId: input.conversationId,
          binding: existingBinding,
        });
        const stopReply =
          stopOutcome.kind === "interrupted"
            ? `Stopped execution and OS control. (${stopOutcome.message})`
            : "Stopped execution and OS control.";
        yield* replyWithOptionalVoice({
          channel: input.channel,
          conversationId: input.conversationId,
          text: stopReply,
          settings,
          preferVoiceReply,
          slackMessageTs: input.slackMessageTs,
        });
        return;
      }
      const isExplicitSlashOrMention = /^\s*(?:\/|@)/.test(captureCandidateText);
      const hasImageMedia = (input.media ?? []).some((item) => item.kind === "image");
      const receiptSnap =
        hasImageMedia && captureCandidateText.length > 0 && !isExplicitSlashOrMention
          ? extractReceiptSnap(captureCandidateText, settings.lifeCapture.defaultCurrency)
          : null;
      if (
        settings.lifeCapture.enabled &&
        settings.lifeCapture.gatewayFastPath &&
        Option.isSome(lifeCaptureOpt) &&
        !forceVoiceReply &&
        parsedGoal === null &&
        parsedDirective === null &&
        captureCandidateText.length > 0 &&
        !isExplicitSlashOrMention &&
        (attachments.length === 0 || receiptSnap !== null)
      ) {
        let shouldFastPathCapture = receiptSnap !== null;
        if (!shouldFastPathCapture) {
          const nowMs = yield* Clock.currentTimeMillis;
          const classification = classifyLifeCaptureHeuristically({
            text: captureCandidateText,
            nowMs,
            defaultCurrency: settings.lifeCapture.defaultCurrency,
            ...(settings.lifeCapture.timeZone ? { timeZone: settings.lifeCapture.timeZone } : {}),
          });
          shouldFastPathCapture =
            classification.isLikelyPersonalCapture &&
            classification.confidence >= settings.lifeCapture.confidenceThreshold;
        }
        if (shouldFastPathCapture) {
          const captureText =
            receiptSnap !== null && receiptSnap.isReceipt && receiptSnap.amount !== null
              ? `${receiptSnap.merchant ? `${receiptSnap.merchant} ` : ""}${
                  receiptSnap.currency ?? settings.lifeCapture.defaultCurrency
                } ${receiptSnap.amount}: ${captureCandidateText.replace(/\s+/g, " ").trim()}`
              : captureCandidateText;
          const captureRes = yield* lifeCaptureOpt.value
            .capture({
              text: captureText,
              source: input.channel,
              ...(receiptSnap?.currency ? { currencyOverride: receiptSnap.currency } : {}),
            })
            .pipe(
              Effect.map((result) => ({ ok: true as const, result })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );
          if (!captureRes.ok) {
            yield* clearStartPresence();
            yield* replyQuietly(input.channel, input.conversationId, captureRes.message);
            return;
          }
          yield* replyWithOptionalVoice({
            channel: input.channel,
            conversationId: input.conversationId,
            text: captureRes.result.summary,
            settings,
            preferVoiceReply,
            slackMessageTs: input.slackMessageTs,
          });
          return;
        }
      }

      if (existingProjectId === null && targetProject === undefined) {
        yield* clearStartPresence();
        yield* replyQuietly(
          input.channel,
          input.conversationId,
          "No active projects found. Create a project in Orbis first.",
        );
        return;
      }
      const targetProjectId = existingProjectId ?? targetProject!.id;

      if (parsedGoal !== null) {
        goalUseWorktree = parsedGoal.useWorktree;
        rawTitleSource = parsedGoal.objective;
        const framedObjective = frameRemoteChannelMessage(
          input.channel,
          senderLabel,
          parsedGoal.objective,
        );
        expandedText = buildGoalAutopilotPrompt({
          objective: framedObjective,
          useWorktree:
            parsedGoal.useWorktree ||
            Boolean(existingBinding?.useWorktree ?? channelProjectBinding?.useWorktree),
          skipVerification: parsedGoal.skipVerification,
          maxRetriesOverride: parsedGoal.maxRetriesOverride,
          distributed: parsedGoal.distributed,
          dispatchTargets: parsedGoal.dispatchTargets,
          verificationGates: settings.verificationGates,
          projectMemory: settings.projectMemory,
          projectName: targetProjectTitle,
        });
      } else if (parsedDirective !== null) {
        rawTitleSource = parsedDirective.cleanedPrompt || effectiveRawText;
        const framedPrompt =
          parsedDirective.cleanedPrompt.length > 0
            ? frameRemoteChannelMessage(input.channel, senderLabel, parsedDirective.cleanedPrompt)
            : "";
        if (parsedDirective.kind === "role") {
          const role = findConfiguredAgentRole(settings.agentRoles, parsedDirective.id);
          expandedText =
            role !== undefined
              ? buildRoleScopedPrompt(framedPrompt, role)
              : frameRemoteChannelMessage(input.channel, senderLabel, effectiveRawText);
        } else {
          const pipeline = findRolePipeline(DEFAULT_ROLE_PIPELINES, parsedDirective.id);
          expandedText =
            pipeline !== undefined
              ? buildPipelineOrchestrationPrompt(framedPrompt, pipeline, settings.agentRoles)
              : frameRemoteChannelMessage(input.channel, senderLabel, effectiveRawText);
        }
      } else {
        const defaultRole = channelProjectBinding?.defaultRoleId
          ? findConfiguredAgentRole(settings.agentRoles, channelProjectBinding.defaultRoleId)
          : undefined;
        const framed = frameRemoteChannelMessage(input.channel, senderLabel, effectiveRawText);
        expandedText =
          defaultRole !== undefined ? buildRoleScopedPrompt(framed, defaultRole) : framed;
      }

      if (boundThreadId !== null && existingProjectId !== null) {
        const promptText = options.hooks?.augmentPrompt
          ? yield* options.hooks.augmentPrompt({
              channel: input.channel,
              conversationId: input.conversationId,
              projectId: existingProjectId,
              text: expandedText,
            })
          : Option.isSome(selfImprovingMemoryOpt)
            ? yield* selfImprovingMemoryOpt.value.augmentPromptForThread({
                threadId: boundThreadId,
                projectId: existingProjectId,
                text: expandedText,
              })
            : expandedText;

        yield* persistThreadOrigin(boundThreadId, input.channel, input.conversationId).pipe(
          Effect.ignore,
        );

        pendingVoiceReplyByThread.set(boundThreadId, preferVoiceReply);
        const streamState = yield* startActiveRunStream({
          channel: input.channel,
          conversationId: input.conversationId,
          slackMessageTs: input.slackMessageTs,
          preferVoiceReply,
          threadId: boundThreadId,
          runId: null,
          placeholder: undefined,
          settings,
        });

        const sent = yield* bridge
          .sendToThread({
            threadId: boundThreadId,
            projectId: existingProjectId,
            text: promptText,
            attachments,
            settings,
            ...(settings.messagingGateways.requireApprovalForRemoteTools
              ? { runtimeModeCeiling: "approval-required" as const }
              : {}),
          })
          .pipe(
            Effect.map((res) => ({ ok: true as const, runId: res.runId })),
            Effect.catch((error) => Effect.succeed({ ok: false as const, message: error.message })),
          );
        if (!sent.ok) {
          pendingVoiceReplyByThread.delete(boundThreadId);
          yield* stopActiveRunForConversation(input.channel, input.conversationId, boundThreadId);
          yield* replyQuietly(input.channel, input.conversationId, sent.message);
        } else if (sent.runId !== null) {
          streamState.runId = sent.runId;
        }
        return;
      }

      const promptText = options.hooks?.augmentPrompt
        ? yield* options.hooks.augmentPrompt({
            channel: input.channel,
            conversationId: input.conversationId,
            projectId: targetProjectId,
            text: expandedText,
          })
        : Option.isSome(selfImprovingMemoryOpt)
          ? yield* selfImprovingMemoryOpt.value.augmentPromptForThread({
              projectId: targetProjectId,
              projectName: targetProjectTitle,
              text: expandedText,
            })
          : expandedText;

      const threadTitle = formatThreadTitle(rawTitleSource);
      const updatedAt = yield* nowIso();
      // Register binding before launch so fast run_settled/needs_input events always find it.
      yield* upsertBinding(
        {
          channel: input.channel,
          conversationId: input.conversationId,
          projectId: targetProjectId,
          threadId: targetThreadId,
          title: threadTitle,
          ...(existingBinding?.useWorktree !== undefined
            ? { useWorktree: existingBinding.useWorktree }
            : {}),
          ...(existingBinding?.recentThreads !== undefined
            ? { recentThreads: existingBinding.recentThreads }
            : {}),
          updatedAt,
        },
        targetThreadId,
      ).pipe(Effect.ignore);

      pendingVoiceReplyByThread.set(targetThreadId, preferVoiceReply);
      yield* startActiveRunStream({
        channel: input.channel,
        conversationId: input.conversationId,
        slackMessageTs: input.slackMessageTs,
        preferVoiceReply,
        threadId: targetThreadId,
        runId: null,
        placeholder: undefined,
        settings,
      });

      const launched = yield* bridge
        .launchThread({
          threadId: targetThreadId,
          projectId: targetProjectId,
          text: promptText,
          title: threadTitle,
          settings,
          attachments,
          useWorktree: Boolean(
            (existingBinding?.useWorktree ?? channelProjectBinding?.useWorktree) || goalUseWorktree,
          ),
        })
        .pipe(
          Effect.map((res) => ({ ok: true as const, threadId: res.threadId })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, message: error.message })),
        );

      if (!launched.ok) {
        pendingVoiceReplyByThread.delete(targetThreadId);
        yield* stopActiveRunForConversation(input.channel, input.conversationId, targetThreadId);
        yield* upsertBinding({
          channel: input.channel,
          conversationId: input.conversationId,
          projectId: targetProjectId,
          threadId: null,
          title: null,
          ...(existingBinding?.useWorktree !== undefined
            ? { useWorktree: existingBinding.useWorktree }
            : {}),
          ...(existingBinding?.recentThreads !== undefined
            ? { recentThreads: existingBinding.recentThreads }
            : {}),
          updatedAt,
        }).pipe(Effect.ignore);
        yield* replyQuietly(input.channel, input.conversationId, launched.message);
        return;
      }

      if (launched.threadId !== targetThreadId) {
        pendingVoiceReplyByThread.delete(targetThreadId);
        pendingVoiceReplyByThread.set(launched.threadId, preferVoiceReply);
        const previousPerThread = activeRuns.get(targetThreadId);
        if (previousPerThread !== undefined) {
          activeRuns.delete(targetThreadId);
          const mapKey = bindingMapKey(input.channel, input.conversationId);
          const movedState = previousPerThread.get(mapKey);
          if (movedState !== undefined) {
            previousPerThread.delete(mapKey);
            let nextPerThread = activeRuns.get(launched.threadId);
            if (nextPerThread === undefined) {
              nextPerThread = new Map();
              activeRuns.set(launched.threadId, nextPerThread);
            }
            movedState.threadId = launched.threadId;
            nextPerThread.set(mapKey, movedState);
          }
          if (previousPerThread.size > 0) {
            activeRuns.set(targetThreadId, previousPerThread);
          }
        }
        yield* upsertBinding(
          {
            channel: input.channel,
            conversationId: input.conversationId,
            projectId: targetProjectId,
            threadId: launched.threadId,
            title: threadTitle,
            ...(existingBinding?.useWorktree !== undefined
              ? { useWorktree: existingBinding.useWorktree }
              : {}),
            ...(existingBinding?.recentThreads !== undefined
              ? { recentThreads: existingBinding.recentThreads }
              : {}),
            updatedAt,
          },
          launched.threadId,
        ).pipe(Effect.ignore);
      }
    },
  );

  const processQueueEvent = Effect.fn("ChannelGatewayService.processQueueEvent")(function* (
    event: GatewayQueueEvent,
  ) {
    switch (event.kind) {
      case "channel_state": {
        const previousState = channelStates.get(event.channel)!.state;
        yield* setChannelState(event.channel, {
          state: event.state,
          ...(event.accountLabel !== undefined ? { accountLabel: event.accountLabel } : {}),
          ...(event.qrCode !== undefined ? { qrCode: event.qrCode } : {}),
          ...(event.lastError !== undefined ? { lastError: event.lastError } : {}),
        });
        if (previousState !== "connected" && event.state === "connected") {
          yield* flushOutbox(event.channel).pipe(Effect.ignore);
        }
        return;
      }

      case "incoming_message":
        yield* handleIncomingMessage({
          channel: event.channel,
          conversationId: event.conversationId,
          sender: event.sender,
          text: event.text,
          ...(event.messageId !== undefined ? { messageId: event.messageId } : {}),
          ...(event.passiveWorkContextOnly !== undefined
            ? { passiveWorkContextOnly: event.passiveWorkContextOnly }
            : {}),
          ...(event.senderName !== undefined ? { senderName: event.senderName } : {}),
          ...(event.groupName !== undefined ? { groupName: event.groupName } : {}),
          ...(event.slackMessageTs !== undefined ? { slackMessageTs: event.slackMessageTs } : {}),
          ...(event.media !== undefined ? { media: event.media } : {}),
        });
        return;

      case "telegram_callback": {
        const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
        if (settings === null) return;
        const token = yield* resolveGatewaySecret(
          settings.messagingGateways.telegram.botToken,
        ).pipe(Effect.orElseSucceed(() => ""));
        const secrets = yield* resolveConfiguredSecrets(settings);
        const allowed = isSenderAllowed("telegram", settings.messagingGateways, event.sender);
        if (allowed) {
          yield* setChannelState("telegram", { lastInboundAt: yield* nowIso() });
        }
        const callbackReply = allowed
          ? yield* handleCallbackAction({
              channel: "telegram",
              conversationId: event.conversationId,
              actionData: event.data,
            })
          : "Unauthorized.";
        const answerText =
          callbackReply.length > TELEGRAM_CALLBACK_TEXT_MAX_CHARS
            ? `${callbackReply.slice(0, TELEGRAM_CALLBACK_TEXT_MAX_CHARS - 3)}...`
            : callbackReply;
        if (token.length > 0) {
          yield* executeJsonHttp({
            method: "POST",
            url: `https://api.telegram.org/bot${token}/answerCallbackQuery`,
            body: { callback_query_id: event.callbackQueryId, text: answerText },
            secrets,
          }).pipe(Effect.ignore);
        }
        return;
      }

      case "discord_interaction": {
        const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
        if (settings === null) return;
        const token = yield* resolveGatewaySecret(settings.messagingGateways.discord.botToken).pipe(
          Effect.orElseSucceed(() => ""),
        );
        const secrets = yield* resolveConfiguredSecrets(settings);
        const allowed = isSenderAllowed("discord", settings.messagingGateways, event.sender);
        if (allowed) {
          yield* setChannelState("discord", { lastInboundAt: yield* nowIso() });
        }
        const reply = allowed
          ? yield* handleCallbackAction({
              channel: "discord",
              conversationId: event.conversationId,
              actionData: event.customId,
            })
          : "Unauthorized.";
        if (token.length > 0) {
          yield* executeJsonHttp({
            method: "POST",
            url: `https://discord.com/api/v10/interactions/${encodeURIComponent(event.interactionId)}/${encodeURIComponent(event.interactionToken)}/callback`,
            headers: { Authorization: `Bot ${token}` },
            body: {
              type: 4,
              data: {
                content: reply,
                flags: 64,
              },
            },
            secrets,
          }).pipe(Effect.ignore);
        }
        return;
      }

      case "slack_interaction": {
        const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
        if (settings === null) return;
        const secrets = yield* resolveConfiguredSecrets(settings);
        const allowed = isSenderAllowed("slack", settings.messagingGateways, event.sender);
        if (allowed) {
          yield* setChannelState("slack", { lastInboundAt: yield* nowIso() });
        }
        const reply = allowed
          ? yield* handleCallbackAction({
              channel: "slack",
              conversationId: event.conversationId,
              actionData: event.actionId,
            })
          : "Unauthorized.";
        const safeResponseUrl =
          event.responseUrl !== undefined
            ? validateChannelOutboundUrl(event.responseUrl, "slack")
            : null;
        if (safeResponseUrl !== null) {
          yield* executeJsonHttp({
            method: "POST",
            url: safeResponseUrl,
            body: { text: redactMemorySecrets(reply), replace_original: false },
            secrets,
          }).pipe(Effect.ignore);
        } else if (allowed) {
          yield* replyQuietly("slack", event.conversationId, reply);
        }
        return;
      }
    }
  });

  const queueConsumerFibers: Array<Fiber.Fiber<void, never>> = [];

  const ensureQueueConsumersStarted = Effect.fn(
    "ChannelGatewayService.ensureQueueConsumersStarted",
  )(function* () {
    yield* loadBindings();
    yield* loadState();
    if (queueConsumerFibers.length > 0) return;

    // Drain state updates and per-channel events independently so one slow channel never stalls others.
    const stateFiber = yield* Queue.take(stateQueue).pipe(
      Effect.flatMap((event) =>
        processQueueEvent(event).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : Effect.logWarning("Channel gateway state event error", { cause }),
          ),
        ),
      ),
      Effect.forever,
      Effect.forkIn(serviceScope),
    );
    queueConsumerFibers.push(stateFiber);

    for (const channel of CHANNELS) {
      const queue = channelQueues.get(channel)!;
      const channelFiber = yield* Queue.take(queue).pipe(
        Effect.flatMap((event) =>
          processQueueEvent(event).pipe(
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning("Channel gateway event error", { channel, cause }),
            ),
          ),
        ),
        Effect.forever,
        Effect.forkIn(serviceScope),
      );
      queueConsumerFibers.push(channelFiber);
    }
  });

  const stopQueueConsumers = Effect.fn("ChannelGatewayService.stopQueueConsumers")(function* () {
    if (queueConsumerFibers.length === 0) return;
    const fibers = queueConsumerFibers.splice(0, queueConsumerFibers.length);
    for (const fiber of fibers) {
      yield* Fiber.interrupt(fiber);
    }
  });

  const stopChannel = Effect.fn("ChannelGatewayService.stopChannel")(function* (
    channel: MessagingGatewayChannel,
    optionsStop: { readonly userStopped: boolean },
  ) {
    const runtime = channelStates.get(channel)!;
    runtime.userStopped = optionsStop.userStopped;
    if (channel === "whatsapp" && activeWhatsAppFlushCreds !== null) {
      const flushCreds = activeWhatsAppFlushCreds;
      activeWhatsAppFlushCreds = null;
      yield* Effect.tryPromise({
        try: () => flushCreds(),
        catch: () => undefined,
      }).pipe(Effect.ignore);
    }
    if (runtime.closeHandle !== null) {
      const closeHandle = runtime.closeHandle;
      runtime.closeHandle = null;
      yield* Effect.try({
        try: () => closeHandle(),
        catch: (cause) =>
          new MessagingGatewayError({
            message: `Failed to close ${channel} gateway handle: ${errorMessage(cause)}`,
          }),
      }).pipe(Effect.ignore);
    }
    if (runtime.fiber !== null) {
      const fiber = runtime.fiber;
      runtime.fiber = null;
      yield* Fiber.interrupt(fiber);
    }
    if (channel === "whatsapp") {
      whatsappSocket = null;
      activeWhatsAppDownloadMedia = null;
      whatsappPresenceSubscribedJids.clear();
    }
    yield* setChannelState(channel, {
      state: "disconnected",
      qrCode: null,
      lastError: null,
    });
  });

  const runTelegramLoop = Effect.fn("ChannelGatewayService.runTelegramLoop")(function* (
    token: string,
    secrets: ReadonlyArray<string>,
  ) {
    yield* loadState();
    let offset = persistedTelegramOffset;
    let reconnectAttempt = 0;
    const runtime = channelStates.get("telegram")!;
    yield* executeJsonHttp({
      method: "POST",
      url: `https://api.telegram.org/bot${token}/deleteWebhook?drop_pending_updates=false`,
      secrets,
    }).pipe(Effect.ignore);

    while (!runtime.userStopped) {
      const url =
        `https://api.telegram.org/bot${token}/getUpdates` +
        `?timeout=50&offset=${offset}&allowed_updates=${TELEGRAM_ALLOWED_UPDATES_PARAM}`;
      const pollResult = yield* executeJsonHttp({
        method: "GET",
        url,
        timeoutMs: TELEGRAM_POLL_TIMEOUT_MS,
        secrets,
      }).pipe(
        Effect.map((res) => ({ ok: true as const, res })),
        Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
      );

      if (runtime.userStopped) break;

      if (!pollResult.ok) {
        yield* setChannelState("telegram", {
          state: "error",
          lastError: sanitizeGatewayError(pollResult.error.message, secrets),
        });
        yield* Effect.sleep(Duration.millis(computeReconnectDelayMs(reconnectAttempt++)));
        continue;
      }

      const body = pollResult.res.json as {
        readonly ok?: boolean;
        readonly description?: string;
        readonly result?: ReadonlyArray<{
          readonly update_id: number;
          readonly message?: {
            readonly chat: { readonly id: number | string };
            readonly from?: { readonly id: number | string; readonly is_bot?: boolean };
            readonly message_thread_id?: number;
            readonly text?: string;
            readonly caption?: string;
            readonly voice?: {
              readonly file_id: string;
              readonly file_size?: number;
              readonly mime_type?: string;
            };
            readonly audio?: {
              readonly file_id: string;
              readonly file_size?: number;
              readonly mime_type?: string;
              readonly file_name?: string;
            };
            readonly photo?: ReadonlyArray<{
              readonly file_id: string;
              readonly file_size?: number;
            }>;
            readonly document?: {
              readonly file_id: string;
              readonly file_size?: number;
              readonly mime_type?: string;
              readonly file_name?: string;
            };
          };
          readonly callback_query?: {
            readonly id: string;
            readonly from: { readonly id: number | string };
            readonly message?: {
              readonly chat?: { readonly id: number | string };
              readonly message_thread_id?: number;
            };
            readonly data?: string;
          };
        }>;
      } | null;

      if (pollResult.res.status < 200 || pollResult.res.status >= 300 || body?.ok === false) {
        if (pollResult.res.status === 409) {
          yield* executeJsonHttp({
            method: "POST",
            url: `https://api.telegram.org/bot${token}/deleteWebhook?drop_pending_updates=false`,
            secrets,
          }).pipe(Effect.ignore);
        }
        yield* setChannelState("telegram", {
          state: "error",
          lastError: sanitizeGatewayError(
            body?.description ?? `Telegram HTTP ${pollResult.res.status}`,
            secrets,
          ),
        });
        yield* Effect.sleep(Duration.millis(computeReconnectDelayMs(reconnectAttempt++)));
        continue;
      }

      reconnectAttempt = 0;
      if (runtime.state !== "connected") {
        yield* setChannelState("telegram", { state: "connected", lastError: null });
        yield* flushOutbox("telegram").pipe(Effect.ignore, Effect.forkIn(serviceScope));
      }

      const previousOffset = offset;
      const updates = body?.result ?? [];
      for (const update of updates) {
        if (update.update_id >= offset) {
          offset = update.update_id + 1;
        }
        if (update.message && update.message.from?.is_bot !== true) {
          const msg = update.message;
          const chatId = String(msg.chat.id);
          const conversationId = formatTelegramConversationId(chatId, msg.message_thread_id);
          const userId = msg.from !== undefined ? String(msg.from.id) : null;
          const text = msg.text ?? msg.caption ?? "";
          const media: Array<GatewayInboundMedia> = [];
          if (msg.voice?.file_id) {
            media.push({
              kind: "audio",
              fileName: "voice.ogg",
              mimeType: msg.voice.mime_type ?? "audio/ogg",
              sizeBytes: msg.voice.file_size,
              telegramFileId: msg.voice.file_id,
            });
          }
          if (msg.audio?.file_id) {
            media.push({
              kind: "audio",
              fileName: msg.audio.file_name ?? "audio.mp3",
              mimeType: msg.audio.mime_type ?? "audio/mpeg",
              sizeBytes: msg.audio.file_size,
              telegramFileId: msg.audio.file_id,
            });
          }
          if (Array.isArray(msg.photo) && msg.photo.length > 0) {
            const withinLimit = msg.photo.filter(
              (item) => item.file_size === undefined || item.file_size <= MAX_FILE_BYTES,
            );
            const selected = (withinLimit.length > 0 ? withinLimit : msg.photo).at(-1);
            if (selected?.file_id) {
              media.push({
                kind: "image",
                fileName: "photo.jpg",
                mimeType: "image/jpeg",
                sizeBytes: selected.file_size,
                telegramFileId: selected.file_id,
              });
            }
          }
          if (msg.document?.file_id) {
            const docName = msg.document.file_name ?? "document.bin";
            const docMime = msg.document.mime_type ?? "application/octet-stream";
            media.push({
              kind: classifyMediaKind(docMime, docName),
              fileName: docName,
              mimeType: docMime,
              sizeBytes: msg.document.file_size,
              telegramFileId: msg.document.file_id,
            });
          }
          if (text.trim().length > 0 || media.length > 0) {
            enqueueGatewayEvent({
              kind: "incoming_message",
              channel: "telegram",
              conversationId,
              sender: { chatId, userId },
              text,
              ...(media.length > 0 ? { media } : {}),
            });
          }
        }
        if (update.callback_query) {
          const chatId =
            update.callback_query.message?.chat?.id !== undefined
              ? String(update.callback_query.message.chat.id)
              : String(update.callback_query.from.id);
          const conversationId = formatTelegramConversationId(
            chatId,
            update.callback_query.message?.message_thread_id,
          );
          enqueueGatewayEvent({
            kind: "telegram_callback",
            callbackQueryId: update.callback_query.id,
            conversationId,
            sender: { chatId, userId: String(update.callback_query.from.id) },
            data: update.callback_query.data ?? "",
          });
        }
      }

      if (offset > previousOffset) {
        yield* persistTelegramOffset(offset).pipe(Effect.ignore);
      }
      if (updates.length === 0) {
        yield* Effect.yieldNow;
      }
    }
  });

  const connectWebSocketSession = Effect.fn("ChannelGatewayService.connectWebSocketSession")(
    function* (input: {
      readonly channel: "discord" | "slack";
      readonly wsUrl: string;
      readonly secrets: ReadonlyArray<string>;
      readonly onOpen?: (ws: GatewayWebSocket) => void;
      readonly onMessage: (
        ws: GatewayWebSocket,
        payload: unknown,
        sessionScope: Scope.Scope,
      ) => void;
    }): Effect.fn.Return<{
      readonly outcome: "retry" | "stopped";
      readonly closeCode: number | null;
    }> {
      const runtime = channelStates.get(input.channel)!;
      type WsCloseOutcome = {
        readonly outcome: "retry" | "stopped";
        readonly closeCode: number | null;
      };
      return yield* Effect.scoped(
        Effect.gen(function* () {
          const sessionScope = yield* Effect.scope;
          let closedEarly: WsCloseOutcome | null = null;
          let resolveClosedFn: ((result: WsCloseOutcome) => void) | null = null;
          const resolveClosed = (result: WsCloseOutcome) => {
            if (resolveClosedFn !== null) {
              const fn = resolveClosedFn;
              resolveClosedFn = null;
              fn(result);
            } else if (closedEarly === null) {
              closedEarly = result;
            }
          };

          const wsResult = yield* Effect.try({
            try: () => {
              const socket = webSocketFactory(input.wsUrl);
              socket.addEventListener("open", () => {
                input.onOpen?.(socket);
              });
              socket.addEventListener("message", (event) => {
                const raw = extractMessageEventData(event);
                if (raw === null) return;
                try {
                  const parsed = JSON.parse(raw) as unknown;
                  input.onMessage(socket, parsed, sessionScope);
                } catch {
                  // Ignore malformed gateway frames.
                }
              });
              socket.addEventListener("error", () => {
                if (!runtime.userStopped) {
                  enqueueGatewayEvent({
                    kind: "channel_state",
                    channel: input.channel,
                    state: "error",
                    lastError: `${input.channel} WebSocket error.`,
                  });
                }
              });
              socket.addEventListener("close", (event) => {
                const closeCode =
                  event !== null &&
                  typeof event === "object" &&
                  "code" in event &&
                  typeof (event as { readonly code?: unknown }).code === "number"
                    ? (event as { readonly code: number }).code
                    : null;
                resolveClosed({
                  outcome: runtime.userStopped ? "stopped" : "retry",
                  closeCode,
                });
              });
              return socket;
            },
            catch: (cause) => sanitizeGatewayError(errorMessage(cause), input.secrets),
          }).pipe(
            Effect.map((socket) => ({ ok: true as const, socket })),
            Effect.catch((message) => Effect.succeed({ ok: false as const, message })),
          );

          if (!wsResult.ok) {
            yield* setChannelState(input.channel, {
              state: "error",
              lastError: wsResult.message,
            });
            return { outcome: "retry" as const, closeCode: null };
          }
          const ws = wsResult.socket;

          runtime.closeHandle = () => {
            try {
              ws.close(1000, "Gateway stopped");
            } catch {
              // Ignore close errors during teardown.
            }
            resolveClosed({ outcome: "stopped", closeCode: 1000 });
          };

          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              if (runtime.closeHandle !== null) {
                runtime.closeHandle = null;
              }
              try {
                ws.close(1000, "Scope closed");
              } catch {
                // Ignore close errors.
              }
              resolveClosed({ outcome: "stopped", closeCode: 1000 });
            }),
          );

          if (closedEarly !== null) {
            return closedEarly;
          }

          return yield* Effect.callback<WsCloseOutcome>((resume) => {
            let settled = false;
            resolveClosedFn = (result) => {
              if (settled) return;
              settled = true;
              resume(Effect.succeed(result));
            };
            if (closedEarly !== null) {
              const early = closedEarly;
              resolveClosedFn(early);
            }
            return Effect.sync(() => {
              settled = true;
              resolveClosedFn = null;
              try {
                ws.close(1000, "Interrupted");
              } catch {
                // Ignore close errors.
              }
            });
          });
        }),
      );
    },
  );

  const runDiscordLoop = Effect.fn("ChannelGatewayService.runDiscordLoop")(function* (
    botToken: string,
    secrets: ReadonlyArray<string>,
    initialBotUserId: string | null = null,
  ) {
    const runtime = channelStates.get("discord")!;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    let sessionId: string | null = null;
    let lastSeq: number | null = null;
    let resumeGatewayUrl: string | null = null;
    let botUserId: string | null = initialBotUserId;
    let reconnectAttempt = 0;

    while (!runtime.userStopped) {
      let heartbeatStarted = false;
      let awaitingHeartbeatAck = false;
      let lastHeartbeatAckAt: number | null = null;
      const wsUrl =
        sessionId !== null && lastSeq !== null && resumeGatewayUrl !== null
          ? resumeGatewayUrl
          : "wss://gateway.discord.gg/?v=10&encoding=json";

      const result = yield* connectWebSocketSession({
        channel: "discord",
        wsUrl,
        secrets,
        onMessage: (ws, payload, sessionScope) => {
          if (payload === null || typeof payload !== "object") return;
          const frame = payload as {
            readonly op?: number;
            readonly d?: unknown;
            readonly s?: number | null;
            readonly t?: string | null;
          };
          if (typeof frame.s === "number") {
            lastSeq = frame.s;
          }
          const dataObj =
            frame.d !== null && typeof frame.d === "object"
              ? (frame.d as Record<string, unknown>)
              : undefined;

          if (frame.op === 10) {
            const intervalMs =
              typeof dataObj?.heartbeat_interval === "number" && dataObj.heartbeat_interval > 0
                ? dataObj.heartbeat_interval
                : 41_250;
            if (!heartbeatStarted) {
              heartbeatStarted = true;
              // @effect-diagnostics-next-line globalRandom:off -- Non-cryptographic Discord heartbeat jitter per gateway spec.
              const initialJitterMs = Math.floor(intervalMs * Math.random());
              runFork(
                Effect.gen(function* () {
                  yield* Effect.sleep(Duration.millis(initialJitterMs));
                  while (ws.readyState === 1) {
                    if (awaitingHeartbeatAck) {
                      ws.close(4000, "Heartbeat ACK missed");
                      break;
                    }
                    awaitingHeartbeatAck = true;
                    ws.send(encodeUnknownJsonSync({ op: 1, d: lastSeq }));
                    yield* Effect.sleep(Duration.millis(intervalMs));
                  }
                }).pipe(Effect.forkIn(sessionScope)),
              );
            }
            if (sessionId !== null && lastSeq !== null) {
              ws.send(
                JSON.stringify({
                  op: 6,
                  d: {
                    token: botToken,
                    session_id: sessionId,
                    seq: lastSeq,
                  },
                }),
              );
            } else {
              ws.send(
                JSON.stringify({
                  op: 2,
                  d: {
                    token: botToken,
                    intents: 37377,
                    properties: { os: "linux", browser: "t3code", device: "t3code" },
                  },
                }),
              );
            }
            return;
          }

          if (frame.op === 11) {
            awaitingHeartbeatAck = false;
            lastHeartbeatAckAt = performance.now();
            return;
          }

          if (frame.op === 1) {
            ws.send(JSON.stringify({ op: 1, d: lastSeq }));
            return;
          }

          if (frame.op === 7) {
            ws.close(4000, "Reconnect requested");
            return;
          }

          if (frame.op === 9) {
            if (frame.d !== true) {
              sessionId = null;
              lastSeq = null;
              resumeGatewayUrl = null;
            }
            ws.close(4000, "Invalid session");
            return;
          }

          if (frame.op === 0 && frame.t === "READY") {
            reconnectAttempt = 0;
            void lastHeartbeatAckAt;
            if (typeof dataObj?.session_id === "string" && dataObj.session_id.length > 0) {
              sessionId = dataObj.session_id;
            }
            if (
              typeof dataObj?.resume_gateway_url === "string" &&
              dataObj.resume_gateway_url.startsWith("wss://")
            ) {
              resumeGatewayUrl = `${dataObj.resume_gateway_url}?v=10&encoding=json`;
            }
            const user = dataObj?.user as
              | { readonly id?: string; readonly username?: string }
              | undefined;
            if (typeof user?.id === "string" && user.id.length > 0) {
              botUserId = user.id;
            }
            enqueueGatewayEvent({
              kind: "channel_state",
              channel: "discord",
              state: "connected",
              accountLabel: user?.username ? `@${user.username}` : runtime.accountLabel,
              lastError: null,
            });
            return;
          }

          if (frame.op === 0 && frame.t === "RESUMED") {
            reconnectAttempt = 0;
            enqueueGatewayEvent({
              kind: "channel_state",
              channel: "discord",
              state: "connected",
              lastError: null,
            });
            return;
          }

          if (frame.op === 0 && frame.t === "MESSAGE_CREATE" && dataObj !== undefined) {
            const author = dataObj.author as
              | { readonly id?: string; readonly bot?: boolean }
              | undefined;
            if (author?.bot === true) return;
            const channelId = dataObj.channel_id !== undefined ? String(dataObj.channel_id) : "";
            const userId = author?.id !== undefined ? String(author.id) : null;
            const isGuildMessage = dataObj.guild_id !== undefined && dataObj.guild_id !== null;
            let content = typeof dataObj.content === "string" ? dataObj.content : "";
            if (isGuildMessage) {
              if (botUserId === null) return;
              const escapedId = botUserId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
              const mentionCheck = new RegExp(`<@!?${escapedId}>`);
              const mentions = Array.isArray(dataObj.mentions) ? dataObj.mentions : [];
              const mentionedInList = mentions.some(
                (entry) =>
                  entry !== null &&
                  typeof entry === "object" &&
                  (entry as { readonly id?: unknown }).id === botUserId,
              );
              if (!mentionedInList && !mentionCheck.test(content)) {
                return;
              }
              content = content.replace(new RegExp(`<@!?${escapedId}>\\s*`, "g"), "").trim();
            }
            const media: Array<GatewayInboundMedia> = [];
            if (Array.isArray(dataObj.attachments)) {
              for (const rawAtt of dataObj.attachments) {
                if (rawAtt === null || typeof rawAtt !== "object") continue;
                const att = rawAtt as {
                  readonly filename?: unknown;
                  readonly content_type?: unknown;
                  readonly size?: unknown;
                  readonly url?: unknown;
                };
                if (typeof att.url !== "string" || att.url.length === 0) continue;
                const fileName =
                  typeof att.filename === "string" && att.filename.length > 0
                    ? att.filename
                    : "attachment.bin";
                const mimeType =
                  typeof att.content_type === "string" && att.content_type.length > 0
                    ? att.content_type
                    : "application/octet-stream";
                const sizeBytes = typeof att.size === "number" ? att.size : undefined;
                media.push({
                  kind: classifyMediaKind(mimeType, fileName),
                  fileName,
                  mimeType,
                  sizeBytes,
                  downloadUrl: att.url,
                });
              }
            }
            if (channelId.length > 0 && (content.trim().length > 0 || media.length > 0)) {
              enqueueGatewayEvent({
                kind: "incoming_message",
                channel: "discord",
                conversationId: channelId,
                sender: { channelId, userId },
                text: content,
                ...(media.length > 0 ? { media } : {}),
              });
            }
            return;
          }

          if (frame.op === 0 && frame.t === "INTERACTION_CREATE" && dataObj !== undefined) {
            const data = dataObj.data as { readonly custom_id?: string } | undefined;
            const customId = typeof data?.custom_id === "string" ? data.custom_id : "";
            const interactionId = typeof dataObj.id === "string" ? dataObj.id : "";
            const interactionToken = typeof dataObj.token === "string" ? dataObj.token : "";
            const channelId = dataObj.channel_id !== undefined ? String(dataObj.channel_id) : "";
            const member = dataObj.member as
              | { readonly user?: { readonly id?: string } }
              | undefined;
            const user = dataObj.user as { readonly id?: string } | undefined;
            const userId = member?.user?.id ?? user?.id ?? null;
            if (interactionId.length > 0 && interactionToken.length > 0 && channelId.length > 0) {
              enqueueGatewayEvent({
                kind: "discord_interaction",
                interactionId,
                interactionToken,
                conversationId: channelId,
                sender: { channelId, userId },
                customId,
              });
            }
          }
        },
      });

      if (result.outcome === "stopped" || runtime.userStopped) break;
      if (result.closeCode !== null && FATAL_DISCORD_CLOSE_CODES.has(result.closeCode)) {
        runtime.userStopped = true;
        yield* setChannelState("discord", {
          state: "error",
          lastError: `Discord gateway closed with fatal code ${result.closeCode}. Check bot token and intents.`,
        });
        break;
      }
      yield* Effect.sleep(Duration.millis(computeReconnectDelayMs(reconnectAttempt++)));
    }
  });

  const runSlackLoop = Effect.fn("ChannelGatewayService.runSlackLoop")(function* (
    appToken: string,
    initialWsUrl: string,
    secrets: ReadonlyArray<string>,
    botUserId: string | null = null,
  ) {
    const runtime = channelStates.get("slack")!;
    let nextWsUrl: string | null = initialWsUrl;
    let reconnectAttempt = 0;

    while (!runtime.userStopped) {
      let wsUrl = nextWsUrl;
      nextWsUrl = null;
      let immediateReconnect = false;
      if (wsUrl === null) {
        const openRes = yield* executeJsonHttp({
          method: "POST",
          url: "https://slack.com/api/apps.connections.open",
          headers: { Authorization: `Bearer ${appToken}` },
          secrets,
        }).pipe(
          Effect.map((res) => ({ ok: true as const, res })),
          Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
        );
        if (!openRes.ok) {
          yield* setChannelState("slack", {
            state: "error",
            lastError: sanitizeGatewayError(openRes.error.message, secrets),
          });
          yield* Effect.sleep(Duration.millis(computeReconnectDelayMs(reconnectAttempt++)));
          continue;
        }
        const body = openRes.res.json as {
          readonly ok?: boolean;
          readonly url?: string;
          readonly error?: string;
        } | null;
        if (!body?.ok || typeof body.url !== "string" || body.url.length === 0) {
          yield* setChannelState("slack", {
            state: "error",
            lastError: sanitizeGatewayError(
              body?.error ?? "Slack connections.open failed",
              secrets,
            ),
          });
          yield* Effect.sleep(Duration.millis(computeReconnectDelayMs(reconnectAttempt++)));
          continue;
        }
        wsUrl = body.url;
      }

      const result = yield* connectWebSocketSession({
        channel: "slack",
        wsUrl,
        secrets,
        onMessage: (ws, payload) => {
          if (payload === null || typeof payload !== "object") return;
          const envelope = payload as {
            readonly envelope_id?: string;
            readonly type?: string;
            readonly reason?: string;
            readonly payload?: {
              readonly type?: string;
              readonly user?: { readonly id?: string };
              readonly channel?: { readonly id?: string };
              readonly container?: { readonly thread_ts?: string };
              readonly message?: { readonly thread_ts?: string };
              readonly response_url?: string;
              readonly actions?: ReadonlyArray<{
                readonly action_id?: string;
                readonly value?: string;
              }>;
              readonly event?: {
                readonly type?: string;
                readonly subtype?: string;
                readonly bot_id?: string;
                readonly channel?: string;
                readonly user?: string;
                readonly text?: string;
                readonly ts?: string;
                readonly thread_ts?: string;
                readonly files?: ReadonlyArray<{
                  readonly name?: string;
                  readonly title?: string;
                  readonly mimetype?: string;
                  readonly size?: number;
                  readonly url_private_download?: string;
                  readonly url_private?: string;
                }>;
              };
            };
          };
          if (typeof envelope.envelope_id === "string" && envelope.envelope_id.length > 0) {
            ws.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
          }
          if (envelope.type === "hello") {
            reconnectAttempt = 0;
            if (runtime.state !== "connected") {
              enqueueGatewayEvent({
                kind: "channel_state",
                channel: "slack",
                state: "connected",
                lastError: null,
              });
            }
            return;
          }
          if (envelope.type === "disconnect") {
            if (envelope.reason === "refresh_requested") {
              immediateReconnect = true;
              reconnectAttempt = 0;
            }
            ws.close(1000, "Slack disconnect requested");
            return;
          }
          if (envelope.type === "interactive" && envelope.payload?.type === "block_actions") {
            const channelId = envelope.payload.channel?.id ?? "";
            const userId = envelope.payload.user?.id ?? null;
            if (botUserId !== null && userId === botUserId) {
              return;
            }
            const threadTs =
              envelope.payload.container?.thread_ts ?? envelope.payload.message?.thread_ts;
            const conversationId = formatSlackConversationId(channelId, threadTs);
            const action = envelope.payload.actions?.[0];
            const actionId = action?.action_id ?? (action?.value ? `approve:${action.value}` : "");
            if (channelId.length > 0 && actionId.length > 0) {
              enqueueGatewayEvent({
                kind: "slack_interaction",
                conversationId,
                sender: { channelId, userId },
                actionId,
                responseUrl: envelope.payload.response_url,
              });
            }
            return;
          }
          if (envelope.type !== "events_api") return;
          const event = envelope.payload?.event;
          if (
            event === undefined ||
            event.bot_id !== undefined ||
            event.subtype === "bot_message" ||
            event.subtype === "message_changed" ||
            event.subtype === "message_deleted"
          ) {
            return;
          }
          if (botUserId !== null && event.user === botUserId) {
            return;
          }
          if (event.type !== "message" && event.type !== "app_mention") {
            return;
          }
          const channelId = typeof event.channel === "string" ? event.channel : "";
          const userId = typeof event.user === "string" ? event.user : null;
          if (channelId.length === 0) return;

          if (typeof event.ts === "string" && event.ts.length > 0) {
            const dedupeKey = `${channelId}:${event.ts}`;
            if (seenSlackEventIds.has(dedupeKey)) return;
            trackBoundedSet(seenSlackEventIds, dedupeKey, MAX_DEDUPED_INCOMING_IDS);
          }

          let text = typeof event.text === "string" ? event.text : "";
          if (event.type === "app_mention") {
            text = text.replace(/^<@[A-Z0-9]+>\s*/, "");
          }

          const media: Array<GatewayInboundMedia> = [];
          if (Array.isArray(event.files)) {
            for (const file of event.files) {
              const downloadUrl = file.url_private_download ?? file.url_private;
              if (!downloadUrl) continue;
              const fileName = file.name ?? file.title ?? "slack-file.bin";
              const mimeType = file.mimetype ?? "application/octet-stream";
              media.push({
                kind: classifyMediaKind(mimeType, fileName),
                fileName,
                mimeType,
                sizeBytes: file.size,
                downloadUrl,
              });
            }
          }

          if (text.trim().length === 0 && media.length === 0) return;

          const conversationId = formatSlackConversationId(channelId, event.thread_ts);
          enqueueGatewayEvent({
            kind: "incoming_message",
            channel: "slack",
            conversationId,
            sender: { channelId, userId },
            text,
            ...(typeof event.ts === "string" && event.ts.length > 0
              ? { slackMessageTs: event.ts }
              : {}),
            ...(media.length > 0 ? { media } : {}),
          });
        },
      });

      if (result.outcome === "stopped" || runtime.userStopped) break;
      if (immediateReconnect) {
        yield* Effect.yieldNow;
        continue;
      }
      yield* Effect.sleep(Duration.millis(computeReconnectDelayMs(reconnectAttempt++)));
    }
  });

  const startWhatsAppSocket = Effect.fn("ChannelGatewayService.startWhatsAppSocket")(function* (
    onOpen?: () => void,
  ) {
    yield* loadState();
    const runtime = channelStates.get("whatsapp")!;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());
    yield* fs.makeDirectory(whatsappAuthDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(fs.chmod(whatsappAuthDir, 0o700).pipe(Effect.ignore)),
      Effect.mapError(
        (cause) =>
          new MessagingGatewayError({
            message: `Failed to prepare WhatsApp auth folder: ${errorMessage(cause)}`,
          }),
      ),
    );

    const loaded = yield* Effect.tryPromise({
      try: async () => {
        const mod = await whatsappLoader();
        const auth = await mod.useMultiFileAuthState(whatsappAuthDir);
        const socketFactory = mod.makeWASocket ?? mod.default;
        if (typeof socketFactory !== "function") {
          throw new Error("Baileys makeWASocket export is missing.");
        }
        const logger = createSilentBaileysLogger();
        const rawAuthState = auth.state as
          | { readonly creds?: unknown; readonly keys?: unknown }
          | undefined;
        const authState =
          rawAuthState !== null &&
          typeof rawAuthState === "object" &&
          rawAuthState.keys !== undefined
            ? {
                ...rawAuthState,
                keys:
                  mod.makeCacheableSignalKeyStore?.(rawAuthState.keys, logger) ?? rawAuthState.keys,
              }
            : auth.state;
        const sock = socketFactory({
          auth: authState,
          logger,
          syncFullHistory: false,
          markOnlineOnConnect: false,
        });
        return { mod, auth, sock };
      },
      catch: (cause) =>
        new MessagingGatewayError({
          message: `Failed to initialize WhatsApp driver: ${errorMessage(cause)}`,
        }),
    });

    const { mod, auth, sock } = loaded;
    whatsappSocket = sock;
    whatsappPresenceSubscribedJids.clear();
    activeWhatsAppDownloadMedia = mod.downloadMediaMessage ?? null;
    const terminalDisconnectReasons = new Map<number, string>([
      [
        mod.DisconnectReason?.loggedOut ?? 401,
        "WhatsApp session logged out. Re-link by scanning a new QR code.",
      ],
      [
        mod.DisconnectReason?.forbidden ?? 403,
        "WhatsApp connection forbidden (403). Check account status or re-link.",
      ],
      [
        mod.DisconnectReason?.multideviceMismatch ?? 411,
        "WhatsApp multi-device mismatch (411). Re-link WhatsApp in Settings.",
      ],
      [
        mod.DisconnectReason?.connectionReplaced ?? 440,
        "WhatsApp connection replaced by another session (440).",
      ],
      [
        mod.DisconnectReason?.badSession ?? 500,
        "WhatsApp session corrupted (500). Log out and re-link via QR code.",
      ],
    ]);

    const closeSignal = yield* Deferred.make<"reconnect" | "stop">();
    const resolveCloseSignal = (outcome: "reconnect" | "stop") => {
      Deferred.doneUnsafe(closeSignal, Exit.succeed(outcome));
    };

    let pendingCredsSave: Promise<void> = Promise.resolve();
    const flushCredsSave = async () => {
      await pendingCredsSave.catch(() => {});
    };
    activeWhatsAppFlushCreds = flushCredsSave;

    runtime.closeHandle = () => {
      void flushCredsSave().finally(() => {
        try {
          void sock.end?.(undefined);
        } catch {
          // Ignore teardown errors.
        }
        resolveCloseSignal("stop");
      });
    };

    sock.ev.on("creds.update", () => {
      pendingCredsSave = pendingCredsSave
        .catch(() => {})
        .then(() => auth.saveCreds())
        .catch(() => {});
    });

    sock.ev.on("connection.update", (update) => {
      if (typeof update.qr === "string" && update.qr.length > 0) {
        enqueueGatewayEvent({
          kind: "channel_state",
          channel: "whatsapp",
          state: "qr_ready",
          qrCode: update.qr,
          lastError: null,
        });
      }
      if (update.connection === "connecting") {
        enqueueGatewayEvent({
          kind: "channel_state",
          channel: "whatsapp",
          state: "connecting",
        });
      }
      if (update.connection === "open") {
        onOpen?.();
        const ownDigits = normalizePhoneNumber(sock.user?.id ?? "");
        const label = sock.user?.name || (ownDigits.length > 0 ? `+${ownDigits}` : "WhatsApp");
        enqueueGatewayEvent({
          kind: "channel_state",
          channel: "whatsapp",
          state: "connected",
          accountLabel: label,
          qrCode: null,
          lastError: null,
        });
      }
      if (update.connection === "close") {
        const errObj = update.lastDisconnect?.error as
          | { readonly output?: { readonly statusCode?: number }; readonly statusCode?: number }
          | undefined;
        const statusCode = errObj?.output?.statusCode ?? errObj?.statusCode;
        const terminalMessage =
          typeof statusCode === "number" ? terminalDisconnectReasons.get(statusCode) : undefined;
        if (runtime.userStopped) {
          enqueueGatewayEvent({
            kind: "channel_state",
            channel: "whatsapp",
            state: "disconnected",
            qrCode: null,
            lastError: null,
          });
          void flushCredsSave().finally(() => resolveCloseSignal("stop"));
        } else if (terminalMessage !== undefined) {
          runtime.userStopped = true;
          whatsappSocket = null;
          activeWhatsAppDownloadMedia = null;
          enqueueGatewayEvent({
            kind: "channel_state",
            channel: "whatsapp",
            state: "error",
            qrCode: null,
            lastError: terminalMessage,
          });
          void flushCredsSave().finally(() => resolveCloseSignal("stop"));
        } else {
          enqueueGatewayEvent({
            kind: "channel_state",
            channel: "whatsapp",
            state: "connecting",
            qrCode: null,
          });
          void flushCredsSave().finally(() => resolveCloseSignal("reconnect"));
        }
      }
    });

    sock.ev.on("messages.upsert", (upsert) => {
      if (upsert.type !== "notify") return;
      const newInboundIds: Array<string> = [];
      for (const msg of upsert.messages) {
        const msgId = msg.key?.id ?? undefined;
        if (typeof msgId === "string" && msgId.length > 0) {
          if (sentWhatsAppIds.has(msgId) || recentWhatsAppInboundIds.has(msgId)) {
            continue;
          }
          trackBoundedSet(recentWhatsAppInboundIds, msgId, MAX_RECENT_WHATSAPP_INBOUND_IDS);
          newInboundIds.push(msgId);
        }
        const remoteJid = msg.key?.remoteJid ?? "";
        if (remoteJid.length === 0 || remoteJid === "status@broadcast") {
          continue;
        }
        const isGroup = isWhatsAppGroupJid(remoteJid);
        const unwrapped = unwrapWhatsAppMessage(msg.message);
        const unwrappedMsg: BaileysIncomingMessage =
          unwrapped != null && unwrapped !== msg.message ? { ...msg, message: unwrapped } : msg;
        const text =
          unwrapped?.conversation ??
          unwrapped?.extendedTextMessage?.text ??
          unwrapped?.imageMessage?.caption ??
          unwrapped?.documentMessage?.caption ??
          "";
        if (isGroup && text.trim().length === 0) {
          continue;
        }
        const media: Array<GatewayInboundMedia> = [];
        if (!isGroup) {
          if (unwrapped?.audioMessage) {
            const audio = unwrapped.audioMessage;
            media.push({
              kind: "audio",
              fileName: audio.fileName ?? "voice.ogg",
              mimeType: audio.mimetype ?? "audio/ogg",
              sizeBytes: parseBaileysFileLength(audio.fileLength),
              downloadUrl: audio.url ?? undefined,
              whatsappMessage: unwrappedMsg,
            });
          }
          if (unwrapped?.imageMessage) {
            const image = unwrapped.imageMessage;
            media.push({
              kind: "image",
              fileName: image.fileName ?? "image.jpg",
              mimeType: image.mimetype ?? "image/jpeg",
              sizeBytes: parseBaileysFileLength(image.fileLength),
              downloadUrl: image.url ?? undefined,
              whatsappMessage: unwrappedMsg,
            });
          }
          if (unwrapped?.documentMessage) {
            const doc = unwrapped.documentMessage;
            const docName = doc.fileName ?? doc.title ?? "document.bin";
            const docMime = doc.mimetype ?? "application/octet-stream";
            media.push({
              kind: classifyMediaKind(docMime, docName),
              fileName: docName,
              mimeType: docMime,
              sizeBytes: parseBaileysFileLength(doc.fileLength),
              downloadUrl: doc.url ?? undefined,
              whatsappMessage: unwrappedMsg,
            });
          }
        }
        if (text.trim().length === 0 && media.length === 0) continue;

        const isFromMe = Boolean(msg.key?.fromMe);
        const ownPhone = sock.user?.id ?? null;
        const ownLid = sock.user?.lid ?? null;
        const senderPhone = isFromMe
          ? (ownPhone ?? remoteJid)
          : (msg.key?.participant ?? msg.key?.remoteJidAlt ?? remoteJid);
        const senderName =
          typeof msg.pushName === "string" && msg.pushName.trim().length > 0
            ? msg.pushName.trim()
            : undefined;

        enqueueGatewayEvent({
          kind: "incoming_message",
          channel: "whatsapp",
          conversationId: remoteJid,
          sender: {
            chatId: remoteJid,
            senderPhone,
            ownPhone,
            ownLid,
            isFromMe,
          },
          text,
          ...(typeof msgId === "string" && msgId.length > 0 ? { messageId: msgId } : {}),
          ...(isGroup ? { passiveWorkContextOnly: true } : {}),
          ...(senderName !== undefined ? { senderName } : {}),
          ...(media.length > 0 ? { media } : {}),
        });
      }
      if (newInboundIds.length > 0) {
        runFork(persistWhatsAppInboundIds(newInboundIds).pipe(Effect.ignore));
      }
    });

    return closeSignal;
  });

  const connectChannel = Effect.fn("ChannelGatewayService.connectChannel")(function* (
    channel: MessagingGatewayChannel,
    settings: ServerSettingsData,
  ): Effect.fn.Return<void, MessagingGatewayError> {
    yield* ensureQueueConsumersStarted();
    yield* stopChannel(channel, { userStopped: false });
    const runtime = channelStates.get(channel)!;
    runtime.userStopped = false;
    runtime.configKey = yield* buildChannelConfigKey(channel, settings);
    const secrets = yield* resolveConfiguredSecrets(settings);

    yield* setChannelState(channel, {
      state: "connecting",
      qrCode: null,
      lastError: null,
    });

    switch (channel) {
      case "telegram": {
        const token = yield* resolveGatewaySecret(
          settings.messagingGateways.telegram.botToken,
        ).pipe(
          Effect.tapError((error) =>
            setChannelState(channel, {
              state: "error",
              lastError: sanitizeGatewayError(error.message, secrets),
            }),
          ),
        );
        if (token.length === 0) {
          const message = "Telegram bot token is required.";
          yield* setChannelState(channel, { state: "error", lastError: message });
          return yield* new MessagingGatewayError({ message });
        }
        const res = yield* executeJsonHttp({
          method: "GET",
          url: `https://api.telegram.org/bot${token}/getMe`,
          secrets,
        }).pipe(
          Effect.tapError((error) =>
            setChannelState(channel, {
              state: "error",
              lastError: sanitizeGatewayError(error.message, secrets),
            }),
          ),
        );
        const body = res.json as {
          readonly ok?: boolean;
          readonly description?: string;
          readonly result?: { readonly username?: string; readonly first_name?: string };
        } | null;
        if (res.status < 200 || res.status >= 300 || body?.ok !== true) {
          const message = sanitizeGatewayError(
            body?.description ?? `Telegram HTTP ${res.status}`,
            secrets,
          );
          yield* setChannelState(channel, { state: "error", lastError: message });
          return yield* new MessagingGatewayError({ message });
        }
        const label = body.result?.username
          ? `@${body.result.username}`
          : (body.result?.first_name ?? "Telegram Bot");
        yield* setChannelState(channel, {
          state: "connected",
          accountLabel: label,
          lastError: null,
        });
        yield* flushOutbox("telegram").pipe(Effect.ignore, Effect.forkIn(serviceScope));
        runtime.fiber = yield* runTelegramLoop(token, secrets).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : setChannelState("telegram", {
                  state: "error",
                  lastError: sanitizeGatewayError(Cause.pretty(cause), secrets),
                }),
          ),
          Effect.forkIn(serviceScope),
        );
        return;
      }

      case "discord": {
        const token = yield* resolveGatewaySecret(settings.messagingGateways.discord.botToken).pipe(
          Effect.tapError((error) =>
            setChannelState(channel, {
              state: "error",
              lastError: sanitizeGatewayError(error.message, secrets),
            }),
          ),
        );
        if (token.length === 0) {
          const message = "Discord bot token is required.";
          yield* setChannelState(channel, { state: "error", lastError: message });
          return yield* new MessagingGatewayError({ message });
        }
        const res = yield* executeJsonHttp({
          method: "GET",
          url: "https://discord.com/api/v10/users/@me",
          headers: { Authorization: `Bot ${token}` },
          secrets,
        }).pipe(
          Effect.tapError((error) =>
            setChannelState(channel, {
              state: "error",
              lastError: sanitizeGatewayError(error.message, secrets),
            }),
          ),
        );
        const body = res.json as {
          readonly id?: string;
          readonly username?: string;
          readonly message?: string;
        } | null;
        if (res.status < 200 || res.status >= 300) {
          const message = sanitizeGatewayError(
            body?.message ?? `Discord HTTP ${res.status}`,
            secrets,
          );
          yield* setChannelState(channel, { state: "error", lastError: message });
          return yield* new MessagingGatewayError({ message });
        }
        const label = body?.username ? `@${body.username}` : (body?.id ?? "Discord Bot");
        const initialBotUserId =
          typeof body?.id === "string" && body.id.length > 0 ? body.id : null;
        yield* setChannelState(channel, {
          accountLabel: label,
          lastError: null,
          lastVerifiedAt: yield* nowIso(),
        });
        runtime.fiber = yield* runDiscordLoop(token, secrets, initialBotUserId).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : setChannelState("discord", {
                  state: "error",
                  lastError: sanitizeGatewayError(Cause.pretty(cause), secrets),
                }),
          ),
          Effect.forkIn(serviceScope),
        );
        return;
      }

      case "slack": {
        const [botToken, appToken] = yield* Effect.all([
          resolveGatewaySecret(settings.messagingGateways.slack.botToken),
          resolveGatewaySecret(settings.messagingGateways.slack.appToken),
        ]).pipe(
          Effect.tapError((error) =>
            setChannelState(channel, {
              state: "error",
              lastError: sanitizeGatewayError(error.message, secrets),
            }),
          ),
        );
        if (botToken.length === 0 || appToken.length === 0) {
          const message = "Slack bot token and app-level token are required.";
          yield* setChannelState(channel, { state: "error", lastError: message });
          return yield* new MessagingGatewayError({ message });
        }
        const authRes = yield* executeJsonHttp({
          method: "POST",
          url: "https://slack.com/api/auth.test",
          headers: { Authorization: `Bearer ${botToken}` },
          secrets,
        }).pipe(
          Effect.tapError((error) =>
            setChannelState(channel, {
              state: "error",
              lastError: sanitizeGatewayError(error.message, secrets),
            }),
          ),
        );
        const authBody = authRes.json as {
          readonly ok?: boolean;
          readonly user?: string;
          readonly user_id?: string;
          readonly team?: string;
          readonly error?: string;
        } | null;
        if (authRes.status < 200 || authRes.status >= 300 || authBody?.ok !== true) {
          const message = sanitizeGatewayError(
            authBody?.error ?? `Slack auth.test HTTP ${authRes.status}`,
            secrets,
          );
          yield* setChannelState(channel, { state: "error", lastError: message });
          return yield* new MessagingGatewayError({ message });
        }
        const openRes = yield* executeJsonHttp({
          method: "POST",
          url: "https://slack.com/api/apps.connections.open",
          headers: { Authorization: `Bearer ${appToken}` },
          secrets,
        }).pipe(
          Effect.tapError((error) =>
            setChannelState(channel, {
              state: "error",
              lastError: sanitizeGatewayError(error.message, secrets),
            }),
          ),
        );
        const openBody = openRes.json as {
          readonly ok?: boolean;
          readonly url?: string;
          readonly error?: string;
        } | null;
        if (
          openRes.status < 200 ||
          openRes.status >= 300 ||
          openBody?.ok !== true ||
          typeof openBody.url !== "string" ||
          openBody.url.length === 0
        ) {
          const message = sanitizeGatewayError(
            openBody?.error ?? `Slack apps.connections.open HTTP ${openRes.status}`,
            secrets,
          );
          yield* setChannelState(channel, { state: "error", lastError: message });
          return yield* new MessagingGatewayError({ message });
        }
        const label = authBody.team
          ? `${authBody.user ?? "Slack"} (${authBody.team})`
          : (authBody.user ?? "Slack Bot");
        const botUserId =
          typeof authBody.user_id === "string" && authBody.user_id.length > 0
            ? authBody.user_id
            : null;
        yield* setChannelState(channel, {
          accountLabel: label,
          lastError: null,
          lastVerifiedAt: yield* nowIso(),
        });
        runtime.fiber = yield* runSlackLoop(appToken, openBody.url, secrets, botUserId).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : setChannelState("slack", {
                  state: "error",
                  lastError: sanitizeGatewayError(Cause.pretty(cause), secrets),
                }),
          ),
          Effect.forkIn(serviceScope),
        );
        return;
      }

      case "whatsapp": {
        let whatsappReconnectAttempt = 0;
        const firstClose = yield* startWhatsAppSocket(() => {
          whatsappReconnectAttempt = 0;
        }).pipe(
          Effect.tapError((error) =>
            setChannelState("whatsapp", { state: "error", lastError: error.message }),
          ),
        );
        runtime.fiber = yield* Effect.gen(function* () {
          let outcome = yield* Deferred.await(firstClose);
          while (outcome === "reconnect" && !runtime.userStopped) {
            yield* Effect.sleep(
              Duration.millis(computeReconnectDelayMs(whatsappReconnectAttempt++)),
            );
            if (runtime.userStopped) break;
            const nextResult = yield* startWhatsAppSocket(() => {
              whatsappReconnectAttempt = 0;
            }).pipe(
              Effect.map((signal) => ({ ok: true as const, signal })),
              Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
            );
            if (!nextResult.ok) {
              yield* setChannelState("whatsapp", {
                state: "error",
                lastError: nextResult.error.message,
              });
              outcome = "reconnect";
              continue;
            }
            outcome = yield* Deferred.await(nextResult.signal);
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.void
              : setChannelState("whatsapp", {
                  state: "error",
                  lastError: errorMessage(cause),
                }),
          ),
          Effect.forkIn(serviceScope),
        );
        return;
      }
    }
  });

  const reconcileSettings = Effect.fn("ChannelGatewayService.reconcileSettings")(function* (
    settings: ServerSettingsData,
    expectedActionEpochs?: ReadonlyMap<MessagingGatewayChannel, number>,
  ) {
    const anyChannelEnabled =
      settings.messagingGateways.enabled &&
      CHANNELS.some((channel) => settings.messagingGateways[channel].enabled);
    if (!anyChannelEnabled) {
      for (const channel of CHANNELS) {
        yield* channelOpLocks.get(channel)!.withPermits(1)(
          Effect.gen(function* () {
            if (
              expectedActionEpochs !== undefined &&
              channelActionEpochs.get(channel) !== expectedActionEpochs.get(channel)
            ) {
              return;
            }
            const runtime = channelStates.get(channel)!;
            if (runtime.fiber !== null || runtime.state !== "disconnected") {
              yield* stopChannel(channel, { userStopped: false });
            }
            runtime.configKey = yield* buildChannelConfigKey(channel, settings);
          }),
        );
      }
      const stillAnyActive = CHANNELS.some((channel) => {
        const runtime = channelStates.get(channel)!;
        return runtime.fiber !== null || runtime.state !== "disconnected";
      });
      if (!stillAnyActive) {
        yield* stopQueueConsumers();
      }
      return;
    }

    yield* ensureQueueConsumersStarted();
    for (const channel of CHANNELS) {
      yield* channelOpLocks.get(channel)!.withPermits(1)(
        Effect.gen(function* () {
          if (
            expectedActionEpochs !== undefined &&
            channelActionEpochs.get(channel) !== expectedActionEpochs.get(channel)
          ) {
            return;
          }
          const shouldRun =
            settings.messagingGateways.enabled && settings.messagingGateways[channel].enabled;
          const runtime = channelStates.get(channel)!;
          const nextConfigKey = yield* buildChannelConfigKey(channel, settings);
          if (!shouldRun) {
            if (runtime.fiber !== null || runtime.state !== "disconnected") {
              yield* stopChannel(channel, { userStopped: false });
            }
            runtime.configKey = nextConfigKey;
            return;
          }
          if (runtime.userStopped && runtime.configKey === nextConfigKey) {
            return;
          }
          if (runtime.state === "error" && runtime.configKey === nextConfigKey) {
            return;
          }
          if (runtime.fiber === null || runtime.configKey !== nextConfigKey) {
            yield* connectChannel(channel, settings).pipe(Effect.ignore);
          }
        }),
      );
    }
  });

  const getStatus: ChannelGatewayService["Service"]["getStatus"] = Effect.gen(function* () {
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null) {
      return {
        channels: [],
        whatsappDriverInstalled,
      };
    }
    const channels = yield* Effect.forEach(CHANNELS, (channel) =>
      buildChannelStatus(channel, settings),
    );
    return {
      channels,
      whatsappDriverInstalled,
    };
  });

  const performAction: ChannelGatewayService["Service"]["performAction"] = Effect.fn(
    "ChannelGatewayService.performAction",
  )(function* (input) {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () => new MessagingGatewayError({ message: "Could not read server settings." }),
      ),
    );

    switch (input.action) {
      case "generate_pairing_code": {
        const nowMs = yield* Clock.currentTimeMillis;
        const code = generatePairingCode();
        pairingCodes.set(input.channel, {
          code,
          expiresAtMs: nowMs + PAIRING_CODE_TTL_MS,
        });
        const status = yield* buildChannelStatus(input.channel, settings);
        return {
          ok: true,
          message: `Generated pairing code ${code} (expires in 10 minutes).`,
          status,
        };
      }

      case "connect": {
        return yield* channelOpLocks.get(input.channel)!.withPermits(1)(
          Effect.gen(function* () {
            bumpChannelActionEpoch(input.channel);
            const runtime = channelStates.get(input.channel)!;
            runtime.userStopped = false;
            const gw = settings.messagingGateways;
            let effectiveSettings = settings;
            if (!gw.enabled || !gw[input.channel].enabled) {
              effectiveSettings = yield* serverSettings
                .updateSettings({
                  messagingGateways: {
                    ...gw,
                    enabled: true,
                    [input.channel]: {
                      ...gw[input.channel],
                      enabled: true,
                    },
                  },
                })
                .pipe(
                  Effect.mapError(
                    (cause) =>
                      new MessagingGatewayError({
                        message: `Failed to persist gateway settings: ${errorMessage(cause)}`,
                      }),
                  ),
                );
            }
            yield* connectChannel(input.channel, effectiveSettings);
            const status = yield* buildChannelStatus(input.channel, effectiveSettings);
            if (input.channel === "whatsapp" && status.state === "connecting") {
              return {
                ok: true,
                message: "Starting WhatsApp session: waiting for QR code...",
                status,
              };
            }
            return {
              ok: true,
              message: `Connected ${input.channel} gateway.`,
              status,
            };
          }),
        );
      }

      case "disconnect": {
        bumpChannelActionEpoch(input.channel);
        yield* stopChannel(input.channel, { userStopped: true });
        const status = yield* buildChannelStatus(input.channel, settings);
        return {
          ok: true,
          message: `Disconnected ${input.channel} gateway.`,
          status,
        };
      }

      case "logout": {
        bumpChannelActionEpoch(input.channel);
        if (input.channel === "whatsapp") {
          const activeSocket = whatsappSocket;
          channelStates.get("whatsapp")!.userStopped = true;
          if (activeSocket !== null) {
            yield* Effect.tryPromise({
              try: () => activeSocket.logout?.() ?? Promise.resolve(),
              catch: () => undefined,
            }).pipe(Effect.ignore);
          }
          yield* stopChannel("whatsapp", { userStopped: true });
          yield* fs.remove(whatsappAuthDir, { recursive: true }).pipe(Effect.ignore);
          yield* setChannelState("whatsapp", {
            state: "disconnected",
            accountLabel: null,
            qrCode: null,
            lastError: null,
          });
        } else {
          yield* stopChannel(input.channel, { userStopped: true });
          yield* setChannelState(input.channel, {
            state: "disconnected",
            accountLabel: null,
            qrCode: null,
            lastError: null,
          });
        }
        const status = yield* buildChannelStatus(input.channel, settings);
        return {
          ok: true,
          message: `Logged out of ${input.channel} gateway.`,
          status,
        };
      }
    }
  });

  const sendTestMessage: ChannelGatewayService["Service"]["sendTestMessage"] = Effect.fn(
    "ChannelGatewayService.sendTestMessage",
  )(function* (input) {
    yield* loadBindings();
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () => new MessagingGatewayError({ message: "Could not read server settings." }),
      ),
    );
    const targetId = resolveTargetConversationId({
      channel: input.channel,
      explicitId: input.targetId,
      settings,
    });
    if (targetId.length === 0) {
      return yield* new MessagingGatewayError({
        message: `No target conversation ID or allowlisted destination configured for ${input.channel}.`,
      });
    }

    const text = input.text?.trim() || "Orbis messaging gateway test.";
    yield* sendOutboundText({
      channel: input.channel,
      conversationId: targetId,
      text,
    });
    yield* setChannelState(input.channel, { lastVerifiedAt: yield* nowIso() });

    const status = yield* buildChannelStatus(input.channel, settings);
    return {
      ok: true,
      message: `Test message sent via ${input.channel}.`,
      status,
    };
  });

  const deliverMessage: ChannelGatewayService["Service"]["deliverMessage"] = Effect.fn(
    "ChannelGatewayService.deliverMessage",
  )(function* (input) {
    yield* loadBindings();
    const settingsResult = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => ({ ok: true as const, settings })),
      Effect.orElseSucceed(() => ({ ok: false as const })),
    );
    if (!settingsResult.ok) {
      return { delivered: false, error: "Could not read server settings." };
    }
    const settings = settingsResult.settings;

    const targetId = resolveTargetConversationId({
      channel: input.channel,
      explicitId: input.conversationId,
      threadId: input.threadId,
      settings,
    });
    if (targetId.length === 0) {
      return {
        delivered: false,
        error: `No target conversation ID or allowlisted destination configured for ${input.channel}.`,
      };
    }

    let textWithLink = input.text;
    if (input.threadId !== undefined && !textWithLink.includes("t3code://threads/")) {
      const deepLink = yield* buildThreadDeepLink(input.threadId);
      if (deepLink !== null) {
        textWithLink = `${textWithLink}\nOpen: ${deepLink}`;
      }
    }
    const redactedText = redactMemorySecrets(textWithLink);
    if (redactedText.length === 0) {
      return { delivered: true };
    }

    const gw = settings.messagingGateways;
    if (input.channel !== "whatsapp") {
      const tokenCheck = yield* resolveGatewaySecret(
        input.channel === "telegram"
          ? gw.telegram.botToken
          : input.channel === "discord"
            ? gw.discord.botToken
            : gw.slack.botToken,
      ).pipe(
        Effect.map((token) => ({ ok: true as const, empty: token.length === 0 })),
        Effect.catch((err) => Effect.succeed({ ok: false as const, error: err.message })),
      );
      if (!tokenCheck.ok) {
        return { delivered: false, error: tokenCheck.error };
      }
      if (tokenCheck.empty) {
        return {
          delivered: false,
          error: `${input.channel} bot token is not configured.`,
        };
      }
    }

    const runtime = channelStates.get(input.channel)!;
    const isDisconnected =
      runtime.state !== "connected" || (input.channel === "whatsapp" && whatsappSocket === null);

    if (isDisconnected) {
      yield* enqueueOutbox({
        channel: input.channel,
        conversationId: targetId,
        text: redactedText,
        threadId: input.threadId ?? null,
        attempts: 0,
      });
      return { delivered: false, queued: true };
    }

    const sendResult = yield* sendOutboundText({
      channel: input.channel,
      conversationId: targetId,
      text: redactedText,
      ...(input.inlineActions !== undefined && input.inlineActions.length > 0
        ? { inlineActions: input.inlineActions }
        : {}),
    }).pipe(
      Effect.as({ ok: true as const }),
      Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
    );

    if (sendResult.ok) {
      return { delivered: true };
    }

    if (transientErrors.has(sendResult.error)) {
      yield* enqueueOutbox({
        channel: input.channel,
        conversationId: targetId,
        text: redactedText,
        threadId: input.threadId ?? null,
        attempts: 1,
      });
      return { delivered: false, queued: true };
    }

    return { delivered: false, error: sendResult.error.message };
  });

  const executeRawHttp = Effect.fn("ChannelGatewayService.executeRawHttp")(function* (input: {
    readonly request: HttpClientRequest.HttpClientRequest;
    readonly secrets: ReadonlyArray<string>;
    readonly timeoutMs?: number | undefined;
  }): Effect.fn.Return<
    {
      readonly status: number;
      readonly json: unknown;
      readonly rawText: string;
    },
    MessagingGatewayError
  > {
    const timeoutMs = input.timeoutMs ?? MEDIA_UPLOAD_TIMEOUT_MS;
    const responseResult = yield* Effect.gen(function* () {
      const response = yield* httpClient.execute(input.request);
      const rawText = yield* response.text;
      return { status: response.status, rawText };
    }).pipe(
      Effect.timeoutOption(timeoutMs),
      Effect.mapError(
        (cause) =>
          new MessagingGatewayError({
            message: sanitizeGatewayError(errorMessage(cause), input.secrets),
          }),
      ),
    );
    if (Option.isNone(responseResult)) {
      return yield* new MessagingGatewayError({
        message: `Media upload timed out after ${timeoutMs}ms.`,
      });
    }
    const { status, rawText } = responseResult.value;
    const parsed =
      rawText.trim().length > 0 ? Option.getOrNull(decodeUnknownJsonOption(rawText)) : null;
    return { status, json: parsed, rawText };
  });

  const deliverMedia: ChannelGatewayService["Service"]["deliverMedia"] = Effect.fn(
    "ChannelGatewayService.deliverMedia",
  )(function* (input) {
    yield* loadBindings();
    const settingsResult = yield* serverSettings.getSettings.pipe(
      Effect.map((settings) => ({ ok: true as const, settings })),
      Effect.orElseSucceed(() => ({ ok: false as const })),
    );
    if (!settingsResult.ok) {
      return { delivered: false, error: "Could not read server settings." };
    }
    const settings = settingsResult.settings;
    const secrets = yield* resolveConfiguredSecrets(settings);

    const targetId = resolveTargetConversationId({
      channel: input.channel,
      explicitId: input.conversationId,
      threadId: input.threadId,
      settings,
    });
    if (targetId.length === 0) {
      return {
        delivered: false,
        error: `No target conversation ID or allowlisted destination configured for ${input.channel}.`,
      };
    }

    const runtime = channelStates.get(input.channel)!;
    if (
      runtime.state !== "connected" ||
      (input.channel === "whatsapp" && whatsappSocket === null)
    ) {
      return { delivered: false, error: `${input.channel} gateway is not connected.` };
    }

    const gw = settings.messagingGateways;
    const redactedCaption = input.caption ? redactMemorySecrets(input.caption).trim() : "";
    const defaultFileName =
      input.fileName?.trim() || (input.kind === "voice" ? "voice.ogg" : "image.png");
    const copyBytes = () => {
      const copy = new Uint8Array(input.bytes.byteLength);
      copy.set(input.bytes);
      return copy;
    };

    return yield* Effect.gen(function* () {
      switch (input.channel) {
        case "whatsapp": {
          const socket = whatsappSocket!;
          const targetJid = targetId.includes("@")
            ? targetId
            : `${normalizePhoneNumber(targetId)}@s.whatsapp.net`;
          if (targetJid === "@s.whatsapp.net") {
            return yield* new MessagingGatewayError({
              message: "Invalid WhatsApp recipient identifier.",
            });
          }
          const content: BaileysOutboundContent =
            input.kind === "voice"
              ? {
                  audio: Buffer.from(input.bytes),
                  mimetype: input.mimeType,
                  ptt: true,
                }
              : {
                  image: Buffer.from(input.bytes),
                  mimetype: input.mimeType,
                  ...(redactedCaption.length > 0 ? { caption: redactedCaption } : {}),
                };
          const sent = yield* Effect.tryPromise({
            try: () => socket.sendMessage(targetJid, content),
            catch: (cause) =>
              new MessagingGatewayError({
                message: `WhatsApp media send failed: ${errorMessage(cause)}`,
              }),
          });
          yield* recordSentWhatsAppId(sent?.key?.id);
          if (input.kind === "voice" && redactedCaption.length > 0) {
            const captionSent = yield* Effect.tryPromise({
              try: () => socket.sendMessage(targetJid, { text: redactedCaption }),
              catch: (cause) =>
                new MessagingGatewayError({
                  message: `WhatsApp caption send failed: ${errorMessage(cause)}`,
                }),
            });
            yield* recordSentWhatsAppId(captionSent?.key?.id);
          }
          return { delivered: true as const };
        }

        case "telegram": {
          const token = yield* resolveGatewaySecret(gw.telegram.botToken);
          if (token.length === 0) {
            return yield* new MessagingGatewayError({
              message: "Telegram bot token is not configured.",
            });
          }
          const target = parseTelegramConversationTarget(targetId);
          const endpoint = input.kind === "voice" ? "sendVoice" : "sendPhoto";
          const safeUrl = validateChannelOutboundUrl(
            `https://api.telegram.org/bot${token}/${endpoint}`,
            "telegram",
          );
          if (safeUrl === null) {
            return yield* new MessagingGatewayError({
              message: "Invalid Telegram media upload URL.",
            });
          }
          const form = new FormData();
          form.set("chat_id", target.chatId);
          if (target.messageThreadId !== undefined) {
            form.set("message_thread_id", String(target.messageThreadId));
          }
          if (input.replyToMessageId !== undefined && input.replyToMessageId.trim().length > 0) {
            form.set("reply_to_message_id", input.replyToMessageId.trim());
          }
          if (redactedCaption.length > 0) {
            form.set("caption", redactedCaption.slice(0, 1024));
          }
          form.set(
            input.kind === "voice" ? "voice" : "photo",
            new Blob([copyBytes()], { type: input.mimeType }),
            defaultFileName,
          );
          const res = yield* executeRawHttp({
            request: HttpClientRequest.post(safeUrl).pipe(HttpClientRequest.bodyFormData(form)),
            secrets,
          });
          const body = res.json as { readonly ok?: boolean; readonly description?: string } | null;
          if (res.status < 200 || res.status >= 300 || body?.ok === false) {
            return yield* new MessagingGatewayError({
              message: sanitizeGatewayError(
                body?.description ?? `Telegram HTTP ${res.status}`,
                secrets,
              ),
            });
          }
          return { delivered: true as const };
        }

        case "discord": {
          const token = yield* resolveGatewaySecret(gw.discord.botToken);
          if (token.length === 0) {
            return yield* new MessagingGatewayError({
              message: "Discord bot token is not configured.",
            });
          }
          const safeUrl = validateChannelOutboundUrl(
            `https://discord.com/api/v10/channels/${encodeURIComponent(targetId)}/messages`,
            "discord",
          );
          if (safeUrl === null) {
            return yield* new MessagingGatewayError({
              message: "Invalid Discord media upload URL.",
            });
          }
          const payloadObj: Record<string, unknown> = {
            ...(redactedCaption.length > 0 ? { content: redactedCaption.slice(0, 2000) } : {}),
            ...(input.replyToMessageId !== undefined && input.replyToMessageId.trim().length > 0
              ? { message_reference: { message_id: input.replyToMessageId.trim() } }
              : {}),
          };
          const payloadJson = yield* encodeUnknownJson(payloadObj).pipe(
            Effect.mapError(
              (cause) =>
                new MessagingGatewayError({
                  message: sanitizeGatewayError(errorMessage(cause), secrets),
                }),
            ),
          );
          const form = new FormData();
          form.set("payload_json", payloadJson);
          form.set("files[0]", new Blob([copyBytes()], { type: input.mimeType }), defaultFileName);
          const res = yield* executeRawHttp({
            request: HttpClientRequest.post(safeUrl).pipe(
              HttpClientRequest.setHeaders({ Authorization: `Bot ${token}` }),
              HttpClientRequest.bodyFormData(form),
            ),
            secrets,
          });
          const body = res.json as { readonly message?: string } | null;
          if (res.status < 200 || res.status >= 300) {
            return yield* new MessagingGatewayError({
              message: sanitizeGatewayError(body?.message ?? `Discord HTTP ${res.status}`, secrets),
            });
          }
          return { delivered: true as const };
        }

        case "slack": {
          const token = yield* resolveGatewaySecret(gw.slack.botToken);
          if (token.length === 0) {
            return yield* new MessagingGatewayError({
              message: "Slack bot token is not configured.",
            });
          }
          const target = parseSlackConversationTarget(targetId);
          const step1 = yield* executeRawHttp({
            request: HttpClientRequest.post(
              "https://slack.com/api/files.getUploadURLExternal",
            ).pipe(
              HttpClientRequest.setHeaders({ Authorization: `Bearer ${token}` }),
              HttpClientRequest.bodyUrlParams({
                filename: defaultFileName,
                length: String(input.bytes.byteLength),
              }),
            ),
            secrets,
          });
          const step1Body = step1.json as {
            readonly ok?: boolean;
            readonly upload_url?: string;
            readonly file_id?: string;
            readonly error?: string;
          } | null;
          if (
            step1.status < 200 ||
            step1.status >= 300 ||
            step1Body?.ok === false ||
            typeof step1Body?.upload_url !== "string" ||
            typeof step1Body?.file_id !== "string"
          ) {
            return yield* new MessagingGatewayError({
              message: sanitizeGatewayError(
                step1Body?.error ?? `Slack files.getUploadURLExternal HTTP ${step1.status}`,
                secrets,
              ),
            });
          }
          const safeUploadUrl = validateChannelOutboundUrl(step1Body.upload_url, "slack");
          if (safeUploadUrl === null) {
            return yield* new MessagingGatewayError({
              message: "Refusing Slack media upload to an unsupported URL.",
            });
          }
          const step2 = yield* executeRawHttp({
            request: HttpClientRequest.post(safeUploadUrl).pipe(
              HttpClientRequest.bodyUint8Array(input.bytes, input.mimeType),
            ),
            secrets,
          });
          if (step2.status < 200 || step2.status >= 300) {
            return yield* new MessagingGatewayError({
              message: `Slack binary upload failed (HTTP ${step2.status}).`,
            });
          }
          const step3 = yield* executeJsonHttp({
            method: "POST",
            url: "https://slack.com/api/files.completeUploadExternal",
            headers: { Authorization: `Bearer ${token}` },
            body: {
              files: [{ id: step1Body.file_id, title: defaultFileName }],
              channel_id: target.channel,
              ...(target.threadTs !== undefined ? { thread_ts: target.threadTs } : {}),
              ...(redactedCaption.length > 0 ? { initial_comment: redactedCaption } : {}),
            },
            secrets,
          });
          const step3Body = step3.json as { readonly ok?: boolean; readonly error?: string } | null;
          if (step3.status < 200 || step3.status >= 300 || step3Body?.ok === false) {
            return yield* new MessagingGatewayError({
              message: sanitizeGatewayError(
                step3Body?.error ?? `Slack files.completeUploadExternal HTTP ${step3.status}`,
                secrets,
              ),
            });
          }
          return { delivered: true as const };
        }
      }
    }).pipe(
      Effect.catch((error) => Effect.succeed({ delivered: false as const, error: error.message })),
    );
  });

  const resolveOriginForThread: ChannelGatewayService["Service"]["resolveOriginForThread"] =
    Effect.fn("ChannelGatewayService.resolveOriginForThread")(function* (threadId) {
      return yield* bindingsLock.withPermits(1)(
        Effect.gen(function* () {
          yield* loadBindings();
          const direct = threadOrigins.get(threadId);
          if (direct !== undefined) {
            return direct;
          }
          for (const binding of bindings.values()) {
            if (
              binding.threadId === threadId ||
              binding.recentThreads?.some((entry) => entry.threadId === threadId)
            ) {
              return {
                channel: binding.channel,
                conversationId: binding.conversationId,
              };
            }
          }
          return null;
        }),
      );
    });

  const startRuntime: ChannelGatewayService["Service"]["startRuntime"] = Effect.gen(function* () {
    const initialSettings = yield* serverSettings.getSettings.pipe(
      Effect.orElseSucceed(() => null),
    );
    const anyInitialChannelEnabled =
      initialSettings !== null &&
      initialSettings.messagingGateways.enabled &&
      CHANNELS.some((channel) => initialSettings.messagingGateways[channel].enabled);
    if (anyInitialChannelEnabled) {
      yield* loadBindings();
    }

    const milestoneEvents = yield* milestoneHub.subscribe({
      types: ["thread.run_settled", "thread.needs_input", "thread.input_resolved"],
    });

    yield* milestoneEvents.pipe(
      Stream.runForEach(
        Effect.fnUntraced(function* (event) {
          if (event.threadId === null) return;
          const threadId = event.threadId;

          if (event.type === "thread.input_resolved") {
            if (pendingRequestByThread.get(threadId) === event.requestId) {
              pendingRequestByThread.delete(threadId);
            }
            threadByPendingRequest.delete(event.requestId);
            return;
          }

          yield* loadBindings();

          if (event.type === "thread.needs_input") {
            if (event.kind !== "approval") return;
            pendingRequestByThread.set(threadId, event.requestId);
            threadByPendingRequest.set(event.requestId, threadId);

            const matching = [...bindings.values()].filter(
              (binding) => binding.threadId === threadId,
            );
            if (matching.length === 0) return;

            const details =
              bridge.getPendingRequestDetails !== undefined
                ? yield* bridge
                    .getPendingRequestDetails({ threadId, requestId: event.requestId })
                    .pipe(Effect.orElseSucceed(() => null))
                : null;
            const hasInspectable =
              details !== null &&
              Boolean(
                details.command?.trim() ||
                details.detail?.trim() ||
                details.path?.trim() ||
                details.reason?.trim() ||
                details.pushHooks,
              );
            const assessment = hasInspectable
              ? classifyApprovalRisk({
                  command: details.command,
                  detail: details.detail ?? details.path ?? details.reason,
                  requestKind: details.requestKind,
                  pushHooks: details.pushHooks,
                })
              : { level: "medium" as const, reasons: [] as ReadonlyArray<string> };

            const summaryLines = [
              `Thread ${threadId} is waiting for tool approval.`,
              ...(details?.command ? [`Command: ${details.command}`] : []),
              ...(details?.path ? [`Path: ${details.path}`] : []),
              ...(details?.detail &&
              details.detail !== details.command &&
              details.detail !== details.path
                ? [`Detail: ${details.detail}`]
                : []),
              ...(assessment.reasons.length > 0
                ? [`Risk reasons: ${assessment.reasons.join("; ")}`]
                : []),
            ];

            for (const binding of matching) {
              const supportsButtons =
                binding.channel === "telegram" ||
                binding.channel === "discord" ||
                binding.channel === "slack";
              const prompt = formatGatewayApprovalPrompt({
                title: event.actor.label
                  ? `Approval required (${event.actor.label})`
                  : "Approval required",
                summary: summaryLines.join("\n"),
                riskLevel: assessment.level,
                requestId: event.requestId,
                supportsButtons,
              });
              const delivery = yield* deliverMessage({
                channel: binding.channel,
                conversationId: binding.conversationId,
                text: prompt,
                ...(supportsButtons
                  ? {
                      inlineActions: [
                        { label: "Approve", callbackData: `approve:${event.requestId}` },
                        { label: "Deny", callbackData: `deny:${event.requestId}` },
                      ],
                    }
                  : {}),
              });
              if (!delivery.delivered && !delivery.queued && delivery.error) {
                yield* Effect.logWarning("Failed to deliver approval prompt", {
                  channel: binding.channel,
                  reason: delivery.error,
                });
              }
            }
            return;
          }

          if (event.type === "thread.run_settled") {
            const stoppedStreams = yield* stopActiveRunsForThread(threadId);
            const pendingVoicePref = pendingVoiceReplyByThread.get(threadId);
            pendingVoiceReplyByThread.delete(threadId);
            const matching = [...bindings.values()].filter(
              (binding) => binding.threadId === threadId,
            );
            if (matching.length === 0) return;

            const replyText = yield* bridge
              .readLatestAssistantReply({ threadId, runId: event.runId })
              .pipe(Effect.orElseSucceed(() => null));
            let rawMessage: string | null =
              replyText !== null && replyText.trim().length > 0 ? replyText : null;
            if (event.outcome !== "completed") {
              const failureDetail =
                bridge.readRunFailureDetail !== undefined
                  ? yield* bridge
                      .readRunFailureDetail({ threadId, runId: event.runId })
                      .pipe(Effect.orElseSucceed(() => null))
                  : null;
              const trimmedDetail = failureDetail?.trim() ?? "";
              if (rawMessage === null) {
                rawMessage =
                  trimmedDetail.length > 0
                    ? `Run ended (${event.outcome}): ${trimmedDetail}`
                    : `Run ended (${event.outcome}).`;
              } else if (trimmedDetail.length > 0) {
                rawMessage = `${rawMessage}\n\n[Run ${event.outcome}: ${trimmedDetail}]`;
              }
            }
            if (rawMessage === null) return;
            const message = redactMemorySecrets(rawMessage);
            const settledSettings = yield* serverSettings.getSettings.pipe(
              Effect.orElseSucceed(() => null),
            );
            const nowMs = yield* Clock.currentTimeMillis;

            for (const binding of matching) {
              const streamState = stoppedStreams?.get(
                bindingMapKey(binding.channel, binding.conversationId),
              );
              const preferVoice =
                event.outcome === "completed" &&
                (streamState?.preferVoiceReply ??
                  pendingVoicePref ??
                  settledSettings?.messagingGateways.voiceReplyMode === "always-voice");

              if (preferVoice && settledSettings !== null) {
                const voiceDelivered = yield* tryDeliverVoiceReply({
                  channel: binding.channel,
                  conversationId: binding.conversationId,
                  text: message,
                  settings: settledSettings,
                });
                if (voiceDelivered) {
                  continue;
                }
              }

              const canEditFinal =
                streamState !== undefined &&
                streamState.editsMade > 0 &&
                streamState.placeholderMessageId !== null &&
                (binding.channel === "telegram" ||
                  binding.channel === "discord" ||
                  binding.channel === "slack") &&
                message.length <= CHANNEL_MAX_CHARS[binding.channel] &&
                settledSettings !== null &&
                channelStates.get(binding.channel)?.state === "connected" &&
                streamState.retryAfterUntilMs <= nowMs;

              if (canEditFinal) {
                const edited = yield* editChannelMessage({
                  channel: binding.channel,
                  conversationId: binding.conversationId,
                  messageId: streamState.placeholderMessageId!,
                  placeholderChannelId: streamState.placeholderChannelId,
                  text: message,
                  settings: settledSettings,
                });
                if (edited.ok) {
                  continue;
                }
              }

              const delivery = yield* deliverMessage({
                channel: binding.channel,
                conversationId: binding.conversationId,
                text: message,
              });
              if (!delivery.delivered && !delivery.queued && delivery.error) {
                yield* Effect.logWarning("Failed to deliver run settled reply", {
                  channel: binding.channel,
                  reason: delivery.error,
                });
              }
            }
          }
        }),
      ),
      Effect.forkScoped,
    );

    const domainEventsStream =
      options.domainEvents ??
      (Option.isSome(threadsOpt)
        ? Stream.unwrap(
            Effect.try({
              try: () => threadsOpt.value.streamDomainEvents,
              catch: (cause) =>
                new MessagingGatewayError({
                  message: cause instanceof Error ? cause.message : String(cause),
                }),
            }).pipe(Effect.orElseSucceed(() => Stream.empty)),
          )
        : Stream.empty);

    yield* domainEventsStream.pipe(
      Stream.runForEach((event) => handleDomainProgressEvent(event).pipe(Effect.ignoreCause)),
      Effect.ignoreCause,
      Effect.forkScoped,
    );

    const settingsChanges = yield* serverSettings.subscribeChanges;
    yield* settingsChanges.pipe(
      Stream.runForEach((settings) => reconcileSettings(settings)),
      Effect.forkScoped,
    );

    if (initialSettings !== null) {
      const startupEpochSnapshot = new Map(channelActionEpochs);
      yield* serverSettings.getSettings.pipe(
        Effect.flatMap((latestSettings) => reconcileSettings(latestSettings, startupEpochSnapshot)),
        Effect.ignore,
        Effect.forkIn(serviceScope),
      );
    }
  }).pipe(Effect.withSpan("ChannelGatewayService.startRuntime"));

  const sendWhatsAppReply: ChannelGatewayService["Service"]["sendWhatsAppReply"] = Effect.fn(
    "ChannelGatewayService.sendWhatsAppReply",
  )(function* (jid, text, replyOptions) {
    const runtime = channelStates.get("whatsapp")!;
    if (runtime.state !== "connected" || whatsappSocket === null) {
      return { delivered: false, error: "WhatsApp gateway is not connected." };
    }
    const targetJid = jid.includes("@") ? jid : `${normalizePhoneNumber(jid)}@s.whatsapp.net`;
    if (targetJid === "@s.whatsapp.net") {
      return { delivered: false, error: "Invalid WhatsApp recipient identifier." };
    }
    const redactedText = redactMemorySecrets(text).trim();
    if (redactedText.length === 0) {
      return { delivered: true };
    }
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (replyOptions?.asVoice === true && settings !== null) {
      const voiceDelivered = yield* tryDeliverVoiceReply({
        channel: "whatsapp",
        conversationId: targetJid,
        text: redactedText,
        settings,
      });
      if (voiceDelivered) {
        return { delivered: true };
      }
    }
    yield* sendWhatsAppPresence(targetJid, "paused").pipe(
      Effect.timeoutOption(Duration.millis(500)),
      Effect.ignoreCause,
    );
    return yield* sendOutboundText({
      channel: "whatsapp",
      conversationId: targetJid,
      text: redactedText,
    }).pipe(
      Effect.as({ delivered: true as const }),
      Effect.catch((error) => Effect.succeed({ delivered: false as const, error: error.message })),
    );
  });

  const sendWhatsAppTyping: ChannelGatewayService["Service"]["sendWhatsAppTyping"] = Effect.fn(
    "ChannelGatewayService.sendWhatsAppTyping",
  )(function* (jid) {
    yield* sendWhatsAppPresence(jid, "typing").pipe(
      Effect.timeoutOption(Duration.millis(500)),
      Effect.ignoreCause,
    );
  });

  const sendWhatsAppSelfNotification: ChannelGatewayService["Service"]["sendWhatsAppSelfNotification"] =
    Effect.fn("ChannelGatewayService.sendWhatsAppSelfNotification")(function* (text) {
      const runtime = channelStates.get("whatsapp")!;
      if (runtime.state !== "connected" || whatsappSocket === null) {
        return;
      }
      const ownDigits = normalizePhoneNumber(whatsappSocket.user?.id ?? "");
      if (ownDigits.length === 0) {
        return;
      }
      const selfJid = `${ownDigits}@s.whatsapp.net`;
      yield* sendOutboundText({
        channel: "whatsapp",
        conversationId: selfJid,
        text,
      }).pipe(Effect.ignoreCause);
    });

  return ChannelGatewayService.of({
    getStatus,
    performAction,
    sendTestMessage,
    startRuntime,
    deliverMessage,
    deliverMedia,
    resolveOriginForThread,
    sendWhatsAppReply,
    sendWhatsAppTyping,
    sendWhatsAppSelfNotification,
  });
});

const layerWithoutHttpClient = Layer.effect(ChannelGatewayService, makeWithOptions());

export const layer = layerWithoutHttpClient.pipe(
  Layer.provide(VerificationRunner.layerWithoutHttpClient),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(EffectNodeCrypto.layer),
);

export const makeLayerForTest = (options: ChannelGatewayTestOptions = {}) =>
  Layer.effect(ChannelGatewayService, makeWithOptions(options)).pipe(
    Layer.provide(EffectNodeCrypto.layer),
  );
