import {
  EmailGatewayError,
  OrchestratorMcpFailure,
  WhatsAppBotError,
  type WhatsAppDraftReply,
} from "@t3tools/contracts";
import { sanitizeEmailHeaderValue, validateEmailAddress } from "@t3tools/shared/skillForge";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as EmailGatewayService from "../../../workspace/EmailGatewayService.ts";
import * as SkillForgeService from "../../../workspace/SkillForgeService.ts";
import * as WhatsAppAutoReplyService from "../../../workspace/WhatsAppAutoReplyService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { OrbisToolkit } from "./tools.ts";

const DEFAULT_SKILLS_LIST_LIMIT = 50;
const DEFAULT_EMAIL_SEARCH_LIMIT = 20;
const MAX_EMAIL_DIGEST_LIMIT = 50;

function unavailableResponse(serviceName: string) {
  return {
    available: false as const,
    message: `${serviceName} is unavailable in this server configuration.`,
  };
}

function assertReadCapability(
  context: McpInvocationContext.McpInvocationScope,
  message: string,
): Effect.Effect<void, OrchestratorMcpFailure> {
  if (!context.capabilities.has("orchestration")) {
    return Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message }));
  }
  return Effect.void;
}

function assertWriteCapability(
  context: McpInvocationContext.McpInvocationScope,
  message: string,
): Effect.Effect<void, OrchestratorMcpFailure> {
  if (context.client?.access === "read-only" || !context.capabilities.has("orchestration")) {
    return Effect.fail(new OrchestratorMcpFailure({ code: "capability_denied", message }));
  }
  return Effect.void;
}

function hasValidRecipientEmail(raw: string): boolean {
  if (typeof raw !== "string" || raw.length === 0 || /[\r\n\0]/.test(raw)) {
    return false;
  }
  const trimmed = raw.trim();
  const angleMatch = /^(?:[^<>]*<([^<>]+)>)$/.exec(trimmed);
  const candidate = angleMatch ? (angleMatch[1] ?? "").trim() : trimmed;
  return validateEmailAddress(candidate);
}

let fallbackDraftSeq = 0;

const generateDraftId = Effect.fnUntraced(function* () {
  const randomOpt = yield* Effect.serviceOption(SecureRandom.SecureRandom);
  if (Option.isSome(randomOpt)) {
    const uuid = yield* randomOpt.value.uuidV4();
    return `wad_${uuid.replace(/-/g, "").slice(0, 12)}`;
  }
  const nowMs = DateTime.toEpochMillis(yield* DateTime.now);
  fallbackDraftSeq = (fallbackDraftSeq + 1) % 1_000_000;
  return `wad_${nowMs.toString(36)}${fallbackDraftSeq.toString(36)}`;
});

