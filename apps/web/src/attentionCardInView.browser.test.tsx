import "~/index.css";

import { EnvironmentId, RuntimeRequestId, ThreadId, type ThreadQuestion } from "@weave/contracts";
import type { ComponentProps, ReactNode } from "react";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../test/render";
import { ComposerPendingUserInputPanel } from "./components/chat/ComposerPendingUserInputPanel";
import { TimelinePendingApprovalRow } from "./components/chat/TimelinePendingApprovalRow";
import { SimpleWorkEntryRow } from "./components/chat/TimelineWorkEntryRow";
import { TimelineRowCtx } from "./components/chat/timelineRowContext";
import { ThreadQuestionsTimelineRow } from "./components/questions/ThreadQuestionsTimelineRow";
import { ThreadTasksTimelineRow } from "./components/tasks/ThreadTasksTimelineRow";
import { AppAtomRegistryProvider } from "./rpc/atomRegistry";

const loaded = vi.hoisted(() => ({
  workspace: null as object | null,
  error: null as string | null,
}));
vi.mock(import("./state/threadQuestions"), async (original) => ({
  ...(await original()),
  useThreadQuestionsWorkspace: (() => ({ ...loaded, sentNotes: [], refresh: () => {} })) as never,
}));

const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("thread") };
const inTimeline = (children: ReactNode) => (
  <AppAtomRegistryProvider>
    <TimelineRowCtx
      value={
        {
          activeThreadEnvironmentId: threadRef.environmentId,
          threadRef,
          timestampFormat: "24-hour",
          skills: [],
          respondingRequestIds: [],
          canOperateThread: true,
          pendingApprovals: new Map(),
          approvalStatuses: new Map(),
          retryableWorkspacePreparationRunIds: new Set(),
        } as unknown as ComponentProps<typeof TimelineRowCtx>["value"]
      }
    >
      {children}
    </TimelineRowCtx>
  </AppAtomRegistryProvider>
);
const marked = () =>
  [...document.querySelectorAll<HTMLElement>("[data-attention-card]")].map(
    (card) => card.dataset.attentionCard,
  );

const question = {
  id: "Q1",
  prompt: "Which copy should I use?",
  category: "decision",
  state: "open",
  options: [],
  answer: null,
  design: null,
  chosenOptionIds: [],
  notes: "",
  createdAt: "2026-12-27T08:00:00.000Z",
  updatedAt: "2026-12-27T08:00:00.000Z",
} as unknown as ThreadQuestion;
const task = {
  id: "item-1",
  owner: "you",
  ref: "T1",
  text: "Check the sign",
  state: "open",
  createdAt: "2026-12-27T08:00:00.000Z",
  doneAt: null,
  details: "",
  parentId: null,
  links: [],
};

it.each([
  { shows: "loads", workspace: null, error: null, cards: [] },
  { shows: "could not load", workspace: null, error: "Offline", cards: [] },
  {
    shows: "is drawn",
    workspace: { revision: 1, questions: [question], items: [task] },
    error: null,
    cards: ["question:Q1", "task:T1"],
  },
])("a question or task counts as shown only once its card $shows", async (state) => {
  loaded.workspace = state.workspace;
  loaded.error = state.error;
  await using screen = await render(
    inTimeline(
      <>
        <ThreadQuestionsTimelineRow threadRef={threadRef} questionIds={["Q1"]} />
        <ThreadTasksTimelineRow threadRef={threadRef} taskRefs={["T1"]} />
      </>,
    ),
  );
  await expect
    .element(screen.getByText(/Loading Q1|Offline|Which copy should I use/).first())
    .toBeVisible();
  expect(marked()).toEqual(state.cards);
});

it("marks a waiting approval, an open input panel and a failed run by their ids", async () => {
  const approval = {
    requestId: RuntimeRequestId.make("request-1"),
    requestKind: "command",
    createdAt: "2026-12-27T08:00:00.000Z",
    detail: "ls",
  } as unknown as ComponentProps<typeof TimelinePendingApprovalRow>["approval"];
  const failed = {
    id: "error",
    createdAt: "2026-12-27T08:00:00.000Z",
    label: "It broke",
    itemType: "error",
    projectedItem: {
      visibility: "local",
      item: { type: "error", status: "failed", runId: "run-1", failure: { class: "unknown" } },
    },
  } as unknown as ComponentProps<typeof SimpleWorkEntryRow>["workEntry"];
  await using screen = await render(
    inTimeline(
      <>
        <TimelinePendingApprovalRow approval={approval} status="waiting" />
        <TimelinePendingApprovalRow
          approval={{ ...approval, requestId: RuntimeRequestId.make("request-0") }}
          status="discussing"
        />
        <SimpleWorkEntryRow workEntry={failed} workspaceRoot={undefined} />
        <ComposerPendingUserInputPanel
          pendingUserInputs={[
            {
              requestId: RuntimeRequestId.make("input-1"),
              createdAt: "2026-12-27T08:00:00.000Z",
              dismissible: false,
              responseCapability: "live",
              questions: [
                {
                  id: "question",
                  header: "Rollout",
                  question: "How should this ship?",
                  options: [{ label: "Incremental", description: "One at a time" }],
                  multiSelect: false,
                },
              ],
            },
          ]}
          cwd={undefined}
          threadRef={threadRef}
          respondingRequestIds={[]}
          answers={{}}
          questionIndex={0}
          onToggleOption={vi.fn()}
          onAdvance={vi.fn()}
          onDismiss={vi.fn()}
        />
      </>,
    ),
  );
  expect(marked()).toEqual(["approval:request-1", "failure:run-1", "input:input-1"]);
  await screen.getByTitle("Hide the question and its options").click();
  await vi.waitFor(() => expect(marked()).toEqual(["approval:request-1", "failure:run-1"]));
});
