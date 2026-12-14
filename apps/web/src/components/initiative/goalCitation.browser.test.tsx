import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, GroupId, type ScopedThreadRef, ThreadId } from "@weave/contracts";
import { goalContextRecord } from "@weave/shared/composerContextReferences";
import { expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

const state = vi.hoisted(() => ({
  selected: null as ScopedThreadRef | null,
  queuedEdit: null as string | null,
  canSend: true,
  subagent: false,
}));
vi.mock(import("../threadToolsHost"), async (original) => ({
  ...(await original()),
  useSelectedThreadRef: () => state.selected,
}));
vi.mock(import("../chat/useQueuedRunEdit"), async (original) => ({
  ...(await original()),
  useQueuedRunEditTarget: () => state.queuedEdit as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => state.canSend,
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () =>
    (state.subagent
      ? { source: { lineage: { relationshipToParent: "subagent" }, creationSource: "provider" } }
      : null) as never,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((environmentId: string | null) =>
    environmentId === "env-goal" ? { label: "Build box" } : null) as never,
}));

import { queuedRunEditDraftId, useComposerDraftStore } from "../../composerDraftStore";
import { citeGoalInComposer, useGoalCiteTarget } from "./goalCitation";

const GOAL_ENV = EnvironmentId.make("env-goal");
const goal = goalContextRecord({
  environmentId: GOAL_ENV,
  groupId: GroupId.make("8f14e45f-ceea-4e67-a6b1-1b5c7c6a9d01"),
  name: "Ship the docs",
});
const thread = (environmentId: EnvironmentId, threadId: string) =>
  scopeThreadRef(environmentId, ThreadId.make(threadId));

function Harness() {
  const target = useGoalCiteTarget(GOAL_ENV);
  return "unavailable" in target ? (
    <p>{target.unavailable}</p>
  ) : (
    <button type="button" onClick={() => citeGoalInComposer(target.threadRef, target.draft, goal)}>
      Cite
    </button>
  );
}

function reset(selected: ScopedThreadRef | null) {
  Object.assign(state, { selected, queuedEdit: null, canSend: true, subagent: false });
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState());
}

it("says why a goal cannot be cited: no thread, another machine, read-only, or a subagent", async () => {
  reset(null);
  await using screen = await render(<Harness />, { router: false });
  await expect.element(screen.getByText("Open a thread to cite this goal")).toBeVisible();
  state.selected = thread(EnvironmentId.make("env-laptop"), "elsewhere");
  await screen.rerender(<Harness />);
  await expect
    .element(screen.getByText("Open a thread on Build box to cite this goal"))
    .toBeVisible();
  state.selected = thread(GOAL_ENV, "read-only");
  state.canSend = false;
  await screen.rerender(<Harness />);
  await expect.element(screen.getByText("This connection can't send to this thread")).toBeVisible();
  state.canSend = true;
  state.subagent = true;
  await screen.rerender(<Harness />);
  await expect
    .element(screen.getByText("This thread is a provider subagent and has no composer"))
    .toBeVisible();
});

it("cites into the queued message being edited and leaves the hidden draft alone", async () => {
  const ref = thread(GOAL_ENV, "queued");
  reset(ref);
  const edit = queuedRunEditDraftId(ref, "run-queued");
  state.queuedEdit = edit;
  useComposerDraftStore.getState().setPrompt(ref, "Hidden draft");
  useComposerDraftStore.getState().setPrompt(edit, "Editing this");
  await using screen = await render(<Harness />, { router: false });
  await screen.getByRole("button", { name: "Cite" }).click();
  const store = useComposerDraftStore.getState();
  expect(store.getComposerDraft(edit)?.goals).toEqual([goal]);
  expect(store.getComposerDraft(edit)?.prompt).toMatch(/^Editing this \[Ship the docs\]/);
  expect(store.getComposerDraft(ref)?.prompt).toBe("Hidden draft");
  expect(store.getComposerDraft(ref)?.goals).toEqual([]);
});

it("focuses the cited thread's own composer when tiles show several", async () => {
  const cited = thread(GOAL_ENV, "side-chat");
  reset(cited);
  await using screen = await render(
    <>
      <div data-chat-composer-thread={scopedThreadKey(thread(GOAL_ENV, "main"))}>
        <div contentEditable data-testid="composer-editor" aria-label="Main composer" />
      </div>
      <div data-chat-composer-thread={scopedThreadKey(cited)}>
        <div contentEditable data-testid="composer-editor" aria-label="Side composer" />
      </div>
      <Harness />
    </>,
    { router: false },
  );
  await screen.getByRole("button", { name: "Cite" }).click();
  await vi.waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Side composer"),
  );
});
