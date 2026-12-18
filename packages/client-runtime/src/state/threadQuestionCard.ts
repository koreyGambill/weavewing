import {
  COMPOSER_CONTEXT_WAITING_ITEM_NOTE_MAX_CHARS,
  threadQuestionAnswerable,
  type ThreadQuestion,
  type ThreadQuestionSnoozeWake,
} from "@weave/contracts";

import { threadQuestionNoteWithoutImageMarkers } from "./threadQuestions.ts";

/** The longest note a question card takes, so a discussion reference can carry all of it. */
export const THREAD_QUESTION_NOTE_MAX_CHARS = COMPOSER_CONTEXT_WAITING_ITEM_NOTE_MAX_CHARS;

/**
 * Why a card's note cannot go as a discussion, or null when it can. Only a draft saved
 * before the card's limit can be this long; the draft itself is kept whole.
 */
export function questionNoteDiscussBlock(notes: string): string | null {
  return notes.length > THREAD_QUESTION_NOTE_MAX_CHARS
    ? `This note is longer than a discussion can send (${THREAD_QUESTION_NOTE_MAX_CHARS.toLocaleString("en-US")} characters). Shorten it to send it that way.`
    : null;
}

/**
 * The answer a question carries as one line: chosen labels, then the note with its whitespace
 * collapsed to single spaces. Empty for none.
 */
export function questionAnswerLine(
  question: Pick<ThreadQuestion, "id" | "options" | "answer">,
): string {
  const answer = question.answer;
  if (answer === null) return "";
  const choice = question.options
    .filter((option) => answer.chosenOptionIds.includes(option.id))
    .map((option) => option.label)
    .join(", ");
  const note = threadQuestionNoteWithoutImageMarkers(question.id, answer.notes)
    .replace(/\s+/g, " ")
    .trim();
  return [choice, note ? `“${note}”` : ""].filter(Boolean).join(" · ");
}

/**
 * What a closed question's one line shows after its prompt, or null while the question is still
 * open or deferred and keeps its full card. Empty when the status badge already says it.
 */
export function closedQuestionOutcome(
  question: Pick<ThreadQuestion, "id" | "state" | "options" | "answer" | "userChangedAt">,
): string | null {
  // A question the agent withdrew keeps its full card, so it can still be answered.
  if (threadQuestionAnswerable(question)) return null;
  switch (question.state) {
    case "open":
    case "deferred":
      return null;
    case "answered":
      return questionAnswerLine(question) || "Answered";
    // The badge already says Dismissed, and a replaced question's link says Replaced by Qn.
    case "withdrawn":
    case "replaced":
      return "";
  }
}

/**
 * The choice and note an expanded closed card shows, the note without its image markers. An
 * answer shows both. A dismissed or replaced question shows only an unsent note, since its draft
 * choice would read as if it had been answered: what this device typed and could not save, else
 * the draft's note.
 */
export function closedQuestionShownAnswer(
  question: Pick<ThreadQuestion, "id" | "state" | "answer">,
  /** What this device typed that never saved, such as a note refused once the question closed. */
  localNote: string | null = null,
): {
  readonly chosenOptionIds: ReadonlyArray<string>;
  /** The answer's note; empty unless answered. */
  readonly notes: string;
  /** A note that was never sent, shown apart from any answer; empty for none. */
  readonly unsentNote: string;
} {
  const shown = (note: string) => threadQuestionNoteWithoutImageMarkers(question.id, note).trim();
  const local = shown(localNote ?? "");
  if (question.state !== "answered")
    return {
      chosenOptionIds: [],
      notes: "",
      unsentNote: local || shown(question.answer?.notes ?? ""),
    };
  const notes = shown(question.answer?.notes ?? "");
  return {
    chosenOptionIds: question.answer?.chosenOptionIds ?? [],
    notes,
    unsentNote: local === notes ? "" : local,
  };
}

/**
 * The note a waiting question can take over from the question it replaced: that question's draft
 * note without its image markers, which name the old question's images. Null when there is none,
 * `currentNote` already holds it, or both together would pass the card's note limit.
 */
export function replacedQuestionNote(
  question: Pick<ThreadQuestion, "state">,
  currentNote: string,
  replaced: Pick<ThreadQuestion, "id" | "answer"> | null,
): string | null {
  if (replaced === null || (question.state !== "open" && question.state !== "deferred"))
    return null;
  const draft = replaced.answer?.notes ?? "";
  const note = threadQuestionNoteWithoutImageMarkers(replaced.id, draft).trim();
  if (note === "" || currentNote.includes(note)) return null;
  return withCarriedNote(currentNote, note).length > THREAD_QUESTION_NOTE_MAX_CHARS ? null : note;
}

/** `currentNote` with `carried` after it, a blank line apart, or `carried` alone. */
export function withCarriedNote(currentNote: string, carried: string): string {
  return currentNote.trim() === "" ? carried : `${currentNote.trimEnd()}\n\n${carried}`;
}

/** How far ahead a timed wake can be and still be named by its weekday alone. */
const SNOOZE_WEEKDAY_ONLY_MS = 6 * 24 * 60 * 60 * 1000;

/**
 * How a snoozed question comes back, for its card and the Waiting list: "Snoozed for 5 turns",
 * with "· 3 left" when `turnsLeft` is known. A deferred question with no snooze waits for the
 * user, as one snoozed until reopened does. A timed wake more than six days from `now` adds its
 * date, since a bare weekday would read as this week.
 */
export function threadQuestionSnoozeLabel(
  wake: ThreadQuestionSnoozeWake | undefined,
  turnsLeft: number | null = null,
  // Callers that re-render on a clock pass `now`; the rest read the time they format in.
  // @effect-diagnostics-next-line globalDate:off
  now = Date.now(),
): string {
  const formatTime = (epochMs: number) => {
    const ahead = epochMs - now;
    const weekdayOnly = ahead >= 0 && ahead <= SNOOZE_WEEKDAY_ONLY_MS;
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      ...(weekdayOnly ? {} : { month: "short", day: "numeric" }),
      hour: "numeric",
      minute: "2-digit",
    }).format(epochMs);
  };
  switch (wake?.until) {
    case "turns":
      return `Snoozed for ${wake.turns} ${wake.turns === 1 ? "turn" : "turns"}${
        turnsLeft === null ? "" : ` · ${turnsLeft} left`
      }`;
    case "time":
      return `Snoozed until ${formatTime(Date.parse(wake.at))}`;
    case "needed":
      return "Snoozed until the agent needs it";
    default:
      return "Snoozed until you reopen it";
  }
}
