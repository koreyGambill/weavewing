import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { selectThreadTileLayout, useRightPanelStore } from "../../rightPanelStore";
import { getTileGroups } from "../../threadTileLayout";
import { openWaitingTile } from "./openThreadQuestions";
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

it("clears a thread filter that would hide the thread an indicator opens", () => {
  const ref = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-b"));
  useWaitingToolStore.setState({ threadKey: "env-1:thread-a" });
  openWaitingTile(ref);
  expect(useWaitingToolStore.getState().threadKey).toBeNull();
  useWaitingToolStore.setState({ threadKey: scopedThreadKey(ref) });
  openWaitingTile(ref);
  expect(useWaitingToolStore.getState().threadKey).toBe(scopedThreadKey(ref));
});
