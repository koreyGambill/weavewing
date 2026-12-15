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

it("opens the matching Collaboration tab for each thread icon", async () => {
  setup();
  await using screen = await render(
    <Chip
      counts={{ question: 1, task: 2, answer: 1 }}
      waiting={[questionRow, taskRow]}
      pendingDecisionCount={1}
    />,
    { router: false },
  );
  const chip = screen.getByRole("group", {
    name: "5 waiting on you: 1 question, 1 answer to read, 2 tasks, 1 decision to confirm",
  });
  await expect.element(chip).toHaveTextContent("2");
  expect(
    [...chip.element().querySelectorAll("[data-attention-kind]")].map(
      (node) => (node as HTMLElement).dataset.attentionKind,
    ),
  ).toEqual(["questions", "answers", "tasks", "decisions"]);
  await userEvent.click(chip.getByRole("button", { name: "Open Questions (1)" }));
  expect(openThreadQuestions).toHaveBeenCalledWith(threadRef, true);
  await userEvent.click(chip.getByRole("button", { name: "Open Answers (1)" }));
  expect(openThreadQuestions).toHaveBeenLastCalledWith(threadRef, true, { tab: "answers" });
  await userEvent.click(chip.getByRole("button", { name: "Open Tasks (2)" }));
  expect(openThreadQuestions).toHaveBeenLastCalledWith(threadRef, true, { tab: "tasks" });
  await userEvent.click(chip.getByRole("button", { name: "Open Decisions (1)" }));
  expect(openPendingDecisions).toHaveBeenCalledWith(threadRef, true);
  expect(navigate).toHaveBeenCalledTimes(4);
  expect(navigate).toHaveBeenCalledWith(threadRoute);
});

it("opens Collaboration on the thread's tasks when only tasks wait", async () => {
  setup();
  await using screen = await render(
    <Chip counts={{ question: 0, task: 1 }} waiting={[taskRow]} />,
    {
      router: false,
    },
  );
  await userEvent.click(screen.getByRole("button", { name: "Open Tasks (1)" }));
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
      name: "Open Decisions (2)",
    }),
  );
  expect(navigate).toHaveBeenCalledWith(threadRoute);
  expect(openPendingDecisions).toHaveBeenCalledWith(threadRef, true);
  expect(openThreadQuestions).not.toHaveBeenCalled();
});
