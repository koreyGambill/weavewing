import {
  threadQuestionTitle,
  type TrackedAnswerWaitingRow,
  type TrackedAsk,
} from "@t3tools/contracts";

export const ANSWER_STATE_LABEL: Record<TrackedAsk["state"], string> = {
  queued: "Queued",
  owed: "Owed",
  answered: "Answered",
  closed: "Got it",
  withdrawn: "Withdrawn",
};

/** A tracked ask listed under Waiting on you; `ask` is null until the thread carries its asks. */
interface WaitingAnswerRow {
  readonly ref: string;
  readonly title: string;
  readonly state: TrackedAnswerWaitingRow["state"];
  readonly ask: TrackedAsk | null;
}

/**
 * Every ask still waiting once the thread carries its asks, answers to read first and the newest
 * first within each; before that, the thread's own rows, which are capped and carry no answer.
 */
export function waitingAnswerRows(
  shellRows: ReadonlyArray<TrackedAnswerWaitingRow> | undefined,
  asks: ReadonlyArray<TrackedAsk> | undefined,
): ReadonlyArray<WaitingAnswerRow> {
  if (asks === undefined) return (shellRows ?? []).map((row) => ({ ...row, ask: null }));
  return [...asks]
    .sort(
      (a, b) =>
        Number(a.state !== "answered") - Number(b.state !== "answered") ||
        b.createdAt.localeCompare(a.createdAt),
    )
    .flatMap((ask): WaitingAnswerRow[] =>
      ask.state === "closed" || ask.state === "withdrawn"
        ? []
        : [{ ref: ask.id, title: threadQuestionTitle(ask.question), state: ask.state, ask }],
    );
}

/** The asks the user closed with Got it, most recently closed first. */
export function closedAnswers(
  asks: ReadonlyArray<TrackedAsk> | undefined,
): ReadonlyArray<TrackedAsk> {
  return (asks ?? [])
    .filter((ask) => ask.state === "closed")
    .sort((a, b) => (b.closedAt ?? b.createdAt).localeCompare(a.closedAt ?? a.createdAt));
}

/**
 * The thread's asks with each one an update returned in its place while the returned copy is
 * newer, so Got it and Reopen show before the thread's subscription catches up.
 */
export function withReturnedAsks(
  asks: ReadonlyArray<TrackedAsk> | undefined,
  returned: ReadonlyMap<string, TrackedAsk>,
): ReadonlyArray<TrackedAsk> | undefined {
  if (asks === undefined || returned.size === 0) return asks;
  return asks.map((ask) => {
    const next = returned.get(ask.id);
    return next !== undefined && (next.userChangedAt ?? "") > (ask.userChangedAt ?? "")
      ? next
      : ask;
  });
}
