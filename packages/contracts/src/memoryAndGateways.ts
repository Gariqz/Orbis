import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { MessagingGatewayChannel, ProjectMemorySelfImproveMode } from "./settings.ts";

export const MemoryProposalKind = Schema.Literals([
  "preference",
  "decision",
  "pitfall",
  "journal",
  "skill",
]);
export type MemoryProposalKind = typeof MemoryProposalKind.Type;

export const MemoryScope = Schema.Literals(["global", "project", "skill"]);
export type MemoryScope = typeof MemoryScope.Type;

export const MemoryProposalConfidence = Schema.Literals(["high", "medium", "low"]);
export type MemoryProposalConfidence = typeof MemoryProposalConfidence.Type;

export const MemorySnippet = Schema.Struct({
  filePath: Schema.String,
  relativePath: Schema.String,
  sectionTitle: Schema.String,
  excerpt: Schema.String,
  score: Schema.Number,
  updatedAt: Schema.String,
});
export type MemorySnippet = typeof MemorySnippet.Type;

export const MemoryProposal = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: MemoryProposalKind,
  title: Schema.String,
  content: Schema.String,
  targetFile: Schema.String,
  sourceThreadId: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  confidence: MemoryProposalConfidence,
  scope: Schema.optional(MemoryScope),
  supersedesId: Schema.optional(Schema.NullOr(Schema.String)),
});
export type MemoryProposal = typeof MemoryProposal.Type;

export const MemoryRetrieveInput = Schema.Struct({
  projectName: Schema.String,
  query: Schema.String,
  maxChars: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 200, maximum: 8000 }))),
});
export type MemoryRetrieveInput = typeof MemoryRetrieveInput.Type;

export const MemoryRetrieveResult = Schema.Struct({
  vaultAvailable: Schema.Boolean,
  snippets: Schema.Array(MemorySnippet),
  formattedContext: Schema.String,
});
export type MemoryRetrieveResult = typeof MemoryRetrieveResult.Type;

export const MemoryConsolidateInput = Schema.Struct({
  threadId: ThreadId,
  projectName: Schema.optional(Schema.String),
  modeOverride: Schema.optional(ProjectMemorySelfImproveMode),
});
export type MemoryConsolidateInput = typeof MemoryConsolidateInput.Type;

export const MemoryConsolidateResult = Schema.Struct({
  mode: ProjectMemorySelfImproveMode,
  extractedCount: NonNegativeInt,
  writtenFiles: Schema.Array(Schema.String),
  proposals: Schema.Array(MemoryProposal),
  skippedReason: Schema.optional(Schema.String),
});
export type MemoryConsolidateResult = typeof MemoryConsolidateResult.Type;

export const MemoryProposalsListResult = Schema.Struct({
  proposals: Schema.Array(MemoryProposal),
});
export type MemoryProposalsListResult = typeof MemoryProposalsListResult.Type;

export const MemoryProposalAction = Schema.Literals(["approve", "dismiss"]);
export type MemoryProposalAction = typeof MemoryProposalAction.Type;

export const MemoryProposalResolveInput = Schema.Struct({
  proposalId: TrimmedNonEmptyString,
  action: MemoryProposalAction,
});
export type MemoryProposalResolveInput = typeof MemoryProposalResolveInput.Type;

export const MemoryProposalResolveResult = Schema.Struct({
  ok: Schema.Boolean,
  writtenFile: Schema.optional(Schema.String),
  remainingCount: NonNegativeInt,
});
export type MemoryProposalResolveResult = typeof MemoryProposalResolveResult.Type;

export class MemoryServiceError extends Schema.TaggedError<MemoryServiceError>()(
  "MemoryServiceError",
  {
    message: Schema.String,
  },
) {}

export const MessagingGatewayConnectionState = Schema.Literals([
  "disconnected",
  "connecting",
  "qr_ready",
  "connected",
  "error",
]);
export type MessagingGatewayConnectionState = typeof MessagingGatewayConnectionState.Type;

export const MessagingGatewayChannelStatus = Schema.Struct({
  channel: MessagingGatewayChannel,
  enabled: Schema.Boolean,
  state: MessagingGatewayConnectionState,
  accountLabel: Schema.NullOr(Schema.String),
  qrCode: Schema.NullOr(Schema.String),
  pairingCode: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  activeMappings: NonNegativeInt,
  updatedAt: Schema.String,
  lastInboundAt: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  lastPairedAt: Schema.NullOr(Schema.String).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  lastVerifiedAt: Schema.NullOr(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
});
export type MessagingGatewayChannelStatus = typeof MessagingGatewayChannelStatus.Type;

export const MessagingGatewaysStatusResult = Schema.Struct({
  channels: Schema.Array(MessagingGatewayChannelStatus),
  whatsappDriverInstalled: Schema.Boolean,
});
export type MessagingGatewaysStatusResult = typeof MessagingGatewaysStatusResult.Type;

export const MessagingGatewayActionKind = Schema.Literals([
  "connect",
  "disconnect",
  "generate_pairing_code",
  "logout",
]);
export type MessagingGatewayActionKind = typeof MessagingGatewayActionKind.Type;

export const MessagingGatewayActionInput = Schema.Struct({
  channel: MessagingGatewayChannel,
  action: MessagingGatewayActionKind,
});
export type MessagingGatewayActionInput = typeof MessagingGatewayActionInput.Type;

export const MessagingGatewayActionResult = Schema.Struct({
  ok: Schema.Boolean,
  message: Schema.String,
  status: MessagingGatewayChannelStatus,
});
export type MessagingGatewayActionResult = typeof MessagingGatewayActionResult.Type;

export const MessagingGatewayTestMessageInput = Schema.Struct({
  channel: MessagingGatewayChannel,
  targetId: Schema.optional(Schema.String.check(Schema.isMaxLength(160))),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(1000))),
});
export type MessagingGatewayTestMessageInput = typeof MessagingGatewayTestMessageInput.Type;

export class MessagingGatewayError extends Schema.TaggedError<MessagingGatewayError>()(
  "MessagingGatewayError",
  {
    message: Schema.String,
  },
) {}
