import { threadQuestionAnswerRecord, threadQuestionHasDraft } from "./threadQuestions.ts";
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
) {
  if (flushed === null) return null;
  const latest = flushed.saved?.questions.find((question) => question.id === shown.id) ?? shown;
  return threadQuestionAnswerRecord(threadId, latest);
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
  const questions = (latest?.questions ?? []).filter(
    (question) => only === undefined || only.has(question.id),
  );
  return questions.filter(threadQuestionHasDraft).flatMap((question) => {
    const record = threadQuestionAnswerRecord(threadId, question);
    return record === null ? [] : [record];
  });
}
