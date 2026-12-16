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

/** The most decisions an ended notice names; it counts the rest. */
export const DECISIONS_NOTICE_MAX_IDS = 20;

/**
 * Names ended decisions by id alone, within a fixed size: a decision left out of the block for
 * room never reaches the agent's context through its notice.
 */
function endedNotice(
  tag: string,
  ids: ReadonlyArray<DecisionId>,
  named: string,
  counted: (left: number) => string,
  after: string,
  canList: boolean,
) {
  if (ids.length === 0) return "";
  const shown = ids.slice(0, DECISIONS_NOTICE_MAX_IDS);
  const left = ids.length - shown.length;
  const check = canList
    ? "call decision_list to check it is still in force before you act on it."
    : "ask the user whether it still applies before you act on it.";
  return [
    `<${tag}>`,
    `${named}: ${shown.join(", ")}. ${after}`,
    ...(left === 0
      ? []
      : [
          `${counted(left)} For a decision you were given earlier that is not named in force here, ${check}`,
        ]),
    `</${tag}>`,
  ].join("\n");
}

const more = (left: number) => `${left} more ${left === 1 ? "decision" : "decisions"}`;

/**
 * Tells a conversation, once, which decisions it was given have reached their end date, by the
 * ids it was given them under.
 */
export function renderDecisionsExpired(
  ids: ReadonlyArray<DecisionId>,
  { canList }: { readonly canList: boolean },
): string {
  return endedNotice(
    "weave_decisions_expired",
    ids,
    "These decisions you were given earlier, named by id, reached their end date and no longer apply; stop following them",
    (left) =>
      `${more(left)} you were given earlier also reached ${left === 1 ? "its" : "their"} end date.`,
    "When one would have changed your reply, say in one short sentence that it ended; do not mention one that would not.",
    canList,
  );
}

/**
 * Tells a conversation, once, which decisions it was given the user has since withdrawn, by the
 * ids it was given them under. A withdrawn exception leaves the rule it changed in force, so the
 * notice says so.
 */
export function renderDecisionsWithdrawn(
  ids: ReadonlyArray<DecisionId>,
  { canList }: { readonly canList: boolean },
): string {
  return endedNotice(
    "weave_decisions_withdrawn",
    ids,
    "The user withdrew these decisions you were given earlier, named by id; stop following them, however you first saw them in this conversation",
    (left) => `The user also withdrew ${more(left)} you were given earlier.`,
    "Any decision or instruction one of them made an exception to applies again; keep following those still given to you.",
    canList,
  );
}

const morePointer = (left: number) =>
  `${left} more ${left === 1 ? "decision is" : "decisions are"} in force; call decision_list to read them all.`;

/**
 * Names the temporary decisions too long to show, so a decision they change never reads as
 * settled. Past its own room it gives only their count.
 */
const tooLongNotice = (ids: ReadonlyArray<DecisionId>, canList: boolean, byCount = false) => {
  const one = ids.length === 1;
  const [them, they, says] = one ? ["it", "it", "says"] : ["them", "they", "say"];
  const subject = byCount
    ? `${ids.length} temporary decisions in force are`
    : one
      ? `${ids[0]} is a temporary decision in force that is`
      : `${ids.join(", ")} are temporary decisions in force that are`;
  const action = canList
    ? `call decision_list to read ${them} before you act on anything ${they} could change.`
    : `you cannot read ${them} here, so tell the user and ask what ${they} ${says} before you act on anything ${they} could change.`;
  return `- ${subject} too long to show here. ${one ? "It" : "Each"} may change a decision or instruction given here; ${action}`;
};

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
  // Room goes to temporary exceptions first, and they read last.
  const rendered = decisions.map((decision) => ({
    id: decision.id,
    line: renderDecision(decision),
    dated: decision.expiry.kind === "date",
  }));
  const frame = bytes(heading) + bytes(closing);
  const total = rendered.reduce((sum, { line }) => sum + bytes(line) + 1, frame);
  const overflow = total > DECISIONS_PROMPT_MAX_BYTES;
  const pointer = overflow && canList ? bytes(morePointer(decisions.length)) : 0;
  const fit = (entries: typeof rendered, room: number) => {
    let used = 0;
    return entries.filter((entry) => {
      const size = bytes(entry.line) + 1;
      if (overflow && used + size > room) return false;
      used += size;
      return true;
    });
  };
  const datedAll = rendered.filter((entry) => entry.dated);
  const room = DECISIONS_PROMPT_MAX_BYTES - frame - pointer;
  let dated = fit(datedAll, room);
  let notice = "";
  const datedBytes = () => dated.reduce((sum, { line }) => sum + bytes(line) + 1, 0);
  // Reserve the count once, then name the omitted decisions if the names fit too.
  if (dated.length < datedAll.length) {
    const allIds = datedAll.map(({ id }) => id);
    const longest = allIds.reduce((a, b) => (a.length > b.length ? a : b));
    const reserve = Math.max(
      bytes(tooLongNotice(allIds, canList, true)),
      bytes(tooLongNotice([longest], canList)),
    );
    dated = fit(datedAll, room - reserve - 1);
    const left = datedAll.filter((entry) => !dated.includes(entry)).map(({ id }) => id);
    const named = tooLongNotice(left, canList);
    notice = datedBytes() + bytes(named) + 1 <= room ? named : tooLongNotice(left, canList, true);
  }
  const standing = fit(
    rendered.filter((entry) => !entry.dated),
    room - datedBytes() - (notice === "" ? 0 : bytes(notice) + 1),
  );
  const kept = [...standing, ...dated];
  const lines = kept.map(({ line }) => line);
  if (notice !== "") lines.push(notice);
  if (overflow && canList) lines.push(morePointer(decisions.length - kept.length));
  if (lines.length === 0) return { text: "", shown: [] };
  return { text: `${heading}${lines.join("\n")}${closing}`, shown: kept.map(({ id }) => id) };
}
