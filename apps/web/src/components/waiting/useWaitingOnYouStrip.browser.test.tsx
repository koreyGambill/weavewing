import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { waitingItemDiscussRecord } from "@t3tools/client-runtime/state/waiting-item-references";
import {
  type EnvironmentId,
  ThreadId,
  type ThreadQuestion,
  type ThreadWorkspace,
  type WaitingItemSummary,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useWaitingOnYouStrip } from "./useWaitingOnYouStrip";

// The workspace the strip reads, and the refetches it asks for.
const reads = vi.hoisted(() => ({ workspace: null as unknown, refreshes: 0 }));
vi.mock(import("../../state/threadQuestions"), async (original) => ({
  ...(await original()),
  useThreadQuestionsWorkspace: (_threadRef: unknown, enabled: boolean) => ({
    workspace: enabled ? (reads.workspace as ThreadWorkspace) : null,
    sentNotes: [],
    refresh: () => {
      reads.refreshes += 1;
    },
    error: null,
  }),
}));

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));
const row: WaitingItemSummary = {
  kind: "question",
  ref: "Q21",
  key: "Q21",
  title: "Proxy?",
  state: "open",
};
const q21 = (patch: Partial<ThreadQuestion>): ThreadQuestion => ({
  id: "Q21",
  prompt: "Proxy?",
  options: [],
  recommendedOptionIds: [],
  multiSelect: false,
  state: "open",
  createdAt: "2026-11-24T12:00:00.000Z",
  closedAt: null,
  answer: null,
  answeredBy: null,
  replacedBy: null,
  ...patch,
});
const workspaceWith = (question: ThreadQuestion) =>
  ({ threadId: threadRef.threadId, revision: 2, items: [], questions: [question] }) as never;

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

it("keeps the questions current and the composer in step once nothing waits", async () => {
  reads.workspace = workspaceWith(q21({}));
  useComposerDraftStore
    .getState()
    .setWaitingItems(threadRef, [
      waitingItemDiscussRecord({ itemKind: "question", key: "Q21", ref: "Q21", title: "Proxy?" }),
    ]);
  const discussed = () =>
    useComposerDraftStore.getState().getComposerDraft(threadRef)?.waitingItems ?? [];
  // router: false because the strip never navigates.
  await using screen = await render(<Strip waiting={[row]} refreshKey="one-waiting" />, {
    router: false,
  });
  await vi.waitFor(() => expect(reads.refreshes).toBe(1));
  expect(discussed()).toHaveLength(1);
  // The agent withdrew Q21, the last waiting item: refetch, and drop its Discuss reference.
  reads.workspace = workspaceWith(
    q21({ state: "withdrawn", closedAt: "2026-11-24T12:10:00.000Z" }),
  );
  await screen.rerender(<Strip waiting={[]} refreshKey="none-waiting" />);
  await vi.waitFor(() => expect(reads.refreshes).toBe(2));
  await vi.waitFor(() => expect(discussed()).toEqual([]));
  useComposerDraftStore.setState({ draftsByThreadKey: {} });
});
