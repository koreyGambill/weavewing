import { EnvironmentId, RunId, ThreadId, type WaitingItemSummary } from "@weave/contracts";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";

import type { ThreadFeedEntry } from "../../../lib/threadActivity";

const harness = vi.hoisted(() => ({ canAct: true, update: vi.fn(async () => undefined) }));

vi.mock("react-native", () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
vi.mock("@effect/atom-react", () => ({
  useAtomValue: (atom: unknown) => (atom === "permission" ? harness.canAct : atom),
}));
// The list's summary of a thread keeps only items that still wait; the loaded thread keeps all.
vi.mock("../../../state/threads", () => ({
  environmentThreadShells: {
    threadShellAtom: () => ({ waiting: [] }),
    environmentThreadIndexAtom: () => new Map(),
    quietThreadShellsAtom: [],
  },
  environmentThreadDetails: {
    quietThreadAtom: () => ({ projection: { thread: { waiting } } }),
  },
}));
vi.mock("../../../components/ui/AppText", () => ({
  AppText: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock("../../../components/ui/Button", () => ({
  Button: (props: { label: string; disabled?: boolean; onPress: () => void }) => (
    <button type="button" disabled={props.disabled} onClick={props.onPress}>
      {props.label}
    </button>
  ),
}));
vi.mock("../../../state/thread-questions", () => ({
  threadQuestionUpdate: { permissionAtom: () => "permission" },
}));
vi.mock("../../../state/use-atom-command", () => ({ useAtomCommand: () => harness.update }));

import { QuestionDismissedRow } from "./QuestionDismissedRow";
import { useQuestionDismissalRows } from "./useQuestionDismissalRows";
import { placeQuestionDismissals, questionDismissalRows } from "./questionDismissedRows";

const waiting: ReadonlyArray<WaitingItemSummary> = [
  {
    kind: "question",
    ref: "Q2",
    key: "question-2",
    title: "Ship on Friday?",
    state: "dismissed",
    userChangedAt: "2026-01-01T00:00:05.000Z",
  },
];
const [dismissal] = questionDismissalRows(waiting);
const threadRef = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("chat") };

async function render() {
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () =>
    root.render(<QuestionDismissedRow threadRef={threadRef} dismissal={dismissal!} />),
  );
  return { container, unmount: () => act(async () => root.unmount()) };
}

it("says which question was dismissed and reopens that one on Undo", async () => {
  const view = await render();
  expect(view.container.textContent).toContain("You dismissed Q2 · Ship on Friday?");
  await act(async () => view.container.querySelector("button")?.click());
  expect(harness.update).toHaveBeenCalledWith({
    environmentId: "env",
    input: { threadId: "chat", id: "question-2", state: "open" },
  });
  await view.unmount();
});

it("offers no Undo without permission to change questions", async () => {
  harness.canAct = false;
  const view = await render();
  expect(view.container.querySelector("button")?.disabled).toBe(true);
  await view.unmount();
});

it("keeps the live row last, though it is dated from the start of the turn", () => {
  const runId = RunId.make("run");
  const sent: ThreadFeedEntry = {
    ...dismissal!,
    id: "earlier",
    createdAt: "2026-01-01T00:00:02.000Z",
  };
  const thinking: ThreadFeedEntry = {
    type: "thinking",
    id: "thinking",
    createdAt: "2026-01-01T00:00:01.000Z",
    runId,
  };
  const ids = placeQuestionDismissals([sent, thinking], [dismissal!], true).map((row) => row.id);
  expect(ids).toEqual(["earlier", "question-dismissed:question-2", "thinking"]);
});

it("finds a dismissed question in the loaded thread, which the list's summary leaves out", async () => {
  function Probe() {
    return useQuestionDismissalRows(threadRef).map((row) => row.questionRef);
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  await act(async () => root.render(<Probe />));
  expect(container.textContent).toBe("Q2");
  await act(async () => root.unmount());
});
