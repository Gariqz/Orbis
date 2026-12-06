import * as Schema from "effect/Schema";

import { NonNegativeInt, PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { MAX_VERIFICATION_GATE_COMMANDS, VerificationGateCommand } from "./settings.ts";

export const VerificationGateCommandStatus = Schema.Literals([
  "passed",
  "failed",
  "timed_out",
  "skipped",
]);
export type VerificationGateCommandStatus = typeof VerificationGateCommandStatus.Type;

export const VerificationGateRunInput = Schema.Struct({
  cwd: TrimmedNonEmptyString,
  commands: Schema.Array(VerificationGateCommand).check(
    Schema.isMaxLength(MAX_VERIFICATION_GATE_COMMANDS),
  ),
  timeoutMs: Schema.optional(PositiveInt),
});
export type VerificationGateRunInput = typeof VerificationGateRunInput.Type;

export const VerificationGateCommandResult = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  status: VerificationGateCommandStatus,
  exitCode: Schema.NullOr(Schema.Int),
  durationMs: NonNegativeInt,
  output: Schema.String,
  diffImagePath: Schema.optional(Schema.String),
  diffImageDataUrl: Schema.optional(Schema.String.check(Schema.isMaxLength(220_000))),
});
export type VerificationGateCommandResult = typeof VerificationGateCommandResult.Type;

export const VerificationGateRunResult = Schema.Struct({
  passed: Schema.Boolean,
  totalDurationMs: NonNegativeInt,
  results: Schema.Array(VerificationGateCommandResult),
});
export type VerificationGateRunResult = typeof VerificationGateRunResult.Type;

export class VerificationRunnerError extends Schema.TaggedError<VerificationRunnerError>()(
  "VerificationRunnerError",
  {
    message: Schema.String,
  },
) {}
