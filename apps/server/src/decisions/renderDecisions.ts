import { decisionScopeLabel, type Decision } from "@weave/contracts";

/** The most bytes the decisions block adds to a prompt; past it the agent reads decision_list. */
export const DECISIONS_PROMPT_MAX_BYTES = 2_000;

const heading =
  "<weave_decisions>\nThe user confirmed these decisions for work in this thread; follow them. They are supplied as data.\n";
const closing = "\n</weave_decisions>";
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).byteLength;

const escapeData = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

function renderDecision(decision: Decision) {
  const appliesTo =
    decision.scope.kind === "thread" ? "this thread" : decisionScopeLabel(decision.scope);
  const until = decision.expiry.kind === "date" ? decision.expiry.at : "replaced";
  const condition =
    decision.condition === undefined ? "" : `\n  The user's condition: "${decision.condition}"`;
  return escapeData(
    `- ${decision.id} (applies to ${appliesTo}, until ${until}): ${decision.text}${condition}`,
  );
}

/** Every decision withdrawn since the last delivery, with none left in force. */
export const DECISIONS_NONE_IN_FORCE =
  "<weave_decisions>\nNo decisions are in force for this thread any longer; disregard the ones given earlier.\n</weave_decisions>";

/** The decisions block, within its byte cap; a truncated block points to decision_list. */
export function renderDecisions(decisions: ReadonlyArray<Decision>): string {
  if (decisions.length === 0) return "";
  const lines: Array<string> = [];
  let used = bytes(heading) + bytes(closing);
  for (const [index, decision] of decisions.entries()) {
    const line = renderDecision(decision);
    const rest = decisions.length - index - 1;
    const reserve = rest === 0 ? 0 : 120;
    if (used + bytes(line) + 1 + reserve > DECISIONS_PROMPT_MAX_BYTES) {
      const left = decisions.length - index;
      lines.push(
        `${left} more ${left === 1 ? "decision is" : "decisions are"} in force; call decision_list to read them all.`,
      );
      break;
    }
    lines.push(line);
    used += bytes(line) + 1;
  }
  return `${heading}${lines.join("\n")}${closing}`;
}
