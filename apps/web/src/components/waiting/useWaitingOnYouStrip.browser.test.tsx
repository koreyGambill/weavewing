import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId, type WaitingItemSummary } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useWaitingOnYouStrip } from "./useWaitingOnYouStrip";

const refresh = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/threadQuestions"), async (original) => ({
  ...(await original()),
  useThreadQuestionsRefresh: () => refresh,
}));

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));
const row: WaitingItemSummary = {
  kind: "question",
  ref: "Q21",
  key: "Q21",
  title: "Proxy?",
  state: "open",
};

function Strip(props: {
  readonly waiting: ReadonlyArray<WaitingItemSummary>;
  readonly refreshKey: string;
}) {
  useWaitingOnYouStrip({
    threadRef,
    environmentId: threadRef.environmentId,
    enabled: true,
    waiting: props.waiting,
    waitingCounts: { question: props.waiting.length, qa: 0, task: 0 },
    refreshKey: props.refreshKey,
  });
  return null;
}

it("refetches the thread's questions when the agent closes the last one waiting", async () => {
  // router: false because the strip never navigates.
  await using screen = await render(<Strip waiting={[row]} refreshKey="one-waiting" />, {
    router: false,
  });
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  // The agent withdrew Q21: nothing waits now, and the cards still need the new state.
  await screen.rerender(<Strip waiting={[]} refreshKey="none-waiting" />);
  await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
});