const handlers = {
  orbis_skills_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      yield* assertReadCapability(context, "Credential cannot list Orbis skills.");

      const skillForgeOpt = yield* Effect.serviceOption(SkillForgeService.SkillForgeService);
      if (Option.isNone(skillForgeOpt)) {
        return unavailableResponse("SkillForgeService");
      }

      const trimmedQuery = input.query?.trim();
      const result = yield* skillForgeOpt.value.listSkills(
        trimmedQuery && trimmedQuery.length > 0 ? { query: trimmedQuery } : undefined,
      );
      const limit = input.limit ?? DEFAULT_SKILLS_LIST_LIMIT;
      return {
        available: true as const,
        skills: result.skills.slice(0, limit),
        totalCount: result.skills.length,
      };
    }),
  ),

  orbis_skills_upsert: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      yield* assertWriteCapability(context, "Credential cannot upsert Orbis skills.");

      const skillForgeOpt = yield* Effect.serviceOption(SkillForgeService.SkillForgeService);
      if (Option.isNone(skillForgeOpt)) {
        return unavailableResponse("SkillForgeService");
      }

      const result = yield* skillForgeOpt.value.upsertSkill({
        name: input.name,
        description: input.description,
        bodyMarkdown: input.bodyMarkdown,
        ...(input.triggers !== undefined ? { triggers: input.triggers } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
      });
      return {
        available: true as const,
        skill: result.skill,
      };
    }),
  ),

  orbis_email_search: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      yield* assertReadCapability(context, "Credential cannot search Orbis email.");

      const emailOpt = yield* Effect.serviceOption(EmailGatewayService.EmailGatewayService);
      if (Option.isNone(emailOpt)) {
        return unavailableResponse("EmailGatewayService");
      }

      const query = input.query?.trim().toLowerCase() ?? "";
      const limit = input.limit ?? DEFAULT_EMAIL_SEARCH_LIMIT;
      const digest = yield* emailOpt.value.fetchDigest(
        query.length > 0 ? { limit: MAX_EMAIL_DIGEST_LIMIT, unreadOnly: false } : { limit },
      );

      const filtered =
        query.length > 0
          ? digest.items
              .filter(
                (item) =>
                  item.from.toLowerCase().includes(query) ||
                  item.subject.toLowerCase().includes(query) ||
                  item.snippet.toLowerCase().includes(query) ||
                  item.uid.toLowerCase().includes(query),
              )
              .slice(0, limit)
          : digest.items.slice(0, limit);

      return {
        available: true as const,
        enabled: digest.enabled,
        items: filtered,
        fetchedAt: digest.fetchedAt,
        ...(!digest.enabled ? { message: "Email gateway is disabled in settings." } : {}),
      };
    }),
  ),

  orbis_email_draft: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      yield* assertWriteCapability(context, "Credential cannot create Orbis email drafts.");

      const emailOpt = yield* Effect.serviceOption(EmailGatewayService.EmailGatewayService);
      if (Option.isNone(emailOpt)) {
        return unavailableResponse("EmailGatewayService");
      }

      if (!hasValidRecipientEmail(input.to)) {
        return yield* new EmailGatewayError({
          message: "Recipient email address is invalid or contains unsafe control characters.",
        });
      }

      const safeTo = sanitizeEmailHeaderValue(input.to);
      const safeSubject = sanitizeEmailHeaderValue(input.subject);
      const created = yield* emailOpt.value.createDraft({
        uid: input.replyToUid?.trim() || "orbis-mcp-draft",
        fromAddress: safeTo,
        subject: safeSubject,
        originalSnippet: input.originalSnippet ?? "",
        draftBody: input.body,
      });

      return {
        available: true as const,
        draft: created.draft,
      };
    }),
  ),

  orbis_whatsapp_inbox: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      yield* assertReadCapability(context, "Credential cannot read Orbis WhatsApp inbox.");

      const waOpt = yield* Effect.serviceOption(WhatsAppAutoReplyService.WhatsAppAutoReplyService);
      if (Option.isNone(waOpt)) {
        return unavailableResponse("WhatsAppAutoReplyService");
      }

      const inbox = yield* waOpt.value.listInbox(
        input.limit !== undefined ? { limit: input.limit } : {},
      );

      if (input.unreadOnly !== true) {
        return {
          available: true as const,
          ...inbox,
        };
      }

      const lastReplyByJid = new Map(
        inbox.contacts.map((contact) => [contact.jid, contact.lastReplyAt]),
      );
      const unreadMessages = inbox.messages.filter((msg) => {
        if (msg.direction !== "in") return false;
        const lastReplyAt = lastReplyByJid.get(msg.jid) ?? null;
        return lastReplyAt === null || msg.createdAt > lastReplyAt;
      });

      return {
        available: true as const,
        ...inbox,
        messages: unreadMessages,
      };
    }),
  ),

  orbis_whatsapp_draft_reply: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const context = yield* McpInvocationContext.McpInvocationContext;
      yield* assertWriteCapability(context, "Credential cannot create WhatsApp reply drafts.");

      const chatId = input.chatId?.trim();
      const messageId = input.messageId?.trim();
      if (!chatId && !messageId) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Provide chatId or messageId to draft a WhatsApp reply.",
        });
      }

      const waOpt = yield* Effect.serviceOption(WhatsAppAutoReplyService.WhatsAppAutoReplyService);
      if (Option.isNone(waOpt)) {
        return unavailableResponse("WhatsAppAutoReplyService");
      }

      let jid = chatId ?? "";
      let contactName = jid;
      let incomingSummary = "";

      if (messageId) {
        const inbox = yield* waOpt.value.listInbox({
          ...(chatId ? { jid: chatId } : {}),
          limit: 200,
        });
        const matched = inbox.messages.find((msg) => msg.id === messageId);
        if (matched !== undefined) {
          jid = matched.jid;
          contactName = matched.contactName || matched.jid;
          incomingSummary = matched.body.slice(0, 500);
        } else if (!chatId) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `WhatsApp message "${messageId}" was not found.`,
          });
        } else {
          const contact = inbox.contacts.find((c) => c.jid === chatId);
          contactName = contact?.contactName || chatId;
          incomingSummary = inbox.messages[0]?.body.slice(0, 500) ?? "";
        }
      } else if (chatId) {
        const inbox = yield* waOpt.value.listInbox({ jid: chatId, limit: 1 });
        const contact = inbox.contacts.find((c) => c.jid === chatId);
        contactName = inbox.messages[0]?.contactName || contact?.contactName || chatId;
        incomingSummary = inbox.messages[0]?.body.slice(0, 500) ?? "";
      }

      const id = yield* generateDraftId();
      const now = yield* DateTime.now;
      const createdAt = DateTime.formatIso(DateTime.toUtc(now));
      const draft: WhatsAppDraftReply = {
        id: id as WhatsAppDraftReply["id"],
        jid: jid as WhatsAppDraftReply["jid"],
        contactName,
        incomingSummary,
        draftText: input.body,
        replyAsVoice: false,
        source: "manual",
        status: "pending",
        escalationReason: null,
        createdAt,
        resolvedAt: null,
      };

      let persisted = false;
      const sqlOpt = yield* Effect.serviceOption(SqlClient.SqlClient);
      if (Option.isSome(sqlOpt)) {
        const sql = sqlOpt.value;
        const tables = yield* sql<{ name: string }>`
          SELECT name
          FROM sqlite_master
          WHERE type = 'table' AND name = 'whatsapp_draft_replies'
          LIMIT 1
        `.pipe(
          Effect.mapError(
            (cause) =>
              new WhatsAppBotError({
                message: "Failed to check WhatsApp draft storage.",
                cause,
              }),
          ),
        );
        if (tables.length > 0) {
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
              ${draft.id},
              ${draft.jid},
              ${draft.contactName},
              ${draft.incomingSummary},
              ${draft.draftText},
              ${0},
              ${draft.source},
              ${draft.status},
              ${draft.escalationReason},
              ${draft.createdAt},
              ${draft.resolvedAt}
            )
          `.pipe(
            Effect.mapError(
              (cause) =>
                new WhatsAppBotError({
                  message: "Failed to persist WhatsApp reply draft.",
                  cause,
                }),
            ),
          );
          persisted = true;
        }
      }

      return {
        available: true as const,
        persisted,
        draft,
      };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof OrbisToolkit.tools>;

export const layer = McpToolAccess.toLayer(OrbisToolkit, handlers);
