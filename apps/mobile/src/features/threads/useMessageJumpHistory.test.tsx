import { MessageId } from "@weave/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { ThreadHistoryJumpOutcome } from "./threadHistoryPrefetch";
import {
  finishThreadMessageJump,
  pendingThreadMessageJump,
  requestThreadMessageJump,
} from "./threadMessageJump";
import { useMessageJumpHistory } from "./useMessageJumpHistory";

const KEY = "env:thread";
const target = MessageId.make("message-1");

async function open() {
  const answers: Array<(outcome: ThreadHistoryJumpOutcome) => void> = [];
  const onLoadThrough = vi.fn(
    (_id: string) => new Promise<ThreadHistoryJumpOutcome>((resolve) => answers.push(resolve)),
  );
  const onStopLoad = vi.fn();
  const onMissing = vi.fn();
  let shown: ReturnType<typeof useMessageJumpHistory>;
  function Screen(props: { loading?: boolean; loaded?: boolean; hasMoreHistory?: boolean }) {
    shown = useMessageJumpHistory({
      threadKey: KEY,
      messageId: pendingThreadMessageJump(KEY),
      messageLoaded: props.loaded === true,
      ready: true,
      history: {
        hasMoreHistory: props.hasMoreHistory !== false,
        historyCursor: "cursor",
        loading: props.loading === true,
        error: null,
        connected: true,
        // As the screen has it: the feed's own loads know nothing of a missing message.
        onLoadEarlier: async (id) => {
          const outcome = id === undefined ? "loaded" : await onLoadThrough(id);
          return outcome === "missing" || outcome === "stopped" ? "skipped" : outcome;
        },
        onLoadThrough,
        onStopLoad,
      },
      onMissing,
    });
    return null;
  }
  requestThreadMessageJump(KEY, target);
  const root = createRoot(document.createElement("div"));
  const show = (props: Parameters<typeof Screen>[0] = {}) =>
    act(async () => root.render(<Screen {...props} />));
  await show();
  return {
    show,
    onLoadThrough,
    onStopLoad,
    onMissing,
    /** Retry in the row above the messages. */
    retry: () => act(async () => void shown!.onLoadEarlier()),
    answer: (outcome: ThreadHistoryJumpOutcome) => act(async () => answers.shift()!(outcome)),
    [Symbol.dispose]: () => {
      finishThreadMessageJump(KEY);
      act(() => root.unmount());
    },
  };
}

it("asks once for all the history up to the message", async () => {
  using screen = await open();
  await screen.show({ loading: true });
  // The history settles before the answer to the request is there.
  await screen.show({ loading: false });
  expect(screen.onLoadThrough.mock.calls).toEqual([[target]]);
  await screen.show({ loaded: true });
  await screen.answer("loaded");
  expect(screen.onLoadThrough).toHaveBeenCalledOnce();
  expect(screen.onMissing).not.toHaveBeenCalled();
  expect(pendingThreadMessageJump(KEY)).toBe(target);
});

it("stops the loading when the jump ends, and can go to the message again", async () => {
  using screen = await open();
  finishThreadMessageJump(KEY);
  await screen.show({ loading: true });
  expect(screen.onStopLoad.mock.calls).toEqual([[target]]);
  await screen.answer("stopped");
  await screen.show();
  expect(screen.onLoadThrough).toHaveBeenCalledOnce();
  requestThreadMessageJump(KEY, target);
  await screen.show();
  expect(screen.onLoadThrough).toHaveBeenCalledTimes(2);
});

it("says that the message is gone, and ends the jump", async () => {
  using screen = await open();
  await screen.answer("missing");
  expect(screen.onMissing).toHaveBeenCalledOnce();
  expect(pendingThreadMessageJump(KEY)).toBeNull();
  await screen.show();
  expect(screen.onLoadThrough).toHaveBeenCalledOnce();
});

it("leaves another try to the reader when the loading fails", async () => {
  using screen = await open();
  await screen.answer("failed");
  await screen.show();
  expect(screen.onLoadThrough).toHaveBeenCalledOnce();
  expect(screen.onMissing).not.toHaveBeenCalled();
  await screen.retry();
  expect(screen.onLoadThrough).toHaveBeenCalledTimes(2);
  // The message went away since the first try.
  await screen.answer("missing");
  expect(screen.onMissing).toHaveBeenCalledOnce();
  expect(pendingThreadMessageJump(KEY)).toBeNull();
});
