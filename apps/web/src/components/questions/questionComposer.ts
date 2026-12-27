import {
  questionComposerDisplayRef,
  syncComposerQuestionAnswers,
  withoutThreadQuestionRecords,
  threadQuestionsInComposer,
  withScopedComposerQuestionAnswer,
  withoutComposerQuestionAnswer,
} from "@weave/client-runtime/state/thread-questions";
import { waitingItemDiscussRecord } from "@weave/client-runtime/state/waiting-item-references";
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  threadQuestionTitle,
  type ArtifactAnswerContextRecord,
  type ScopedThreadRef,
  type ThreadQuestion,
  type ThreadWorkspace,
} from "@weave/contracts";

import {
  composerAttachmentCountWithQuestionChips,
  type ComposerThreadTarget,
  useComposerArtifactAnswers,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { sideAreaCoversContent, useToolSidebarStore } from "../../toolSidebarStore";
import { toastManager } from "../ui/toast";
import { addWaitingItemDiscuss, removeWaitingItemDiscuss } from "../waiting/waitingItemComposer";
import {
  draftedAnswersForComposer,
  misfiledQuestionResponses,
  questionAnswerForComposer,
  questionResponseKind,
} from "@weave/client-runtime/state/thread-question-composer";
import { threadQuestionAnswerRecord } from "@weave/client-runtime/state/thread-questions";
import type { questionDraftWriter, SaveQuestionDraft } from "./questionDraftWriter";

const answersOf = (threadRef: ComposerThreadTarget) =>
  useComposerDraftStore.getState().getComposerDraft(threadRef)?.artifactAnswers ?? [];

/** What this device's composer for the thread holds per question: an answer, or an older comment. */
export function useQuestionsInComposer(
  threadRef: ScopedThreadRef | null,
): ReadonlyMap<string, "answer" | "discuss"> {
  return threadQuestionsInComposer(useComposerArtifactAnswers(threadRef), threadRef?.threadId);
}

/** Whether the keyboard is in a message box that holds text. */
export function isTypingMessage(): boolean {
  const field = document.activeElement;
  return (
    field?.closest('[data-chat-composer-stack="true"]') != null &&
    field.matches('[contenteditable="true"]') &&
    field.textContent.trim() !== ""
  );
}

/** Whether the thread's composer holds an answer or discussion: of `questionId`, or of any question. */
export function composerHoldsQuestionResponse(threadRef: ScopedThreadRef, questionId?: string) {
  const draft = useComposerDraftStore.getState().getComposerDraft(threadRef);
  const held = [
    ...threadQuestionsInComposer(draft?.artifactAnswers ?? [], threadRef.threadId).keys(),
    ...(draft?.waitingItems ?? []).flatMap((item) =>
      item.itemKind === "question" ? [item.key] : [],
    ),
  ];
  return questionId === undefined ? held.length > 0 : held.includes(questionId);
}

/**
 * Says that answers wait in a thread's composer, for as long as one does: sent or taken back, they
 * no longer wait. Says nothing while the waiting list is open beside the composer that shows them.
 */
export function noticeQueuedAnswers(
  threadRef: ScopedThreadRef,
  questionIds: ReadonlyArray<string>,
  notice: { readonly title: string; readonly description: string },
) {
  const sideArea = useToolSidebarStore.getState();
  if (sideArea.open && sideArea.view === "questions" && !sideAreaCoversContent()) return;
  const waits = () => questionIds.some((id) => composerHoldsQuestionResponse(threadRef, id));
  if (!waits()) return;
  const stop = useComposerDraftStore.subscribe(() => {
    if (waits()) return;
    stop();
    toastManager.close(toastId);
  });
  const toastId = toastManager.add({ type: "success", ...notice, onClose: stop });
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
  const next = records.reduce(
    (held, record) => withScopedComposerQuestionAnswer(held, record, threadRef.threadId),
    answersOf(threadRef),
  );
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
  threadRef: ScopedThreadRef,
  questionId: string,
  target: ComposerThreadTarget = threadRef,
) {
  const current = answersOf(target);
  const next = withoutComposerQuestionAnswer(current, questionId, threadRef.threadId);
  if (next.length !== current.length)
    useComposerDraftStore.getState().setArtifactAnswers(target, next);
}

/** Puts a discussion of the question in the composer as its one chip; its draft note goes with it. */
function addQuestionDiscussionToComposer(
  threadRef: ScopedThreadRef,
  question: Pick<ThreadQuestion, "id" | "prompt">,
  ref: string,
) {
  removeQuestionAnswerFromComposer(threadRef, question.id);
  addWaitingItemDiscuss(
    threadRef,
    waitingItemDiscussRecord({
      itemKind: "question",
      key: question.id,
      ref,
      title: threadQuestionTitle(question.prompt),
    }),
  );
}

/**
 * Puts a question's response in the composer as its one chip, replacing any other, once its draft
 * writes settled: an answer, or a discussion that leaves it open, as `questionResponseKind` reads
 * the newest saved draft. Toasts and adds nothing when that save failed. Resolves with whether
 * the response is in the composer.
 */
export function addQuestionResponseToComposer(
  threadRef: ScopedThreadRef,
  shown: ThreadQuestion,
  flushed: { readonly saved: ThreadWorkspace | null } | null,
  { keepOpen = false, ref = shown.id }: { keepOpen?: boolean; ref?: string } = {},
): boolean {
  if (flushed === null) {
    toastManager.add({
      type: "error",
      title: `${ref}'s draft did not save`,
      description: "Try again once the connection is back.",
    });
    return false;
  }
  const latest = flushed.saved?.questions.find((question) => question.id === shown.id) ?? shown;
  const kind = questionResponseKind(latest, keepOpen);
  if (kind === "discussion") {
    addQuestionDiscussionToComposer(
      threadRef,
      latest,
      questionComposerDisplayRef(latest.id, flushed.saved?.questions ?? [], ref),
    );
    return true;
  }
  const record = questionAnswerForComposer(threadRef.threadId, shown, flushed, ref);
  return record !== null && addQuestionAnswersToComposer(threadRef, [record]);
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
  const discussing = new Set(
    (useComposerDraftStore.getState().getComposerDraft(threadRef)?.waitingItems ?? []).flatMap(
      (record) => (record.itemKind === "question" ? [record.key] : []),
    ),
  );
  const answering = new Set(
    [...threadQuestionsInComposer(answersOf(threadRef), threadRef.threadId)].flatMap(([id, kind]) =>
      kind === "answer" ? [id] : [],
    ),
  );
  const { toDiscussion, toAnswer } = misfiledQuestionResponses(
    workspace.questions,
    answering,
    discussing,
  );
  for (const question of toDiscussion)
    addQuestionDiscussionToComposer(
      threadRef,
      question,
      questionComposerDisplayRef(question.id, workspace.questions),
    );
  const answers = toAnswer.flatMap((question) => {
    const record = threadQuestionAnswerRecord(
      threadRef.threadId,
      question,
      questionComposerDisplayRef(question.id, workspace.questions),
    );
    return record === null ? [] : [record];
  });
  addQuestionAnswersToComposer(threadRef, answers);
}

/** Takes every question answer and discussion out of the composer; other chips stay. */
export function removeQuestionRecordsFromComposer(threadRef: ScopedThreadRef) {
  const next = withoutThreadQuestionRecords(answersOf(threadRef));
  if (next !== null) useComposerDraftStore.getState().setArtifactAnswers(threadRef, next);
}

/**
 * Saves every waiting draft edit, then puts each draft in the composer as `questionResponseKind`
 * reads it; a discussion already there stays unless the draft now has a pick. Toasts the outcome,
 * naming `elsewhereTitle` as the composer's thread when it is not on screen. Adds nothing when a
 * save failed. Resolves with whether anything is in the composer.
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
  const flushed = await input.writer.flushAll(input.saveDraft);
  const drafted = draftedAnswersForComposer(
    input.threadRef.threadId,
    input.workspace,
    flushed,
    input.only,
  );
  if (drafted === null) {
    toastManager.add({
      type: "error",
      title: "An answer did not save",
      description: "Nothing was added to the composer. Try again once the connection is back.",
    });
    return false;
  }
  const discussing = new Set(
    (
      useComposerDraftStore.getState().getComposerDraft(input.threadRef)?.waitingItems ?? []
    ).flatMap((record) => (record.itemKind === "question" ? [record.key] : [])),
  );
  const saved = flushed?.saved;
  const workspace =
    saved && saved.revision > (input.workspace?.revision ?? -1) ? saved : input.workspace;
  const questions = workspace?.questions ?? [];
  const hasOptions = new Set(
    questions.flatMap((question) => (question.options.length > 0 ? [question.id] : [])),
  );
  const isDiscussion = (record: ArtifactAnswerContextRecord) =>
    record.choice === "" && hasOptions.has(record.questionId);
  const answers = drafted.filter((record) => !isDiscussion(record));
  const discussions = drafted.filter(
    (record) => isDiscussion(record) && !discussing.has(record.questionId),
  );
  if (!addQuestionAnswersToComposer(input.threadRef, answers)) return false;
  for (const record of discussions)
    addQuestionDiscussionToComposer(
      input.threadRef,
      { id: record.questionId, prompt: record.question },
      questionComposerDisplayRef(record.questionId, questions),
    );
  const added = answers.length + discussions.length;
  const elsewhere = input.elsewhereTitle ?? null;
  if (added > 0)
    noticeQueuedAnswers(
      input.threadRef,
      [...answers, ...discussions].map((record) => record.questionId),
      {
        title: `${added} ${added === 1 ? "response" : "responses"} in ${elsewhere === null ? "the" : `${elsewhere}'s`} composer`,
        description: `${added === 1 ? "It goes" : "They go"} with your next message${elsewhere === null ? "" : " there"}.`,
      },
    );
  return added > 0;
}
