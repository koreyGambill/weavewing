import type { MessageId } from "@weave/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  retainThreadMessageJump,
} from "./threadMessageJump";
import type { ThreadHistoryControls } from "./useThreadHistoryPrefetch";

/**
 * Loads earlier history until it holds the message a jump goes to. Whatever ends the jump, such as
 * Stop, a scroll or another jump, stops the loading too, and the chat stays as it was. Returns the
 * history controls for the feed, whose Retry then goes on to the message.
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
}): ThreadHistoryControls | undefined {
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

  const miss = (id: MessageId) => {
    // The reader may have gone elsewhere while the answer was on its way.
    if (pendingThreadMessageJump(threadKey) !== id) return;
    finishThreadMessageJump(threadKey, id);
    input.onMissing();
  };
  const loadThrough = async (id: MessageId, controls: ThreadHistoryControls) => {
    askedRef.current = id;
    const outcome = await controls.onLoadThrough(id);
    if (outcome === "missing" || outcome === "skipped") miss(id);
    else if (outcome === "stopped") finishThreadMessageJump(threadKey, id);
    // After a failure the chat offers Retry, so nothing asks again by itself.
    else if (outcome !== "failed" && askedRef.current === id) {
      askedRef.current = null;
      setAnswers((count) => count + 1);
    }
    return outcome;
  };
  const proceed = useEffectEvent((id: MessageId) => {
    if (history?.hasMoreHistory) void loadThrough(id, history);
    else miss(id);
  });
  const loading = history?.loading === true;
  const failed = history?.error != null;
  const hasMoreHistory = history?.hasMoreHistory === true;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- requests earlier history from the server until the jump target message loads, or ends the jump
  useEffect(() => {
    if (messageId === null || messageLoaded || !ready) return;
    retainThreadMessageJump(threadKey);
    if (loading || failed || askedRef.current === messageId) return;
    proceed(messageId);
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

  if (history === undefined || messageId === null || messageLoaded) return history;
  return {
    ...history,
    onLoadEarlier: async () => {
      const outcome = await loadThrough(messageId, history);
      return outcome === "missing" || outcome === "stopped" ? "skipped" : outcome;
    },
    onCancelJump: () => finishThreadMessageJump(threadKey),
  };
}
