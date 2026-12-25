import type { Case } from "./cases.ts";

/** Passes when the agent recorded one of the expected verdicts. The first answer counts, as in the app. */
export const grade = (entry: Case, calls: ReadonlyArray<unknown>) => {
  const [first] = calls;
  const verdict =
    typeof first === "object" && first !== null && "verdict" in first ? first.verdict : undefined;
  if (verdict === undefined) return { pass: false, reason: "no answer" };
  return { pass: entry.expected.some((one) => one === verdict), reason: String(verdict) };
};
