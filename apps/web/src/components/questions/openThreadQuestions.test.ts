import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { selectThreadTileLayout, useRightPanelStore } from "../../rightPanelStore";
import { getTileGroups } from "../../threadTileLayout";
import { openWaitingTile } from "./openThreadQuestions";
import { ALL_THREADS_SCOPE, THIS_THREAD_SCOPE } from "./waitingTool.logic";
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

it("returns a filter on another thread to the thread an indicator opens, and keeps All threads", () => {
  const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-b"));
  useWaitingToolStore.setState({
    scope: { kind: "thread", threadKey: "env-1:thread-a", chosenOn: scopedThreadKey(ref) },
  });
  openWaitingTile(ref);
  expect(useWaitingToolStore.getState().scope).toEqual(THIS_THREAD_SCOPE);
  useWaitingToolStore.setState({ scope: ALL_THREADS_SCOPE });
  openWaitingTile(ref);
  expect(useWaitingToolStore.getState().scope).toEqual(ALL_THREADS_SCOPE);
});
