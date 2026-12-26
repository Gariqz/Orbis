import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const VerificationTier = Schema.Literals(["fast_lint", "targeted_test", "full_build"]);
export type VerificationTier = typeof VerificationTier.Type;

export const AcceptanceCriterionStatus = Schema.Literals(["pending", "passed", "failed"]);
export type AcceptanceCriterionStatus = typeof AcceptanceCriterionStatus.Type;

export const AcceptanceCriterion = Schema.Struct({
  id: TrimmedNonEmptyString,
  text: TrimmedNonEmptyString,
  status: AcceptanceCriterionStatus,
  tier: VerificationTier,
  evidence: Schema.optional(Schema.String),
});
export type AcceptanceCriterion = typeof AcceptanceCriterion.Type;

export const TaskContract = Schema.Struct({
  id: TrimmedNonEmptyString,
  title: Schema.optional(Schema.String),
  criteria: Schema.Array(AcceptanceCriterion),
  updatedAt: Schema.optional(IsoDateTime),
});
export type TaskContract = typeof TaskContract.Type;
