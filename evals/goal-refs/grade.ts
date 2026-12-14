import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Case } from "./cases.ts";

const Choice = Schema.Struct({ goalId: Schema.NullOr(Schema.String) });
const decodeChoice = Schema.decodeUnknownOption(Schema.fromJsonString(Choice));

/** Passes when the reply picks exactly the expected goal, or declines when none should match. */
export const grade = (entry: Case, output: string) => {
  const json = output.slice(output.indexOf("{"), output.lastIndexOf("}") + 1);
  return Option.match(decodeChoice(json), {
    onNone: () => ({ pass: false, reason: "no choice" }),
    onSome: ({ goalId }) => {
      if (goalId === entry.expected) return { pass: true, reason: goalId ?? "declined" };
      return { pass: false, reason: goalId === null ? "declined" : `picked ${goalId}` };
    },
  });
};
