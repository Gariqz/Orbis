import {
  CommandId,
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
  ProjectId,
  type RunId,
  RuntimeRequestId,
  type ServerSettings as ServerSettingsData,
  settingsSecretLiteral,
  ThreadId,
} from "@t3tools/contracts";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  chunkOutboundMessage,
  formatGatewayApprovalPrompt,
  generatePairingCode,
  type GatewaySenderIdentity,
  isSenderAllowed,
  normalizePhoneNumber,
  parseGatewayIncomingCommand,
} from "@t3tools/shared/messagingGateways";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { fromJsonStringPretty } from "@t3tools/shared/schemaJson";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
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
import * as Stream from "effect/Stream";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";

import * as ServerConfig from "../config.ts";
import * as MilestoneHub from "../milestones/MilestoneHub.ts";
import * as ProjectStoreV2 from "../orchestration-v2/ProjectStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SelfImprovingMemoryService from "./SelfImprovingMemoryService.ts";

const CHANNELS: ReadonlyArray<MessagingGatewayChannel> = [
  "telegram",
  "discord",
  "slack",
  "whatsapp",
];

const PAIRING_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_TRACKED_OUTBOUND_IDS = 500;
const MAX_DEDUPED_INCOMING_IDS = 250;
const HTTP_TIMEOUT_MS = 10_000;
const TELEGRAM_POLL_TIMEOUT_MS = 35_000;
const RECONNECT_DELAY_MS = 2_000;
const TELEGRAM_ALLOWED_UPDATES_PARAM = encodeURIComponent('["message","callback_query"]');

const decodeUnknownJsonOption = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJsonSync = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJsonPretty = Schema.encodeUnknownEffect(fromJsonStringPretty(Schema.Unknown));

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

export interface BaileysIncomingMessage {
  readonly key?:
    | {
        readonly id?: string | null | undefined;
        readonly remoteJid?: string | null | undefined;
        readonly remoteJidAlt?: string | null | undefined;
        readonly fromMe?: boolean | null | undefined;
      }
    | undefined;
  readonly message?:
    | {
        readonly conversation?: string | null | undefined;
        readonly extendedTextMessage?:
          | { readonly text?: string | null | undefined }
          | null
          | undefined;
      }
    | null
    | undefined;
}

export interface BaileysMessagesUpsert {
  readonly type: string;
  readonly messages: ReadonlyArray<BaileysIncomingMessage>;
}

export interface BaileysSocketLike {
  readonly user?: { readonly id?: string; readonly name?: string } | undefined;
  readonly ev: {
    on(event: "connection.update", listener: (update: BaileysConnectionUpdate) => void): void;
    on(event: "creds.update", listener: () => void): void;
    on(event: "messages.upsert", listener: (upsert: BaileysMessagesUpsert) => void): void;
  };
  sendMessage(
    jid: string,
    content: { readonly text: string },
  ): Promise<
    { readonly key?: { readonly id?: string | null | undefined } | undefined } | undefined
  >;
  logout?(msg?: string): Promise<void>;
  end?(error?: Error | undefined): Promise<void> | void;
}

