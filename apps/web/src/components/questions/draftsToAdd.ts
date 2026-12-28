import { threadQuestionHasDraft } from "@weave/client-runtime/state/thread-questions";
import type { ScopedThreadRef, ThreadQuestion, ThreadWorkspace } from "@weave/contracts";

import { useWaitingItemsInComposer } from "../waiting/waitingItemComposer";
import { useQuestionsInComposer } from "./questionComposer";
import { useSentAnswers } from "./sentAnswers";

/** The open questions a button for the whole thread adds; the draft of one set aside waits with it. */
export const openQuestions = (workspace: Pick<ThreadWorkspace, "questions"> | null | undefined) =>
  (workspace?.questions ?? []).filter(({ state }) => state === "open");

/** Those of `questions` with a draft that the message holds neither as answer nor discussion. */
export function useDraftsToAdd(
  threadRef: ScopedThreadRef,
  questions: ReadonlyArray<ThreadQuestion>,
): ReadonlyArray<ThreadQuestion> {
  const answered = useQuestionsInComposer(threadRef);
  const discussing = useWaitingItemsInComposer(threadRef, "question");
  const { isOnTheWay } = useSentAnswers(threadRef);
  return questions.filter(
    (question) =>
      threadQuestionHasDraft(question) &&
      !answered.has(question.id) &&
      !discussing.has(question.id) &&
      !isOnTheWay(question),
  );
}

/** The one name of the step that puts drafted answers in the message, wherever it stands. */
export const addToMessageLabel = (count: number) =>
  count === 0 ? "Add to message" : `Add ${count} to message`;
