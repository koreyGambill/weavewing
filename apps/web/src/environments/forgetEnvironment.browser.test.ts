import { EnvironmentId, PreviewTabId, ThreadId } from "@weave/contracts";
import { expect, it, vi } from "vite-plus/test";

import { useDropdownCloses } from "../dropdownCloses";
import { useBrowserFaviconStore } from "../browserFaviconStore";
import { useBrowserHistoryStore } from "../browserHistoryStore";
import { useClosedViewStore } from "../closedViewStore";
import { writeExpandedDirectories } from "../components/files/fileTreeExpansion";
import { useWorkspaceNavigation } from "../components/reviews/workspaceNavigation";
import { useDiffPanelStore } from "../diffPanelStore";
import { useDropdownTerminalStore } from "../dropdownTerminalStore";
import { LAST_USED_PROJECT_STORAGE_KEY } from "../hooks/useHandleNewThread";
import { tabNamesKey } from "../components/chat/tileTabPreferences";
import { writePullRequestDetailSnapshot } from "../components/pullRequest/pullRequestDetail.logic";
import { terminalThemeMatchKey, useTerminalThemeMatches } from "../terminalThemeRules";
import { useRightPanelStore } from "../rightPanelStore";
import { useTerminalUiStateStore } from "../terminalUiStateStore";
import { keepPins } from "../state/libraryPins";
import { useUiStateStore } from "../uiStateStore";
import { forgetEnvironmentUse, remembersEnvironmentUse } from "./forgetEnvironment";

const LIST_SCOPE = 'weave.pullRequests.listScope:{"state":"open"}';
const stored = () => JSON.stringify(Object.entries(localStorage));

function use(server: "gone" | "kept" | "listed") {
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
  keepPins([
    {
      environmentId,
      threadId,
      pins: [
        {
          pinId: server,
          pinnedIn: null,
          pinnedAt: "2026-12-26T00:00:00.000Z",
          key: `url:${server}`,
          kind: "link",
          title: `${server} pin`,
          at: "2026-12-26T00:00:00.000Z",
          threadId,
          threadTitle: server,
        },
      ],
    },
  ]);
  useDropdownCloses.setState(({ pages, devices }) => ({
    devices: [...devices, { ...ref, hostId: "local", deviceId: "phone", openedAt: null }],
    pages: [...pages, { ...ref, tabId: "tab", serverEpoch: null }],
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
  localStorage.setItem(tabNamesKey(ref), JSON.stringify({ tab: `${server} tab` }));
  localStorage.setItem(
    `weave:workmap-checklist-starters:v1:${JSON.stringify([environmentId, "project"])}`,
    JSON.stringify([`${server} check`]),
  );
  for (const host of [undefined, "git.example"])
    writePullRequestDetailSnapshot(
      localStorage,
      environmentId,
      { host, projectId: "project", repository: "acme/app", number: 1 },
      { title: `${server} pull request` } as never,
    );
  const lists = JSON.parse(localStorage.getItem(LIST_SCOPE) ?? "{}");
  localStorage.setItem(
    LIST_SCOPE,
    JSON.stringify({ ...lists, [environmentId]: { entries: [{ title: `${server} row` }] } }),
  );
  useTerminalThemeMatches.setState({
    [terminalThemeMatchKey(environmentId, threadId, "terminal")]: "theme",
  });
}

it("keeps what the user made for a server that stays listed", async () => {
  use("listed");
  await vi.waitFor(() =>
    expect(localStorage.getItem("weave:ui-state:v1") ?? "").toContain("listed:thread"),
  );
  const listed = EnvironmentId.make("listed");

  forgetEnvironmentUse(listed, { removed: false });

  await vi.waitFor(() =>
    expect(localStorage.getItem("weave:ui-state:v1") ?? "").not.toContain("listed"),
  );
  expect(stored()).toContain("listed tab");
  expect(stored()).toContain("listed check");
  for (const text of ["listed title", "listed row", "listed pull request"])
    expect(stored()).not.toContain(text);
  // Nothing is left that the button would delete.
  expect(remembersEnvironmentUse(listed)).toBe(false);
  forgetEnvironmentUse(listed, { removed: true });
  expect(stored()).not.toContain("listed");
});

it("leaves nothing of a removed server in this window's storage, and all of the others", async () => {
  use("kept");
  use("gone");
  // The interface state is written last, after a short delay.
  await vi.waitFor(() =>
    expect(localStorage.getItem("weave:ui-state:v1") ?? "").toContain("gone:thread"),
  );

  expect(remembersEnvironmentUse(EnvironmentId.make("gone"))).toBe(true);
  forgetEnvironmentUse(EnvironmentId.make("gone"), { removed: true });

  await vi.waitFor(() => expect(stored()).not.toContain("gone"));
  expect(remembersEnvironmentUse(EnvironmentId.make("gone"))).toBe(false);
  expect(remembersEnvironmentUse(EnvironmentId.make("kept"))).toBe(true);
  for (const text of ["kept tab", "kept check", "kept row"]) expect(stored()).toContain(text);
  expect(Object.values(localStorage).filter((value) => value.includes("kept pull"))).toHaveLength(
    2,
  );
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
    "weave:terminal-theme-matches",
    "weave.pullRequests.recentDetails",
  ])
    expect(localStorage.getItem(store), store).toContain("kept");
});
