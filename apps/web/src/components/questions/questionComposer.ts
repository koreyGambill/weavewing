import {
  syncComposerQuestionAnswers,
  withoutThreadQuestionRecords,
  threadQuestionsInComposer,
  withComposerQuestionAnswer,
  withoutComposerQuestionAnswer,
} from "@weave/client-runtime/state/thread-questions";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  type ArtifactAnswerContextRecord,
  type ScopedThreadRef,
  type ThreadWorkspace,
} from "@weave/contracts";

import {
  composerAttachmentCountWithQuestionChips,
  type ComposerThreadTarget,
  useComposerArtifactAnswers,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { toastManager } from "../ui/toast";
import { removeWaitingItemDiscuss } from "../waiting/waitingItemComposer";
import { draftedAnswersForComposer } from "@weave/client-runtime/state/thread-question-composer";
import type { questionDraftWriter, SaveQuestionDraft } from "./questionDraftWriter";

const answersOf = (threadRef: ComposerThreadTarget) =>
  useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? [];

/** What this device's composer for the thread holds per question: an answer, or an older comment. */
export function useQuestionsInComposer(
  threadRef: ScopedThreadRef | null,
): ReadonlyMap<string, "answer" | "discuss"> {
  return threadQuestionsInComposer(useComposerArtifactAnswers(threadRef));
}

/**
 * Puts answers in the thread's composer, each replacing an earlier answer or Discuss reference
 * for its question, with the images their notes mark. Adds nothing and says why when those
 * images would pass the message's attachment limit, so no chip is staged without its images.
 */
export function addQuestionAnswersToComposer(
  threadRef: ScopedThreadRef,
  records: ReadonlyArray<ArtifactAnswerContextRecord>,
): boolean {
  if (records.length === 0) return true;
  const next = records.reduce(withComposerQuestionAnswer, answersOf(threadRef));
  if (
    composerAttachmentCountWithQuestionChips(threadRef, next) > PROVIDER_SEND_TURN_MAX_ATTACHMENTS
  ) {
    toastManager.add({
      type: "error",
      title: `You can attach up to ${PROVIDER_SEND_TURN_MAX_ATTACHMENTS} files per message.`,
      description: "Remove an attachment from your message, then try again.",
    });
    return false;
  }
  useComposerDraftStore.getState().setArtifactAnswers(threadRef, next);
  for (const record of records) removeWaitingItemDiscuss(threadRef, "question", record.questionId);
  return true;
}

/** Takes a question's answer out of the composer; its draft stays on the question. */
export function removeQuestionAnswerFromComposer(
  threadRef: ComposerThreadTarget,
  questionId: string,
) {
  const current = answersOf(threadRef);
  const next = withoutComposerQuestionAnswer(current, questionId);
  if (next.length !== current.length)
    useComposerDraftStore.getState().setArtifactAnswers(threadRef, next);
}

/** Brings the composer's answers in line with a snapshot of the thread's questions. */
export function syncQuestionAnswersInComposer(
  threadRef: ScopedThreadRef,
  workspace: Pick<ThreadWorkspace, "revision" | "questions">,
) {
  // An answer chip stays to say why it cannot send, and Send refuses it.
  const next = syncComposerQuestionAnswers(threadRef.threadId, answersOf(threadRef), workspace, {
    keepAnswers: true,
  });
  if (next !== null) useComposerDraftStore.getState().setArtifactAnswers(threadRef, next);
}

/** Takes every question answer and discussion out of the composer; other chips stay. */
export function removeQuestionRecordsFromComposer(threadRef: ScopedThreadRef) {
  const next = withoutThreadQuestionRecords(answersOf(threadRef));
  if (next !== null) useComposerDraftStore.getState().setArtifactAnswers(threadRef, next);
}

/**
 * Saves every waiting draft edit, then puts each drafted answer in the composer, except where
 * the composer holds a discussion of that question. Toasts the outcome, naming `elsewhereTitle`
 * as the composer's thread when it is not on screen, and adds nothing when a save failed.
 * Resolves with whether the answers are in the composer.
 */
export async function addDraftedAnswersToComposer(input: {
  readonly threadRef: ScopedThreadRef;
  readonly workspace: ThreadWorkspace | null;
  readonly writer: ReturnType<typeof questionDraftWriter>;
  readonly saveDraft: SaveQuestionDraft<ThreadWorkspace>;
  readonly elsewhereTitle?: string | null;
  /** Only these questions' answers, such as a design group's choices. */
  readonly only?: ReadonlySet<string>;
}): Promise<boolean> {
  const drafted = draftedAnswersForComposer(
    input.threadRef.threadId,
    input.workspace,
    await input.writer.flushAll(input.saveDraft),
    input.only,
  );
  // A question the user is discussing in the composer stays a discussion, not an answer.
  const discussing = new Set(
    (
      useComposerDraftStore.getState().getComposerDraft(input.threadRef)?.waitingItems ?? []
    ).flatMap((record) => (record.itemKind === "question" ? [record.key] : [])),
  );
  const records = drafted?.filter((record) => !discussing.has(record.questionId)) ?? null;
  if (records === null) {
    toastManager.add({
      type: "error",
      title: "An answer did not save",
      description: "Nothing was added to the composer. Try again once the connection is back.",
    });
    return false;
  }
  if (!addQuestionAnswersToComposer(input.threadRef, records)) return false;
  const elsewhere = input.elsewhereTitle ?? null;
  if (records.length > 0)
    toastManager.add({
      type: "success",
      title: `${records.length} ${records.length === 1 ? "answer" : "answers"} in ${elsewhere === null ? "the" : `${elsewhere}'s`} composer`,
      description: `They go with your next message${elsewhere === null ? "" : " there"}.`,
    });
  return records.length > 0;
}
