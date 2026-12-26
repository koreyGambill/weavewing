import { EnvironmentId, PreviewTabId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import { useBrowserFaviconStore } from "../browserFaviconStore";
import { useBrowserHistoryStore } from "../browserHistoryStore";
import { useClosedViewStore } from "../closedViewStore";
import { writeExpandedDirectories } from "../components/files/fileTreeExpansion";
import { useWorkspaceNavigation } from "../components/reviews/workspaceNavigation";
import { useDiffPanelStore } from "../diffPanelStore";
import { useDropdownTerminalStore } from "../dropdownTerminalStore";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { useUiStateStore } from "../uiStateStore";
import { forgetEnvironmentUse } from "./forgetEnvironment";

const stored = () => JSON.stringify(Object.entries(localStorage));

function use(server: "gone" | "kept") {
  const environmentId = EnvironmentId.make(server);
  const threadId = ThreadId.make("thread");
  const ref = { environmentId, threadId };
  useWorkspaceNavigation.getState().visit({ ref, title: `${server} title` });
  useClosedViewStore.getState().remember({
    kind: "panel-tab",
    threadRef: ref,
    surface: { id: "diff", kind: "diff" },
  });
  useClosedViewStore.getState().remember({
    kind: "browser",
    threadRef: ref,
    snapshot: {
      threadId,
      tabId: PreviewTabId.make("tab"),
      navStatus: { _tag: "Success", url: `https://${server}.example/`, title: server },
      canGoBack: false,
      canGoForward: false,
      updatedAt: "2026-12-26T00:00:00.000Z",
    },
  });
  const project = `${server}:project`;
  useBrowserHistoryStore.setState((state) => ({
    byProjectKey: {
      ...state.byProjectKey,
      [project]: [{ url: `https://${server}.example/`, lastVisitedAt: 1 }],
    },
    projectKeyByThreadKey: { ...state.projectKeyByThreadKey, [`${server}:thread`]: project },
  }));
  useBrowserFaviconStore.setState((state) => ({
    byKey: {
      ...state.byKey,
      [`${project}|https://${server}.example`]: { dataUrl: "data:image/png,x", capturedAt: 1 },
    },
  }));
  useDiffPanelStore.getState().selectBranchBaseRef(ref, "main");
  useTerminalUiStateStore.getState().setTerminalOpen(ref, true);
  useRightPanelStore.getState().open(ref, "diff");
  useDropdownTerminalStore
    .getState()
    .addTab({ environmentId, label: `${server} machine`, external: true });
  useUiStateStore.getState().markThreadVisited(`${server}:thread`, "2026-12-26T00:00:00.000Z");
  useUiStateStore.getState().setProjectExpanded(project, false);
  writeExpandedDirectories(`${server}:/repo`, ["src"]);
  localStorage.setItem(LAST_USED_PROJECT_STORAGE_KEY, JSON.stringify(project));
}

it("leaves nothing of a removed server in this window's storage, and all of the others", async () => {
  use("kept");
  use("gone");
  // The interface state is written last, after a short delay.
  await vi.waitFor(() =>
    expect(localStorage.getItem("weave:ui-state:v1") ?? "").toContain("gone:thread"),
  );

  forgetEnvironmentUse(EnvironmentId.make("gone"));

  await vi.waitFor(() => expect(stored()).not.toContain("gone"));
  const { recent, stack, cursor } = useWorkspaceNavigation.getState();
  expect([recent.length, stack.length, cursor]).toEqual([1, 1, 0]);
  expect(useClosedViewStore.getState().entries).toHaveLength(2);
  for (const store of [
    "weave-workspace-navigation",
    "weave:closed-views:v2",
    "weave:browser-history:v1",
    "weave:browser-favicons:v1",
    "weave:diff-panel-state:v1",
    "weave:terminal-state:v1",
    "weave:right-panel-state:v2",
    "weave:dropdown-terminal-tabs",
    "weave:ui-state:v1",
    "weave.fileTreeExpandedDirectories",
  ])
    expect(localStorage.getItem(store), store).toContain("kept");
});
