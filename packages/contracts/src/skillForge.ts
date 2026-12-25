import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  TrimmedNonEmptyString,
  TrimmedString,
} from "./baseSchemas.ts";

export const SkillForgeScope = Schema.Literals(["global", "project"]);
export type SkillForgeScope = typeof SkillForgeScope.Type;

export const SkillForgeSource = Schema.Literals(["auto", "manual", "imported"]);
export type SkillForgeSource = typeof SkillForgeSource.Type;

export const SkillForgeEntry = Schema.Struct({
  slug: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  description: Schema.String.check(Schema.isMaxLength(1000)),
  triggers: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(120))).check(
    Schema.isMaxLength(32),
  ),
  bodyMarkdown: Schema.String.check(Schema.isMaxLength(50_000)),
  version: PositiveInt,
  scope: SkillForgeScope,
  projectKey: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  enabled: Schema.Boolean,
  source: SkillForgeSource,
  usageCount: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type SkillForgeEntry = typeof SkillForgeEntry.Type;

export const UserStyleProfile = Schema.Struct({
  preferredLanguage: TrimmedString.check(Schema.isMaxLength(40)).pipe(
    Schema.withDecodingDefault(Effect.succeed("auto")),
  ),
  replyTone: TrimmedString.check(Schema.isMaxLength(40)).pipe(
    Schema.withDecodingDefault(Effect.succeed("concise")),
  ),
  codingPreferences: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200)))
    .check(Schema.isMaxLength(50))
    .pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  workHoursNote: Schema.String.check(Schema.isMaxLength(500)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  updatedAt: IsoDateTime.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type UserStyleProfile = typeof UserStyleProfile.Type;
export const DEFAULT_USER_STYLE_PROFILE: UserStyleProfile = Schema.decodeSync(UserStyleProfile)({});

export const EmailDraftStatus = Schema.Literals(["pending", "approved", "sent", "dismissed"]);
export type EmailDraftStatus = typeof EmailDraftStatus.Type;

export const EmailDigestItem = Schema.Struct({
  uid: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  from: Schema.String.check(Schema.isMaxLength(320)),
  subject: Schema.String.check(Schema.isMaxLength(500)),
  date: Schema.String.check(Schema.isMaxLength(120)),
  snippet: Schema.String.check(Schema.isMaxLength(2000)),
});
export type EmailDigestItem = typeof EmailDigestItem.Type;

export const EmailDraftReply = Schema.Struct({
  id: TrimmedNonEmptyString,
  uid: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  fromAddress: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  subject: Schema.String.check(Schema.isMaxLength(500)),
  originalSnippet: Schema.String.check(Schema.isMaxLength(2000)),
  draftBody: Schema.String.check(Schema.isMaxLength(20_000)),
  status: EmailDraftStatus,
  createdAt: IsoDateTime,
  sentAt: Schema.NullOr(IsoDateTime),
});
export type EmailDraftReply = typeof EmailDraftReply.Type;

export class SkillForgeError extends Schema.TaggedError<SkillForgeError>()("SkillForgeError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export class EmailGatewayError extends Schema.TaggedError<EmailGatewayError>()(
  "EmailGatewayError",
  {
    message: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export const SkillsListInput = Schema.Struct({
  scope: Schema.optional(SkillForgeScope),
  projectKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(512)))),
  includeDisabled: Schema.optional(Schema.Boolean),
});
export type SkillsListInput = typeof SkillsListInput.Type;

export const SkillsListResult = Schema.Struct({
  skills: Schema.Array(SkillForgeEntry),
});
export type SkillsListResult = typeof SkillsListResult.Type;

export const SkillsUpsertInput = Schema.Struct({
  slug: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  description: Schema.String.check(Schema.isMaxLength(1000)),
  triggers: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(120))).check(
      Schema.isMaxLength(32),
    ),
  ),
  bodyMarkdown: Schema.String.check(Schema.isMaxLength(50_000)),
  scope: Schema.optional(SkillForgeScope),
  projectKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(512)))),
  enabled: Schema.optional(Schema.Boolean),
  source: Schema.optional(SkillForgeSource),
});
export type SkillsUpsertInput = typeof SkillsUpsertInput.Type;

export const SkillsUpsertResult = Schema.Struct({
  skill: SkillForgeEntry,
});
export type SkillsUpsertResult = typeof SkillsUpsertResult.Type;

export const SkillsSetEnabledInput = Schema.Struct({
  slug: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  enabled: Schema.Boolean,
});
export type SkillsSetEnabledInput = typeof SkillsSetEnabledInput.Type;

export const SkillsSetEnabledResult = Schema.Struct({
  skill: SkillForgeEntry,
});
export type SkillsSetEnabledResult = typeof SkillsSetEnabledResult.Type;