export interface BaileysModuleLike {
  readonly default?: (config: unknown) => BaileysSocketLike;
  readonly makeWASocket?: (config: unknown) => BaileysSocketLike;
  readonly useMultiFileAuthState: (folder: string) => Promise<{
    readonly state: unknown;
    readonly saveCreds: () => Promise<void>;
  }>;
  readonly DisconnectReason?: {
    readonly loggedOut?: number;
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
  }) => Effect.Effect<{ readonly runId: RunId | null }, MessagingGatewayError>;
  readonly launchThread: (input: {
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    readonly text: string;
    readonly title: string;
    readonly settings: ServerSettingsData;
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
}

export interface ChannelGatewayTestOptions {
  readonly whatsappLoader?: WhatsAppLoader | undefined;
  readonly webSocketFactory?: GatewayWebSocketFactory | undefined;
  readonly bridge?: BridgeDispatcher | undefined;
  readonly hooks?: GatewayBridgeHooks | undefined;
  readonly whatsappDriverInstalled?: boolean | undefined;
}

interface ConversationBinding {
  readonly channel: MessagingGatewayChannel;
  readonly conversationId: string;
  readonly projectId: ProjectId | null;
  readonly threadId: ThreadId | null;
  readonly updatedAt: string;
}

interface ChannelRuntimeState {
  state: MessagingGatewayConnectionState;
  accountLabel: string | null;
  qrCode: string | null;
  lastError: string | null;
  updatedAt: string;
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
      readonly kind: "channel_state";
      readonly channel: MessagingGatewayChannel;
      readonly state: MessagingGatewayConnectionState;
      readonly accountLabel?: string | null | undefined;
      readonly qrCode?: string | null | undefined;
      readonly lastError?: string | null | undefined;
    };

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

function configuredSecrets(settings: ServerSettingsData): ReadonlyArray<string> {
  const gw = settings.messagingGateways;
  return [
    settingsSecretLiteral(gw.telegram.botToken),
    settingsSecretLiteral(gw.discord.botToken),
    settingsSecretLiteral(gw.slack.botToken),
    settingsSecretLiteral(gw.slack.appToken),
  ];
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

function buildChannelConfigKey(
  channel: MessagingGatewayChannel,
  settings: ServerSettingsData,
): string {
  const gw = settings.messagingGateways;
  switch (channel) {
    case "telegram":
      return `${gw.enabled}:${gw.telegram.enabled}:${settingsSecretLiteral(gw.telegram.botToken)}`;
    case "discord":
      return `${gw.enabled}:${gw.discord.enabled}:${settingsSecretLiteral(gw.discord.botToken)}`;
    case "slack":
      return `${gw.enabled}:${gw.slack.enabled}:${settingsSecretLiteral(gw.slack.botToken)}:${settingsSecretLiteral(gw.slack.appToken)}`;
    case "whatsapp":
      return `${gw.enabled}:${gw.whatsapp.enabled}`;
  }
}

function trackBoundedSet(set: Set<string>, value: string, maxSize: number): void {
  if (set.has(value)) return;
  if (set.size >= maxSize) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(value);
}

function formatThreadTitle(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? "";
  if (firstLine.length === 0) return "Remote chat";
  return firstLine.length > 80 ? `${firstLine.slice(0, 77)}...` : firstLine;
}

function makeProductionBridge(input: {
  readonly threadsOpt: Option.Option<ThreadManagementService.ThreadManagementService["Service"]>;
  readonly launchesOpt: Option.Option<ThreadLaunchService.ThreadLaunchService["Service"]>;
  readonly projectsOpt: Option.Option<ProjectStoreV2.ProjectStoreV2["Service"]>;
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
      const token = yield* input.nextUuid;
      const result = yield* threads
        .sendToThread({
          projectId: sendInput.projectId,
          commandId: CommandId.make(`gateway-send:${token}`),
          threadId: sendInput.threadId,
          messageId: MessageId.make(`gateway-msg:${token}`),
          text: sendInput.text,
          attachments: [],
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
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId: MessageId.make(`gateway-msg:${token}`),
            text: launchInput.text,
            attachments: [],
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
        if (matchingRun !== undefined) return matchingRun.text;
        const latest = records.messages.findLast(
          (message) => message.role === "assistant" && message.text.trim().length > 0,
        );
        return latest?.text ?? null;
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

  const bridge =
    options.bridge ??
    makeProductionBridge({
      threadsOpt,
      launchesOpt,
      projectsOpt,
      nextUuid,
    });
  const whatsappLoader = options.whatsappLoader ?? defaultWhatsAppLoader;
  const webSocketFactory = options.webSocketFactory ?? createDefaultWebSocket;
  const whatsappDriverInstalled = options.whatsappDriverInstalled ?? true;

  const serviceScope = yield* Scope.make();
  yield* Effect.addFinalizer(() => Scope.close(serviceScope, Exit.void));

  const gatewaysDir = path.join(serverConfig.stateDir, "gateways");
  const bindingsPath = path.join(gatewaysDir, "bindings.json");
  const whatsappAuthDir = path.join(gatewaysDir, "whatsapp-auth");

  const bindings = new Map<string, ConversationBinding>();
  const bindingsLock = yield* Semaphore.make(1);
  const pairingCodes = new Map<MessagingGatewayChannel, ActivePairingCode>();
  const pendingRequestByThread = new Map<ThreadId, RuntimeRequestId>();
  const threadByPendingRequest = new Map<RuntimeRequestId, ThreadId>();
  const sentWhatsAppIds = new Set<string>();
  const seenSlackEventIds = new Set<string>();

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
        userStopped: false,
        configKey: "",
        fiber: null,
        closeHandle: null,
      },
    ]),
  );

  let whatsappSocket: BaileysSocketLike | null = null;
  let bindingsLoaded = false;

  const eventQueue = yield* Queue.unbounded<GatewayQueueEvent>();

  const nowIso = Effect.fnUntraced(function* () {
    return DateTime.formatIso(yield* DateTime.now);
  });

  const loadBindings = Effect.fn("ChannelGatewayService.loadBindings")(function* () {
    if (bindingsLoaded) return;
    bindingsLoaded = true;
    const exists = yield* fs.exists(bindingsPath).pipe(Effect.orElseSucceed(() => false));
    if (!exists) return;
    const raw = yield* fs.readFileString(bindingsPath).pipe(Effect.orElseSucceed(() => ""));
    if (raw.trim().length === 0) return;
    const parsedOpt = decodeUnknownJsonOption(raw);
    if (Option.isNone(parsedOpt) || !Array.isArray(parsedOpt.value)) return;
    for (const entry of parsedOpt.value) {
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
        bindings.set(bindingMapKey(record.channel, record.conversationId), {
          channel: record.channel,
          conversationId: record.conversationId,
          projectId: typeof record.projectId === "string" ? ProjectId.make(record.projectId) : null,
          threadId: typeof record.threadId === "string" ? ThreadId.make(record.threadId) : null,
          updatedAt: typeof record.updatedAt === "string" ? record.updatedAt : initialIso,
        });
      }
    }
  });

  const saveBindings = Effect.fn("ChannelGatewayService.saveBindings")(function* () {
    const payload = yield* encodeUnknownJsonPretty([...bindings.values()]).pipe(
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
  ) {
    yield* bindingsLock.withPermits(1)(
      Effect.gen(function* () {
        yield* loadBindings();
        bindings.set(bindingMapKey(binding.channel, binding.conversationId), binding);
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
    },
  ) {
    const current = channelStates.get(channel)!;
    if (patch.state !== undefined) current.state = patch.state;
    if (patch.accountLabel !== undefined) current.accountLabel = patch.accountLabel;
    if (patch.qrCode !== undefined) current.qrCode = patch.qrCode;
    if (patch.lastError !== undefined) current.lastError = patch.lastError;
    current.updatedAt = yield* nowIso();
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
    };
  });

  const executeJsonHttp = Effect.fn("ChannelGatewayService.executeJsonHttp")(function* (input: {
    readonly method: "GET" | "POST";
    readonly url: string;
    readonly headers?: Readonly<Record<string, string>> | undefined;
    readonly body?: unknown;
    readonly timeoutMs?: number | undefined;
    readonly secrets: ReadonlyArray<string>;
  }): Effect.fn.Return<
    { readonly status: number; readonly json: unknown; readonly rawText: string },
    MessagingGatewayError
  > {
    let request =
      input.method === "GET" ? HttpClientRequest.get(input.url) : HttpClientRequest.post(input.url);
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
      return { status: response.status, rawText };
    }).pipe(
      Effect.timeoutOption(timeoutMs),
      Effect.mapError((cause) => {
        const message = sanitizeGatewayError(errorMessage(cause), input.secrets);
        return new MessagingGatewayError({ message });
      }),
    );

    if (Option.isNone(responseResult)) {
      return yield* new MessagingGatewayError({
        message: `Request timed out after ${timeoutMs}ms.`,
      });
    }

    const { status, rawText } = responseResult.value;
    const parsed =
      rawText.trim().length > 0 ? Option.getOrNull(decodeUnknownJsonOption(rawText)) : null;
    return { status, json: parsed, rawText };
  });

  const sendChannelChunk = Effect.fn("ChannelGatewayService.sendChannelChunk")(function* (input: {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly text: string;
    readonly settings: ServerSettingsData;
    readonly approvalRequestId?: RuntimeRequestId | undefined;
  }): Effect.fn.Return<void, MessagingGatewayError> {
    const secrets = configuredSecrets(input.settings);
    const gw = input.settings.messagingGateways;

    switch (input.channel) {
      case "telegram": {
        const token = settingsSecretLiteral(gw.telegram.botToken).trim();
        if (token.length === 0) {
          return yield* new MessagingGatewayError({
            message: "Telegram bot token is not configured.",
          });
        }
        const payload: Record<string, unknown> = {
          chat_id: input.conversationId,
          text: input.text,
        };
        if (input.approvalRequestId !== undefined) {
          payload.reply_markup = {
            inline_keyboard: [
              [
                { text: "Approve", callback_data: `approve:${input.approvalRequestId}` },
                { text: "Deny", callback_data: `deny:${input.approvalRequestId}` },
              ],
            ],
          };
        }
        const res = yield* executeJsonHttp({
          method: "POST",
          url: `https://api.telegram.org/bot${token}/sendMessage`,
          body: payload,
          secrets,
        });
        const body = res.json as { readonly ok?: boolean; readonly description?: string } | null;
        if (res.status < 200 || res.status >= 300 || body?.ok === false) {
          const detail = sanitizeGatewayError(
            body?.description ?? `Telegram HTTP ${res.status}`,
            secrets,
          );
          return yield* new MessagingGatewayError({ message: detail });
        }
        return;
      }

      case "discord": {
        const token = settingsSecretLiteral(gw.discord.botToken).trim();
        if (token.length === 0) {
          return yield* new MessagingGatewayError({
            message: "Discord bot token is not configured.",
          });
        }
        const payload: Record<string, unknown> = {
          content: input.text,
        };
        if (input.approvalRequestId !== undefined) {
          payload.components = [
            {
              type: 1,
              components: [
                {
                  type: 2,
                  style: 3,
                  label: "Approve",
                  custom_id: `approve:${input.approvalRequestId}`,
                },
                {
                  type: 2,
                  style: 4,
                  label: "Deny",
                  custom_id: `deny:${input.approvalRequestId}`,
                },
              ],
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
        if (res.status < 200 || res.status >= 300) {
          const body = res.json as { readonly message?: string } | null;
          return yield* new MessagingGatewayError({
            message: sanitizeGatewayError(body?.message ?? `Discord HTTP ${res.status}`, secrets),
          });
        }
        return;
      }

      case "slack": {
        const token = settingsSecretLiteral(gw.slack.botToken).trim();
        if (token.length === 0) {
          return yield* new MessagingGatewayError({
            message: "Slack bot token is not configured.",
          });
        }
        const res = yield* executeJsonHttp({
          method: "POST",
          url: "https://slack.com/api/chat.postMessage",
          headers: { Authorization: `Bearer ${token}` },
          body: { channel: input.conversationId, text: input.text },
          secrets,
        });
        const body = res.json as { readonly ok?: boolean; readonly error?: string } | null;
        if (res.status < 200 || res.status >= 300 || body?.ok === false) {
          return yield* new MessagingGatewayError({
            message: sanitizeGatewayError(body?.error ?? `Slack HTTP ${res.status}`, secrets),
          });
        }
        return;
      }

      case "whatsapp": {
        if (whatsappSocket === null) {
          return yield* new MessagingGatewayError({
            message: "WhatsApp socket is not connected.",
          });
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
          catch: (cause) =>
            new MessagingGatewayError({
              message: `WhatsApp send failed: ${errorMessage(cause)}`,
            }),
        });
        const sentId = sent?.key?.id;
        // Track before returning so a synchronous or immediate self-chat upsert echo is ignored.
        if (typeof sentId === "string" && sentId.length > 0) {
          trackBoundedSet(sentWhatsAppIds, sentId, MAX_TRACKED_OUTBOUND_IDS);
        }
        return;
      }
    }
  });

  const sendOutboundText = Effect.fn("ChannelGatewayService.sendOutboundText")(function* (input: {
    readonly channel: MessagingGatewayChannel;
    readonly conversationId: string;
    readonly text: string;
    readonly approvalRequestId?: RuntimeRequestId | undefined;
  }): Effect.fn.Return<void, MessagingGatewayError> {
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        () => new MessagingGatewayError({ message: "Could not read server settings." }),
      ),
    );
    const chunks = chunkOutboundMessage(input.text, CHANNEL_MAX_CHARS[input.channel]);
    for (let index = 0; index < chunks.length; index += 1) {
      const isLast = index === chunks.length - 1;
      yield* sendChannelChunk({
        channel: input.channel,
        conversationId: input.conversationId,
        text: chunks[index]!,
        settings,
        ...(isLast && input.approvalRequestId !== undefined
          ? { approvalRequestId: input.approvalRequestId }
          : {}),
      });
    }
  });

  const replyQuietly = Effect.fn("ChannelGatewayService.replyQuietly")(function* (
    channel: MessagingGatewayChannel,
    conversationId: string,
    text: string,
    approvalRequestId?: RuntimeRequestId,
  ) {
    yield* sendOutboundText({
      channel,
      conversationId,
      text,
      ...(approvalRequestId !== undefined ? { approvalRequestId } : {}),
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("Failed to send gateway message", {
          channel,
          reason: error.message,
        }),
      ),
    );
  });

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
    const active = pairingCodes.get(input.channel);
    const nowMs = yield* Clock.currentTimeMillis;
    if (active === undefined || active.expiresAtMs <= nowMs) {
      pairingCodes.delete(input.channel);
      yield* replyQuietly(
        input.channel,
        input.conversationId,
        "No active pairing code or the code has expired. Generate a new code in Orbis settings.",
      );
      return;
    }
    if (input.code.trim().toUpperCase() !== active.code.toUpperCase()) {
      yield* replyQuietly(input.channel, input.conversationId, "Invalid pairing code.");
      return;
    }

    pairingCodes.delete(input.channel);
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

    yield* serverSettings.updateSettings({ messagingGateways: nextGateways }).pipe(Effect.ignore);
    yield* replyQuietly(
      input.channel,
      input.conversationId,
      "Paired successfully. This chat is now authorized to control Orbis.",
    );
  });

  const handleIncomingMessage = Effect.fn("ChannelGatewayService.handleIncomingMessage")(
    function* (input: {
      readonly channel: MessagingGatewayChannel;
      readonly conversationId: string;
      readonly sender: GatewaySenderIdentity;
      readonly text: string;
    }) {
      const command = parseGatewayIncomingCommand(input.text);
      if (command === null) return;

      const settingsResult = yield* serverSettings.getSettings.pipe(
        Effect.map((settings) => ({ ok: true as const, settings })),
        Effect.orElseSucceed(() => ({ ok: false as const })),
      );
      if (!settingsResult.ok) return;
      const settings = settingsResult.settings;

      if (command.kind === "pair") {
        yield* handlePairCommand({
          channel: input.channel,
          conversationId: input.conversationId,
          sender: input.sender,
          code: command.code,
          settings,
        });
        return;
      }

      if (!isSenderAllowed(input.channel, settings.messagingGateways, input.sender)) {
        return;
      }

      yield* loadBindings();
      const key = bindingMapKey(input.channel, input.conversationId);
      const existingBinding = bindings.get(key);

      switch (command.kind) {
        case "help": {
          yield* replyQuietly(
            input.channel,
            input.conversationId,
            [
              "Commands:",
              "/new - Start a new thread on your next message",
              "/projects - List active projects",
              "/project <name or id> - Switch active project",
              "/approve [requestId] - Approve a pending tool request",
              "/deny [requestId] - Deny a pending tool request",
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
            existingBinding?.projectId ?? settings.messagingGateways.defaultProjectId ?? "auto";
          yield* replyQuietly(
            input.channel,
            input.conversationId,
            `Gateway: ${input.channel} (${status.state})\nProject: ${projectLine}\nThread: ${threadLine}`,
          );
          return;
        }

        case "new_thread": {
          const updatedAt = yield* nowIso();
          yield* upsertBinding({
            channel: input.channel,
            conversationId: input.conversationId,
            projectId: existingBinding?.projectId ?? null,
            threadId: null,
            updatedAt,
          }).pipe(Effect.ignore);
          yield* replyQuietly(
            input.channel,
            input.conversationId,
            "Started a fresh session. Your next message will create a new thread.",
          );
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
          yield* upsertBinding({
            channel: input.channel,
            conversationId: input.conversationId,
            projectId: matched.id,
            threadId: null,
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

        case "prompt": {
          const boundThreadId = existingBinding?.threadId ?? null;
          if (boundThreadId !== null) {
            const existingProjectId = yield* bridge
              .getThreadProjectId(boundThreadId)
              .pipe(Effect.orElseSucceed(() => null));
            if (existingProjectId !== null) {
              const promptText = options.hooks?.augmentPrompt
                ? yield* options.hooks.augmentPrompt({
                    channel: input.channel,
                    conversationId: input.conversationId,
                    projectId: existingProjectId,
                    text: command.text,
                  })
                : Option.isSome(selfImprovingMemoryOpt)
                  ? yield* selfImprovingMemoryOpt.value.augmentPromptForThread({
                      threadId: boundThreadId,
                      projectId: existingProjectId,
                      text: command.text,
                    })
                  : command.text;
              const sent = yield* bridge
                .sendToThread({
                  threadId: boundThreadId,
                  projectId: existingProjectId,
                  text: promptText,
                })
                .pipe(
                  Effect.as({ ok: true as const }),
                  Effect.catch((error) =>
                    Effect.succeed({ ok: false as const, message: error.message }),
                  ),
                );
              if (!sent.ok) {
                yield* replyQuietly(input.channel, input.conversationId, sent.message);
              }
              return;
            }
          }

          const projects = yield* bridge
            .listProjects()
            .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<GatewayProjectSummary>));
          const targetProject =
            (existingBinding?.projectId
              ? projects.find((project) => project.id === existingBinding.projectId)
              : undefined) ??
            (settings.messagingGateways.defaultProjectId
              ? projects.find(
                  (project) => project.id === settings.messagingGateways.defaultProjectId,
                )
              : undefined) ??
            projects[0];

          if (targetProject === undefined) {
            yield* replyQuietly(
              input.channel,
              input.conversationId,
              "No active projects found. Create a project in Orbis first.",
            );
            return;
          }

          const promptText = options.hooks?.augmentPrompt
            ? yield* options.hooks.augmentPrompt({
                channel: input.channel,
                conversationId: input.conversationId,
                projectId: targetProject.id,
                text: command.text,
              })
            : Option.isSome(selfImprovingMemoryOpt)
              ? yield* selfImprovingMemoryOpt.value.augmentPromptForThread({
                  projectId: targetProject.id,
                  projectName: targetProject.title,
                  text: command.text,
                })
              : command.text;

          const preAllocatedThreadId = ThreadId.make(yield* nextUuid);
          const updatedAt = yield* nowIso();
          // Register binding before launch so fast run_settled/needs_input events always find it.
          yield* upsertBinding({
            channel: input.channel,
            conversationId: input.conversationId,
            projectId: targetProject.id,
            threadId: preAllocatedThreadId,
            updatedAt,
          }).pipe(Effect.ignore);

          const launched = yield* bridge
            .launchThread({
              threadId: preAllocatedThreadId,
              projectId: targetProject.id,
              text: promptText,
              title: formatThreadTitle(command.text),
              settings,
            })
            .pipe(
              Effect.map((res) => ({ ok: true as const, threadId: res.threadId })),
              Effect.catch((error) =>
                Effect.succeed({ ok: false as const, message: error.message }),
              ),
            );

          if (!launched.ok) {
            yield* upsertBinding({
              channel: input.channel,
              conversationId: input.conversationId,
              projectId: targetProject.id,
              threadId: null,
              updatedAt,
            }).pipe(Effect.ignore);
            yield* replyQuietly(input.channel, input.conversationId, launched.message);
            return;
          }

          if (launched.threadId !== preAllocatedThreadId) {
            yield* upsertBinding({
              channel: input.channel,
              conversationId: input.conversationId,
              projectId: targetProject.id,
              threadId: launched.threadId,
              updatedAt,
            }).pipe(Effect.ignore);
          }
          return;
        }
      }
    },
  );

  const processQueueEvent = Effect.fn("ChannelGatewayService.processQueueEvent")(function* (
    event: GatewayQueueEvent,
  ) {
    switch (event.kind) {
      case "channel_state":
        yield* setChannelState(event.channel, {
          state: event.state,
          ...(event.accountLabel !== undefined ? { accountLabel: event.accountLabel } : {}),
          ...(event.qrCode !== undefined ? { qrCode: event.qrCode } : {}),
          ...(event.lastError !== undefined ? { lastError: event.lastError } : {}),
        });
        return;

      case "incoming_message":
        yield* handleIncomingMessage({
          channel: event.channel,
          conversationId: event.conversationId,
          sender: event.sender,
          text: event.text,
        });
        return;

      case "telegram_callback": {
        const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
        if (settings === null) return;
        const token = settingsSecretLiteral(settings.messagingGateways.telegram.botToken).trim();
        const secrets = configuredSecrets(settings);
        const allowed = isSenderAllowed("telegram", settings.messagingGateways, event.sender);
        let callbackReply = "Unauthorized.";
        if (allowed && (event.data.startsWith("approve:") || event.data.startsWith("deny:"))) {
          const isApprove = event.data.startsWith("approve:");
          const reqId = event.data.slice(isApprove ? "approve:".length : "deny:".length);
          callbackReply = yield* handleApprovalDecision({
            channel: "telegram",
            conversationId: event.conversationId,
            requestId: reqId.length > 0 ? reqId : null,
            decision: isApprove ? "accept" : "decline",
          });
        } else if (allowed) {
          callbackReply = "Unsupported action.";
        }
        if (token.length > 0) {
          yield* executeJsonHttp({
            method: "POST",
            url: `https://api.telegram.org/bot${token}/answerCallbackQuery`,
            body: { callback_query_id: event.callbackQueryId, text: callbackReply },
            secrets,
          }).pipe(Effect.ignore);
        }
        if (allowed) {
          yield* replyQuietly("telegram", event.conversationId, callbackReply);
        }
        return;
      }

      case "discord_interaction": {
        const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
        if (settings === null) return;
        const token = settingsSecretLiteral(settings.messagingGateways.discord.botToken).trim();
        const secrets = configuredSecrets(settings);
        const allowed = isSenderAllowed("discord", settings.messagingGateways, event.sender);
        let reply = "Unauthorized.";
        if (
          allowed &&
          (event.customId.startsWith("approve:") || event.customId.startsWith("deny:"))
        ) {
          const isApprove = event.customId.startsWith("approve:");
          const reqId = event.customId.slice(isApprove ? "approve:".length : "deny:".length);
          reply = yield* handleApprovalDecision({
            channel: "discord",
            conversationId: event.conversationId,
            requestId: reqId.length > 0 ? reqId : null,
            decision: isApprove ? "accept" : "decline",
          });
        } else if (allowed) {
          reply = "Unsupported action.";
        }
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
    }
  });

  // Drain incoming adapter events in the service scope so callbacks share Effect runtime state.
  yield* Queue.take(eventQueue).pipe(
    Effect.flatMap((event) =>
      processQueueEvent(event).pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.void
            : Effect.logWarning("Channel gateway event error", { cause }),
        ),
      ),
    ),
    Effect.forever,
    Effect.forkIn(serviceScope),
  );

  const stopChannel = Effect.fn("ChannelGatewayService.stopChannel")(function* (
    channel: MessagingGatewayChannel,
    optionsStop: { readonly userStopped: boolean },
  ) {
    const runtime = channelStates.get(channel)!;
    runtime.userStopped = optionsStop.userStopped;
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
    let offset = 0;
    const runtime = channelStates.get("telegram")!;
    while (!runtime.userStopped) {
      const url =
        `https://api.telegram.org/bot${token}/getUpdates` +
        `?timeout=25&offset=${offset}&allowed_updates=${TELEGRAM_ALLOWED_UPDATES_PARAM}`;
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
        yield* Effect.sleep(Duration.millis(RECONNECT_DELAY_MS));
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
            readonly text?: string;
          };
          readonly callback_query?: {
            readonly id: string;
            readonly from: { readonly id: number | string };
            readonly message?: { readonly chat?: { readonly id: number | string } };
            readonly data?: string;
          };
        }>;
      } | null;

      if (pollResult.res.status < 200 || pollResult.res.status >= 300 || body?.ok === false) {
        yield* setChannelState("telegram", {
          state: "error",
          lastError: sanitizeGatewayError(
            body?.description ?? `Telegram HTTP ${pollResult.res.status}`,
            secrets,
          ),
        });
        yield* Effect.sleep(Duration.millis(RECONNECT_DELAY_MS));
        continue;
      }

      if (runtime.state !== "connected") {
        yield* setChannelState("telegram", { state: "connected", lastError: null });
      }

      const updates = body?.result ?? [];
      for (const update of updates) {
        if (update.update_id >= offset) {
          offset = update.update_id + 1;
        }
        if (update.message && update.message.from?.is_bot !== true) {
          const chatId = String(update.message.chat.id);
          const userId = update.message.from !== undefined ? String(update.message.from.id) : null;
          const text = update.message.text ?? "";
          if (text.trim().length > 0) {
            Queue.offerUnsafe(eventQueue, {
              kind: "incoming_message",
              channel: "telegram",
              conversationId: chatId,
              sender: { chatId, userId },
              text,
            });
          }
        }
        if (update.callback_query) {
          const chatId =
            update.callback_query.message?.chat?.id !== undefined
              ? String(update.callback_query.message.chat.id)
              : String(update.callback_query.from.id);
          Queue.offerUnsafe(eventQueue, {
            kind: "telegram_callback",
            callbackQueryId: update.callback_query.id,
            conversationId: chatId,
            sender: { chatId, userId: String(update.callback_query.from.id) },
            data: update.callback_query.data ?? "",
          });
        }
      }

      if (updates.length === 0) {
        yield* Effect.sleep("250 millis");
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
    }) {
      const runtime = channelStates.get(input.channel)!;
      const wsResult = yield* Effect.try({
        try: () => webSocketFactory(input.wsUrl),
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
        return "retry" as const;
      }
      const ws = wsResult.socket;

      let closedResolve: ((outcome: "retry" | "stopped") => void) | null = null;
      const closedPromise = new Promise<"retry" | "stopped">((resolve) => {
        closedResolve = resolve;
      });

      const resolveClosed = (outcome: "retry" | "stopped") => {
        const fn = closedResolve;
        closedResolve = null;
        if (fn !== null) fn(outcome);
      };

      runtime.closeHandle = () => {
        try {
          ws.close(1000, "Gateway stopped");
        } catch {
          // Ignore close errors during teardown.
        }
        resolveClosed("stopped");
      };

      return yield* Effect.scoped(
        Effect.gen(function* () {
          const sessionScope = yield* Effect.scope;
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
              resolveClosed("stopped");
            }),
          );

          ws.addEventListener("open", () => {
            input.onOpen?.(ws);
          });

          ws.addEventListener("message", (event) => {
            const raw = extractMessageEventData(event);
            if (raw === null) return;
            try {
              const parsed = JSON.parse(raw) as unknown;
              input.onMessage(ws, parsed, sessionScope);
            } catch {
              // Ignore malformed gateway frames.
            }
          });

          ws.addEventListener("error", () => {
            if (!runtime.userStopped) {
              Queue.offerUnsafe(eventQueue, {
                kind: "channel_state",
                channel: input.channel,
                state: "error",
                lastError: `${input.channel} WebSocket error.`,
              });
            }
          });

          ws.addEventListener("close", () => {
            resolveClosed(runtime.userStopped ? "stopped" : "retry");
          });

          return yield* Effect.promise(() => closedPromise);
        }),
      );
    },
  );

  const runDiscordLoop = Effect.fn("ChannelGatewayService.runDiscordLoop")(function* (
    botToken: string,
    secrets: ReadonlyArray<string>,
  ) {
    const runtime = channelStates.get("discord")!;
    const runFork = Effect.runForkWith(yield* Effect.context<never>());

    while (!runtime.userStopped) {
      let lastSeq: number | null = null;
      let heartbeatStarted = false;

      const outcome = yield* connectWebSocketSession({
        channel: "discord",
        wsUrl: "wss://gateway.discord.gg/?v=10&encoding=json",
        secrets,
        onMessage: (ws, payload, sessionScope) => {
          if (payload === null || typeof payload !== "object") return;
          const frame = payload as {
            readonly op?: number;
            readonly d?: Record<string, unknown>;
            readonly s?: number | null;
            readonly t?: string | null;
          };
          if (typeof frame.s === "number") {
            lastSeq = frame.s;
          }

          if (frame.op === 10) {
            const intervalMs =
              typeof frame.d?.heartbeat_interval === "number" && frame.d.heartbeat_interval > 0
                ? frame.d.heartbeat_interval
                : 41_250;
            if (!heartbeatStarted) {
              heartbeatStarted = true;
              runFork(
                Effect.sleep(Duration.millis(intervalMs)).pipe(
                  Effect.andThen(
                    Effect.sync(() => {
                      if (ws.readyState === 1) {
                        ws.send(encodeUnknownJsonSync({ op: 1, d: lastSeq }));
                      }
                    }),
                  ),
                  Effect.forever,
                  Effect.forkIn(sessionScope),
                ),
              );
            }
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
            return;
          }

          if (frame.op === 1) {
            ws.send(JSON.stringify({ op: 1, d: lastSeq }));
            return;
          }

          if (frame.op === 7 || frame.op === 9) {
            ws.close(4000, "Reconnect requested");
            return;
          }

          if (frame.op === 0 && frame.t === "READY") {
            const user = frame.d?.user as { readonly username?: string } | undefined;
            Queue.offerUnsafe(eventQueue, {
              kind: "channel_state",
              channel: "discord",
              state: "connected",
              accountLabel: user?.username ? `@${user.username}` : runtime.accountLabel,
              lastError: null,
            });
            return;
          }

          if (frame.op === 0 && frame.t === "MESSAGE_CREATE" && frame.d !== undefined) {
            const author = frame.d.author as
              | { readonly id?: string; readonly bot?: boolean }
              | undefined;
            if (author?.bot === true) return;
            const channelId = frame.d.channel_id !== undefined ? String(frame.d.channel_id) : "";
            const userId = author?.id !== undefined ? String(author.id) : null;
            const content = typeof frame.d.content === "string" ? frame.d.content : "";
            if (channelId.length > 0 && content.trim().length > 0) {
              Queue.offerUnsafe(eventQueue, {
                kind: "incoming_message",
                channel: "discord",
                conversationId: channelId,
                sender: { channelId, userId },
                text: content,
              });
            }
            return;
          }

          if (frame.op === 0 && frame.t === "INTERACTION_CREATE" && frame.d !== undefined) {
            const data = frame.d.data as { readonly custom_id?: string } | undefined;
            const customId = typeof data?.custom_id === "string" ? data.custom_id : "";
            const interactionId = typeof frame.d.id === "string" ? frame.d.id : "";
            const interactionToken = typeof frame.d.token === "string" ? frame.d.token : "";
            const channelId = frame.d.channel_id !== undefined ? String(frame.d.channel_id) : "";
            const member = frame.d.member as
              | { readonly user?: { readonly id?: string } }
              | undefined;
            const user = frame.d.user as { readonly id?: string } | undefined;
            const userId = member?.user?.id ?? user?.id ?? null;
            if (interactionId.length > 0 && interactionToken.length > 0 && channelId.length > 0) {
              Queue.offerUnsafe(eventQueue, {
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

      if (outcome === "stopped" || runtime.userStopped) break;
      yield* Effect.sleep(Duration.millis(RECONNECT_DELAY_MS));
    }
  });

  const runSlackLoop = Effect.fn("ChannelGatewayService.runSlackLoop")(function* (
    appToken: string,
    initialWsUrl: string,
    secrets: ReadonlyArray<string>,
  ) {
    const runtime = channelStates.get("slack")!;
    let nextWsUrl: string | null = initialWsUrl;

    while (!runtime.userStopped) {
      let wsUrl = nextWsUrl;
      nextWsUrl = null;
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
          yield* Effect.sleep(Duration.millis(RECONNECT_DELAY_MS));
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
          yield* Effect.sleep(Duration.millis(RECONNECT_DELAY_MS));
          continue;
        }
        wsUrl = body.url;
      }

      const outcome = yield* connectWebSocketSession({
        channel: "slack",
        wsUrl,
        secrets,
        onOpen: () => {
          Queue.offerUnsafe(eventQueue, {
            kind: "channel_state",
            channel: "slack",
            state: "connected",
            lastError: null,
          });
        },
        onMessage: (ws, payload) => {
          if (payload === null || typeof payload !== "object") return;
          const envelope = payload as {
            readonly envelope_id?: string;
            readonly type?: string;
            readonly payload?: {
              readonly event?: {
                readonly type?: string;
                readonly subtype?: string;
                readonly bot_id?: string;
                readonly channel?: string;
                readonly user?: string;
                readonly text?: string;
                readonly ts?: string;
              };
            };
          };
          if (typeof envelope.envelope_id === "string" && envelope.envelope_id.length > 0) {
            ws.send(JSON.stringify({ envelope_id: envelope.envelope_id }));
          }
          if (envelope.type === "disconnect") {
            ws.close(1000, "Slack disconnect requested");
            return;
          }
          if (envelope.type !== "events_api") return;
          const event = envelope.payload?.event;
          if (
            event === undefined ||
            event.bot_id !== undefined ||
            event.subtype === "bot_message"
          ) {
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
          if (text.trim().length === 0) return;

          Queue.offerUnsafe(eventQueue, {
            kind: "incoming_message",
            channel: "slack",
            conversationId: channelId,
            sender: { channelId, userId },
            text,
          });
        },
      });

      if (outcome === "stopped" || runtime.userStopped) break;
      yield* Effect.sleep(Duration.millis(RECONNECT_DELAY_MS));
    }
  });

  const startWhatsAppSocket = Effect.fn("ChannelGatewayService.startWhatsAppSocket")(function* () {
    const runtime = channelStates.get("whatsapp")!;
    yield* fs.makeDirectory(whatsappAuthDir, { recursive: true }).pipe(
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
        const sock = socketFactory({
          auth: auth.state,
          printQRInTerminal: false,
          logger: createSilentBaileysLogger(),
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
    const loggedOutCode = mod.DisconnectReason?.loggedOut ?? 401;

    const closeDeferred = yield* Effect.sync(() =>
      (() => {
        let resolveFn: ((outcome: "reconnect" | "stop") => void) | null = null;
        const promise = new Promise<"reconnect" | "stop">((resolve) => {
          resolveFn = resolve;
        });
        return {
          promise,
          resolve: (outcome: "reconnect" | "stop") => {
            const fn = resolveFn;
            resolveFn = null;
            if (fn !== null) fn(outcome);
          },
        };
      })(),
    );

    runtime.closeHandle = () => {
      try {
        void sock.end?.(undefined);
      } catch {
        // Ignore teardown errors.
      }
      closeDeferred.resolve("stop");
    };

    sock.ev.on("creds.update", () => {
      void auth.saveCreds().catch(() => {});
    });

    sock.ev.on("connection.update", (update) => {
      if (typeof update.qr === "string" && update.qr.length > 0) {
        Queue.offerUnsafe(eventQueue, {
          kind: "channel_state",
          channel: "whatsapp",
          state: "qr_ready",
          qrCode: update.qr,
          lastError: null,
        });
      }
      if (update.connection === "connecting") {
        Queue.offerUnsafe(eventQueue, {
          kind: "channel_state",
          channel: "whatsapp",
          state: "connecting",
        });
      }
      if (update.connection === "open") {
        const ownDigits = normalizePhoneNumber(sock.user?.id ?? "");
        const label = sock.user?.name || (ownDigits.length > 0 ? `+${ownDigits}` : "WhatsApp");
        Queue.offerUnsafe(eventQueue, {
          kind: "channel_state",
          channel: "whatsapp",
          state: "connected",
          accountLabel: label,
          qrCode: null,
          lastError: null,
        });
      }
      if (update.connection === "close") {
        const statusCode = (
          update.lastDisconnect?.error as
            | { readonly output?: { readonly statusCode?: number } }
            | undefined
        )?.output?.statusCode;
        const isLoggedOut = statusCode === loggedOutCode;
        if (runtime.userStopped || isLoggedOut) {
          Queue.offerUnsafe(eventQueue, {
            kind: "channel_state",
            channel: "whatsapp",
            state: "disconnected",
            qrCode: null,
            lastError: isLoggedOut && !runtime.userStopped ? "WhatsApp session logged out." : null,
          });
          closeDeferred.resolve("stop");
        } else {
          Queue.offerUnsafe(eventQueue, {
            kind: "channel_state",
            channel: "whatsapp",
            state: "connecting",
            qrCode: null,
          });
          closeDeferred.resolve("reconnect");
        }
      }
    });

    sock.ev.on("messages.upsert", (upsert) => {
      if (upsert.type !== "notify") return;
      for (const msg of upsert.messages) {
        const msgId = msg.key?.id ?? undefined;
        if (typeof msgId === "string" && sentWhatsAppIds.has(msgId)) {
          continue;
        }
        const remoteJid = msg.key?.remoteJid ?? "";
        if (
          remoteJid.length === 0 ||
          remoteJid.endsWith("@g.us") ||
          remoteJid === "status@broadcast"
        ) {
          continue;
        }
        const text = msg.message?.conversation ?? msg.message?.extendedTextMessage?.text ?? "";
        if (text.trim().length === 0) continue;

        const isFromMe = Boolean(msg.key?.fromMe);
        const ownPhone = sock.user?.id ?? null;
        const senderPhone = isFromMe
          ? (ownPhone ?? remoteJid)
          : (msg.key?.remoteJidAlt ?? remoteJid);

        Queue.offerUnsafe(eventQueue, {
          kind: "incoming_message",
          channel: "whatsapp",
          conversationId: remoteJid,
          sender: {
            chatId: remoteJid,
            senderPhone,
            ownPhone,
            isFromMe,
          },
          text,
        });
      }
    });

    return closeDeferred;
  });

  const connectChannel = Effect.fn("ChannelGatewayService.connectChannel")(function* (
    channel: MessagingGatewayChannel,
    settings: ServerSettingsData,
  ): Effect.fn.Return<void, MessagingGatewayError> {
    yield* stopChannel(channel, { userStopped: false });
    const runtime = channelStates.get(channel)!;
    runtime.userStopped = false;
    runtime.configKey = buildChannelConfigKey(channel, settings);
    const secrets = configuredSecrets(settings);

    yield* setChannelState(channel, {
      state: "connecting",
      qrCode: null,
      lastError: null,
    });

    switch (channel) {
      case "telegram": {
        const token = settingsSecretLiteral(settings.messagingGateways.telegram.botToken).trim();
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
        const token = settingsSecretLiteral(settings.messagingGateways.discord.botToken).trim();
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
        yield* setChannelState(channel, { accountLabel: label, lastError: null });
        runtime.fiber = yield* runDiscordLoop(token, secrets).pipe(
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
        const botToken = settingsSecretLiteral(settings.messagingGateways.slack.botToken).trim();
        const appToken = settingsSecretLiteral(settings.messagingGateways.slack.appToken).trim();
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
        yield* setChannelState(channel, { accountLabel: label, lastError: null });
        runtime.fiber = yield* runSlackLoop(appToken, openBody.url, secrets).pipe(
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
        const firstClose = yield* startWhatsAppSocket().pipe(
          Effect.tapError((error) =>
            setChannelState("whatsapp", { state: "error", lastError: error.message }),
          ),
        );
        runtime.fiber = yield* Effect.gen(function* () {
          let outcome = yield* Effect.promise(() => firstClose.promise);
          while (outcome === "reconnect" && !runtime.userStopped) {
            yield* Effect.sleep(Duration.millis(RECONNECT_DELAY_MS));
            if (runtime.userStopped) break;
            const nextClose = yield* startWhatsAppSocket();
            outcome = yield* Effect.promise(() => nextClose.promise);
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
  ) {
    for (const channel of CHANNELS) {
      const shouldRun =
        settings.messagingGateways.enabled && settings.messagingGateways[channel].enabled;
      const runtime = channelStates.get(channel)!;
      const nextConfigKey = buildChannelConfigKey(channel, settings);
      if (!shouldRun) {
        if (runtime.fiber !== null || runtime.state !== "disconnected") {
          yield* stopChannel(channel, { userStopped: false });
        }
        runtime.configKey = nextConfigKey;
        continue;
      }
      if (runtime.userStopped && runtime.configKey === nextConfigKey) {
        continue;
      }
      if (runtime.fiber === null || runtime.configKey !== nextConfigKey) {
        yield* connectChannel(channel, settings).pipe(Effect.ignore);
      }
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
        yield* connectChannel(input.channel, settings);
        const status = yield* buildChannelStatus(input.channel, settings);
        return {
          ok: true,
          message: `Connected ${input.channel} gateway.`,
          status,
        };
      }

      case "disconnect": {
        yield* stopChannel(input.channel, { userStopped: true });
        const status = yield* buildChannelStatus(input.channel, settings);
        return {
          ok: true,
          message: `Disconnected ${input.channel} gateway.`,
          status,
        };
      }

      case "logout": {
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
    const gw = settings.messagingGateways;

    let targetId = input.targetId?.trim() ?? "";
    if (targetId.length === 0) {
      switch (input.channel) {
        case "telegram":
          targetId = gw.telegram.allowedChatIds[0]?.trim() ?? "";
          break;
        case "discord":
          targetId = gw.discord.allowedChannelIds[0]?.trim() ?? "";
          break;
        case "slack":
          targetId = gw.slack.allowedChannelIds[0]?.trim() ?? "";
          break;
        case "whatsapp": {
          const ownId = whatsappSocket?.user?.id;
          if (gw.whatsapp.selfChatOnly && ownId) {
            const digits = normalizePhoneNumber(ownId);
            targetId = digits.length > 0 ? `${digits}@s.whatsapp.net` : "";
          } else {
            const firstPhone = normalizePhoneNumber(gw.whatsapp.allowedPhoneNumbers[0] ?? "");
            targetId = firstPhone.length > 0 ? `${firstPhone}@s.whatsapp.net` : "";
          }
          break;
        }
      }
    }
    if (targetId.length === 0) {
      for (const entry of bindings.values()) {
        if (entry.channel === input.channel) {
          targetId = entry.conversationId;
          break;
        }
      }
    }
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

    const status = yield* buildChannelStatus(input.channel, settings);
    return {
      ok: true,
      message: `Test message sent via ${input.channel}.`,
      status,
    };
  });

  const startRuntime: ChannelGatewayService["Service"]["startRuntime"] = Effect.gen(function* () {
    yield* loadBindings();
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

          if (event.type === "thread.needs_input") {
            if (event.kind !== "approval") return;
            pendingRequestByThread.set(threadId, event.requestId);
            threadByPendingRequest.set(event.requestId, threadId);

            const matching = [...bindings.values()].filter(
              (binding) => binding.threadId === threadId,
            );
            for (const binding of matching) {
              const supportsButtons =
                binding.channel === "telegram" || binding.channel === "discord";
              const prompt = formatGatewayApprovalPrompt({
                title: event.actor.label
                  ? `Approval required (${event.actor.label})`
                  : "Approval required",
                summary: `Thread ${threadId} is waiting for tool approval.`,
                riskLevel: "high",
                requestId: event.requestId,
                supportsButtons,
              });
              yield* replyQuietly(
                binding.channel,
                binding.conversationId,
                prompt,
                supportsButtons ? event.requestId : undefined,
              );
            }
            return;
          }

          if (event.type === "thread.run_settled") {
            const matching = [...bindings.values()].filter(
              (binding) => binding.threadId === threadId,
            );
            if (matching.length === 0) return;

            const replyText = yield* bridge
              .readLatestAssistantReply({ threadId, runId: event.runId })
              .pipe(Effect.orElseSucceed(() => null));
            const message =
              replyText !== null && replyText.trim().length > 0
                ? replyText
                : event.outcome === "completed"
                  ? null
                  : `Run ended (${event.outcome}).`;
            if (message === null) return;

            for (const binding of matching) {
              yield* replyQuietly(binding.channel, binding.conversationId, message);
            }
          }
        }),
      ),
      Effect.forkScoped,
    );

    const settingsChanges = yield* serverSettings.subscribeChanges;
    yield* settingsChanges.pipe(
      Stream.runForEach((settings) => reconcileSettings(settings)),
      Effect.forkScoped,
    );

    const initialSettings = yield* serverSettings.getSettings.pipe(
      Effect.orElseSucceed(() => null),
    );
    if (initialSettings !== null) {
      yield* reconcileSettings(initialSettings);
    }
  }).pipe(Effect.withSpan("ChannelGatewayService.startRuntime"));

  return ChannelGatewayService.of({
    getStatus,
    performAction,
    sendTestMessage,
    startRuntime,
  });
});

const layerWithoutHttpClient = Layer.effect(ChannelGatewayService, makeWithOptions());

export const layer = layerWithoutHttpClient.pipe(
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(NodeCrypto.layer),
);

export const makeLayerForTest = (options: ChannelGatewayTestOptions = {}) =>
  Layer.effect(ChannelGatewayService, makeWithOptions(options)).pipe(
    Layer.provide(NodeCrypto.layer),
  );
