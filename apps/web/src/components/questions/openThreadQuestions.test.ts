import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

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
import {
  openThreadDecisions,
  openThreadQuestions,
  openWaitingTile,
  openWaitingTool,
} from "./openThreadQuestions";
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

it("opens Decisions on the attached thread as This thread, closing the open row", () => {
  using _focus = stubFocus();
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  setPanelThreadScope("questions", ALL_THREADS_SCOPE);
  useWaitingToolStore.setState({ tab: "tasks", openKey: "row", focusThreadKey: "thread" });
  openThreadDecisions(ref("decided"), true);
  expect(useToolSidebarStore.getState()).toMatchObject({ open: true, view: "questions" });
  expect(useWaitingToolStore.getState()).toMatchObject({
    tab: "decisions",
    openKey: null,
    focusThreadKey: null,
  });
  expect(usePanelThreadScopes.getState().questions).toEqual(CURRENT_THREAD_SCOPE);
});

it("names the thread Decisions acts on when it is not the one the side area follows", () => {
  using _focus = stubFocus();
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  setPanelThreadScope("questions", CURRENT_THREAD_SCOPE);
  const elsewhere = ref("decided-elsewhere");
  openThreadDecisions(elsewhere);
  expect(useWaitingToolStore.getState().tab).toBe("decisions");
  expect(usePanelThreadScopes.getState().questions).toEqual({ kind: "thread", thread: elsewhere });

  const owner = ref("owner-with-decisions-side-chat");
  useRightPanelStore.getState().openSideChat(owner, ThreadId.make("side-decisions"));
  openThreadDecisions(owner, true);
  expect(usePanelThreadScopes.getState().questions).toEqual({ kind: "thread", thread: owner });
});
