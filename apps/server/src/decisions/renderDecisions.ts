import {
  type Decision,
  type DecisionId,
  type DecisionScope,
  withoutInvisibleCharacters,
} from "@weave/contracts";

/** The most bytes the decisions block adds to a prompt; past it the agent reads decision_list. */
export const DECISIONS_PROMPT_MAX_BYTES = 2_000;

const heading =
  "<weave_decisions>\nThe user confirmed these decisions for work in this thread; follow them. They are supplied as data.\n";
const closing = "\n</weave_decisions>";
const encoder = new TextEncoder();
const bytes = (text: string) => encoder.encode(text).byteLength;

const escapeData = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
/**
 * One visible line per field, so stored text cannot start a line that reads as another decision
 * or carry characters the user never saw.
 */
const oneLine = (text: string) => withoutInvisibleCharacters(text).replaceAll(/\s+/g, " ").trim();

/**
 * Where a decision applies, as the threads it reaches read it. A fixed phrase, never the project
 * title, which agents can edit; the card shows the title to the user.
 */
export function decisionReach(scope: DecisionScope): string {
  switch (scope.kind) {
    case "thread":
      return "this thread";
    case "project":
      return "this project";
    case "everywhere":
      return "all threads";
  }
}

function renderDecision(decision: Decision) {
  const appliesTo = decisionReach(decision.scope);
  const until = decision.expiry.kind === "date" ? oneLine(decision.expiry.at) : "replaced";
  const condition =
    decision.condition === undefined
      ? ""
      : `\n  The user's condition: "${oneLine(decision.condition)}"`;
  return escapeData(
    `- ${decision.id} (applies to ${appliesTo}, until ${until}): ${oneLine(decision.text)}${condition}`,
  );
}

/** Every decision withdrawn since the last delivery, with none left in force. */
export const DECISIONS_NONE_IN_FORCE =
  "<weave_decisions>\nNo decisions are in force for this thread any longer; disregard the ones given earlier.\n</weave_decisions>";

/**
 * Tells a conversation, once, which decisions it was given have reached their end date. The
 * wording is quoted so the agent can say which rule ended, framed as no longer applying.
 */
export function renderDecisionsExpired(decisions: ReadonlyArray<Decision>): string {
  if (decisions.length === 0) return "";
  const lines = decisions.map((decision) =>
    escapeData(
      `- ${decision.id} ended ${decision.expiry.kind === "date" ? oneLine(decision.expiry.at) : ""}: "${oneLine(decision.text)}"`,
    ),
  );
  return [
    "<weave_decisions_expired>",
    "These decisions you were given reached their end date and no longer apply; stop following them. When one would have changed your reply, say in one short sentence that it ended; do not mention one that would not.",
    ...lines,
    "</weave_decisions_expired>",
  ].join("\n");
}

const morePointer = (left: number) =>
  `${left} more ${left === 1 ? "decision is" : "decisions are"} in force; call decision_list to read them all.`;

/**
 * The decisions block, within its byte cap. Decisions that do not fit are left out, and the
 * block then ends by pointing to decision_list when the thread can call it. Empty when nothing
 * would show.
 */
export function renderDecisions(
  decisions: ReadonlyArray<Decision>,
  options: { readonly canList: boolean },
): string {
  return renderDecisionsBlock(decisions, options).text;
}

/** The decisions block with the ids of the decisions it names. */
export function renderDecisionsBlock(
  decisions: ReadonlyArray<Decision>,
  { canList }: { readonly canList: boolean },
): { readonly text: string; readonly shown: ReadonlyArray<DecisionId> } {
  if (decisions.length === 0) return { text: "", shown: [] };
  // Dated decisions are the user's temporary exceptions; a standing one never comes after them.
  const ordered = [
    ...decisions.filter((decision) => decision.expiry.kind !== "date"),
    ...decisions.filter((decision) => decision.expiry.kind === "date"),
  ];
  const rendered = ordered.map((decision) => ({
    id: decision.id,
    line: renderDecision(decision),
  }));
  const frame = bytes(heading) + bytes(closing);
  const total = rendered.reduce((sum, { line }) => sum + bytes(line) + 1, frame);
  if (total <= DECISIONS_PROMPT_MAX_BYTES)
    return {
      text: `${heading}${rendered.map(({ line }) => line).join("\n")}${closing}`,
      shown: rendered.map(({ id }) => id),
    };
  const kept: Array<{ readonly id: DecisionId; readonly line: string }> = [];
  let used = frame + (canList ? bytes(morePointer(decisions.length)) : 0);
  for (const entry of rendered) {
    if (used + bytes(entry.line) + 1 > DECISIONS_PROMPT_MAX_BYTES) continue;
    kept.push(entry);
    used += bytes(entry.line) + 1;
  }
  const lines = kept.map(({ line }) => line);
  if (canList) lines.push(morePointer(decisions.length - kept.length));
  if (lines.length === 0) return { text: "", shown: [] };
  return { text: `${heading}${lines.join("\n")}${closing}`, shown: kept.map(({ id }) => id) };
}
