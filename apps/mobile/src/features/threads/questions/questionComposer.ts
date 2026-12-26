import {
  composerAnsweredQuestionIds,
  composerQuestionAnswersForSend,
  syncComposerQuestionAnswers,
  threadQuestionAnswerRecord,
  threadQuestionsInComposer,
  withoutComposerQuestionAnswer,
  withoutThreadQuestionRecords,
  withScopedComposerQuestionAnswer,
} from "@weave/client-runtime/state/thread-questions";
import type {
  ArtifactAnswerContextRecord,
  ThreadQuestion,
  ThreadWorkspace,
} from "@weave/contracts";

import { scopedThreadKey } from "../../../lib/scopedEntities";
import {
  getComposerDraftSnapshot,
  updateComposerDraftContent,
  useComposerDraft,
} from "../../../state/use-composer-drafts";
import type { QuestionThreadRef } from "../../../state/thread-questions";
import { removeWaitingItemDiscuss } from "../waiting/waitingItemDiscuss";
import { composerQuestionRecords, withComposerQuestionRecords } from "./questionComposerDraft";
import { questionDraft } from "./questionDrafts";

const draftKeyOf = (threadRef: QuestionThreadRef) =>
  scopedThreadKey(threadRef.environmentId, threadRef.threadId);

function setQuestionRecords(
  threadRef: QuestionThreadRef,
  change: (
    records: ReadonlyArray<ArtifactAnswerContextRecord>,
  ) => ReadonlyArray<ArtifactAnswerContextRecord> | null,
) {
  updateComposerDraftContent(draftKeyOf(threadRef), (draft) => {
    const next = change(composerQuestionRecords(draft.context));
    return next === null ? null : withComposerQuestionRecords(draft, next);
  });
}

/** What the thread's composer holds per question: an answer or a discussion. */
export function useQuestionsInComposer(
  threadRef: QuestionThreadRef,
): ReadonlyMap<string, "answer" | "discuss"> {
  return threadQuestionsInComposer(
    composerQuestionRecords(useComposerDraft(draftKeyOf(threadRef)).context),
    threadRef.threadId,
  );
}

/** The questions the thread's composer holds an answer for right now, outside render. */
export function questionAnswersInComposer(threadRef: QuestionThreadRef): ReadonlySet<string> {
  const held = threadQuestionsInComposer(
    composerQuestionRecords(getComposerDraftSnapshot(draftKeyOf(threadRef)).context),
    threadRef.threadId,
  );
  return new Set([...held].flatMap(([id, kind]) => (kind === "answer" ? [id] : [])));
}

/** Puts a question's answer or discussion in the composer, replacing what it held for it. */
export function addQuestionRecordToComposer(
  threadRef: QuestionThreadRef,
  record: ArtifactAnswerContextRecord,
) {
  setQuestionRecords(threadRef, (records) =>
    withScopedComposerQuestionAnswer(records, record, threadRef.threadId),
  );
}

/** Puts each answer in the composer, replacing whatever it held for the same question. */
export function addQuestionRecordsToComposer(
  threadRef: QuestionThreadRef,
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
) {
  setQuestionRecords(threadRef, (current) =>
    records.reduce<ReadonlyArray<ArtifactAnswerContextRecord>>(
      (next, record) => withScopedComposerQuestionAnswer(next, record, threadRef.threadId),
      current,
    ),
  );
}

/** Takes a question's answer or discussion out of the composer; its draft stays on the question. */
export function removeQuestionRecordFromComposer(threadRef: QuestionThreadRef, questionId: string) {
  setQuestionRecords(threadRef, (records) =>
    withoutComposerQuestionAnswer(records, questionId, threadRef.threadId),
  );
}

/** Brings the composer's question records in line with a snapshot of the thread's questions. */
export function syncQuestionRecordsInComposer(
  threadRef: QuestionThreadRef,
  workspace: Pick<ThreadWorkspace, "revision" | "questions">,
) {
  setQuestionRecords(threadRef, (records) =>
    syncComposerQuestionAnswers(threadRef.threadId, records, workspace),
  );
}

/** Takes every question answer and discussion out of the composer; other context stays. */
export function removeQuestionRecordsFromComposer(threadRef: QuestionThreadRef) {
  setQuestionRecords(threadRef, (records) => withoutThreadQuestionRecords(records));
}

/**
 * Puts the question's saved draft in the composer as its one answer chip, in place of an older
 * Discuss reference; a note with no pick is an ordinary answer. False when there is nothing to send.
 */
export function addQuestionResponseToComposer(
  threadRef: QuestionThreadRef,
  question: ThreadQuestion,
  displayRef = question.id,
): boolean {
  const record = threadQuestionAnswerRecord(threadRef.threadId, question, displayRef);
  if (record === null) return false;
  addQuestionRecordToComposer(threadRef, record);
  removeWaitingItemDiscuss(draftKeyOf(threadRef), "question", question.id);
  return true;
}

/** Takes the question's answer or Discuss reference out of the composer; its draft stays. */
export function removeQuestionResponseFromComposer(
  threadRef: QuestionThreadRef,
  questionId: string,
) {
  removeQuestionRecordFromComposer(threadRef, questionId);
  removeWaitingItemDiscuss(draftKeyOf(threadRef), "question", questionId);
}

/**
 * Saves the draft of every question the composer answers and rewrites its chips to what saved,
 * so the message never carries an answer older than the card. Resolves why the message must not
 * send, such as a failed save or a question that closed meanwhile, or null once it may.
 */
export async function settleComposerQuestionAnswers(
  threadRef: QuestionThreadRef,
  workspace: Pick<ThreadWorkspace, "revision" | "questions"> | null,
): Promise<string | null> {
  const before = composerQuestionRecords(getComposerDraftSnapshot(draftKeyOf(threadRef)).context);
  const answered = composerAnsweredQuestionIds(threadRef.threadId, before);
  if (answered.length === 0) return null;
  const flushed = await Promise.all(
    answered.map((questionId) => questionDraft(threadRef, questionId).flush()),
  );
  const unsaved = answered.filter((_, index) => flushed[index] === null);
  if (unsaved.length > 0)
    return `${unsaved.join(", ")} ${unsaved.length === 1 ? "is" : "are"} not saved. Try again once the connection is back.`;
  const newest = flushed.reduce<Pick<ThreadWorkspace, "revision" | "questions"> | null>(
    (latest, flush) =>
      flush?.saved != null && flush.saved.revision > (latest?.revision ?? -1)
        ? flush.saved
        : latest,
    workspace,
  );
  const current = composerQuestionRecords(getComposerDraftSnapshot(draftKeyOf(threadRef)).context);
  const { records, closed } = composerQuestionAnswersForSend(threadRef.threadId, current, newest);
  if (closed.length > 0)
    return `${closed.join(", ")} no longer ${closed.length === 1 ? "takes its" : "take their"} answer. Change or remove the chip, then send again.`;
  setQuestionRecords(threadRef, () => records);
  return null;
}
