import {
  EmailDigestItem,
  EmailDraftReply,
  EmailGatewayError,
  OrchestratorMcpFailure,
  SkillForgeEntry,
  SkillForgeError,
  SkillForgeScope,
  TrimmedNonEmptyString,
  WhatsAppBotError,
  WhatsAppContactState,
  WhatsAppDraftReply,
  WhatsAppInboxMessage,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../../McpInvocationContext.ts";

const dependencies = [McpInvocationContext.McpInvocationContext];

const ServiceUnavailableResult = Schema.Struct({
  available: Schema.Literal(false),
  message: Schema.String,
});

const SkillForgeToolFailure = Schema.Union([SkillForgeError, OrchestratorMcpFailure]);
const EmailToolFailure = Schema.Union([EmailGatewayError, OrchestratorMcpFailure]);
const WhatsAppToolFailure = Schema.Union([WhatsAppBotError, OrchestratorMcpFailure]);

export const OrbisSkillsListInput = Schema.Struct({
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type OrbisSkillsListInput = typeof OrbisSkillsListInput.Type;

export const OrbisSkillsListResult = Schema.Union([
  ServiceUnavailableResult,
  Schema.Struct({
    available: Schema.Literal(true),
    skills: Schema.Array(SkillForgeEntry),
    totalCount: Schema.Int,
  }),
]);
export type OrbisSkillsListResult = typeof OrbisSkillsListResult.Type;

export const OrbisSkillsUpsertInput = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  description: Schema.String.check(Schema.isMaxLength(1000)),
  bodyMarkdown: Schema.String.check(Schema.isMaxLength(50_000)),
  triggers: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(120))).check(
      Schema.isMaxLength(32),
    ),
  ),
  scope: Schema.optional(SkillForgeScope),
  enabled: Schema.optional(Schema.Boolean),
});
export type OrbisSkillsUpsertInput = typeof OrbisSkillsUpsertInput.Type;

export const OrbisSkillsUpsertResult = Schema.Union([
  ServiceUnavailableResult,
  Schema.Struct({
    available: Schema.Literal(true),
    skill: SkillForgeEntry,
  }),
]);
export type OrbisSkillsUpsertResult = typeof OrbisSkillsUpsertResult.Type;

export const OrbisEmailSearchInput = Schema.Struct({
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
});
export type OrbisEmailSearchInput = typeof OrbisEmailSearchInput.Type;

export const OrbisEmailSearchResult = Schema.Union([
  ServiceUnavailableResult,
  Schema.Struct({
    available: Schema.Literal(true),
    enabled: Schema.Boolean,
    items: Schema.Array(EmailDigestItem),
    fetchedAt: Schema.String,
    message: Schema.optional(Schema.String),
  }),
]);
export type OrbisEmailSearchResult = typeof OrbisEmailSearchResult.Type;

export const OrbisEmailDraftInput = Schema.Struct({
  to: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  subject: Schema.String.check(Schema.isMaxLength(500)),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
  replyToUid: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  originalSnippet: Schema.optional(Schema.String.check(Schema.isMaxLength(2000))),
});
export type OrbisEmailDraftInput = typeof OrbisEmailDraftInput.Type;

export const OrbisEmailDraftResult = Schema.Union([
  ServiceUnavailableResult,
  Schema.Struct({
    available: Schema.Literal(true),
    draft: EmailDraftReply,
  }),
]);
export type OrbisEmailDraftResult = typeof OrbisEmailDraftResult.Type;

export const OrbisWhatsAppInboxInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
  unreadOnly: Schema.optional(Schema.Boolean),
});
export type OrbisWhatsAppInboxInput = typeof OrbisWhatsAppInboxInput.Type;

export const OrbisWhatsAppInboxResult = Schema.Union([
  ServiceUnavailableResult,
  Schema.Struct({
    available: Schema.Literal(true),
    messages: Schema.Array(WhatsAppInboxMessage),
    contacts: Schema.Array(WhatsAppContactState),
    globalPaused: Schema.Boolean,
    pendingDraftCount: Schema.Int,
    escalatedDraftCount: Schema.Int,
  }),
]);
export type OrbisWhatsAppInboxResult = typeof OrbisWhatsAppInboxResult.Type;

export const OrbisWhatsAppDraftReplyInput = Schema.Struct({
  chatId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  messageId: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  body: TrimmedNonEmptyString.check(Schema.isMaxLength(4_000)),
});
export type OrbisWhatsAppDraftReplyInput = typeof OrbisWhatsAppDraftReplyInput.Type;

export const OrbisWhatsAppDraftReplyResult = Schema.Union([
  ServiceUnavailableResult,
  Schema.Struct({
    available: Schema.Literal(true),
    persisted: Schema.Boolean,
    draft: WhatsAppDraftReply,
  }),
]);
export type OrbisWhatsAppDraftReplyResult = typeof OrbisWhatsAppDraftReplyResult.Type;

const OrbisSkillsListTool = Tool.make("orbis_skills_list", {
  description: "List or search SkillForge skills.",
  parameters: OrbisSkillsListInput,
  success: OrbisSkillsListResult,
  failure: SkillForgeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "List Orbis skills")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OrbisSkillsUpsertTool = Tool.make("orbis_skills_upsert", {
  description: "Create or update a SkillForge skill.",
  parameters: OrbisSkillsUpsertInput,
  success: OrbisSkillsUpsertResult,
  failure: SkillForgeToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Upsert Orbis skill")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OrbisEmailSearchTool = Tool.make("orbis_email_search", {
  description: "Search recent emails via the EmailGateway digest.",
  parameters: OrbisEmailSearchInput,
  success: OrbisEmailSearchResult,
  failure: EmailToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Search Orbis email")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, true)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OrbisEmailDraftTool = Tool.make("orbis_email_draft", {
  description: "Queue an email draft for human review (draft only, never auto-sends).",
  parameters: OrbisEmailDraftInput,
  success: OrbisEmailDraftResult,
  failure: EmailToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Draft Orbis email")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OrbisWhatsAppInboxTool = Tool.make("orbis_whatsapp_inbox", {
  description: "Read WhatsApp inbox messages and contact states.",
  parameters: OrbisWhatsAppInboxInput,
  success: OrbisWhatsAppInboxResult,
  failure: WhatsAppToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Read WhatsApp inbox")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

const OrbisWhatsAppDraftReplyTool = Tool.make("orbis_whatsapp_draft_reply", {
  description: "Queue a WhatsApp reply draft for human review (draft only, never auto-sends).",
  parameters: OrbisWhatsAppDraftReplyInput,
  success: OrbisWhatsAppDraftReplyResult,
  failure: WhatsAppToolFailure,
  failureMode: "return",
  dependencies,
})
  .annotate(Tool.Title, "Draft WhatsApp reply")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const OrbisToolkit = Toolkit.make(
  OrbisSkillsListTool,
  OrbisSkillsUpsertTool,
  OrbisEmailSearchTool,
  OrbisEmailDraftTool,
  OrbisWhatsAppInboxTool,
  OrbisWhatsAppDraftReplyTool,
);
