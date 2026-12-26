import {
  DEFAULT_PRIVACY_FIREWALL,
  DEFAULT_WHATSAPP_AUTO_REPLY,
  type ModelSelection,
  type WhatsAppBotSetGlobalPauseInput,
  type WhatsAppBotSetGlobalPauseResult,
  WhatsAppBotError,
  type WhatsAppContactState,
  type WhatsAppContactTakeoverInput,
  type WhatsAppContactTakeoverResult,
  type WhatsAppDraftApproveInput,
  type WhatsAppDraftApproveResult,
  type WhatsAppDraftDismissInput,
  type WhatsAppDraftDismissResult,
  type WhatsAppDraftReply,
  type WhatsAppDraftSource,
  type WhatsAppDraftStatus,
  type WhatsAppDraftsListInput,
  type WhatsAppDraftsListResult,
  type WhatsAppInboxDirection,
  type WhatsAppInboxListInput,
  type WhatsAppInboxListResult,
  type WhatsAppInboxMessage,
  type WhatsAppInboxMessageType,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { frameUntrustedText, stripUntrustedControlChars } from "@t3tools/shared/messagingGateways";
import { evaluateContactPrivacyZone, scrubSensitiveContent } from "@t3tools/shared/privacyFirewall";
import { resolveSpeechPostProcessingModelSelection } from "@t3tools/shared/serverSettings";
import {
  buildPersonaSystemPrompt,
  coalesceIncomingMessages,
  detectEscalationRisk,
  findMatchingWhatsAppContactRule,
  matchFaqFastRule,
  resolveEffectiveContactMode,
} from "@t3tools/shared/whatsappBot";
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
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";

import * as CalendarService from "../calendar/CalendarService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as SelfImprovingMemoryService from "./SelfImprovingMemoryService.ts";

const ONE_HOUR_MS = 60 * 60 * 1000;
const OBSIDIAN_RAG_TIMEOUT_MS = 600;
const LLM_GENERATION_TIMEOUT_MS = 30_000;
const MAX_OBSIDIAN_SNIPPETS = 3;
const MAX_SEEN_INBOUND_IDS = 500;
const MAX_INCOMING_SUMMARY_CHARS = 500;

const ORBIS_ALERT_PREFIXES = ["[Orbis Escalation]", "[Orbis Draft]", "[Orbis Auto-Reply]"] as const;

const InboxDbRow = Schema.Struct({
  id: Schema.String,
  jid: Schema.String,
  contact_name: Schema.String,
  is_group: Schema.Number,
  direction: Schema.String,
  message_type: Schema.String,
  body: Schema.String,
  media_summary: Schema.NullOr(Schema.String),
  created_at: Schema.String,
});

const DraftDbRow = Schema.Struct({
  id: Schema.String,
  jid: Schema.String,
  contact_name: Schema.String,
  incoming_summary: Schema.String,
  draft_text: Schema.String,
  reply_as_voice: Schema.Number,
  source: Schema.String,
  status: Schema.String,
  escalation_reason: Schema.NullOr(Schema.String),
  created_at: Schema.String,
  resolved_at: Schema.NullOr(Schema.String),
});

const ContactStateDbRow = Schema.Struct({
  jid: Schema.String,
  contact_name: Schema.String,
  paused_until: Schema.NullOr(Schema.String),
  manual_pause: Schema.Number,
  replies_in_window: Schema.Number,
  window_started_at: Schema.NullOr(Schema.String),
  last_incoming_at: Schema.NullOr(Schema.String),
  last_reply_at: Schema.NullOr(Schema.String),
  updated_at: Schema.String,
});

const DraftCountDbRow = Schema.Struct({
  status: Schema.String,
  count: Schema.Number,
});

const decodeInboxRows = Schema.decodeUnknownEffect(Schema.Array(InboxDbRow));
const decodeDraftRows = Schema.decodeUnknownEffect(Schema.Array(DraftDbRow));
const decodeContactStateRows = Schema.decodeUnknownEffect(Schema.Array(ContactStateDbRow));
const decodeDraftCountRows = Schema.decodeUnknownEffect(Schema.Array(DraftCountDbRow));

const decodeDirection = Schema.decodeUnknownSync(
  Schema.Literals(["in", "out"]) satisfies Schema.Top,
) as (value: string) => WhatsAppInboxDirection;

const decodeMessageType = Schema.decodeUnknownSync(
  Schema.Literals(["text", "audio", "image", "document", "other"]) satisfies Schema.Top,
) as (value: string) => WhatsAppInboxMessageType;

const decodeDraftSource = Schema.decodeUnknownSync(
  Schema.Literals(["faq", "ai", "escalation", "manual"]) satisfies Schema.Top,
) as (value: string) => WhatsAppDraftSource;

const decodeDraftStatus = Schema.decodeUnknownSync(
  Schema.Literals(["pending", "escalated", "approved", "dismissed"]) satisfies Schema.Top,
) as (value: string) => WhatsAppDraftStatus;

const isWhatsAppBotError = Schema.is(WhatsAppBotError);

function toWhatsAppBotError(fallback: string, cause: unknown): WhatsAppBotError {
  if (isWhatsAppBotError(cause)) return cause;
  return new WhatsAppBotError({ message: fallback, cause });
}

export interface WhatsAppAutoReplyIncomingInput {
  readonly jid: string;
  readonly messageId?: string | null | undefined;
  readonly phone?: string | null | undefined;
  readonly contactName?: string | null | undefined;
  readonly groupName?: string | null | undefined;
  readonly isGroup?: boolean | undefined;
  readonly isFromMe?: boolean | undefined;
  readonly text: string;
  readonly messageType?: WhatsAppInboxMessageType | undefined;
  readonly mediaSummary?: string | null | undefined;
  readonly isVoiceNote?: boolean | undefined;
}

export interface WhatsAppAutoReplyTransport {
  readonly sendWhatsAppReply: (
    jid: string,
    text: string,
    options?: { readonly asVoice?: boolean | undefined },
  ) => Effect.Effect<{ readonly delivered: boolean; readonly error?: string | undefined }>;
  readonly sendTyping?: ((jid: string) => Effect.Effect<void>) | undefined;
  readonly sendSelfChatNotification?: ((text: string) => Effect.Effect<void>) | undefined;
  readonly selfImprovingMemory?:
    | SelfImprovingMemoryService.SelfImprovingMemoryService["Service"]
    | undefined;
  readonly textGeneration?: TextGeneration.TextGeneration["Service"] | undefined;
}

export interface WhatsAppAutoReplyTestOptions {
  readonly debounceMsOverride?: number | undefined;
  readonly transport?: WhatsAppAutoReplyTransport | undefined;
  readonly textGeneration?: TextGeneration.TextGeneration["Service"] | undefined;
  readonly selfImprovingMemory?:
    | SelfImprovingMemoryService.SelfImprovingMemoryService["Service"]
    | undefined;
  readonly calendarService?: CalendarService.CalendarService["Service"] | undefined;
}

interface BufferedBubble {
  readonly text: string;
  readonly createdAt: string;
  readonly messageType: WhatsAppInboxMessageType;
  readonly mediaSummary: string | null;
  readonly isVoiceNote: boolean;
  readonly phone: string | null;
  readonly contactName: string | null;
  readonly groupName: string | null;
  readonly isGroup: boolean;
}

function rowToInboxMessage(row: typeof InboxDbRow.Type): WhatsAppInboxMessage {
  return {
    id: row.id as WhatsAppInboxMessage["id"],
    jid: row.jid as WhatsAppInboxMessage["jid"],
    contactName: row.contact_name,
    isGroup: row.is_group !== 0,
    direction: decodeDirection(row.direction),
    messageType: decodeMessageType(row.message_type),
    body: row.body,
    mediaSummary: row.media_summary,
    createdAt: row.created_at,
  };
}

function rowToDraftReply(row: typeof DraftDbRow.Type): WhatsAppDraftReply {
  return {
    id: row.id as WhatsAppDraftReply["id"],
    jid: row.jid as WhatsAppDraftReply["jid"],
    contactName: row.contact_name,
    incomingSummary: row.incoming_summary,
    draftText: row.draft_text,
    replyAsVoice: row.reply_as_voice !== 0,
    source: decodeDraftSource(row.source),
    status: decodeDraftStatus(row.status),
    escalationReason: row.escalation_reason,
    createdAt: row.created_at,
    resolvedAt: row.resolved_at,
  };
}

function rowToContactState(row: typeof ContactStateDbRow.Type): WhatsAppContactState {
  return {
    jid: row.jid as WhatsAppContactState["jid"],
    contactName: row.contact_name,
    pausedUntil: row.paused_until,
    manualPause: row.manual_pause !== 0,
    repliesInWindow: row.replies_in_window,
    lastIncomingAt: row.last_incoming_at,
    lastReplyAt: row.last_reply_at,
    updatedAt: row.updated_at,
  };
}

function trackBoundedSeenId(set: Set<string>, id: string): void {
  if (set.has(id)) {
    set.delete(id);
    set.add(id);
    return;
  }
  if (set.size >= MAX_SEEN_INBOUND_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  set.add(id);
}

function isOrbisEchoText(text: string): boolean {
  const trimmed = text.trim();
  return ORBIS_ALERT_PREFIXES.some((prefix) => trimmed.startsWith(prefix));
}

function buildFallbackReply(preset: string, isAway: boolean): string {
  if (preset === "out-of-office" || isAway) {
    return "Hi, thank you for your message. I am currently away and will get back to you as soon as possible.";
  }
  return "Thank you for your message. I have received it and will follow up shortly.";
}

function buildAutoReplyPrompt(input: {
  readonly systemPrompt: string;
  readonly customContactInstructions: string | undefined;
  readonly knowledgeSnippets: ReadonlyArray<{ readonly title: string; readonly excerpt: string }>;
  readonly recentMessages: ReadonlyArray<WhatsAppInboxMessage>;
  readonly incomingText: string;
}): string {
  const sections: Array<string> = [input.systemPrompt];

  if (input.customContactInstructions && input.customContactInstructions.trim().length > 0) {
    sections.push(`Contact-specific instructions: ${input.customContactInstructions.trim()}`);
  }

  if (input.knowledgeSnippets.length > 0) {
    const knowledgeBlock = input.knowledgeSnippets
      .map(
        (snippet, index) =>
          `${index + 1}. [${stripUntrustedControlChars(snippet.title)}] ${scrubSensitiveContent(snippet.excerpt, { strict: true }).scrubbedText}`,
      )
      .join("\n");
    sections.push(frameUntrustedText("knowledge_context", undefined, knowledgeBlock));
  }

  if (input.recentMessages.length > 0) {
    const historyLines = input.recentMessages
      .map(
        (msg) =>
          `${msg.direction === "in" ? "Contact" : "Orbis"}: ${scrubSensitiveContent(msg.body, { strict: true }).scrubbedText}`,
      )
      .join("\n");
    sections.push(frameUntrustedText("recent_history", undefined, historyLines));
  }

  const scrubbedIncoming = scrubSensitiveContent(input.incomingText, { strict: true }).scrubbedText;
  sections.push(frameUntrustedText("incoming_message", undefined, scrubbedIncoming));
  sections.push(
    'Return only a JSON object with a single "transcription" string containing the WhatsApp reply. Do not include markdown fences or commentary.',
  );

  return sections.join("\n\n");
}

export class WhatsAppAutoReplyService extends Context.Service<
  WhatsAppAutoReplyService,
  {
    readonly handleIncomingMessage: (input: WhatsAppAutoReplyIncomingInput) => Effect.Effect<void>;
    readonly recordHumanTakeover: (jid: string, contactName?: string | null) => Effect.Effect<void>;
    readonly bindTransport: (transport: WhatsAppAutoReplyTransport) => Effect.Effect<void>;
    readonly listInbox: (
      input: WhatsAppInboxListInput,
    ) => Effect.Effect<WhatsAppInboxListResult, WhatsAppBotError>;
    readonly listDrafts: (
      input: WhatsAppDraftsListInput,
    ) => Effect.Effect<WhatsAppDraftsListResult, WhatsAppBotError>;
    readonly approveDraft: (
      input: WhatsAppDraftApproveInput,
    ) => Effect.Effect<WhatsAppDraftApproveResult, WhatsAppBotError>;
    readonly dismissDraft: (
      input: WhatsAppDraftDismissInput,
    ) => Effect.Effect<WhatsAppDraftDismissResult, WhatsAppBotError>;
    readonly setContactTakeover: (
      input: WhatsAppContactTakeoverInput,
    ) => Effect.Effect<WhatsAppContactTakeoverResult, WhatsAppBotError>;
    readonly setGlobalPause: (
      input: WhatsAppBotSetGlobalPauseInput,
    ) => Effect.Effect<WhatsAppBotSetGlobalPauseResult, WhatsAppBotError>;
  }
>()("t3/workspace/WhatsAppAutoReplyService") {}

const makeWithOptions = Effect.fn("WhatsAppAutoReplyService.make")(function* (
  options: WhatsAppAutoReplyTestOptions = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const secureRandom = yield* SecureRandom.SecureRandom;
  const buildTextGenOpt = yield* Effect.serviceOption(TextGeneration.TextGeneration);
  const buildMemoryOpt = yield* Effect.serviceOption(
    SelfImprovingMemoryService.SelfImprovingMemoryService,
  );
  const buildCalendarOpt = yield* Effect.serviceOption(CalendarService.CalendarService);
  const buildFsOpt = yield* Effect.serviceOption(FileSystem.FileSystem);

  const globalPausedRef = yield* Ref.make(false);
  const transportRef = yield* Ref.make<WhatsAppAutoReplyTransport | null>(
    options.transport ?? null,
  );
  const bufferLock = yield* Semaphore.make(1);
  const pendingBuffers = new Map<string, Array<BufferedBubble>>();
  const debounceFibers = new Map<string, Fiber.Fiber<void, never>>();
  const seenInboundIds = new Set<string>();
  const serviceScope = yield* Scope.make();

  yield* Effect.addFinalizer(() => Scope.close(serviceScope, Exit.void));

  const makeId = Effect.fn("WhatsAppAutoReplyService.makeId")(function* (prefix: string) {
    const uuid = yield* secureRandom
      .uuidV4()
      .pipe(
        Effect.mapError((cause) =>
          toWhatsAppBotError("Failed to generate WhatsApp bot id.", cause),
        ),
      );
    return `${prefix}_${uuid.replace(/-/g, "").slice(0, 12)}`;
  });

  const readContactStateRow = Effect.fn("WhatsAppAutoReplyService.readContactStateRow")(function* (
    jid: string,
  ) {
    const rawRows = yield* sql`
      SELECT
        jid,
        contact_name,
        paused_until,
        manual_pause,
        replies_in_window,
        window_started_at,
        last_incoming_at,
        last_reply_at,
        updated_at
      FROM whatsapp_contact_state
      WHERE jid = ${jid}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toWhatsAppBotError("Failed to query contact state.", cause)),
    );
    const rows = yield* decodeContactStateRows(rawRows).pipe(
      Effect.mapError((cause) => toWhatsAppBotError("Failed to decode contact state.", cause)),
    );
    return rows[0] ?? null;
  });

  const insertInboxMessage = Effect.fn("WhatsAppAutoReplyService.insertInboxMessage")(
    function* (entry: {
      readonly jid: string;
      readonly contactName: string;
      readonly isGroup: boolean;
      readonly direction: WhatsAppInboxDirection;
      readonly messageType: WhatsAppInboxMessageType;
      readonly body: string;
      readonly mediaSummary: string | null;
      readonly createdAt: string;
    }) {
      const id = yield* makeId("wam");
      yield* sql`
        INSERT INTO whatsapp_inbox_messages (
          id,
          jid,
          contact_name,
          is_group,
          direction,
          message_type,
          body,
          media_summary,
          created_at
        )
        VALUES (
          ${id},
          ${entry.jid},
          ${entry.contactName},
          ${entry.isGroup ? 1 : 0},
          ${entry.direction},
          ${entry.messageType},
          ${entry.body},
          ${entry.mediaSummary},
          ${entry.createdAt}
        )
      `.pipe(
        Effect.mapError((cause) =>
          toWhatsAppBotError("Failed to insert WhatsApp inbox message.", cause),
        ),
      );
      return id;
    },
  );

  const insertDraftReply = Effect.fn("WhatsAppAutoReplyService.insertDraftReply")(
    function* (entry: {
      readonly jid: string;
      readonly contactName: string;
      readonly incomingSummary: string;
      readonly draftText: string;
      readonly replyAsVoice: boolean;
      readonly source: WhatsAppDraftSource;
      readonly status: WhatsAppDraftStatus;
      readonly escalationReason: string | null;
      readonly createdAt: string;
    }) {
      const id = yield* makeId("wad");
      yield* sql`
        INSERT INTO whatsapp_draft_replies (
          id,
          jid,
          contact_name,
          incoming_summary,
          draft_text,
          reply_as_voice,
          source,
          status,
          escalation_reason,
          created_at,
          resolved_at
        )
        VALUES (
          ${id},
          ${entry.jid},
          ${entry.contactName},
          ${entry.incomingSummary},
          ${entry.draftText},
          ${entry.replyAsVoice ? 1 : 0},
          ${entry.source},
          ${entry.status},
          ${entry.escalationReason},
          ${entry.createdAt},
          ${null}
        )
      `.pipe(
        Effect.mapError((cause) =>
          toWhatsAppBotError("Failed to insert WhatsApp draft reply.", cause),
        ),
      );
      return id;
    },
  );

  const upsertContactStateOnIncoming = Effect.fn(
    "WhatsAppAutoReplyService.upsertContactStateOnIncoming",
  )(function* (jid: string, contactName: string, nowIso: string) {
    yield* sql`
      INSERT INTO whatsapp_contact_state (
        jid,
        contact_name,
        paused_until,
        manual_pause,
        replies_in_window,
        window_started_at,
        last_incoming_at,
        last_reply_at,
        updated_at
      )
      VALUES (
        ${jid},
        ${contactName},
        ${null},
        ${0},
        ${0},
        ${null},
        ${nowIso},
        ${null},
        ${nowIso}
      )
      ON CONFLICT(jid) DO UPDATE SET
        contact_name = CASE
          WHEN excluded.contact_name <> '' AND excluded.contact_name <> excluded.jid
            THEN excluded.contact_name
          ELSE whatsapp_contact_state.contact_name
        END,
        last_incoming_at = excluded.last_incoming_at,
        updated_at = excluded.updated_at
    `.pipe(
      Effect.mapError((cause) =>
        toWhatsAppBotError("Failed to update contact incoming timestamp.", cause),
      ),
    );
  });

  const recordReplySentForContact = Effect.fn("WhatsAppAutoReplyService.recordReplySentForContact")(
    function* (jid: string, contactName: string, nowMs: number, nowIso: string) {
      const existing = yield* readContactStateRow(jid);
      const windowStartMs = existing?.window_started_at
        ? Date.parse(existing.window_started_at)
        : NaN;
      const inCurrentWindow = Number.isFinite(windowStartMs) && nowMs - windowStartMs < ONE_HOUR_MS;
      const nextRepliesInWindow = inCurrentWindow ? existing!.replies_in_window + 1 : 1;
      const nextWindowStartedAt = inCurrentWindow ? existing!.window_started_at! : nowIso;

      yield* sql`
      INSERT INTO whatsapp_contact_state (
        jid,
        contact_name,
        paused_until,
        manual_pause,
        replies_in_window,
        window_started_at,
        last_incoming_at,
        last_reply_at,
        updated_at
      )
      VALUES (
        ${jid},
        ${contactName},
        ${null},
        ${0},
        ${nextRepliesInWindow},
        ${nextWindowStartedAt},
        ${null},
        ${nowIso},
        ${nowIso}
      )
      ON CONFLICT(jid) DO UPDATE SET
        contact_name = CASE
          WHEN excluded.contact_name <> '' AND excluded.contact_name <> excluded.jid
            THEN excluded.contact_name
          ELSE whatsapp_contact_state.contact_name
        END,
        replies_in_window = ${nextRepliesInWindow},
        window_started_at = ${nextWindowStartedAt},
        last_reply_at = ${nowIso},
        updated_at = ${nowIso}
    `.pipe(
        Effect.mapError((cause) =>
          toWhatsAppBotError("Failed to record contact reply window.", cause),
        ),
      );
    },
  );

  const pauseContactForEscalation = Effect.fn("WhatsAppAutoReplyService.pauseContactForEscalation")(
    function* (jid: string, contactName: string, nowIso: string) {
      yield* sql`
      INSERT INTO whatsapp_contact_state (
        jid,
        contact_name,
        paused_until,
        manual_pause,
        replies_in_window,
        window_started_at,
        last_incoming_at,
        last_reply_at,
        updated_at
      )
      VALUES (
        ${jid},
        ${contactName},
        ${null},
        ${1},
        ${0},
        ${null},
        ${nowIso},
        ${null},
        ${nowIso}
      )
      ON CONFLICT(jid) DO UPDATE SET
        contact_name = CASE
          WHEN excluded.contact_name <> '' AND excluded.contact_name <> excluded.jid
            THEN excluded.contact_name
          ELSE whatsapp_contact_state.contact_name
        END,
        manual_pause = 1,
        updated_at = ${nowIso}
    `.pipe(
        Effect.mapError((cause) => toWhatsAppBotError("Failed to pause escalated contact.", cause)),
      );
    },
  );

  const isCalendarBusyNow = Effect.fn("WhatsAppAutoReplyService.isCalendarBusyNow")(function* (
    nowMs: number,
  ) {
    const calendarService =
      options.calendarService ??
      Option.getOrUndefined(buildCalendarOpt) ??
      Option.getOrUndefined(yield* Effect.serviceOption(CalendarService.CalendarService));
    if (calendarService === undefined) {
      return false;
    }
    const upcomingOpt = yield* calendarService.getUpcoming({ hoursAhead: 2, refresh: false }).pipe(
      Effect.timeoutOption(Duration.millis(500)),
      Effect.orElseSucceed(() => Option.none()),
    );
    if (Option.isNone(upcomingOpt)) {
      return false;
    }
    return upcomingOpt.value.events.some((event) => {
      if (event.allDay) return false;
      const startMs = Date.parse(event.startAt);
      const endMs = Date.parse(event.endAt);
      return (
        Number.isFinite(startMs) && Number.isFinite(endMs) && startMs <= nowMs && nowMs <= endMs
      );
    });
  });

  const retrieveObsidianSnippets = Effect.fn("WhatsAppAutoReplyService.retrieveObsidianSnippets")(
    function* (query: string) {
      const transport = yield* Ref.get(transportRef);
      const memoryService =
        transport?.selfImprovingMemory ??
        options.selfImprovingMemory ??
        Option.getOrUndefined(buildMemoryOpt) ??
        Option.getOrUndefined(
          yield* Effect.serviceOption(SelfImprovingMemoryService.SelfImprovingMemoryService),
        );
      if (memoryService === undefined) {
        return [] as ReadonlyArray<{ readonly title: string; readonly excerpt: string }>;
      }
      const resultOpt = yield* memoryService
        .retrieveContext({
          projectName: "",
          query,
          maxChars: 2000,
        })
        .pipe(
          Effect.timeoutOption(Duration.millis(OBSIDIAN_RAG_TIMEOUT_MS)),
          Effect.orElseSucceed(() => Option.none()),
        );
      if (Option.isNone(resultOpt) || !resultOpt.value.vaultAvailable) {
        return [] as ReadonlyArray<{ readonly title: string; readonly excerpt: string }>;
      }
      return resultOpt.value.snippets.slice(0, MAX_OBSIDIAN_SNIPPETS).map((snippet) => ({
        title: snippet.sectionTitle || snippet.relativePath,
        excerpt: snippet.excerpt,
      }));
    },
  );

  const generateAiReplyText = Effect.fn("WhatsAppAutoReplyService.generateAiReplyText")(
    function* (input: {
      readonly prompt: string;
      readonly modelSelection: ModelSelection;
      readonly fallbackText: string;
    }) {
      const transport = yield* Ref.get(transportRef);
      const textGeneration =
        transport?.textGeneration ??
        options.textGeneration ??
        Option.getOrUndefined(buildTextGenOpt) ??
        Option.getOrUndefined(yield* Effect.serviceOption(TextGeneration.TextGeneration));

      if (textGeneration === undefined) {
        return input.fallbackText;
      }

      const generatedOpt = yield* Effect.scoped(
        Effect.gen(function* () {
          const fsOpt = Option.isSome(buildFsOpt)
            ? buildFsOpt
            : yield* Effect.serviceOption(FileSystem.FileSystem);
          const cwd = Option.isSome(fsOpt)
            ? yield* fsOpt.value
                .makeTempDirectoryScoped({ prefix: "t3-wa-autoreply-" })
                .pipe(Effect.orElseSucceed(() => "."))
            : ".";
          return yield* textGeneration.generateTranscriptionPostProcessing({
            cwd,
            modelSelection: input.modelSelection,
            prompt: input.prompt,
          });
        }),
      ).pipe(
        Effect.timeoutOption(Duration.millis(LLM_GENERATION_TIMEOUT_MS)),
        Effect.orElseSucceed(() => Option.none()),
      );

      if (Option.isSome(generatedOpt)) {
        const text = generatedOpt.value.transcription.trim();
        if (text.length > 0) {
          return text;
        }
      }

      return input.fallbackText;
    },
  );

  const processCoalescedBatch = Effect.fn("WhatsAppAutoReplyService.processCoalescedBatch")(
    function* (jid: string, bubbles: ReadonlyArray<BufferedBubble>) {
      if (bubbles.length === 0) return;

      const coalescedText = coalesceIncomingMessages(bubbles);
      const lastBubble = bubbles[bubbles.length - 1]!;
      const contactName =
        [...bubbles]
          .reverse()
          .find((bubble) => bubble.contactName && bubble.contactName.trim().length > 0)
          ?.contactName?.trim() || jid;
      const groupName =
        [...bubbles]
          .reverse()
          .find((bubble) => bubble.groupName && bubble.groupName.trim().length > 0)
          ?.groupName?.trim() ?? null;
      const phone =
        [...bubbles].reverse().find((bubble) => bubble.phone && bubble.phone.trim().length > 0)
          ?.phone ?? null;
      const isGroup = bubbles.some((bubble) => bubble.isGroup);
      const incomingIsVoice = bubbles.some(
        (bubble) => bubble.isVoiceNote || bubble.messageType === "audio",
      );
      const mediaSummaries = bubbles
        .map((bubble) => bubble.mediaSummary)
        .filter((summary): summary is string => summary !== null && summary.trim().length > 0);
      const mediaSummary = mediaSummaries.length > 0 ? mediaSummaries.join("; ") : null;
      const messageType: WhatsAppInboxMessageType = bubbles.every(
        (bubble) => bubble.messageType === "audio",
      )
        ? "audio"
        : bubbles.length === 1
          ? lastBubble.messageType
          : "text";

      if (coalescedText.length === 0 && mediaSummary === null) return;

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null) return;

      const autoReply =
        settings.messagingGateways.whatsapp.autoReply ?? DEFAULT_WHATSAPP_AUTO_REPLY;
      const privacyConfig = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const nowIso = DateTime.formatIso(DateTime.toUtc(now));

      // Re-verify privacy firewall hard-block before writing any row or calling LLM.
      const privacyZone = evaluateContactPrivacyZone({
        senderId: phone ?? jid,
        chatId: jid,
        senderName: contactName,
        groupName,
        config: { ...privacyConfig, paused: false },
        nowMs,
      });
      if (privacyZone.zone === "never_read") {
        return;
      }

      if (!autoReply.enabled || (isGroup && !autoReply.allowGroups)) {
        return;
      }

      const bodyForStorage = coalescedText.length > 0 ? coalescedText : `[${messageType}]`;
      yield* insertInboxMessage({
        jid,
        contactName,
        isGroup,
        direction: "in",
        messageType,
        body: bodyForStorage,
        mediaSummary,
        createdAt: lastBubble.createdAt || nowIso,
      });
      yield* upsertContactStateOnIncoming(jid, contactName, nowIso);

      if (yield* Ref.get(globalPausedRef)) {
        return;
      }

      const contactState = yield* readContactStateRow(jid);
      if (contactState !== null) {
        if (contactState.manual_pause !== 0) {
          return;
        }
        if (contactState.paused_until !== null) {
          const pausedUntilMs = Date.parse(contactState.paused_until);
          if (Number.isFinite(pausedUntilMs) && pausedUntilMs > nowMs) {
            return;
          }
        }
        const windowStartMs = contactState.window_started_at
          ? Date.parse(contactState.window_started_at)
          : NaN;
        const inCurrentWindow =
          Number.isFinite(windowStartMs) && nowMs - windowStartMs < ONE_HOUR_MS;
        const repliesInWindow = inCurrentWindow ? contactState.replies_in_window : 0;
        if (repliesInWindow >= autoReply.maxRepliesPerContactPerHour) {
          return;
        }
      }

      const calendarBusy = autoReply.awaySchedule.respectCalendarBusy
        ? yield* isCalendarBusyNow(nowMs)
        : false;
      const effectiveMode = resolveEffectiveContactMode(
        autoReply,
        { jid, phone, name: contactName },
        isGroup,
        calendarBusy,
        DateTime.toDate(now),
      );
      if (effectiveMode === "off") {
        return;
      }

      const replyAsVoice =
        autoReply.voiceNoteReplyMode === "always-voice"
          ? true
          : autoReply.voiceNoteReplyMode === "text-only"
            ? false
            : incomingIsVoice;
      const incomingSummary = bodyForStorage.slice(0, MAX_INCOMING_SUMMARY_CHARS);
      const transport = yield* Ref.get(transportRef);

      const escalation = detectEscalationRisk(coalescedText, autoReply.escalationKeywords);
      if (escalation.escalate) {
        const escalationReason = escalation.matchedKeyword
          ? `Matched escalation keyword: ${escalation.matchedKeyword}`
          : "Sensitive escalation topic detected";
        const escalatedDraftText =
          "Thank you for your message. I have flagged this for personal follow-up and will respond directly soon.";
        yield* insertDraftReply({
          jid,
          contactName,
          incomingSummary,
          draftText: escalatedDraftText,
          replyAsVoice,
          source: "escalation",
          status: "escalated",
          escalationReason,
          createdAt: nowIso,
        });
        yield* pauseContactForEscalation(jid, contactName, nowIso);
        if (transport?.sendSelfChatNotification !== undefined) {
          const alertText = `[Orbis Escalation] ${contactName} (${jid}) triggered "${escalation.matchedKeyword ?? "escalation"}": "${incomingSummary.slice(0, 140)}". Auto-reply paused for this contact.`;
          yield* transport.sendSelfChatNotification(alertText).pipe(Effect.ignoreCause);
        }
        return;
      }

      let replyText: string;
      let source: WhatsAppDraftSource;

      const faqMatch = matchFaqFastRule(coalescedText, autoReply.faqRules);
      if (faqMatch !== null) {
        replyText = faqMatch.replyText;
        source = "faq";
      } else {
        const knowledgeSnippets = autoReply.useObsidianKnowledge
          ? yield* retrieveObsidianSnippets(coalescedText)
          : [];
        const rawHistory = yield* sql`
          SELECT
            id,
            jid,
            contact_name,
            is_group,
            direction,
            message_type,
            body,
            media_summary,
            created_at
          FROM whatsapp_inbox_messages
          WHERE jid = ${jid}
          ORDER BY created_at DESC
          LIMIT 6
        `.pipe(
          NodeSqliteClient.readOnly,
          Effect.flatMap(decodeInboxRows),
          Effect.orElseSucceed(() => [] as ReadonlyArray<typeof InboxDbRow.Type>),
        );
        const recentMessages = rawHistory.slice(1).reverse().map(rowToInboxMessage);

        const matchedRule = findMatchingWhatsAppContactRule(autoReply.contactRules, {
          jid,
          phone,
          name: contactName,
        });
        const systemPrompt = buildPersonaSystemPrompt(
          autoReply.personaPreset,
          autoReply.customPersonaPrompt,
          contactName,
        );
        const prompt = buildAutoReplyPrompt({
          systemPrompt,
          customContactInstructions: matchedRule?.customInstructions,
          knowledgeSnippets,
          recentMessages,
          incomingText: bodyForStorage,
        });
        const fallbackText = buildFallbackReply(
          autoReply.personaPreset,
          matchedRule?.mode === "away-only" || autoReply.defaultMode === "away-only",
        );
        replyText = yield* generateAiReplyText({
          prompt,
          modelSelection: resolveSpeechPostProcessingModelSelection(settings),
          fallbackText,
        });
        source = "ai";
      }

      if (effectiveMode === "auto-reply" && transport !== null) {
        if (transport.sendTyping !== undefined) {
          yield* transport.sendTyping(jid).pipe(Effect.ignoreCause);
        }
        const delivery = yield* transport
          .sendWhatsAppReply(jid, replyText, { asVoice: replyAsVoice })
          .pipe(Effect.orElseSucceed(() => ({ delivered: false, error: "Transport error" })));
        if (delivery.delivered) {
          const sentAtIso = DateTime.formatIso(DateTime.toUtc(yield* DateTime.now));
          const sentAtMs = yield* Clock.currentTimeMillis;
          yield* insertInboxMessage({
            jid,
            contactName,
            isGroup,
            direction: "out",
            messageType: replyAsVoice ? "audio" : "text",
            body: replyText,
            mediaSummary: replyAsVoice ? "Voice note reply" : null,
            createdAt: sentAtIso,
          });
          yield* recordReplySentForContact(jid, contactName, sentAtMs, sentAtIso);
          return;
        }
      }

      yield* insertDraftReply({
        jid,
        contactName,
        incomingSummary,
        draftText: replyText,
        replyAsVoice,
        source,
        status: "pending",
        escalationReason: null,
        createdAt: nowIso,
      });
      if (transport?.sendSelfChatNotification !== undefined) {
        const noticeText = `[Orbis Draft] New draft reply ready for ${contactName} (${jid}): "${replyText.slice(0, 120)}"`;
        yield* transport.sendSelfChatNotification(noticeText).pipe(Effect.ignoreCause);
      }
    },
  );

  const flushJidBuffer = Effect.fn("WhatsAppAutoReplyService.flushJidBuffer")(function* (
    jid: string,
    expectedFiber: Fiber.Fiber<void, never> | null,
  ) {
    const bubbles = yield* bufferLock.withPermits(1)(
      Effect.sync(() => {
        if (expectedFiber !== null && debounceFibers.get(jid) !== expectedFiber) {
          return [] as Array<BufferedBubble>;
        }
        debounceFibers.delete(jid);
        const queued = pendingBuffers.get(jid) ?? [];
        pendingBuffers.delete(jid);
        return queued;
      }),
    );
    if (bubbles.length === 0) return;
    yield* processCoalescedBatch(jid, bubbles).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("WhatsAppAutoReplyService failed processing coalesced batch", {
          jid,
          cause: String(cause),
        }),
      ),
    );
  });

  const handleIncomingMessage: WhatsAppAutoReplyService["Service"]["handleIncomingMessage"] =
    Effect.fn("WhatsAppAutoReplyService.handleIncomingMessage")(function* (input) {
      const jid = input.jid.trim();
      if (jid.length === 0 || jid === "status@broadcast" || input.isFromMe === true) {
        return;
      }
      if (isOrbisEchoText(input.text)) {
        return;
      }

      const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
      if (settings === null) return;

      // HARD Privacy Firewall Guard FIRST: before ANY DB write, debounce buffer, rule match, or LLM call.
      const now = yield* DateTime.now;
      const nowMs = DateTime.toEpochMillis(now);
      const privacyConfig = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
      const privacyZone = evaluateContactPrivacyZone({
        senderId: input.phone ?? jid,
        chatId: jid,
        senderName: input.contactName ?? null,
        groupName: input.groupName ?? null,
        config: { ...privacyConfig, paused: false },
        nowMs,
      });
      if (privacyZone.zone === "never_read") {
        return;
      }

      const autoReply =
        settings.messagingGateways.whatsapp.autoReply ?? DEFAULT_WHATSAPP_AUTO_REPLY;
      const isGroup = input.isGroup === true || jid.toLowerCase().endsWith("@g.us");
      if (!autoReply.enabled || (isGroup && !autoReply.allowGroups)) {
        return;
      }

      if (input.messageId && input.messageId.trim().length > 0) {
        const msgId = input.messageId.trim();
        if (seenInboundIds.has(msgId)) {
          return;
        }
        trackBoundedSeenId(seenInboundIds, msgId);
      }

      const bubble: BufferedBubble = {
        text: input.text,
        createdAt: DateTime.formatIso(DateTime.toUtc(now)),
        messageType: input.messageType ?? (input.isVoiceNote ? "audio" : "text"),
        mediaSummary: input.mediaSummary ?? null,
        isVoiceNote: input.isVoiceNote === true,
        phone: input.phone ?? null,
        contactName: input.contactName ?? null,
        groupName: input.groupName ?? null,
        isGroup,
      };

      const delayMs = options.debounceMsOverride ?? autoReply.debounceMs;

      const previousFiber = yield* bufferLock.withPermits(1)(
        Effect.sync(() => {
          const prev = debounceFibers.get(jid) ?? null;
          const existing = pendingBuffers.get(jid) ?? [];
          existing.push(bubble);
          pendingBuffers.set(jid, existing);
          return prev;
        }),
      );

      if (previousFiber !== null) {
        yield* Fiber.interrupt(previousFiber);
      }

      let createdFiber: Fiber.Fiber<void, never> | null = null;
      const fiber = yield* Effect.gen(function* () {
        if (delayMs > 0) {
          yield* Effect.sleep(Duration.millis(delayMs));
        } else {
          yield* Effect.yieldNow;
        }
        yield* flushJidBuffer(jid, createdFiber);
      }).pipe(Effect.ignoreCause, Effect.forkIn(serviceScope));
      createdFiber = fiber;

      yield* bufferLock.withPermits(1)(
        Effect.sync(() => {
          if (pendingBuffers.has(jid)) {
            debounceFibers.set(jid, fiber);
          }
        }),
      );
    });

  const recordHumanTakeover: WhatsAppAutoReplyService["Service"]["recordHumanTakeover"] = Effect.fn(
    "WhatsAppAutoReplyService.recordHumanTakeover",
  )(function* (jid, contactName) {
    const trimmedJid = jid.trim();
    if (trimmedJid.length === 0 || trimmedJid === "status@broadcast") {
      return;
    }

    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => null));
    if (settings === null) return;

    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const privacyConfig = settings.privacyFirewall ?? DEFAULT_PRIVACY_FIREWALL;
    const privacyZone = evaluateContactPrivacyZone({
      senderId: trimmedJid,
      chatId: trimmedJid,
      senderName: contactName ?? null,
      groupName: null,
      config: { ...privacyConfig, paused: false },
      nowMs,
    });
    if (privacyZone.zone === "never_read") {
      return;
    }

    const autoReply = settings.messagingGateways.whatsapp.autoReply ?? DEFAULT_WHATSAPP_AUTO_REPLY;
    const cooldownMinutes = autoReply.humanTakeoverCooldownMinutes;
    const pausedUntilIso = DateTime.formatIso(
      DateTime.toUtc(DateTime.makeUnsafe(nowMs + cooldownMinutes * 60_000)),
    );
    const nowIso = DateTime.formatIso(DateTime.toUtc(now));
    const resolvedName = contactName?.trim() || trimmedJid;

    yield* sql`
        INSERT INTO whatsapp_contact_state (
          jid,
          contact_name,
          paused_until,
          manual_pause,
          replies_in_window,
          window_started_at,
          last_incoming_at,
          last_reply_at,
          updated_at
        )
        VALUES (
          ${trimmedJid},
          ${resolvedName},
          ${pausedUntilIso},
          ${0},
          ${0},
          ${null},
          ${null},
          ${null},
          ${nowIso}
        )
        ON CONFLICT(jid) DO UPDATE SET
          contact_name = CASE
            WHEN excluded.contact_name <> '' AND excluded.contact_name <> excluded.jid
              THEN excluded.contact_name
            ELSE whatsapp_contact_state.contact_name
          END,
          paused_until = ${pausedUntilIso},
          updated_at = ${nowIso}
      `.pipe(Effect.ignoreCause);
  });

  const bindTransport: WhatsAppAutoReplyService["Service"]["bindTransport"] = Effect.fn(
    "WhatsAppAutoReplyService.bindTransport",
  )(function* (transport) {
    yield* Ref.set(transportRef, transport);
  });

  const listInbox: WhatsAppAutoReplyService["Service"]["listInbox"] = Effect.fn(
    "WhatsAppAutoReplyService.listInbox",
  )(function* (input) {
    const limit = input.limit ?? 100;
    const rawMessages = yield* (
      input.jid
        ? sql`
            SELECT
              id,
              jid,
              contact_name,
              is_group,
              direction,
              message_type,
              body,
              media_summary,
              created_at
            FROM whatsapp_inbox_messages
            WHERE jid = ${input.jid}
            ORDER BY created_at DESC
            LIMIT ${limit}
          `
        : sql`
            SELECT
              id,
              jid,
              contact_name,
              is_group,
              direction,
              message_type,
              body,
              media_summary,
              created_at
            FROM whatsapp_inbox_messages
            ORDER BY created_at DESC
            LIMIT ${limit}
          `
    ).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toWhatsAppBotError("Failed to list WhatsApp inbox.", cause)),
    );

    const rawContacts = yield* sql`
      SELECT
        jid,
        contact_name,
        paused_until,
        manual_pause,
        replies_in_window,
        window_started_at,
        last_incoming_at,
        last_reply_at,
        updated_at
      FROM whatsapp_contact_state
      ORDER BY updated_at DESC
      LIMIT 200
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toWhatsAppBotError("Failed to list WhatsApp contacts.", cause)),
    );

    const rawCounts = yield* sql`
      SELECT status, COUNT(*) AS count
      FROM whatsapp_draft_replies
      WHERE status IN ('pending', 'escalated')
      GROUP BY status
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toWhatsAppBotError("Failed to count WhatsApp drafts.", cause)),
    );

    const [messageRows, contactRows, countRows] = yield* Effect.all([
      decodeInboxRows(rawMessages),
      decodeContactStateRows(rawContacts),
      decodeDraftCountRows(rawCounts),
    ]).pipe(
      Effect.mapError((cause) => toWhatsAppBotError("Failed to decode WhatsApp inbox.", cause)),
    );

    let pendingDraftCount = 0;
    let escalatedDraftCount = 0;
    for (const row of countRows) {
      if (row.status === "pending") pendingDraftCount = row.count;
      if (row.status === "escalated") escalatedDraftCount = row.count;
    }

    return {
      messages: messageRows.map(rowToInboxMessage),
      contacts: contactRows.map(rowToContactState),
      globalPaused: yield* Ref.get(globalPausedRef),
      pendingDraftCount,
      escalatedDraftCount,
    } satisfies WhatsAppInboxListResult;
  });

  const listDrafts: WhatsAppAutoReplyService["Service"]["listDrafts"] = Effect.fn(
    "WhatsAppAutoReplyService.listDrafts",
  )(function* (input) {
    const limit = input.limit ?? 100;
    const status = input.status ?? "all";
    const rawDrafts = yield* (
      status === "all"
        ? sql`
            SELECT
              id,
              jid,
              contact_name,
              incoming_summary,
              draft_text,
              reply_as_voice,
              source,
              status,
              escalation_reason,
              created_at,
              resolved_at
            FROM whatsapp_draft_replies
            ORDER BY created_at DESC
            LIMIT ${limit}
          `
        : sql`
            SELECT
              id,
              jid,
              contact_name,
              incoming_summary,
              draft_text,
              reply_as_voice,
              source,
              status,
              escalation_reason,
              created_at,
              resolved_at
            FROM whatsapp_draft_replies
            WHERE status = ${status}
            ORDER BY created_at DESC
            LIMIT ${limit}
          `
    ).pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toWhatsAppBotError("Failed to list WhatsApp drafts.", cause)),
    );

    const draftRows = yield* decodeDraftRows(rawDrafts).pipe(
      Effect.mapError((cause) => toWhatsAppBotError("Failed to decode WhatsApp drafts.", cause)),
    );

    return {
      drafts: draftRows.map(rowToDraftReply),
      globalPaused: yield* Ref.get(globalPausedRef),
    } satisfies WhatsAppDraftsListResult;
  });

  const readDraftById = Effect.fn("WhatsAppAutoReplyService.readDraftById")(function* (
    draftId: string,
  ) {
    const rawRows = yield* sql`
      SELECT
        id,
        jid,
        contact_name,
        incoming_summary,
        draft_text,
        reply_as_voice,
        source,
        status,
        escalation_reason,
        created_at,
        resolved_at
      FROM whatsapp_draft_replies
      WHERE id = ${draftId}
      LIMIT 1
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.mapError((cause) => toWhatsAppBotError("Failed to query WhatsApp draft.", cause)),
    );
    const rows = yield* decodeDraftRows(rawRows).pipe(
      Effect.mapError((cause) => toWhatsAppBotError("Failed to decode WhatsApp draft.", cause)),
    );
    return rows[0] ?? null;
  });

  const approveDraft: WhatsAppAutoReplyService["Service"]["approveDraft"] = Effect.fn(
    "WhatsAppAutoReplyService.approveDraft",
  )(function* (input) {
    const existing = yield* readDraftById(input.draftId);
    if (existing === null) {
      return yield* new WhatsAppBotError({
        message: `Draft "${input.draftId}" was not found.`,
      });
    }
    if (existing.status !== "pending" && existing.status !== "escalated") {
      return yield* new WhatsAppBotError({
        message: `Draft "${input.draftId}" is already ${existing.status}.`,
      });
    }

    const finalText = input.editedText?.trim() || existing.draft_text;
    const sendAsVoice = input.sendAsVoice ?? existing.reply_as_voice !== 0;
    const transport = yield* Ref.get(transportRef);

    let sent = false;
    if (transport !== null) {
      const delivery = yield* transport
        .sendWhatsAppReply(existing.jid, finalText, { asVoice: sendAsVoice })
        .pipe(Effect.orElseSucceed(() => ({ delivered: false })));
      sent = delivery.delivered;
    }

    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const nowIso = DateTime.formatIso(DateTime.toUtc(now));

    yield* sql`
      UPDATE whatsapp_draft_replies
      SET
        status = 'approved',
        draft_text = ${finalText},
        reply_as_voice = ${sendAsVoice ? 1 : 0},
        resolved_at = ${nowIso}
      WHERE id = ${input.draftId}
    `.pipe(
      Effect.mapError((cause) => toWhatsAppBotError("Failed to approve WhatsApp draft.", cause)),
    );

    if (sent) {
      yield* insertInboxMessage({
        jid: existing.jid,
        contactName: existing.contact_name,
        isGroup: existing.jid.toLowerCase().endsWith("@g.us"),
        direction: "out",
        messageType: sendAsVoice ? "audio" : "text",
        body: finalText,
        mediaSummary: sendAsVoice ? "Voice note reply" : null,
        createdAt: nowIso,
      });
      yield* recordReplySentForContact(existing.jid, existing.contact_name, nowMs, nowIso);
    }

    const updated = yield* readDraftById(input.draftId);
    if (updated === null) {
      return yield* new WhatsAppBotError({
        message: `Draft "${input.draftId}" disappeared after approval.`,
      });
    }

    return {
      draft: rowToDraftReply(updated),
      sent,
    } satisfies WhatsAppDraftApproveResult;
  });

  const dismissDraft: WhatsAppAutoReplyService["Service"]["dismissDraft"] = Effect.fn(
    "WhatsAppAutoReplyService.dismissDraft",
  )(function* (input) {
    const existing = yield* readDraftById(input.draftId);
    if (existing === null) {
      return yield* new WhatsAppBotError({
        message: `Draft "${input.draftId}" was not found.`,
      });
    }
    if (existing.status !== "pending" && existing.status !== "escalated") {
      return yield* new WhatsAppBotError({
        message: `Draft "${input.draftId}" is already ${existing.status}.`,
      });
    }

    const nowIso = DateTime.formatIso(DateTime.toUtc(yield* DateTime.now));
    yield* sql`
      UPDATE whatsapp_draft_replies
      SET
        status = 'dismissed',
        resolved_at = ${nowIso}
      WHERE id = ${input.draftId}
    `.pipe(
      Effect.mapError((cause) => toWhatsAppBotError("Failed to dismiss WhatsApp draft.", cause)),
    );

    const updated = yield* readDraftById(input.draftId);
    if (updated === null) {
      return yield* new WhatsAppBotError({
        message: `Draft "${input.draftId}" disappeared after dismissal.`,
      });
    }

    return {
      draft: rowToDraftReply(updated),
    } satisfies WhatsAppDraftDismissResult;
  });

  const setContactTakeover: WhatsAppAutoReplyService["Service"]["setContactTakeover"] = Effect.fn(
    "WhatsAppAutoReplyService.setContactTakeover",
  )(function* (input) {
    const existing = yield* readContactStateRow(input.jid);
    const now = yield* DateTime.now;
    const nowMs = DateTime.toEpochMillis(now);
    const nowIso = DateTime.formatIso(DateTime.toUtc(now));
    const contactName = input.contactName?.trim() || existing?.contact_name || input.jid;

    const pausedUntil: string | null =
      input.paused && input.durationMinutes !== undefined && input.durationMinutes !== null
        ? DateTime.formatIso(
            DateTime.toUtc(DateTime.makeUnsafe(nowMs + input.durationMinutes * 60_000)),
          )
        : null;
    const manualPause = input.paused && pausedUntil === null ? 1 : 0;

    yield* sql`
      INSERT INTO whatsapp_contact_state (
        jid,
        contact_name,
        paused_until,
        manual_pause,
        replies_in_window,
        window_started_at,
        last_incoming_at,
        last_reply_at,
        updated_at
      )
      VALUES (
        ${input.jid},
        ${contactName},
        ${pausedUntil},
        ${manualPause},
        ${existing?.replies_in_window ?? 0},
        ${existing?.window_started_at ?? null},
        ${existing?.last_incoming_at ?? null},
        ${existing?.last_reply_at ?? null},
        ${nowIso}
      )
      ON CONFLICT(jid) DO UPDATE SET
        contact_name = ${contactName},
        paused_until = ${pausedUntil},
        manual_pause = ${manualPause},
        updated_at = ${nowIso}
    `.pipe(
      Effect.mapError((cause) => toWhatsAppBotError("Failed to update contact takeover.", cause)),
    );

    const updated = yield* readContactStateRow(input.jid);
    if (updated === null) {
      return yield* new WhatsAppBotError({
        message: `Contact state for "${input.jid}" was not found after update.`,
      });
    }

    return {
      contact: rowToContactState(updated),
    } satisfies WhatsAppContactTakeoverResult;
  });

  const setGlobalPause: WhatsAppAutoReplyService["Service"]["setGlobalPause"] = Effect.fn(
    "WhatsAppAutoReplyService.setGlobalPause",
  )(function* (input) {
    yield* Ref.set(globalPausedRef, input.paused);
    return {
      globalPaused: input.paused,
    } satisfies WhatsAppBotSetGlobalPauseResult;
  });

  return WhatsAppAutoReplyService.of({
    handleIncomingMessage,
    recordHumanTakeover,
    bindTransport,
    listInbox,
    listDrafts,
    approveDraft,
    dismissDraft,
    setContactTakeover,
    setGlobalPause,
  });
});

export const layer = Layer.effect(WhatsAppAutoReplyService, makeWithOptions());

export const makeLayerForTest = (options: WhatsAppAutoReplyTestOptions = {}) =>
  Layer.effect(WhatsAppAutoReplyService, makeWithOptions(options));
