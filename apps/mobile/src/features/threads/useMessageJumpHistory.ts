import type { MessageId } from "@weave/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { finishThreadMessageJump, retainThreadMessageJump } from "./threadMessageJump";
import type { ThreadHistoryControls } from "./useThreadHistoryPrefetch";

/**
 * Loads earlier history until it holds the message a jump goes to. Whatever ends the jump, such as
 * Stop, a scroll or another jump, stops the loading too, and the chat stays as it was.
 */
export function useMessageJumpHistory(input: {
  readonly threadKey: string;
  /** The message the jump goes to, or null without one. */
  readonly messageId: MessageId | null;
  readonly messageLoaded: boolean;
  /** Whether the thread itself is there. */
  readonly ready: boolean;
  readonly history: ThreadHistoryControls | undefined;
  /** The thread does not hold the message. */
  readonly onMissing: () => void;
}): void {
  const { threadKey, messageId, messageLoaded, ready, history } = input;
  const askedRef = useRef<MessageId | null>(null);
  const [answers, setAnswers] = useState(0);
  const stop = useEffectEvent((id: MessageId) => history?.onStopLoad(id));
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- stops the server requests for a message once its jump is over
  useEffect(() => {
    if (messageId === null) return;
    return () => {
      askedRef.current = null;
      stop(messageId);
    };
  }, [messageId]);

  const miss = useEffectEvent((id: MessageId) => {
    if (messageId !== id) return;
    finishThreadMessageJump(threadKey, id);
    input.onMissing();
  });
  const load = useEffectEvent((id: MessageId) => {
    askedRef.current = id;
    void history?.onLoadThrough(id).then((outcome) => {
      if (outcome === "missing" || outcome === "skipped") miss(id);
      else if (outcome === "stopped") finishThreadMessageJump(threadKey, id);
      // After a failure the chat offers Retry, so nothing asks again by itself.
      else if (outcome !== "failed" && askedRef.current === id) {
        askedRef.current = null;
        setAnswers((count) => count + 1);
      }
    });
  });
  const loading = history?.loading === true;
  const failed = history?.error != null;
  const hasMoreHistory = history?.hasMoreHistory === true;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- requests earlier history from the server until the jump target message loads, or ends the jump
  useEffect(() => {
    if (messageId === null || messageLoaded || !ready) return;
    retainThreadMessageJump(threadKey);
    if (loading || failed || askedRef.current === messageId) return;
    if (hasMoreHistory) load(messageId);
    else miss(messageId);
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A load can end with the message still hidden, and the next one then says that it is not there.
    answers,
    failed,
    hasMoreHistory,
    loading,
    messageId,
    messageLoaded,
    ready,
    threadKey,
  ]);
}
