import {
  questionComposerDisplayRef,
  threadQuestionAnswerRecord,
  threadQuestionHasDraft,
} from "./threadQuestions.ts";
import type { ThreadQuestion, ThreadWorkspace } from "@weave/contracts";

/**
 * The answer record to put in the composer for `shown` once its draft writes settled: from the
 * draft the newest save returned, else the rendered one. Null when that save failed, so nothing
 * the server never stored is queued, or when there is nothing to send.
 */
export function questionAnswerForComposer(
  threadId: string,
  shown: ThreadQuestion,
  flushed: { readonly saved: ThreadWorkspace | null } | null,
  displayRef = shown.id,
) {
  if (flushed === null) return null;
  const latest = flushed.saved?.questions.find((question) => question.id === shown.id) ?? shown;
  return threadQuestionAnswerRecord(
    threadId,
    latest,
    questionComposerDisplayRef(latest.id, flushed.saved?.questions ?? [], displayRef),
  );
}

/**
 * Every drafted answer to put in the composer once all draft writes settled, from whichever
 * workspace is newer, or only those of the questions `only` names, such as a design group's.
 * Null when a save failed, so nothing unsaved is queued.
 */
export function draftedAnswersForComposer(
  threadId: string,
  shown: ThreadWorkspace | null,
  flushed: { readonly saved: ThreadWorkspace | null } | null,
  only?: ReadonlySet<string>,
) {
  if (flushed === null) return null;
  const saved = flushed.saved;
  const latest = saved !== null && saved.revision > (shown?.revision ?? -1) ? saved : shown;
  const allQuestions = latest?.questions ?? [];
  const questions = allQuestions.filter((question) => only === undefined || only.has(question.id));
  return questions.filter(threadQuestionHasDraft).flatMap((question) => {
    const record = threadQuestionAnswerRecord(
      threadId,
      question,
      questionComposerDisplayRef(question.id, allQuestions),
    );
    return record === null ? [] : [record];
  });
}

/**
 * What a draft goes to the composer as: a pick is an `answer`, which closes the question on send.
 * A lone note is a `discussion`, which leaves it open, on a question with options or `keepOpen`,
 * and an answer otherwise. Only an open or deferred question can be discussed. Null for no draft.
 */
export function questionResponseKind(
  question: Pick<ThreadQuestion, "options" | "answer" | "state">,
  keepOpen = false,
): "answer" | "discussion" | null {
  const answer = question.answer;
  if (answer === null) return null;
  if (answer.chosenOptionIds.length > 0) return "answer";
  if (answer.notes.trim() === "") return null;
  const discussable = question.state === "open" || question.state === "deferred";
  return discussable && (question.options.length > 0 || keepOpen) ? "discussion" : "answer";
}

/**
 * The questions whose composer chip no longer matches their draft once a pick was made or
 * cleared elsewhere, such as in the chip's own popover: an answer left with only a note becomes a
 * discussion, and a discussion given a pick becomes an answer. Free-text questions keep their
 * chip, since only the card's Keep open moves them between the two.
 */
export function misfiledQuestionResponses<
  Q extends Pick<ThreadQuestion, "id" | "options" | "answer" | "state">,
>(
  questions: ReadonlyArray<Q>,
  answering: ReadonlySet<string>,
  discussing: ReadonlySet<string>,
): { readonly toDiscussion: Q[]; readonly toAnswer: Q[] } {
  const withOptions = questions.filter((question) => question.options.length > 0);
  return {
    toDiscussion: withOptions.filter(
      (question) => answering.has(question.id) && questionResponseKind(question) === "discussion",
    ),
    toAnswer: withOptions.filter(
      (question) => discussing.has(question.id) && questionResponseKind(question) === "answer",
    ),
  };
}
