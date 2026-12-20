import * as Schema from "effect/Schema";

import { NonNegativeInt, ThreadId } from "./baseSchemas.ts";

export const HarnessRunKind = Schema.Literals(["pipeline", "goal", "race"]);
export type HarnessRunKind = typeof HarnessRunKind.Type;

export const HarnessRaceCandidateScore = Schema.Struct({
  candidateId: Schema.String,
  threadId: ThreadId,
  providerInstanceId: Schema.String,
  model: Schema.String,
  branch: Schema.NullOr(Schema.String),
  worktreePath: Schema.NullOr(Schema.String),
  verificationPassed: Schema.Boolean,
  passedGates: NonNegativeInt,
  totalGates: NonNegativeInt,
  filesChanged: NonNegativeInt,
  insertions: NonNegativeInt,
  deletions: NonNegativeInt,
  durationMs: NonNegativeInt,
  error: Schema.NullOr(Schema.String),
});
export type HarnessRaceCandidateScore = typeof HarnessRaceCandidateScore.Type;

export const HarnessRaceSummary = Schema.Struct({
  raceId: Schema.String,
  baseRef: Schema.String,
  prompt: Schema.String,
  candidates: Schema.Array(HarnessRaceCandidateScore),
  recommendedWinnerThreadId: Schema.NullOr(ThreadId),
  createdAt: Schema.String,
});
export type HarnessRaceSummary = typeof HarnessRaceSummary.Type;
