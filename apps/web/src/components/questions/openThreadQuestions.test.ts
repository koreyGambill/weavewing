import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  ALL_THREADS_SCOPE,
  CURRENT_THREAD_SCOPE,
  setPanelThreadScope,
  usePanelThreadScopes,
} from "../../panelThreadScope";
import { selectThreadTileLayout, useRightPanelStore } from "../../rightPanelStore";
import { readSelectedThreadRef } from "../../threadContextSidebar";
import { getTileGroups } from "../../threadTileLayout";
import { useToolSidebarStore } from "../../toolSidebarStore";
import { openThreadInstructions } from "../decisions/decisionReveal";
import * as entities from "../../state/entities";
import {
  openQuestionCard,
  openThreadQuestions,
  openWaitingTile,
  openWaitingTool,
} from "./openThreadQuestions";
import { servePendingQuestionReveal, subscribeQuestionReveal } from "./questionReveal";
import { useWaitingToolStore } from "./waitingToolState";

it("opens Waiting as a tile on the thread's first question", () => {
  const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));
  useWaitingToolStore.setState({ tab: "tasks", openKey: "other", focusThreadKey: null });
  openWaitingTile(ref);
  expect(useWaitingToolStore.getState()).toMatchObject({
    tab: "questions",
    openKey: null,
    focusThreadKey: scopedThreadKey(ref),
  });
  const groups = getTileGroups(
    selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref),
  );
  expect(groups.some((group) => group.activeTabId === "questions")).toBe(true);
});

it("goes to the side panel instead of a second copy when Waiting is open there", () => {
  using _focus = stubFocus();
  const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-beside"));
  const before = useToolSidebarStore.getState();
  onTestFinished(() => void useToolSidebarStore.setState(before, true));
  useToolSidebarStore.setState({ open: true, view: "questions" });
  useWaitingToolStore.setState({ tab: "tasks", openKey: "other", focusThreadKey: null });
  openWaitingTile(ref);
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" });
  expect(useWaitingToolStore.getState()).toMatchObject({
    tab: "questions",
    openKey: null,
    focusThreadKey: scopedThreadKey(ref),
  });
  const groups = getTileGroups(
    selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref),
  );
  expect(groups.flatMap((group) => group.tabs)).not.toContain("questions");
});

it("opens Waiting as a tile on Answers with no question held open", () => {
  const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-1"));
  useWaitingToolStore.setState({ tab: "questions", openKey: "other", focusThreadKey: null });
  openWaitingTile(ref, "answers");
  expect(useWaitingToolStore.getState()).toMatchObject({
    tab: "answers",
    openKey: null,
    focusThreadKey: null,
  });
});

it("opens the very question a link names, waiting or not, and never searches the chat", () => {
  const thread = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("long-thread"));
  const key = scopedThreadKey(thread);
  const item = (id: string, ref: string, state: string) => ({
    kind: "question",
    key: id,
    ref,
    state,
  });
  using _shell = vi.spyOn(entities, "readThreadShell").mockReturnValue({
    waiting: [item("Q9", "Q2", "open"), item("Q3", "Q3", "deferred")],
  } as unknown as ReturnType<typeof entities.readThreadShell>);
  const searches: boolean[] = [];
  const unsubscribe = subscribeQuestionReveal(key, (_target, _notFound, search) => {
    searches.push(search);
    return false;
  });
  for (const [name, id] of [
    ["Q2", "Q9"],
    ["Q3", "Q3"],
    ["Q1", "Q1"],
  ] as const) {
    openQuestionCard(thread, name);
    expect(useWaitingToolStore.getState()).toMatchObject({
      tab: "questions",
      openKey: `${key}:questions:${id}`,
      openChoice: { questionId: id, thread },
      focusThreadKey: null,
    });
  }
  unsubscribe();
  expect(searches).toEqual([false, false, false]);
});

it("asks an arriving thread's chat for the card before it opens Questions", () => {
  const thread = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("arriving"));
  useWaitingToolStore.setState({ openKey: null });
  openQuestionCard(thread, "Q4", true);
  expect(useWaitingToolStore.getState().openKey).toBeNull();
  expect(servePendingQuestionReveal(scopedThreadKey(thread), () => false)).toBe(false);
  expect(useWaitingToolStore.getState().openKey).toBe(`${scopedThreadKey(thread)}:questions:Q4`);
});

const ref = (id: string) => scopeThreadRef("env-1" as EnvironmentId, ThreadId.make(id));

// The side area remembers what had focus when it opened.
function stubFocus() {
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("HTMLElement", Object);
  vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
  return { [Symbol.dispose]: () => vi.unstubAllGlobals() };
}

it("lists the thread an indicator names when Waiting attaches to a focused side chat", () => {
  using _focus = stubFocus();
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  const owner = ref("owner-with-side-chat");
  useRightPanelStore.getState().openSideChat(owner, ThreadId.make("side"));
  expect(readSelectedThreadRef(owner)?.threadId).toBe("side");
  openThreadQuestions(owner, true);
  expect(usePanelThreadScopes.getState().questions).toEqual({ kind: "thread", thread: owner });
});

it("opens on the attached thread when an indicator names the thread Waiting attaches to", () => {
  using _focus = stubFocus();
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  openThreadQuestions(ref("plain"), true);
  expect(usePanelThreadScopes.getState().questions).toEqual(CURRENT_THREAD_SCOPE);
});

it("opens Waiting from the palette on the attached thread, even while it is open", () => {
  using _focus = stubFocus();
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  openWaitingTool();
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  openWaitingTool();
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" });
  expect(usePanelThreadScopes.getState().questions).toEqual(CURRENT_THREAD_SCOPE);
});

it("opens a thread's instructions in Context, leaving Collaboration as it was", () => {
  using _focus = stubFocus();
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  useWaitingToolStore.setState({ tab: "tasks", openKey: "row", focusThreadKey: "thread" });
  const elsewhere = ref("decided-elsewhere");
  openThreadInstructions(elsewhere);
  expect(useToolSidebarStore.getState()).toMatchObject({
    open: true,
    view: "details",
    contextTab: "details:instructions",
    locked: elsewhere,
  });
  expect(useWaitingToolStore.getState()).toMatchObject({ tab: "tasks", openKey: "row" });
  expect(usePanelThreadScopes.getState().questions).toEqual(ALL_THREADS_SCOPE);
});
