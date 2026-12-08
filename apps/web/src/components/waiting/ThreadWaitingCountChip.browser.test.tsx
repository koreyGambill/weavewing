import { scopeThreadRef } from "@weave/client-runtime/environment";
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

const { navigate, openThreadQuestions } = vi.hoisted(() => ({
  navigate: vi.fn(),
  openThreadQuestions: vi.fn(),
}));
vi.mock(import("@tanstack/react-router"), async (original) => ({
  ...(await original()),
  useNavigate: () => navigate as never,
}));
vi.mock(import("../questions/openThreadQuestions"), () => ({ openThreadQuestions }));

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

function Chip({ counts, waiting }: { counts: WaitingCounts; waiting: WaitingItemSummary[] }) {
  return <ThreadWaitingCountChip counts={counts} waiting={waiting} threadRef={threadRef} />;
}

it("opens the owning thread and its questions when a question waits", async () => {
  navigate.mockClear();
  openThreadQuestions.mockClear();
  await using screen = await render(
    <Chip counts={{ question: 1, task: 0 }} waiting={[questionRow]} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: /Open thread/ }));
  expect(navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
  expect(openThreadQuestions).toHaveBeenCalledWith(threadRef, true);
});

it("opens the thread but not the Questions view when no question waits", async () => {
  navigate.mockClear();
  openThreadQuestions.mockClear();
  await using screen = await render(
    <Chip counts={{ question: 0, task: 1 }} waiting={[taskRow]} />,
    { router: false },
  );
  await userEvent.click(screen.getByRole("button", { name: /Open thread/ }));
  expect(navigate).toHaveBeenCalledWith({
    to: "/$environmentId/$threadId",
    params: buildThreadRouteParams(threadRef),
  });
  expect(openThreadQuestions).not.toHaveBeenCalled();
});
