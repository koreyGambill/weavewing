import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { ThreadWorkspace } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";

import { appAtomRegistry } from "../../../state/atom-registry";
import {
  refreshThreadQuestions,
  threadQuestionDraft,
  type QuestionThreadRef,
} from "../../../state/thread-questions";
import { createQuestionDraftSavers } from "./questionCard.logic";

interface QuestionTarget {
  readonly threadRef: QuestionThreadRef;
  readonly questionId: string;
}

const questionKey = (threadRef: QuestionThreadRef, questionId: string) =>
  `${threadRef.environmentId}\u0000${threadRef.threadId}\u0000${questionId}`;
const refusals = new Map<string, string>();

const savers = createQuestionDraftSavers<QuestionTarget, ThreadWorkspace>(
  ({ threadRef, questionId }) => questionKey(threadRef, questionId),
  ({ threadRef, questionId }) =>
    async (draft) => {
      const result = await runAtomCommand(
        appAtomRegistry,
        threadQuestionDraft,
        {
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            answers: {
              [questionId]: { chosenOptionIds: [...draft.chosenOptionIds], notes: draft.notes },
            },
          },
        },
        { label: threadQuestionDraft.label, reportFailure: false },
      );
      if (AsyncResult.isSuccess(result)) {
        refusals.delete(questionKey(threadRef, questionId));
        return result.value;
      }
      // The card may show a state the server has left, such as a question the agent closed.
      refreshThreadQuestions(appAtomRegistry, threadRef);
      const error = squashAtomCommandFailure(result);
      refusals.set(
        questionKey(threadRef, questionId),
        error instanceof Error ? error.message : "The server refused it.",
      );
      return null;
    },
);

/** Why the question's last draft save was refused, or null when it saved. */
export function questionDraftRefusal(threadRef: QuestionThreadRef, questionId: string) {
  return refusals.get(questionKey(threadRef, questionId)) ?? null;
}

/** The question's draft writes, shared by every card of it on any screen and across mounts. */
export function questionDraft(threadRef: QuestionThreadRef, questionId: string) {
  return savers.draft({ threadRef, questionId });
}

/** Counts a card showing the question; returns the release for unmount. */
export function holdQuestionDraft(threadRef: QuestionThreadRef, questionId: string) {
  return savers.hold({ threadRef, questionId });
}
