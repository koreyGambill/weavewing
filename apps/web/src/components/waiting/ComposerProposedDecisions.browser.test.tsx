import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type Decision, type DecisionList, type EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";

import { render } from "../../../test/render";
import { ComposerLocalControls } from "../chat/ComposerLocalControls";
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
    loading: false,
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
  return (
    <div>
      <span>Composer</span>
      <ComposerLocalControls threadRef={threadRef} waiting={waiting} />
    </div>
  );
}

it("shows no composer button for a decision an agent proposed, which waits in Context instead", async () => {
  server.list = listWith([
    decision({ id: "D-2", text: "Deploys go through staging.", state: "confirmed" }),
    decision({ id: "D-3", text: "Benchmarks run on the shared runner.", state: "awaiting" }),
  ]);
  await using screen = await render(<Strip />, { router: false });

  await expect.element(screen.getByText("Composer")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /^Decisions/ })).not.toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /D-3/ })).not.toBeInTheDocument();
});