export const SkillsDeleteInput = Schema.Struct({
  slug: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type SkillsDeleteInput = typeof SkillsDeleteInput.Type;

export const SkillsDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type SkillsDeleteResult = typeof SkillsDeleteResult.Type;

export const SkillsImportMarkdownInput = Schema.Struct({
  markdown: TrimmedNonEmptyString.check(Schema.isMaxLength(60_000)),
  scope: Schema.optional(SkillForgeScope),
  projectKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(512)))),
  enabled: Schema.optional(Schema.Boolean),
});
export type SkillsImportMarkdownInput = typeof SkillsImportMarkdownInput.Type;

export const SkillsImportMarkdownResult = Schema.Struct({
  skill: SkillForgeEntry,
});
export type SkillsImportMarkdownResult = typeof SkillsImportMarkdownResult.Type;

export const SkillsExportMarkdownInput = Schema.Struct({
  slug: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type SkillsExportMarkdownInput = typeof SkillsExportMarkdownInput.Type;

export const SkillsExportMarkdownResult = Schema.Struct({
  slug: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  markdown: Schema.String,
});
export type SkillsExportMarkdownResult = typeof SkillsExportMarkdownResult.Type;

export const UserStyleProfileGetInput = Schema.Struct({});
export type UserStyleProfileGetInput = typeof UserStyleProfileGetInput.Type;

export const UserStyleProfileGetResult = Schema.Struct({
  profile: UserStyleProfile,
});
export type UserStyleProfileGetResult = typeof UserStyleProfileGetResult.Type;

export const UserStyleProfileUpdateInput = Schema.Struct({
  preferredLanguage: Schema.optional(TrimmedString.check(Schema.isMaxLength(40))),
  replyTone: Schema.optional(TrimmedString.check(Schema.isMaxLength(40))),
  codingPreferences: Schema.optional(
    Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).check(
      Schema.isMaxLength(50),
    ),
  ),
  workHoursNote: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
});
export type UserStyleProfileUpdateInput = typeof UserStyleProfileUpdateInput.Type;

export const UserStyleProfileUpdateResult = Schema.Struct({
  profile: UserStyleProfile,
});
export type UserStyleProfileUpdateResult = typeof UserStyleProfileUpdateResult.Type;

export const UserStyleProfileClearInput = Schema.Struct({});
export type UserStyleProfileClearInput = typeof UserStyleProfileClearInput.Type;

export const UserStyleProfileClearResult = Schema.Struct({
  profile: UserStyleProfile,
});
export type UserStyleProfileClearResult = typeof UserStyleProfileClearResult.Type;

export const EmailGatewayDigestInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50 }))),
  mailbox: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  unreadOnly: Schema.optional(Schema.Boolean),
});
export type EmailGatewayDigestInput = typeof EmailGatewayDigestInput.Type;

export const EmailGatewayDigestResult = Schema.Struct({
  items: Schema.Array(EmailDigestItem),
  fetchedAt: IsoDateTime,
});
export type EmailGatewayDigestResult = typeof EmailGatewayDigestResult.Type;

export const EmailGatewayDraftsListInput = Schema.Struct({
  status: Schema.optional(Schema.Union([EmailDraftStatus, Schema.Literal("all")])),
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 200 }))),
});
export type EmailGatewayDraftsListInput = typeof EmailGatewayDraftsListInput.Type;

export const EmailGatewayDraftsListResult = Schema.Struct({
  drafts: Schema.Array(EmailDraftReply),
});
export type EmailGatewayDraftsListResult = typeof EmailGatewayDraftsListResult.Type;

export const EmailGatewayDraftCreateInput = Schema.Struct({
  uid: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  fromAddress: TrimmedNonEmptyString.check(Schema.isMaxLength(320)),
  subject: Schema.String.check(Schema.isMaxLength(500)),
  originalSnippet: Schema.String.check(Schema.isMaxLength(2000)),
  draftBody: TrimmedNonEmptyString.check(Schema.isMaxLength(20_000)),
});
export type EmailGatewayDraftCreateInput = typeof EmailGatewayDraftCreateInput.Type;

export const EmailGatewayDraftCreateResult = Schema.Struct({
  draft: EmailDraftReply,
});
export type EmailGatewayDraftCreateResult = typeof EmailGatewayDraftCreateResult.Type;

export const EmailGatewayDraftApproveSendInput = Schema.Struct({
  draftId: TrimmedNonEmptyString,
  editedSubject: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  editedBody: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(20_000))),
});
export type EmailGatewayDraftApproveSendInput = typeof EmailGatewayDraftApproveSendInput.Type;

export const EmailGatewayDraftApproveSendResult = Schema.Struct({
  draft: EmailDraftReply,
  sent: Schema.Boolean,
});
export type EmailGatewayDraftApproveSendResult = typeof EmailGatewayDraftApproveSendResult.Type;

export const EmailGatewayDraftDismissInput = Schema.Struct({
  draftId: TrimmedNonEmptyString,
});
export type EmailGatewayDraftDismissInput = typeof EmailGatewayDraftDismissInput.Type;

export const EmailGatewayDraftDismissResult = Schema.Struct({
  draft: EmailDraftReply,
});
export type EmailGatewayDraftDismissResult = typeof EmailGatewayDraftDismissResult.Type;
