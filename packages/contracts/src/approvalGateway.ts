import * as Schema from "effect/Schema";

import { ApprovalGatewayFormat, MAX_APPROVAL_GATEWAY_URL_LENGTH } from "./settings.ts";

export const ApprovalGatewayTestInput = Schema.Struct({
  webhookUrl: Schema.optional(
    Schema.String.check(Schema.isMaxLength(MAX_APPROVAL_GATEWAY_URL_LENGTH)),
  ),
  webhookFormat: Schema.optional(ApprovalGatewayFormat),
});
export type ApprovalGatewayTestInput = typeof ApprovalGatewayTestInput.Type;

export const ApprovalGatewayTestResult = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.NullOr(Schema.Int),
  message: Schema.String,
});
export type ApprovalGatewayTestResult = typeof ApprovalGatewayTestResult.Type;

export class ApprovalGatewayError extends Schema.TaggedError<ApprovalGatewayError>()(
  "ApprovalGatewayError",
  {
    message: Schema.String,
  },
) {}
