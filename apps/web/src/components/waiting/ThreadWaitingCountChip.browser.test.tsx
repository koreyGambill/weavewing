import { scopeThreadRef } from "@weave/client-runtime/environment";
import { threadWaitingAttention } from "@weave/client-runtime/waiting-attention";
import {
  type EnvironmentId,
  ThreadId,
  type WaitingCounts,
  type WaitingItemSummary,
} from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { buildThreadRouteParams } from "../../threadRoutes";
import { ThreadWaitingCountChip } from "./ThreadWaitingCountChip";

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));

const { navigate, openThreadQuestions, openPendingDecisions } = vi.hoisted(() => ({
  navigate: vi.fn(),
  openThreadQuestions: vi.fn(),
  openPendingDecisions: vi.fn(),
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => navigate as never,
}));
vi.mock(import("../questions/openThreadQuestions"), () => ({ openThreadQuestions }));
vi.mock(import("../decisions/decisionReveal"), () => ({ openPendingDecisions }));

const questionRow: WaitingItemSummary = {
  kind: "question",
  ref: "Q22",
  key: "q-22",
  title: "Should the pinned HEIC package go on public npm?",
  state: "open",
};
const taskRow: WaitingItemSummary = {
  kind: "task",
  ref: "T1",
  key: "task-1",
  title: "Rotate the staging webhook secret",
  state: "open",
};

function Chip({
  counts,
  waiting = [],
  pendingDecisionCount,
  cardsOn = true,
}: {
  counts: WaitingCounts;
  waiting?: WaitingItemSummary[];
  pendingDecisionCount?: number;
  cardsOn?: boolean;
}) {
  return (
    <ThreadWaitingCountChip
      attention={threadWaitingAttention({ waitingCounts: counts, pendingDecisionCount }, cardsOn)}
      counts={cardsOn ? counts : undefined}
      waiting={waiting}
      threadRef={threadRef}
    />
  );
}

function setup() {
  navigate.mockClear();
  openThreadQuestions.mockClear();
  openPendingDecisions.mockClear();
}

const threadRoute = { to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) };

it("marks each kind with its own icon and opens the thread on its questions first", async () => {
  setup();
  await using screen = await render(
    <Chip
      counts={{ question: 1, task: 2 }}
      waiting={[questionRow, taskRow]}
      pendingDecisionCount={1}
    />,
    { router: false },
  );
  const chip = screen.getByRole("button", {
    name: "4 waiting on you: 1 question, 2 tasks, 1 decision to confirm. Open thread.",
  });
  await expect.element(chip).toHaveTextContent("2");
  expect(
    [...chip.element().querySelectorAll("[data-attention-kind]")].map(
      (node) => (node as HTMLElement).dataset.attentionKind,
    ),
  ).toEqual(["questions", "tasks", "decisions"]);
  await userEvent.click(chip);
  expect(navigate).toHaveBeenCalledWith(threadRoute);
  expect(openThreadQuestions).toHaveBeenCalledWith(threadRef, true);
});

it("opens Collaboration on the thread's tasks when only tasks wait", async () => {
  setup();
  await using screen = await render(
    <Chip counts={{ question: 0, task: 1 }} waiting={[taskRow]} />,
    {
      router: false,
    },
  );
  await userEvent.click(screen.getByRole("button", { name: /Open thread/ }));
  expect(navigate).toHaveBeenCalledWith(threadRoute);
  expect(openThreadQuestions).toHaveBeenCalledWith(threadRef, true, { tab: "tasks" });
});

it("shows decisions where waiting cards are off and opens them", async () => {
  setup();
  await using screen = await render(
    <Chip counts={{ question: 2, task: 0 }} pendingDecisionCount={2} cardsOn={false} />,
    { router: false },
  );
  await userEvent.click(
    screen.getByRole("button", {
      name: "2 waiting on you: 2 decisions to confirm. Open thread.",
    }),
  );
  expect(navigate).toHaveBeenCalledWith(threadRoute);
  expect(openPendingDecisions).toHaveBeenCalledWith(threadRef, true);
  expect(openThreadQuestions).not.toHaveBeenCalled();
});
