import type { LegendListRef } from "@legendapp/list/react-native";
import type { ThreadHistoryJump } from "@weave/client-runtime/state/threads";
import {
  useEffectEvent,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";

import {
  ThreadHistoryPrefetchController,
  threadHistoryPrefetchStatus,
  type ThreadHistoryJumpOutcome,
  type ThreadHistoryLoadOutcome,
} from "./threadHistoryPrefetch";

export interface ThreadHistoryControls {
  readonly hasMoreHistory: boolean;
  readonly historyCursor: string | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** How far the entry of `onLoadThrough` lies back, while it loads. */
  readonly jump?: ThreadHistoryJump | undefined;
  /** Whether the thread's environment is reachable now. */
  readonly connected: boolean;
  /** Loads the next earlier page; the feed calls it ahead of the reader's scroll. */
  readonly onLoadEarlier: (throughEntryId?: string) => Promise<ThreadHistoryLoadOutcome>;
  readonly onCancelJump?: () => void;
  /** Loads earlier history down to the entry; the chat gets all of it at once. */
  readonly onLoadThrough: (entryId: string) => Promise<ThreadHistoryJumpOutcome>;
  /** Stops `onLoadThrough` for that entry, and leaves the chat as it is. */
  readonly onStopLoad: (entryId: string) => void;
}

const skipLoad = () => Promise.resolve<ThreadHistoryLoadOutcome>("skipped");

/**
 * Loads a feed's earlier history ahead of the reader's upward scroll.
 *
 * Call `evaluate` from the list's scroll and metrics callbacks and `noteUserScroll`
 * from its user-scroll callback; the hook also evaluates after every commit that
 * changes history, readiness or its own state, so a feed too short to scroll still fills.
 */
export function useThreadHistoryPrefetch(input: {
  readonly threadKey: string;
  readonly controls: ThreadHistoryControls | undefined;
  readonly listRef: RefObject<LegendListRef | null>;
  /** False until the list has placed its rows. */
  readonly ready: boolean;
  /** True while a jump to a message loads history through its target. */
  readonly suspended: boolean;
  /** A native top content inset, which puts the list's scroll origin above zero. */
  readonly topInset: number;
  /** True while the feed is visible and its loaded messages are too few to read. */
  readonly warmUp?: boolean;
}) {
  const { threadKey, controls, listRef, ready, suspended, topInset } = input;
  const warmUp = input.warmUp === true;
  const [controller] = useState(() => new ThreadHistoryPrefetchController());
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const loading = controls?.loading === true;
  const failed = controls?.error != null;
  const connected = controls?.connected === true;
  const hasMoreHistory = controls?.hasMoreHistory === true;
  const cursor = controls?.historyCursor ?? null;

  const held = !ready || suspended;
  const evaluate = () => {
    const list = listRef.current?.getState();
    controller.evaluate(
      threadKey,
      {
        hasMoreHistory,
        cursor,
        loading,
        failed,
        connected,
        suspended: held,
        distanceFromStart: (list?.scroll ?? 0) + topInset,
        viewportLength: list?.scrollLength ?? 0,
        warmUp,
      },
      controls?.onLoadEarlier ?? skipLoad,
    );
  };
  const evaluateAfterCommit = useEffectEvent(evaluate);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- a feed too short to scroll fires no scroll event, so each commit that changes history or readiness asks the prefetch controller again
  useLayoutEffect(() => {
    evaluateAfterCommit();
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the effect event reads these values; listing them re-asks after each change, including the controller's own state
  }, [state, threadKey, held, hasMoreHistory, cursor, loading, failed, connected, warmUp]);

  return {
    status: threadHistoryPrefetchStatus(state, threadKey, {
      loading,
      failed,
      hasMoreHistory,
      connected,
    }),
    // After the last page the row stays as blank space, so the rows below do not move.
    showRow: hasMoreHistory || failed || (state.threadKey === threadKey && state.loadedPage),
    evaluate,
    noteUserScroll: () => controller.noteUserScroll(threadKey),
    loadNow: () => {
      if (controls) controller.loadNow(threadKey, { loading, cursor }, controls.onLoadEarlier);
    },
  };
}
