import { MessageId } from "@weave/contracts";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import { pendingThreadMessageJump, requestThreadMessageJump } from "./threadMessageJump";
import { useQuestionJump } from "./useQuestionJump";

const KEY = "env:thread";

it.each([
  { source: "thread-question:Q3", opens: "Q3" },
  { source: "message-1", opens: null },
])("opens the card of $source once the thread is ready", async ({ source, opens }) => {
  const onOpenQuestion = vi.fn();
  const messageId = MessageId.make(source);
  let taken: boolean | null = null;
  function Screen({ ready }: { ready: boolean }) {
    taken = useQuestionJump({ threadKey: KEY, messageId, ready, onOpenQuestion });
    return null;
  }
  requestThreadMessageJump(KEY, messageId);
  const root = createRoot(document.createElement("div"));
  using _root = { [Symbol.dispose]: () => act(() => root.unmount()) };
  await act(async () => root.render(<Screen ready={false} />));
  expect(onOpenQuestion).not.toHaveBeenCalled();
  expect(pendingThreadMessageJump(KEY)).toBe(messageId);
  await act(async () => root.render(<Screen ready />));
  expect(onOpenQuestion.mock.calls).toEqual(opens === null ? [] : [[opens]]);
  // A message's jump stays for the chat, which searches for it.
  expect(taken).toBe(opens !== null);
  expect(pendingThreadMessageJump(KEY)).toBe(opens === null ? messageId : null);
});
