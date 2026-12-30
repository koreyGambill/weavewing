import { markSource, type MessageId } from "@weave/contracts";
import { useEffect, useEffectEvent } from "react";

import { finishThreadMessageJump } from "./threadMessageJump";

/**
 * Takes over a jump to a saved question, from the Bookmarks sheet or a reminder: it has a card and
 * no message, so its card opens and the chat searches for nothing.
 */
export function useQuestionJump(input: {
  readonly threadKey: string;
  readonly messageId: MessageId | null;
  readonly ready: boolean;
  readonly onOpenQuestion: ((questionId: string) => void) | undefined;
}) {
  const source = input.messageId === null ? null : markSource(input.messageId);
  const questionId = source?.kind === "question" ? source.questionId : null;
  const { threadKey, ready } = input;
  const open = useEffectEvent((id: string) => input.onOpenQuestion?.(id));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- answers a jump asked for outside this screen, once the thread is there
  useEffect(() => {
    if (questionId === null || !ready) return;
    finishThreadMessageJump(threadKey);
    open(questionId);
  }, [questionId, ready, threadKey]);
  return questionId !== null;
}
