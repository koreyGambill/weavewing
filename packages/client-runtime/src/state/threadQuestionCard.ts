import {
  COMPOSER_CONTEXT_WAITING_ITEM_NOTE_MAX_CHARS,
  threadQuestionAnswerable,
  type ThreadQuestion,
} from "@t3tools/contracts";

import {
  threadQuestionImageMarkerNumbers,
  withoutThreadQuestionImageMarkers,
} from "./threadQuestions.ts";

/** The longest note a question card takes, so a Discuss reference can carry all of it. */
export const THREAD_QUESTION_NOTE_MAX_CHARS = COMPOSER_CONTEXT_WAITING_ITEM_NOTE_MAX_CHARS;

/**
 * Why a card's note cannot go with a Discuss reference, or null when it can. Only a draft saved
 * before the card's limit can be this long; the draft itself is kept whole.
 */
export function questionNoteDiscussBlock(notes: string): string | null {
  return notes.length > THREAD_QUESTION_NOTE_MAX_CHARS
    ? `This note is longer than Discuss can send (${THREAD_QUESTION_NOTE_MAX_CHARS.toLocaleString("en-US")} characters). Shorten it to discuss, or send it with Answer.`
    : null;
}

/** The answer a question carries as one line: chosen labels, then the note. Empty for none. */
function questionAnswerLine(question: Pick<ThreadQuestion, "options" | "answer">): string {
  const answer = question.answer;
  if (answer === null) return "";
  const choice = question.options
    .filter((option) => answer.chosenOptionIds.includes(option.id))
    .map((option) => option.label)
    .join(", ");
  const note = answer.notes.trim();
  return [choice, note ? `“${note}”` : ""].filter(Boolean).join(" · ");
}

/**
 * What a closed question's one line shows after its prompt, or null while the question is still
 * open or deferred and keeps its full card. Empty when the status badge already says it.
 */
export function closedQuestionOutcome(
  question: Pick<ThreadQuestion, "state" | "options" | "answer" | "userChangedAt">,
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
 * The choice and note an expanded closed card shows. An answer shows both. A dismissed or
 * replaced question shows only an unsent note, since its draft choice would read as if it had
 * been answered: what this device typed and could not save, else the draft's note.
 */
export function closedQuestionShownAnswer(
  question: Pick<ThreadQuestion, "state" | "answer">,
  /** What this device typed that never saved, such as a note refused once the question closed. */
  localNote: string | null = null,
): {
  readonly chosenOptionIds: ReadonlyArray<string>;
  /** The answer's note; empty unless answered. */
  readonly notes: string;
  /** A note that was never sent, shown apart from any answer; empty for none. */
  readonly unsentNote: string;
} {
  const local = localNote?.trim() ?? "";
  if (question.state !== "answered")
    return {
      chosenOptionIds: [],
      notes: "",
      unsentNote: local || (question.answer?.notes.trim() ?? ""),
    };
  const notes = question.answer?.notes.trim() ?? "";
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
  const note = withoutThreadQuestionImageMarkers(
    replaced.id,
    draft,
    threadQuestionImageMarkerNumbers(replaced.id, draft),
  ).trim();
  if (note === "" || currentNote.includes(note)) return null;
  return withCarriedNote(currentNote, note).length > THREAD_QUESTION_NOTE_MAX_CHARS ? null : note;
}

/** `currentNote` with `carried` after it, a blank line apart, or `carried` alone. */
export function withCarriedNote(currentNote: string, carried: string): string {
  return currentNote.trim() === "" ? carried : `${currentNote.trimEnd()}\n\n${carried}`;
}
