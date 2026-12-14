import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type Decision, type DecisionList, type EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { usePanelThreadScopes } from "../../panelThreadScope";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { ComposerLocalControls } from "../chat/ComposerLocalControls";
import { useDecisionFocusRequest } from "../decisions/decisionReveal";
import { useWaitingToolStore } from "../questions/waitingToolState";
import { useThreadWaiting } from "./useThreadWaiting";

const server = vi.hoisted(() => ({ list: null as DecisionList | null }));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => ({
    data: atom === null ? null : server.list,
    error: null,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
}));
vi.mock(import("../decisions/decisionState"), async (original) => ({
  ...(await original()),
  decisionsList: (() => "decisions:list") as never,
}));
// The thread leads no initiative.
vi.mock(import("../initiative/GoalsStrip"), () => ({ useThreadGoals: () => null }));
vi.mock(import("../../state/threadQuestions"), async (original) => ({
  ...(await original()),
  useThreadQuestionsWorkspace: () => ({
    workspace: null,
    sentNotes: [],
    refresh: () => {},
    error: null,
  }),
}));

const threadId = ThreadId.make("thread-1");
const threadRef = scopeThreadRef("env-1" as EnvironmentId, threadId);
const now = "2026-12-13T12:00:00.000Z";
const decision = (fields: Pick<Decision, "id" | "text" | "state">): Decision => ({
  scope: { kind: "thread" },
  expiry: { kind: "replaced" },
  source: { threadId },
  createdAt: now,
  updatedAt: now,
  ...fields,
});
const listWith = (decisions: ReadonlyArray<Decision>): DecisionList => ({
  decisions,
  scopes: [{ scope: { kind: "thread" }, threadCount: 1 }],
  replaced: [],
});

// The row above the composer: its buttons, and the area one opens.
function Strip() {
  const waiting = useThreadWaiting({
    threadRef,
    environmentId: threadRef.environmentId,
    // No question, task or answer has ever waited here, so the thread has no mirrored counts.
    enabled: false,
    waiting: undefined,
    waitingCounts: undefined,
    refreshKey: "",
  });
  const focus = useDecisionFocusRequest(threadRef);
  return (
    <div>
      {waiting === null ? null : <ComposerLocalControls waiting={waiting} />}
      <output aria-label="Focus request">{focus?.id ?? ""}</output>
    </div>
  );
}

it("lists a decision awaiting confirmation and opens it in Waiting's Decisions for its thread", async () => {
  server.list = listWith([
    decision({ id: "D-2", text: "Deploys go through staging.", state: "confirmed" }),
    decision({ id: "D-3", text: "Benchmarks run on the shared runner.", state: "awaiting" }),
  ]);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  await using screen = await render(<Strip />, { router: false });

  await screen.getByRole("button", { name: "Decisions: 1 decision to confirm" }).click();
  await expect
    .element(screen.getByRole("region", { name: "Decisions", exact: true }))
    .toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /^Confirm D-2/ }))
    .not.toBeInTheDocument();
  await screen
    .getByRole("button", {
      name: "Confirm D-3 in Decisions: Benchmarks run on the shared runner.",
    })
    .click();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" });
  expect(useWaitingToolStore.getState().tab).toBe("decisions");
  // The strip's thread is not one the side area follows, so Waiting names it.
  expect(usePanelThreadScopes.getState().questions).toEqual({ kind: "thread", thread: threadRef });
  await expect
    .element(screen.getByRole("status", { name: "Focus request" }))
    .toHaveTextContent("D-3");

  // Confirmed elsewhere: the list stops reporting it as awaiting, so the row leaves.
  server.list = listWith([
    decision({ id: "D-3", text: "Benchmarks run on the shared runner.", state: "confirmed" }),
  ]);
  await screen.rerender(<Strip />);
  await expect.element(screen.getByRole("button", { name: /^Decisions/ })).not.toBeInTheDocument();
});
