import * as Schema from "effect/Schema";
import { PositiveInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const GoalCheckTestReport = Schema.Struct({
  attachmentVersion: PositiveInt,
  supersedesVersion: Schema.optionalKey(PositiveInt),
  selection: Schema.Literals(["selected", "skipped", "no-match", "unknown"]),
  outcome: Schema.Literals(["passed", "failed", "unknown"]),
  executed: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(200))).check(
    Schema.isMaxLength(12),
  ),
  testedRevision: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[a-fA-F0-9]{7,64}$/))),
  criterion: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  relevance: Schema.Literals(["partial", "relevant", "unknown", "unrelated"]),
  rationale: TrimmedNonEmptyString.check(Schema.isMaxLength(500)),
});
export type GoalCheckTestReport = typeof GoalCheckTestReport.Type;
