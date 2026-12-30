import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, RunId, ThreadId } from "@weave/contracts";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { CONVERSATION_TAB_ID, getTileGroups } from "./threadTileLayout";

import { useClosedViewStore } from "./closedViewStore";
import { useToolSidebarStore } from "./toolSidebarStore";
import { planNextReopen, reopenClosedView } from "./reopenClosedView";
import {
  hostRightPanel,
  migratePersistedRightPanelState,
  pullRequestSurface,
  pullRequestSurfaceId,
  selectActiveRightPanel,
  selectActiveRightPanelSurface,
  selectThreadPanelVisibility,
  selectThreadPanelOpen,
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "./rightPanelStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

beforeEach(() => {
  useClosedViewStore.setState({ entries: [] });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

async function reloadRightPanelStore() {
  const { storage, name } = useRightPanelStore.persist.getOptions();
  const persisted = await storage!.getItem(name!);
  expect(persisted).not.toBeNull();
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  await storage!.setItem(name!, persisted!);
  await useRightPanelStore.persist.rehydrate();
  expect(useRightPanelStore.persist.hasHydrated()).toBe(true);
}

describe("rightPanelStore", () => {
  it.each([
    { destination: "focused", target: 0 },
    { destination: "tile-1", target: 0 },
    { destination: "tile-2", target: 1 },
  ] as const)(
    "opens browser, file and pull request links in $destination",
    ({ destination, target }) => {
      const store = useRightPanelStore.getState();
      const groups = () =>
        getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA));
      store.open(refA, "notes");
      const firstId = groups()[0]!.id;
      store.applyTileAction(refA, { type: "focus", groupId: firstId });
      store.openBrowser(refA, "linked-page", { destination });
      expect(groups()[target]?.activeTabId).toBe("browser:linked-page");
      store.applyTileAction(refA, { type: "focus", groupId: firstId });
      store.openFile(refA, "linked.txt", undefined, destination);
      expect(groups()[target]?.activeTabId).toBe("file:linked.txt");
      store.applyTileAction(refA, { type: "focus", groupId: firstId });
      const pr = { projectId: "project-1", repository: "owner/repo", number: 7 };
      store.openPullRequest(refA, pr, destination);
      expect(groups()[target]?.activeTabId).toBe(pullRequestSurfaceId(pr));
      expect(groups()[1]?.tabs).toContain("notes");
      expect(groups()).toHaveLength(2);
    },
  );

  it("opens a pull request link beside the chat, keeping the chat's tile and an open tab in place", () => {
    const store = useRightPanelStore.getState();
    const groups = () =>
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA));
    store.open(refA, "notes");
    const [chat, panels] = groups();
    store.applyTileAction(refA, {
      type: "merge-groups",
      groupId: panels!.id,
      targetGroupId: chat!.id,
    });
    store.applyTileAction(refA, {
      type: "activate",
      groupId: chat!.id,
      tabId: CONVERSATION_TAB_ID,
    });
    expect(groups()).toHaveLength(1);

    const pr = { projectId: "project-1", repository: "owner/repo", number: 7 };
    const anchor = "https://github.com/owner/repo/pull/7/files#diff-abcR5";
    store.openPullRequest(refA, { ...pr, url: anchor, revealUrl: anchor }, "tile-2");
    const [main, beside] = groups();
    expect(main?.activeTabId).toBe(CONVERSATION_TAB_ID);
    expect(beside?.tabs).toEqual([pullRequestSurfaceId(pr)]);
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ revealUrl: anchor });

    // A second link to an open pull request reveals it in its tile rather than duplicating it.
    store.applyTileAction(refA, { type: "focus", groupId: main!.id });
    const comment = "https://github.com/owner/repo/pull/7#discussion_r1";
    store.openPullRequest(refA, { ...pr, url: comment, revealUrl: comment }, "tile-1");
    expect(groups()[1]?.tabs).toEqual([pullRequestSurfaceId(pr)]);
    expect(groups()[0]?.tabs).not.toContain(pullRequestSurfaceId(pr));
    expect(groups()[1]?.activeTabId).toBe(pullRequestSurfaceId(pr));
  });

  it.each([
    { tiles: 1, label: "splits off a new tile" },
    { tiles: 2, label: "goes to the second tile" },
  ])(
    "a pull request opened from Linked pull requests $label and leaves that tab showing",
    ({ tiles }) => {
      const store = useRightPanelStore.getState();
      const groups = () =>
        getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA));
      if (tiles === 2) store.open(refA, "notes");
      store.open(refA, "pull-requests");
      const [chat, panels] = groups();
      if (tiles === 1) {
        store.applyTileAction(refA, {
          type: "merge-groups",
          groupId: panels!.id,
          targetGroupId: chat!.id,
        });
      } else {
        store.applyTileAction(refA, {
          type: "move",
          tabId: "pull-requests",
          targetGroupId: chat!.id,
        });
      }
      store.applyTileAction(refA, { type: "activate", groupId: chat!.id, tabId: "pull-requests" });
      store.applyTileAction(refA, { type: "focus", groupId: chat!.id });

      const pr = { projectId: "project-1", repository: "owner/repo", number: 7 };
      expect(groups()).toHaveLength(tiles);
      store.openPullRequest(refA, pr, "tile-2");

      const [first, second] = groups();
      expect(first?.activeTabId).toBe("pull-requests");
      expect(second?.activeTabId).toBe(pullRequestSurfaceId(pr));
    },
  );

  it("a pull request chosen in a picker takes the picker's tab, and can give it back", () => {
    const store = useRightPanelStore.getState();
    const groups = () =>
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA));
    store.open(refA, "notes");
    store.add(refA, "pull-request-picker");
    const picker = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)!;
    expect(picker.kind).toBe("pull-request-picker");
    const tile = groups().find((group) => group.tabs.includes(picker.id))!;
    const index = tile.tabs.indexOf(picker.id);

    store.choosePullRequest(refA, picker.id, {
      projectId: "project-1",
      repository: "owner/repo",
      number: 7,
    });
    const chosen = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)!;
    expect(chosen).toMatchObject({ kind: "pull-request", repository: "owner/repo", number: 7 });
    const sameTile = groups().find((group) => group.id === tile.id)!;
    expect(sameTile.tabs[index]).toBe(chosen.id);
    expect(sameTile.activeTabId).toBe(chosen.id);

    store.pickAnotherPullRequest(refA, chosen.id);
    const again = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)!;
    expect(again.kind).toBe("pull-request-picker");
    expect(groups().find((group) => group.id === tile.id)!.tabs[index]).toBe(again.id);
  });

  it("opens a surface beside the chat when every tab shares the chat's tile", () => {
    const store = useRightPanelStore.getState();
    const groups = () =>
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA));
    store.open(refA, "notes");
    const [chat, panels] = groups();
    store.applyTileAction(refA, {
      type: "merge-groups",
      groupId: panels!.id,
      targetGroupId: chat!.id,
    });
    store.applyTileAction(refA, {
      type: "activate",
      groupId: chat!.id,
      tabId: CONVERSATION_TAB_ID,
    });
    expect(groups()).toHaveLength(1);

    store.open(refA, "questions", "tile-2");
    const [main, beside] = groups();
    expect(main?.activeTabId).toBe(CONVERSATION_TAB_ID);
    expect(beside?.tabs).toEqual(["questions"]);
    // Opening it again keeps it where it is.
    store.open(refA, "questions", "tile-2");
    expect(groups()).toHaveLength(2);
  });

  it("opens a side panel view beside the chat, naming another thread only when it shows one", async () => {
    const store = useRightPanelStore.getState();
    const groups = () =>
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA));
    store.openView(refA, "checklist", refA, "tile-2");
    store.openView(refA, "links", refB, "tile-2");
    store.openView(refA, "calendar", refB, "tile-2");
    const [main, beside] = groups();
    expect(main?.tabs).toEqual([CONVERSATION_TAB_ID]);
    expect(beside?.tabs).toEqual([
      "view:todos",
      "view:library-everything:env-1:thread-B",
      "view:calendar",
    ]);
    expect(beside?.activeTabId).toBe("view:calendar");
    store.openView(refA, "checklist", null, "tile-2");
    expect(groups()[1]?.activeTabId).toBe("view:todos");
    expect(groups()).toHaveLength(2);
    const surfaces = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces;
    expect(surfaces()).toEqual([
      { id: "view:todos", kind: "view", viewId: "checklist" },
      {
        id: "view:library-everything:env-1:thread-B",
        kind: "view",
        viewId: "links",
        threadRef: refB,
      },
      { id: "view:calendar", kind: "view", viewId: "calendar" },
    ]);
    await reloadRightPanelStore();
    expect(surfaces().map((surface) => surface.id)).toEqual([
      "view:todos",
      "view:library-everything:env-1:thread-B",
      "view:calendar",
    ]);
  });

  it("drops stored view tabs whose view, thread or id is not valid, keeping the rest", () => {
    const viewTab = (surface: Record<string, unknown>) =>
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "notes",
            surfaces: [{ id: "notes", kind: "notes" }, surface],
          },
        },
      }).byThreadKey["env-1:thread-A"]!.surfaces.map((entry) => entry.id);
    expect(viewTab({ id: "view:todos", kind: "view", viewId: "todos" })).toEqual([
      "notes",
      "view:todos",
    ]);
    expect(
      viewTab({
        id: "view:library-everything:env-1:thread-B",
        kind: "view",
        viewId: "links",
        threadRef: refB,
      }),
    ).toEqual(["notes", "view:library-everything:env-1:thread-B"]);
    expect(viewTab({ id: "view:related", kind: "view", viewId: "related" })).toEqual([
      "notes",
      "view:links",
    ]);
    for (const invalid of [
      { id: "view:retired", kind: "view", viewId: "retired" },
      { id: "view:todos", kind: "view" },
      { id: "view:todos:x", kind: "view", viewId: "todos" },
      {
        id: "view:library-everything:env-1:thread-B",
        kind: "view",
        viewId: "links",
        threadRef: "thread-B",
      },
      { id: "view:status:env-1:thread-B", kind: "view", viewId: "status", threadRef: refB },
    ]) {
      expect(viewTab(invalid)).toEqual(["notes"]);
    }
  });

  it("keeps a thread's three retired Work views as separate Work tabs across reloads", async () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "view:timeline",
          surfaces: [
            { id: "view:work-map", kind: "view", viewId: "work-map" },
            { id: "view:timeline", kind: "view", viewId: "timeline" },
            { id: "view:pull-requests", kind: "view", viewId: "pull-requests" },
          ],
        },
      },
    });
    const expected = [
      { id: "view:work-map", kind: "view", viewId: "work-map" },
      { id: "view:timeline", kind: "view", viewId: "work-map" },
      { id: "view:pull-requests", kind: "view", viewId: "work-map" },
    ];
    expect(migrated.byThreadKey["env-1:thread-A"]!.surfaces).toEqual(expected);
    useRightPanelStore.setState({ byThreadKey: migrated.byThreadKey });
    for (let reload = 0; reload < 2; reload += 1) {
      await reloadRightPanelStore();
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
      ).toEqual(expected);
    }
  });

  it("keeps each Work tile's tab apart from the side panel's and from other Work tiles", () => {
    useToolSidebarStore.setState({ workTab: "work-map:map" });
    const store = useRightPanelStore.getState();
    store.openView(refA, "work-map", null);
    store.openView(refA, "work-map", null, undefined, "work-map:activity");
    store.selectViewTab(refA, "view:work-map", "work-map:pull-requests");
    useToolSidebarStore.setState({ workTab: "work-map:activity" });
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    // Switching a tile's tab gives it that tab's id, in the same place in its tile.
    expect(state().surfaces).toEqual([
      { id: "view:pull-requests", kind: "view", viewId: "work-map" },
      { id: "view:timeline", kind: "view", viewId: "work-map" },
    ]);
    expect(getTileGroups(state().tileLayout!).flatMap((group) => group.tabs)).toEqual([
      CONVERSATION_TAB_ID,
      "view:pull-requests",
      "view:timeline",
    ]);
    // The Activity tile is already open, so it takes focus and the other tile keeps its tab.
    store.selectViewTab(refA, "view:pull-requests", "work-map:activity");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "view:pull-requests",
      "view:timeline",
    ]);
    expect(state().activeSurfaceId).toBe("view:timeline");
    store.selectViewTab(refA, "view:timeline", "work-map:map");
    expect(state().surfaces.map((surface) => surface.id)).toEqual([
      "view:pull-requests",
      "view:work-map",
    ]);
    expect(useToolSidebarStore.getState().workTab).toBe("work-map:activity");
  });

  it("places a saved Activity area in a Map tile switched to Activity, leaving no placeholder", () => {
    const store = useRightPanelStore.getState();
    store.openView(refA, "work-map", null, "tile-2");
    store.selectViewTab(refA, "view:work-map", "work-map:activity");
    store.applySavedTileLayout(refA, {
      kind: "split",
      axis: "horizontal",
      ratio: 0.5,
      first: { kind: "group", areas: ["chat"] },
      second: { kind: "group", areas: ["view:timeline"] },
    });
    const layout = selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA);
    expect(layout.pendingAreas).toBeUndefined();
    expect(getTileGroups(layout).flatMap((group) => group.tabs)).toContain("view:timeline");
  });

  it("reopens a closed Activity tile beside a Map tile opened since", async () => {
    const store = useRightPanelStore.getState();
    store.openView(refA, "work-map", null, "tile-2");
    store.selectViewTab(refA, "view:work-map", "work-map:activity");
    store.closeSurface(refA, "view:timeline");
    store.openView(refA, "work-map", null, "tile-2");
    const panel = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    const open = { environmentKnown: true, catalogReady: true, ownerExists: true };
    const plan = planNextReopen(useClosedViewStore.getState().entries, () => ({
      ...open,
      sideChatExists: true,
      shellLive: true,
      panel: panel(),
    }));
    // The Map tile is another tile, so the closed Activity tile is reopened, not dropped as open.
    expect(plan.drop).toEqual([]);
    expect(plan.restore).toBe(useClosedViewStore.getState().entries[0]);
    await reopenClosedView(plan.restore!, {
      workspaceAvailable: true,
      openPreview: async () => {
        throw new Error("Unexpected browser open");
      },
    });
    expect(panel().surfaces.map((surface) => surface.id)).toEqual([
      "view:work-map",
      "view:timeline",
    ]);
    expect(panel().activeSurfaceId).toBe("view:timeline");
  });

  it("opens a thread's Work tile by tab and focuses the one already showing it", () => {
    const store = useRightPanelStore.getState();
    for (const tab of ["work-map:map", "work-map:activity", "work-map:pull-requests"] as const)
      store.openView(refA, "work-map", null, "tile-2", tab);
    for (const [tab, id] of [
      ["work-map:activity", "view:timeline"],
      ["work-map:map", "view:work-map"],
      ["work-map:pull-requests", "view:pull-requests"],
    ] as const) {
      store.openView(refA, "work-map", null, "tile-2", tab);
      const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
      expect(panel.activeSurfaceId).toBe(id);
      expect(panel.surfaces).toHaveLength(3);
    }
  });

  it("opens related threads beside the main chat and keeps them, with their tiles, across a reload", async () => {
    const store = useRightPanelStore.getState();
    const agentRef = scopeThreadRef("env-2" as EnvironmentId, refB.threadId);
    store.add(refA, "notes");
    store.openRelatedThread(refA, refB, "fork", "Fork");
    store.openRelatedThread(refA, agentRef, "subagent", "Subagent");
    store.openRelatedThread(refA, refB, "fork", "Fork");

    const { byThreadKey } = useRightPanelStore.getState();
    const panel = selectThreadRightPanelState(byThreadKey, refA);
    const tabs = panel.surfaces.filter((surface) => surface.kind === "related-thread");
    expect(tabs.map((tab) => tab.threadRef)).toEqual([refB, agentRef]);
    const main = getTileGroups(selectThreadTileLayout(byThreadKey, refA)).find((group) =>
      group.tabs.includes(CONVERSATION_TAB_ID),
    );
    expect(main?.tabs).toEqual([CONVERSATION_TAB_ID, tabs[1]!.id, tabs[0]!.id]);
    expect(main?.activeTabId).toBe(tabs[0]!.id);
    await reloadRightPanelStore();
    const restored = useRightPanelStore.getState().byThreadKey;
    expect(selectThreadRightPanelState(restored, refA)).toEqual(panel);
    expect(selectThreadTileLayout(restored, refA)).toEqual(
      selectThreadTileLayout(byThreadKey, refA),
    );

    // Passing a link destination places related threads and side chats in that tile (e.g. tile-2).
    const freshStore = useRightPanelStore.getState();
    for (const tab of tabs) freshStore.closeSurface(refA, tab.id);
    freshStore.openRelatedThread(refA, refB, "subagent", "Subagent", "tile-2");
    freshStore.openSideChat(refA, ThreadId.make("thread-C"), "tile-2");
    const groups = getTileGroups(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA),
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]?.tabs).toContain(CONVERSATION_TAB_ID);
    expect(groups[1]?.tabs).toContain(`related-thread:${scopedThreadKey(refB)}`);
    expect(groups[1]?.tabs).toContain("side-chat:thread-C");
  });

  it("drops only a damaged thread tab when a saved layout loads", () => {
    const store = useRightPanelStore.getState();
    store.openRelatedThread(refA, refB, "thread", "Thread B", "tile-2");
    const key = scopedThreadKey(refA);
    const saved = useRightPanelStore.getState().byThreadKey[key]!;
    const restored = migratePersistedRightPanelState({
      byThreadKey: {
        [key]: {
          ...saved,
          surfaces: [
            { id: "related-thread:broken", kind: "related-thread", title: "No thread" },
            ...saved.surfaces,
          ],
        },
      },
    });
    expect(restored.byThreadKey[key]?.surfaces).toEqual(saved.surfaces);
  });

  it("keeps one tab per thread whether it opens as a related thread or a side chat", () => {
    const store = useRightPanelStore.getState();
    const sideChatRef = scopeThreadRef(refA.environmentId, ThreadId.make("thread-C"));
    const elsewhereRef = scopeThreadRef("env-2" as EnvironmentId, ThreadId.make("thread-D"));
    const panel = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);

    store.openRelatedThread(refA, refB, "thread", "Thread B");
    store.openSideChat(refA, sideChatRef.threadId);
    store.openSideChat(refA, refB.threadId);
    expect(panel().activeSurfaceId).toBe(`related-thread:${scopedThreadKey(refB)}`);
    store.openRelatedThread(refA, sideChatRef, "thread", "Thread C");
    expect(panel().activeSurfaceId).toBe("side-chat:thread-C");
    // A side chat is the host environment's thread, so another environment's namesake is not it.
    store.openRelatedThread(refA, elsewhereRef, "thread", "Thread D");
    store.openSideChat(refA, elsewhereRef.threadId);

    expect(panel().surfaces.map((surface) => surface.id)).toEqual([
      `related-thread:${scopedThreadKey(refB)}`,
      "side-chat:thread-C",
      `related-thread:${scopedThreadKey(elsewhereRef)}`,
      "side-chat:thread-D",
    ]);
  });

  it("adds independent area instances, retains their placement, and restores closed instances", async () => {
    const store = useRightPanelStore.getState();
    store.add(refA, "notes");
    const first = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).activeSurfaceId!;
    store.applyTileAction(refA, {
      type: "new-group",
      targetGroupId: "panels-group",
      axis: "horizontal",
      side: "after",
      groupId: "extra",
      splitId: "extra-split",
    });
    store.add(refA, "notes");
    const second = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).activeSurfaceId!;
    expect(second).not.toBe(first);
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA)).find(
        (group) => group.id === "extra",
      )?.tabs,
    ).toEqual([second]);
    for (const kind of ["files", "diff", "device", "pull-requests"] as const) {
      store.add(refA, kind);
      store.add(refA, kind);
      expect(
        selectThreadRightPanelState(
          useRightPanelStore.getState().byThreadKey,
          refA,
        ).surfaces.filter((surface) => surface.kind === kind),
      ).toHaveLength(2);
    }
    const devices = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.filter((surface) => surface.kind === "device");
    store.openDevice(
      refA,
      { hostId: "host", deviceId: "phone", platform: "ios", name: "Phone" },
      false,
      devices[0]!.id,
    );
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.find(
        (surface) => surface.id === devices[0]!.id,
      ),
    ).toMatchObject({ target: { deviceId: "phone" } });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.find(
        (surface) => surface.id === devices[1]!.id,
      ),
    ).not.toHaveProperty("target");
    const target = { projectId: "project", repository: "owner/repo", number: 1 };
    for (const _ of [0, 1]) {
      store.add(refA, "pull-request-picker");
      const picker = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA);
      store.choosePullRequest(refA, picker!.id, target);
    }
    await reloadRightPanelStore();
    const surfaces = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces;
    expect(
      new Set(
        surfaces.filter((surface) => surface.kind === "pull-request").map((surface) => surface.id),
      ).size,
    ).toBe(2);
    store.openFile(refA, "index.ts");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.filter(
        (surface) => surface.kind === "files",
      ),
    ).toHaveLength(2);
    store.closeSurface(refA, second);
    const closed = useClosedViewStore.getState().entries[0]!;
    await reopenClosedView(closed, {
      workspaceAvailable: true,
      openPreview: async () => {
        throw new Error("unexpected browser");
      },
    });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)
        .surfaces.filter((surface) => surface.kind === "notes")
        .map((surface) => surface.id),
    ).toEqual([first, second]);
  });

  it("persists tab groups per thread and follows external activation without stealing unchanged focus", async () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "files");
    store.open(refA, "notes");
    store.open(refB, "files");
    store.applyTileAction(refA, {
      type: "move",
      tabId: "notes",
      targetGroupId: "conversation-group",
    });
    store.applyTileAction(refA, { type: "focus", groupId: "panels-group" });
    expect(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA).focusedGroupId,
    ).toBe("panels-group");
    store.activateSurface(refA, "files");
    store.activateSurface(refA, "notes");
    expect(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA).focusedGroupId,
    ).toBe("conversation-group");
    await reloadRightPanelStore();
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA)).map(
        (group) => group.tabs,
      ),
    ).toEqual([["conversation", "notes"], ["files"]]);
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refB)).map(
        (group) => group.tabs,
      ),
    ).toEqual([["conversation"], ["files"]]);
    store.closeAllSurfaces(refA);
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA)).map(
        (group) => group.tabs,
      ),
    ).toEqual([["conversation"]]);
  });

  it("lays out a thread from a saved layout only while it shows nothing but chat", () => {
    const store = useRightPanelStore.getState();
    const saved = {
      kind: "split",
      axis: "horizontal",
      ratio: 0.5,
      first: { kind: "group", areas: ["chat"] },
      second: { kind: "group", areas: ["notes"] },
    } as const;
    const tabs = (ref: typeof refA) =>
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, ref)).map(
        (group) => group.tabs.length,
      );
    // Clicking into a fresh thread saves a chat-only layout; it still takes the default.
    store.applyTileAction(refA, { type: "focus", groupId: "conversation-group" });
    store.applySavedTileLayout(refA, saved, true);
    expect(tabs(refA)).toEqual([1, 1]);
    store.open(refB, "files");
    store.applySavedTileLayout(refB, saved, true);
    expect(tabs(refB)).toEqual([1, 1]);
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refB))[1]
        ?.tabs,
    ).toEqual(["files"]);
  });

  it("never re-applies a default layout to a thread the user cut back to chat, even after reload", async () => {
    const store = useRightPanelStore.getState();
    const saved = {
      kind: "split",
      axis: "horizontal",
      ratio: 0.5,
      first: { kind: "group", areas: ["chat"] },
      second: { kind: "group", areas: ["notes"] },
    } as const;
    const groupCount = () =>
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA)).length;
    store.applySavedTileLayout(refA, saved, true);
    expect(groupCount()).toBe(2);
    const placeholderGroup = getTileGroups(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA),
    )[1]!;
    useRightPanelStore
      .getState()
      .applyTileAction(refA, { type: "close-group", groupId: placeholderGroup.id });
    expect(groupCount()).toBe(1);
    await reloadRightPanelStore();
    useRightPanelStore.getState().applySavedTileLayout(refA, saved, true);
    expect(groupCount()).toBe(1);
  });

  it("closing the active surface selects a neighbour from the same tile", () => {
    const store = useRightPanelStore.getState();
    for (const kind of ["files", "diff", "notes"] as const) store.open(refA, kind);
    store.applyTileAction(refA, { type: "move", tabId: "files", targetGroupId: "panels-group" });
    store.applyTileAction(refA, { type: "move", tabId: "notes", targetGroupId: "panels-group" });
    store.applyTileAction(refA, {
      type: "move",
      tabId: "diff",
      targetGroupId: "conversation-group",
    });
    store.activateSurface(refA, "files");
    store.closeSurface(refA, "files");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).activeSurfaceId,
    ).toBe("notes");
  });

  it("reveals an existing active surface after its group selected conversation", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "existing");
    store.applyTileAction(refA, {
      type: "move",
      tabId: "browser:existing",
      targetGroupId: "conversation-group",
    });
    const selectConversation = () =>
      store.applyTileAction(refA, {
        type: "activate",
        groupId: "conversation-group",
        tabId: "conversation",
      });
    selectConversation();
    store.openBrowser(refA, "existing");
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA))[0]
        ?.activeTabId,
    ).toBe("browser:existing");
    selectConversation();
    store.revealSurface(refA, "browser:existing");
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA))[0]
        ?.activeTabId,
    ).toBe("browser:existing");
    selectConversation();
    store.activateSurface(refA, "browser:existing");
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA))[0]
        ?.activeTabId,
    ).toBe("browser:existing");
    store.openFile(refA, "existing.ts", { line: 1 });
    selectConversation();
    store.openFile(refA, "existing.ts", { line: 20 });
    expect(
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA))[0]
        ?.activeTabId,
    ).toBe("file:existing.ts");
  });

  it("drops saved Artifacts, Inspect and QA tabs, and keeps Notes", async () => {
    const { storage, name } = useRightPanelStore.persist.getOptions();
    const store = useRightPanelStore.getState();
    store.open(refA, "notes");
    const persisted = (await storage!.getItem(name!)) as unknown as {
      state: { byThreadKey: Record<string, { surfaces: unknown[] }> };
    };
    const thread = Object.values(persisted.state.byThreadKey)[0]!;
    thread.surfaces = [
      { id: "notes", kind: "notes" },
      { id: "reviews", kind: "reviews", reviewId: null, workspaceSection: "qa" },
      { id: "reviews:old", kind: "reviews", reviewId: "artifact-1", workspaceSection: "artifacts" },
      { id: "inspect", kind: "inspect", inspectSection: "tokens" },
    ];
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    await storage!.setItem(name!, persisted as never);
    await useRightPanelStore.persist.rehydrate();
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([{ id: "notes", kind: "notes" }]);
    store.closeSurface(refA, "notes");
    await useClosedViewStore.persist.rehydrate();
    const closedNote = useClosedViewStore.getState().entries[0]!;
    await reopenClosedView(closedNote, {
      workspaceAvailable: false,
      openPreview: async () => {
        throw new Error("Unexpected browser open");
      },
    });
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual({
      id: "notes",
      kind: "notes",
    });
  });

  it("reopens a closed view without replacing existing panels or their maximize state", async () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    store.openTerminal(refA, "terminal-a");
    store.setMaximized(refA, true);
    store.open(refA, "notes");
    store.closeSurface(refA, "notes");
    const closed = useClosedViewStore.getState().entries[0]!;
    await reopenClosedView(closed, {
      workspaceAvailable: true,
      openPreview: async () => {
        throw new Error("Unexpected browser open");
      },
    });
    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(panel.activeSurfaceId).toBe("notes");
    expect(panel.maximized).toBe(true);
    expect(panel.surfaces.map((surface) => surface.id)).toEqual([
      "file:src/app.ts",
      "terminal:terminal-a",
      "notes",
    ]);
    await reloadRightPanelStore();
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
      panel,
    );
  });

  it("opens a hosted side chat's panel actions in its parent's panel until unhosted", () => {
    const store = useRightPanelStore.getState();
    const unhost = hostRightPanel(refB, refA);
    const nested = scopeThreadRef(refB.environmentId, ThreadId.make("nested"));
    const unhostNested = hostRightPanel(nested, refB);
    try {
      store.openFile(nested, "src/app.ts");
    } finally {
      unhostNested();
      unhost();
    }
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "file:src/app.ts",
    );
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toEqual([]);
    store.openFile(refB, "src/app.ts");
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refB)?.id).toBe(
      "file:src/app.ts",
    );
  });

  it("records single and bulk tab closes, newest first", () => {
    const store = useRightPanelStore.getState();
    const pr = pullRequestSurface({
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 42,
    });
    store.openFile(refA, "src/app.ts");
    store.open(refA, "device");
    store.openPullRequest(refA, pr);
    store.open(refA, "diff");
    store.closeSurface(refA, pr.id);
    store.closeSurfacesToRight(refA, "device");
    store.closeOtherSurfaces(refA, "file:src/app.ts");
    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => (entry.kind === "panel-tab" ? entry.surface.id : null)),
    ).toEqual(["device", "diff", pr.id]);
  });

  it("reopens the active tab first after a bulk close", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "files");
    store.open(refA, "diff");
    store.open(refA, "device");
    store.activateSurface(refA, "diff");
    store.closeAllSurfaces(refA);

    expect(
      useClosedViewStore
        .getState()
        .entries.map((entry) => entry.kind === "panel-tab" && entry.surface.id),
    ).toEqual(["diff", "device", "files"]);
  });

  it("does not save an incidental Files replacement when opening an existing file", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    store.open(refA, "files");
    store.openFile(refA, "src/app.ts");

    expect(useClosedViewStore.getState().entries).toEqual([]);
  });

  it("ignores session tabs without browser snapshots and records the empty browser tab", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-1");
    store.closeSurface(refA, "browser:tab-1");
    expect(useClosedViewStore.getState().entries).toEqual([]);
    store.openBrowser(refA, null);
    store.closeSurface(refA, "browser:new");
    expect(useClosedViewStore.getState().entries).toMatchObject([
      { kind: "panel-tab", surface: { id: "browser:new", resourceId: null } },
    ]);
  });

  it("keeps a dismissed device hidden after another file opens", () => {
    const store = useRightPanelStore.getState();
    const device = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    store.openFile(refA, "src/app.ts");
    store.closeSurface(refA, "file:src/app.ts");
    store.openDevice(refA, device);
    store.closeSurface(refA, "device:nucbox:emulator-5580");

    store.openFile(refA, "src/app.ts");
    store.openDevice(refA, device, true);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([expect.objectContaining({ id: "file:src/app.ts" })]);
  });

  it("records only closed tabs when a panel is hidden or a terminal tab closes", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.openFile(refA, "src/app.ts");
    store.closeSurface(refA, "file:src/app.ts");
    store.close(refA);
    expect(useClosedViewStore.getState().entries).toMatchObject([
      { kind: "panel-tab", threadRef: refA, surface: { id: "file:src/app.ts" } },
    ]);
    store.toggleVisibility(refA);
    store.toggle(refA, "diff");
    store.openTerminal(refA, "term-1");
    store.closeSurface(refA, "terminal:term-1");
    expect(useClosedViewStore.getState().entries).toMatchObject([
      { kind: "panel-tab", threadRef: refA, surface: { id: "file:src/app.ts" } },
    ]);
    expect(useClosedViewStore.getState().entries).toHaveLength(1);
  });

  it("gives each host/device its own tab and preserves renamed tabs", () => {
    const store = useRightPanelStore.getState();
    const android = {
      hostId: "nucbox",
      deviceId: "emulator-5580",
      name: "Pixel",
      platform: "android",
    } as const;
    const ios = { hostId: "macmini", deviceId: "ios-1", name: "iPhone", platform: "ios" } as const;
    store.open(refA, "device");
    store.openDevice(refA, android);
    store.open(refA, "device");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toHaveLength(2);
    store.openDevice(refA, ios);
    let state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      "device:nucbox:emulator-5580",
      "device:macmini:ios-1",
    ]);
    store.renameDevice(refA, "device:nucbox:emulator-5580", "Android test");
    store.openDevice(refA, android);
    state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces).toHaveLength(2);
    expect(state.surfaces[0]).toMatchObject({ title: "Android test", target: android });
    expect(state.activeSurfaceId).toBe("device:nucbox:emulator-5580");
    store.closeSurface(refA, state.activeSurfaceId!);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toEqual([expect.objectContaining({ target: ios })]);
  });

  it("does not collide when two hosts expose the same device id", () => {
    const store = useRightPanelStore.getState();
    const device = { deviceId: "emulator-5554", name: "Pixel", platform: "android" } as const;
    store.openDevice(refA, { ...device, hostId: "a:b" });
    store.openDevice(refA, { ...device, hostId: "a" });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toHaveLength(2);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB).surfaces,
    ).toHaveLength(0);
  });

  it.each(["one", "all", "others", "right"])(
    "keeps device tabs dismissed across reload after closing %s",
    (mode) => {
      const store = useRightPanelStore.getState();
      const target = {
        hostId: "nucbox",
        deviceId: "emulator-5580",
        name: "Pixel",
        platform: "android",
      } as const;
      store.open(refA, "files");
      store.openDevice(refA, target);
      if (mode === "one") store.closeSurface(refA, "device:nucbox:emulator-5580");
      if (mode === "all") store.closeAllSurfaces(refA);
      if (mode === "others") store.closeOtherSurfaces(refA, "files");
      if (mode === "right") store.closeSurfacesToRight(refA, "files");
      const persisted = JSON.parse(
        JSON.stringify({ byThreadKey: useRightPanelStore.getState().byThreadKey }),
      );
      useRightPanelStore.setState(migratePersistedRightPanelState(persisted));
      store.openDevice(refA, target, true);
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
          (surface) => surface.kind === "device",
        ),
      ).toBe(false);
      store.openDevice(refA, target);
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.some(
          (surface) => surface.kind === "device",
        ),
      ).toBe(true);
    },
  );

  const completedDiff = { kind: "diff", turnId: RunId.make("turn-1") } as const;
  const linkedPullRequest = pullRequestSurface({
    projectId: "project-a",
    repository: "pingdotgg/t3code",
    number: 42,
  });

  it.each([
    { order: "diff-first", surface: linkedPullRequest },
    { order: "pull-request-first", surface: linkedPullRequest },
    { order: "diff-first", surface: { id: "pull-requests", kind: "pull-requests" } as const },
    {
      order: "pull-request-first",
      surface: { id: "pull-requests", kind: "pull-requests" } as const,
    },
  ])(
    "prioritizes $surface.kind over browser and diff with $order delivery",
    ({ order, surface }) => {
      const store = useRightPanelStore.getState();
      store.openBrowser(refA, "existing-browser");
      const revision = store.getUserActionRevision(refA);
      const requests = order === "diff-first" ? [completedDiff, surface] : [surface, completedDiff];
      for (const surface of requests) store.openProactive(refA, surface, revision);
      store.reconcileBrowserSurfaces(refA, ["existing-browser", "agent-browser"]);

      expect(
        selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
      ).toEqual(surface);

      store.open(refA, "diff");
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    },
  );

  it.each([
    { choice: "file", choose: () => useRightPanelStore.getState().openFile(refA, "src/app.ts") },
    {
      choice: "pull request",
      choose: () =>
        useRightPanelStore.getState().openPullRequest(refA, { ...linkedPullRequest, number: 41 }),
    },
    { choice: "browser", choose: () => useRightPanelStore.getState().openBrowser(refA, "tab-a") },
    {
      choice: "terminal",
      choose: () => useRightPanelStore.getState().openTerminal(refA, "term-1"),
    },
    {
      choice: "same tab",
      choose: () => useRightPanelStore.getState().activateSurface(refA, "diff"),
    },
    { choice: "hide", choose: () => useRightPanelStore.getState().close(refA) },
    { choice: "toggle", choose: () => useRightPanelStore.getState().toggle(refA, "diff") },
    { choice: "close all", choose: () => useRightPanelStore.getState().closeAllSurfaces(refA) },
    {
      choice: "terminal close",
      choose: () => {
        const store = useRightPanelStore.getState();
        store.openTerminal(refA, "term-1");
        store.closeTerminal(refA, "terminal:term-1", "term-1");
      },
    },
  ])("keeps a later $choice choice when automatic requests arrive", ({ choose }) => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    choose();
    const chosen = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(false);
    expect(store.openProactive(refA, linkedPullRequest, revision)).toBe(false);
    expect(
      store.openProactive(refA, { id: "pull-requests", kind: "pull-requests" }, revision),
    ).toBe(false);
    const { isOpen, activeSurfaceId, surfaces } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect({ isOpen, activeSurfaceId, surfaces }).toEqual({
      isOpen: chosen.isOpen,
      activeSurfaceId: chosen.activeSurfaceId,
      surfaces: chosen.surfaces,
    });
  });

  it.each([
    {
      surface: linkedPullRequest,
      choose: () => useRightPanelStore.getState().openFile(refA, "notes.md"),
    },
    {
      surface: { id: "pull-requests", kind: "pull-requests" } as const,
      choose: () => useRightPanelStore.getState().openBrowser(refA, "tab-a"),
    },
  ])(
    "preserves the selected tab and hidden panel when $surface.kind already exists",
    ({ surface, choose }) => {
      const store = useRightPanelStore.getState();
      store.openProactive(refA, surface, store.getUserActionRevision(refA));
      choose();
      const chosen = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);

      // Re-entry captures a fresh revision; the existing tab must still preserve the choice.
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(false);
      expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
        chosen,
      );

      store.close(refA);
      expect(store.openProactive(refA, surface, store.getUserActionRevision(refA))).toBe(false);
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
      ).toMatchObject({
        ...chosen,
        isOpen: false,
      });
    },
  );

  it("retargets an existing PR tab but respects a later manual choice", () => {
    const store = useRightPanelStore.getState();
    const relinkedPullRequest = pullRequestSurface({ ...linkedPullRequest, number: 43 });
    store.openPullRequest(refA, relinkedPullRequest);
    store.openPullRequest(refA, linkedPullRequest);
    const revision = store.getUserActionRevision(refA);

    expect(store.openProactive(refA, relinkedPullRequest, revision, true)).toBe(true);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
      relinkedPullRequest,
    );

    store.close(refA);
    expect(store.openProactive(refA, linkedPullRequest, revision, true)).toBe(false);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      activeSurfaceId: relinkedPullRequest.id,
      isOpen: false,
    });
  });

  it("refocuses an existing diff for a later turn after a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.openProactive(refA, completedDiff, store.getUserActionRevision(refA));
    const firstTurnRevision = store.getUserActionRevision(refA);
    store.openFile(refA, "src/app.ts");
    expect(store.openProactive(refA, completedDiff, firstTurnRevision)).toBe(false);

    const nextTurnRevision = store.getUserActionRevision(refA);
    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-2") },
        nextTurnRevision,
      ),
    ).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("offers each completed diff once across dismissal, panel changes, and reload", async () => {
    const store = useRightPanelStore.getState();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");

    store.close(refA);
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    store.open(refA, "files");
    store.openFile(refA, "src/app.ts");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("file");

    store.closeAllSurfaces(refA);
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedDiff, store.getUserActionRevision(refA))).toBe(false);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    const otherEnvironment = scopeThreadRef("env-2" as EnvironmentId, refA.threadId);
    for (const ref of [refB, otherEnvironment]) {
      expect(store.openProactive(ref, completedDiff, store.getUserActionRevision(ref))).toBe(true);
      expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, ref)).toBe("diff");
    }

    const nextTurn = { ...completedDiff, turnId: RunId.make("turn-2") };
    expect(store.openProactive(refA, nextTurn, store.getUserActionRevision(refA))).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");

    const completedWhileOpen = { ...completedDiff, turnId: RunId.make("turn-3") };
    const existingDiff = selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
      existingDiff,
    );
    store.closeSurface(refA, "diff");
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    // A later storage migration must preserve the dismissal, just like an ordinary reload.
    const { storage, name, version } = useRightPanelStore.persist.getOptions();
    const persisted = await storage!.getItem(name!);
    await storage!.setItem(name!, { ...persisted!, version: version! - 1 });
    await reloadRightPanelStore();
    expect(store.openProactive(refA, completedWhileOpen, store.getUserActionRevision(refA))).toBe(
      false,
    );
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBeNull();

    expect(
      store.openProactive(
        refA,
        { ...completedDiff, turnId: RunId.make("turn-4") },
        store.getUserActionRevision(refA),
      ),
    ).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
    store.closeSurface(refA, "diff");
    store.open(refA, "diff");
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("keeps manual choices scoped to their thread and environment", () => {
    const otherEnvironment = scopeThreadRef("env-2" as EnvironmentId, refA.threadId);
    const store = useRightPanelStore.getState();
    const revision = store.getUserActionRevision(refA);
    store.openFile(refB, "src/app.ts");
    store.openFile(otherEnvironment, "src/app.ts");

    expect(store.openProactive(refA, completedDiff, revision)).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refB)).toBe("file");
    expect(
      selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, otherEnvironment),
    ).toBe("file");
  });

  it("does not treat resource reconciliation as a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "src/app.ts");
    const revision = store.getUserActionRevision(refA);
    store.reconcileBrowserSurfaces(refA, ["agent-browser"]);
    store.reconcileFileSurfaces(refA, false);

    expect(store.openProactive(refA, completedDiff, revision)).toBe(true);
    expect(selectActiveRightPanel(useRightPanelStore.getState().byThreadKey, refA)).toBe("diff");
  });

  it("keeps a maximized panel per thread without counting it as a manual choice", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "preview");
    store.open(refB, "diff");
    const revision = store.getUserActionRevision(refA);
    store.setMaximized(refA, true);
    store.setMaximized(refB, true);
    store.setMaximized(refB, false);

    const { byThreadKey } = useRightPanelStore.getState();
    expect(selectThreadRightPanelState(byThreadKey, refA).maximized).toBe(true);
    expect(selectThreadRightPanelState(byThreadKey, refB).maximized).toBeUndefined();
    expect(store.getUserActionRevision(refA)).toBe(revision);
  });

  it("restores a saved maximized panel during migration", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "browser:new",
          surfaces: [{ id: "browser:new", kind: "preview", resourceId: null }],
          maximized: true,
        },
      },
    });
    expect(selectThreadRightPanelState(migrated.byThreadKey, refA).maximized).toBe(true);
  });

  it("migrates saved terminal splits to independent tabs with the same PTY ids", () => {
    const state = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "terminal:term-1",
          surfaces: [
            {
              kind: "terminal",
              id: "terminal:term-1",
              resourceId: "term-1",
              terminalIds: ["term-1", "term-2"],
              activeTerminalId: "term-2",
              splitDirection: "vertical",
            },
          ],
        },
      },
    });
    const panel = Object.values(state.byThreadKey)[0]!;
    expect(panel.surfaces).toEqual([
      {
        kind: "terminal",
        id: "terminal:term-1",
        resourceId: "term-1",
      },
      {
        kind: "terminal",
        id: "terminal:term-2",
        resourceId: "term-2",
      },
    ]);
    expect(panel.activeSurfaceId).toBe("terminal:term-2");
  });

  it("drops the legacy singleton terminal surface during migration", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            activeSurfaceId: "terminal",
            surfaces: [
              { id: "browser:tab-a", kind: "preview", resourceId: "tab-a" },
              { id: "terminal", kind: "terminal" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [{ id: "browser:tab-a", kind: "preview", resourceId: "tab-a" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("restores saved single-session terminal surfaces", () => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "terminal:term-1",
            surfaces: [{ id: "terminal:term-1", kind: "terminal", resourceId: "term-1" }],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "terminal:term-1",
          surfaces: [
            {
              id: "terminal:term-1",
              kind: "terminal",
              resourceId: "term-1",
            },
          ],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("upgrades the legacy singleton pull request surface to a reference-keyed tab", () => {
    const id = pullRequestSurfaceId({
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 4909,
    });
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "pull-request",
            surfaces: [
              {
                id: "pull-request",
                kind: "pull-request",
                projectId: "project-a",
                repository: "pingdotgg/t3code",
                number: 4909,
              },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: id,
          surfaces: [
            {
              id,
              kind: "pull-request",
              projectId: "project-a",
              repository: "pingdotgg/t3code",
              number: 4909,
            },
          ],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("drops the pull-request list's shared panel so a restart opens the page fresh", () => {
    const id = pullRequestSurfaceId({
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 4909,
    });
    const panelState = {
      isOpen: true,
      activeSurfaceId: id,
      surfaces: [
        {
          id,
          kind: "pull-request" as const,
          projectId: "project-a",
          repository: "pingdotgg/t3code",
          number: 4909,
        },
      ],
    };
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:pull-requests-panel": panelState,
          "env-1:thread-A": panelState,
        },
      }),
    ).toEqual({
      byThreadKey: { "env-1:thread-A": panelState },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it.each([
    { kind: "plan", isOpen: true },
    { kind: "agents", isOpen: true },
    { kind: "agents", isOpen: false },
  ])("drops $kind with isOpen=$isOpen and falls back", ({ kind, isOpen }) => {
    expect(
      migratePersistedRightPanelState({
        byThreadKey: {
          "env-1:thread-A": {
            isOpen,
            activeSurfaceId: kind,
            surfaces: [{ id: kind, kind }],
          },
          "env-1:thread-B": {
            isOpen,
            activeSurfaceId: kind,
            surfaces: [
              { id: kind, kind },
              { id: "diff", kind: "diff" },
            ],
          },
        },
      }),
    ).toEqual({
      byThreadKey: {
        "env-1:thread-A": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [],
        },
        "env-1:thread-B": {
          isOpen,
          activeSurfaceId: "diff",
          surfaces: [{ id: "diff", kind: "diff" }],
        },
      },
      threadPanelVisibilityByThreadKey: {},
    });
  });

  it("persists inline preference without restoring an open popover", () => {
    expect(
      migratePersistedRightPanelState({
        threadPanelVisibilityByThreadKey: {
          "env-1:thread-A": { inlineOpen: false, popoverOpen: true },
          "env-1:thread-B": { inlineOpen: true, popoverOpen: true },
        },
      }),
    ).toEqual({
      byThreadKey: {},
      threadPanelVisibilityByThreadKey: {
        "env-1:thread-A": { inlineOpen: false, popoverOpen: false },
        "env-1:thread-B": { inlineOpen: true, popoverOpen: false },
      },
    });
  });

  it("closes the popover atomically when the real right panel opens", () => {
    useRightPanelStore.getState().setThreadPanelOpen(refA, "popover", true);
    useRightPanelStore.getState().open(refA, "diff");

    expect(
      selectThreadPanelVisibility(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refA,
      ),
    ).toEqual({ popoverOpen: false });
  });

  it("defaults Details closed and restores explicit choices after reload", async () => {
    const open = (ref: typeof refA) =>
      selectThreadPanelOpen(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        ref,
        "inline",
      );
    const store = useRightPanelStore.getState();
    expect(open(refA)).toBe(false);
    store.toggleThreadPanel(refA, "inline");
    store.setThreadPanelOpen(refB, "inline", false);
    await reloadRightPanelStore();
    expect(open(refA)).toBe(true);
    expect(open(refB)).toBe(false);
    expect(useRightPanelStore.getState().threadPanelVisibilityByThreadKey).toMatchObject({
      "env-1:thread-B": { inlineOpen: false },
    });
  });

  it("keeps an open popover visible by promoting it to inline when the real panel closes", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "diff");
    store.setThreadPanelOpen(refA, "inline", false);
    store.setThreadPanelOpen(refA, "popover", true);
    store.close(refA);

    expect(
      selectThreadPanelVisibility(
        useRightPanelStore.getState().threadPanelVisibilityByThreadKey,
        refA,
      ),
    ).toEqual({ inlineOpen: true, popoverOpen: true });
  });

  it("opens workspace-root links as the singleton files explorer", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "README.md");
    store.openFile(refA, ".");
    store.openFile(refA, ".");
    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.activeSurfaceId).toBe("files");
    expect(state.surfaces.map((surface) => surface.id)).toEqual(["file:README.md", "files"]);
    store.closeSurface(refA, "files");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).activeSurfaceId,
    ).toBe("file:README.md");
    store.openFile(refA, ".");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).activeSurfaceId,
    ).toBe("files");
  });

  it.each(["the open call", "the session list"])(
    "opens a browser tab in the tile that waits for it, when %s names it first",
    (source) => {
      const store = useRightPanelStore.getState();
      const groups = () =>
        getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA));
      store.openTerminal(refA, "term-1");
      store.applyTileAction(refA, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
      store.applyTileAction(refA, {
        type: "new-group",
        targetGroupId: groups()[0]!.id,
        axis: "horizontal",
        side: "after",
        groupId: "browser-group",
        splitId: "browser-split",
      });
      store.openBrowser(refA, null);
      expect(groups().map((group) => group.tabs)).toEqual([["terminal:term-1"], ["browser:new"]]);

      if (source === "the open call") store.openBrowser(refA, "tab-1");
      else store.reconcileBrowserSurfaces(refA, ["tab-1"]);
      expect(groups().map((group) => group.tabs)).toEqual([["terminal:term-1"], ["browser:tab-1"]]);
    },
  );

  it("opens a file in the tile of the file tree it replaces, and goes back up there", () => {
    const store = useRightPanelStore.getState();
    const tiles = () =>
      getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA)).map(
        (group) => group.tabs,
      );
    store.openTerminal(refA, "term-1");
    store.applyTileAction(refA, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
    store.applyTileAction(refA, {
      type: "new-group",
      targetGroupId: getTileGroups(
        selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA),
      )[0]!.id,
      axis: "horizontal",
      side: "after",
      groupId: "files-group",
      splitId: "files-split",
    });
    store.openFile(refA, ".");
    expect(tiles()).toEqual([["terminal:term-1"], ["files"]]);

    store.openFile(refA, "README.md");
    expect(tiles()).toEqual([["terminal:term-1"], ["file:README.md"]]);

    store.navigateFolder(refA, "file:README.md", "", "");
    expect(tiles()).toEqual([["terminal:term-1"], ["files"]]);
  });

  it("walks a folder browser up and back down in one tab", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openFile(refA, "README.md");
    store.openFile(refA, "apps/web/src");

    store.navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps");
    expect(state().surfaces).toEqual([
      expect.objectContaining({ id: "file:README.md" }),
      expect.objectContaining({
        id: "file:apps",
        relativePath: "apps",
        folderTrail: "apps/web/src",
      }),
    ]);

    store.navigateFolder(refA, "file:apps", "", "apps/web/src");
    expect(state().surfaces.map((surface) => surface.id)).toEqual(["file:README.md", "files"]);
    expect(state().surfaces[1]).toEqual({
      id: "files",
      kind: "files",
      folderTrail: "apps/web/src",
    });

    store.navigateFolder(refA, "files", "apps/web/src", "apps/web/src");
    expect(state().activeSurfaceId).toBe("file:apps/web/src");
    expect(state().surfaces[1]).toEqual({
      id: "file:apps/web/src",
      kind: "file",
      relativePath: "apps/web/src",
      revealLine: null,
      revealRequestId: 1,
    });
  });

  it("switches to a tab that already shows the folder instead of replacing it", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "apps");
    store.openFile(refA, "apps/web/src", { line: 12 });

    store.navigateFolder(refA, "file:apps/web/src", "apps", "apps/web/src");
    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.activeSurfaceId).toBe("file:apps");
    expect(state.surfaces).toEqual([
      { id: "file:apps", kind: "file", relativePath: "apps", revealLine: null, revealRequestId: 1 },
    ]);
  });

  it("keeps a file's tab when walking up from it, and comes back to it", () => {
    const store = useRightPanelStore.getState();
    const state = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.openFile(refA, "src/app.ts", { line: 40 });

    store.navigateFolder(refA, "file:src/app.ts", "src", "src/app.ts", true);
    expect(state().activeSurfaceId).toBe("file:src");
    expect(state().surfaces).toEqual([
      {
        id: "file:src/app.ts",
        kind: "file",
        relativePath: "src/app.ts",
        revealLine: 40,
        revealRequestId: 1,
      },
      expect.objectContaining({ id: "file:src", folderTrail: "src/app.ts" }),
    ]);

    store.navigateFolder(refA, "file:src", "src/app.ts", "src/app.ts");
    expect(state().activeSurfaceId).toBe("file:src/app.ts");
    expect(state().surfaces).toEqual([
      {
        id: "file:src/app.ts",
        kind: "file",
        relativePath: "src/app.ts",
        revealLine: 40,
        revealRequestId: 1,
      },
    ]);
  });

  // regression: #15045 breadcrumb navigation from a closed tab must not resurrect it
  it("ignores navigation from a tab that was closed", () => {
    const store = useRightPanelStore.getState();
    store.openFile(refA, "apps");
    const before = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    store.navigateFolder(refA, "file:gone", "", "gone");
    expect(selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)).toBe(
      before,
    );
  });

  it("replaces the standalone explorer with peer file surfaces", () => {
    useRightPanelStore.getState().open(refA, "files");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openFile(refA, "README.md");

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "file:README.md",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: null,
          revealRequestId: 2,
        },
        {
          id: "file:README.md",
          kind: "file",
          relativePath: "README.md",
          revealLine: null,
          revealRequestId: 1,
        },
      ],
    });
  });

  it("keeps each Files tab's root through file opens and reloads", async () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "files");
    store.add(refA, "files");
    const other = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).activeSurfaceId!;
    store.navigateFolder(refA, "files", "", "src/app");
    store.setFilesRoot(refA, "files", "/repo/src");
    store.openFile(refA, "README.md");
    store.openFilesAt(refA, "/repo/src/lib");
    await reloadRightPanelStore();

    const { surfaces, activeSurfaceId } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    // The `files` id stays the workspace root, so re-rooting the default tab gives it its own id.
    const rerooted = surfaces[0]!;
    expect(rerooted.id).toMatch(/^files:/);
    expect(surfaces).toEqual([
      { id: rerooted.id, kind: "files", root: "/repo/src" },
      { id: other, kind: "files" },
      expect.objectContaining({ id: "file:README.md" }),
      { id: activeSurfaceId, kind: "files", root: "/repo/src/lib" },
    ]);
    const tabs = getTileGroups(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refA)!,
    ).flatMap((group) => group.tabs);
    expect(tabs.indexOf(rerooted.id)).toBeLessThan(tabs.indexOf(other));
    expect(tabs).not.toContain("files");

    useRightPanelStore.getState().setFilesRoot(refA, rerooted.id, null);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces[0],
    ).toEqual({ id: rerooted.id, kind: "files" });
  });

  it("walks a breadcrumb to the workspace root after the default Files tab was re-rooted", () => {
    const store = useRightPanelStore.getState();
    store.open(refA, "files");
    store.setFilesRoot(refA, "files", "/repo/src");
    store.openFile(refA, "apps/web/src");
    store.navigateFolder(refA, "file:apps/web/src", "", "apps/web/src");

    const { surfaces, activeSurfaceId } = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(activeSurfaceId).toBe("files");
    expect(surfaces).toEqual([
      { id: expect.stringMatching(/^files:/), kind: "files", root: "/repo/src" },
      { id: "files", kind: "files", folderTrail: "apps/web/src" },
    ]);
  });

  it.each([
    ["generated\\", "generated"],
    ["notes/meeting ", "notes/meeting"],
    [" notes/meeting", "notes/meeting"],
  ])("keeps %j and %j in separate file tabs", (firstPath, secondPath) => {
    useRightPanelStore.getState().openFile(refA, firstPath);
    useRightPanelStore.getState().openFile(refA, secondPath);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces,
    ).toMatchObject([
      { id: `file:${firstPath}`, relativePath: firstPath },
      { id: `file:${secondPath}`, relativePath: secondPath },
    ]);
  });

  it("keeps attachment and workspace file ids disjoint", () => {
    useRightPanelStore.getState().openFile(refA, "attachment:shared-id");
    useRightPanelStore.getState().openAttachment(refA, {
      type: "file",
      id: "shared-id",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 42,
    });

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.map(
        (surface) => surface.id,
      ),
    ).toEqual(["file:attachment:shared-id", "attachment:shared-id"]);
  });

  it("updates line and range reveal requests when reopening a file surface", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts", { line: 42 });
    useRightPanelStore.getState().openFile(refA, "src/index.ts", { line: 87, endLine: 95 });

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "file:src/index.ts",
      surfaces: [
        {
          id: "file:src/index.ts",
          kind: "file",
          relativePath: "src/index.ts",
          revealLine: 87,
          revealEndLine: 95,
          revealRequestId: 2,
        },
      ],
    });

    useRightPanelStore.getState().openFile(refA, "src/index.ts", { line: 87, endLine: 87 });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces[0],
    ).toEqual({
      id: "file:src/index.ts",
      kind: "file",
      relativePath: "src/index.ts",
      revealLine: 87,
      revealRequestId: 3,
    });

    useRightPanelStore.getState().openFile(refA, "src/index.ts", { endLine: 95 });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces[0],
    ).toEqual({
      id: "file:src/index.ts",
      kind: "file",
      relativePath: "src/index.ts",
      revealLine: null,
      revealRequestId: 4,
    });
  });

  it("removes persisted file surfaces when their workspace no longer exists", () => {
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().open(refA, "device");
    useRightPanelStore.getState().openFile(refA, "README.md");

    useRightPanelStore.getState().reconcileFileSurfaces(refA, false);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "device",
      surfaces: [{ id: "device", kind: "device" }],
    });

    useRightPanelStore.getState().openFile(refB, "conductor.json");
    useRightPanelStore.getState().reconcileFileSurfaces(refB, false);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refB),
    ).toMatchObject({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("keeps attachment previews when their workspace is unavailable", () => {
    const attachment = {
      type: "file" as const,
      id: "thread-A-attachment-pdf",
      name: "report.pdf",
      mimeType: "application/pdf",
      sizeBytes: 42,
    };
    useRightPanelStore.getState().openFile(refA, "README.md");
    useRightPanelStore.getState().openAttachment(refA, attachment);

    useRightPanelStore.getState().reconcileFileSurfaces(refA, false);

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "attachment:thread-A-attachment-pdf",
      surfaces: [
        {
          id: "attachment:thread-A-attachment-pdf",
          kind: "file",
          relativePath: "report.pdf",
          revealLine: null,
          revealRequestId: 0,
          attachment,
        },
      ],
    });
  });

  it("tracks one surface per pull request", () => {
    const first = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4909 };
    const second = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4910 };
    useRightPanelStore.getState().openPullRequest(refA, first);
    useRightPanelStore.getState().openPullRequest(refA, second);
    const url = "https://gitlab.example.com/pingdotgg/t3code/-/merge_requests/4909";
    useRightPanelStore.getState().openPullRequest(refA, { ...first, url });
    useRightPanelStore.getState().openPullRequest(refA, first);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      pullRequestSurfaceId(first),
      pullRequestSurfaceId(second),
    ]);
    expect(state.activeSurfaceId).toBe(pullRequestSurfaceId(first));
    expect(
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ url });
    expect(state.surfaces[1]).not.toHaveProperty("url");
    expect(state.surfaces[0]).not.toHaveProperty("revealUrl");
  });

  it("holds a clicked link until the panel settles it, and a later link replaces it", async () => {
    const pr = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4909 };
    const id = pullRequestSurfaceId(pr);
    const url = "https://github.com/pingdotgg/t3code/pull/4909";
    const surface = () =>
      selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA);
    const comment = (n: number) => `${url}#issuecomment-${n}`;
    const store = useRightPanelStore.getState();
    store.openPullRequest(refA, { ...pr, url: comment(1), revealUrl: comment(1) });
    expect(surface()).toMatchObject({ url: comment(1), revealUrl: comment(1) });
    store.openPullRequest(refA, { ...pr, url });
    expect(surface()).not.toHaveProperty("revealUrl");
    store.openPullRequest(refA, { ...pr, url: comment(2), revealUrl: comment(2) });
    // A host read started for an earlier link settles only that link.
    store.settlePullRequestReveal(refA, id, comment(1));
    expect(surface()).toMatchObject({ revealUrl: comment(2) });
    store.settlePullRequestReveal(refA, id, comment(2));
    expect(surface()).toMatchObject({ url: comment(2) });
    expect(surface()).not.toHaveProperty("revealUrl");
    // Reopening a closed tab hands back its surface, whose url still names the comment.
    store.openPullRequest(refA, { ...pr, url: comment(2) });
    expect(surface()).not.toHaveProperty("revealUrl");
    store.openPullRequest(refA, { ...pr, url: comment(3), revealUrl: comment(3) });
    await reloadRightPanelStore();
    expect(surface()).toMatchObject({ url: comment(3) });
    expect(surface()).not.toHaveProperty("revealUrl");
    store.openPullRequest(refA, { ...pr, url: comment(4), revealUrl: comment(4) });
    store.closeSurface(refA, id);
    await reopenClosedView(useClosedViewStore.getState().entries[0]!, {
      workspaceAvailable: true,
      openPreview: () => {
        throw new Error("A PR tab must not create a browser session");
      },
    });
    expect(surface()).toMatchObject({ url: comment(4) });
    expect(surface()).not.toHaveProperty("revealUrl");
  });

  it("restores each environment, thread and PR surface's detail tab after reload and URL reopen", async () => {
    const pr = { projectId: "project-a", repository: "pingdotgg/t3code", number: 4909 };
    const otherPr = { ...pr, projectId: "project-b" };
    const otherEnvironment = scopeThreadRef("env-2" as EnvironmentId, refA.threadId);
    const selections = [
      [refA, pr, "code"],
      [refB, pr, "guide"],
      [otherEnvironment, pr, "timeline"],
      [refA, otherPr, "summary"],
    ] as const;
    const store = useRightPanelStore.getState();
    for (const [ref, reference, tab] of selections) {
      store.openPullRequest(ref, reference);
      store.setPullRequestDetailTab(ref, pullRequestSurfaceId(reference), "guide");
      store.setPullRequestDetailTab(ref, pullRequestSurfaceId(reference), tab);
    }

    store.openPullRequest(refA, pr);
    const revision = store.getUserActionRevision(refA);
    store.setPullRequestDetailTab(refA, pullRequestSurfaceId(pr), "timeline");
    expect(store.openProactive(refA, linkedPullRequest, revision)).toBe(true);
    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)).toEqual(
      linkedPullRequest,
    );
    store.setPullRequestDetailTab(refA, pullRequestSurfaceId(pr), "code");

    const { storage, name } = useRightPanelStore.persist.getOptions();
    const saved = await storage!.getItem(name!);
    expect(saved).not.toBeNull();
    useRightPanelStore.setState({ byThreadKey: {} });
    await storage!.setItem(name!, saved!);
    await useRightPanelStore.persist.rehydrate();

    for (const [ref, reference, tab] of selections) {
      store.openPullRequest(ref, {
        ...reference,
        url: `https://github.com/${reference.repository}/pull/${reference.number}`,
      });
      const active = selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, ref);
      expect(active?.id).toBe(pullRequestSurfaceId(reference));
      expect(active?.kind === "pull-request" && (active.detailTab ?? "summary")).toBe(tab);
      store.closeSurface(ref, active!.id);
      await reopenClosedView(useClosedViewStore.getState().entries[0]!, {
        workspaceAvailable: true,
        openPreview: () => {
          throw new Error("A PR tab must not create a browser session");
        },
      });
      const reopened = selectActiveRightPanelSurface(
        useRightPanelStore.getState().byThreadKey,
        ref,
      );
      expect(reopened?.kind === "pull-request" && (reopened.detailTab ?? "summary")).toBe(tab);
    }
  });

  it("keeps matching repository and number on different hosts as separate tabs", () => {
    const first = { projectId: "project-a", repository: "acme/api", number: 7, host: "github.com" };
    const second = { ...first, host: "github.example.com" };
    useRightPanelStore.getState().openPullRequest(refA, first);
    useRightPanelStore.getState().openPullRequest(refA, second);
    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(state.surfaces).toEqual([pullRequestSurface(first), pullRequestSurface(second)]);
    expect(pullRequestSurfaceId({ ...first, host: "GITHUB.COM" })).toBe(
      pullRequestSurfaceId(first),
    );
  });

  it("keeps the page's panel tabs reachable when the set of connected servers changes", () => {
    const panelId = ThreadId.make("pull-requests-panel");
    const stableRef = scopeThreadRef("pull-requests-panel" as EnvironmentId, panelId);
    const fromServerA = {
      environmentId: "server-a",
      projectId: "project-a",
      repository: "pingdotgg/t3code",
      number: 1,
    };
    const fromServerB = {
      environmentId: "server-b",
      projectId: "project-b",
      repository: "pingdotgg/t3code",
      number: 2,
    };

    useRightPanelStore.getState().openPullRequest(stableRef, fromServerA);
    useRightPanelStore.getState().openPullRequest(stableRef, fromServerB);

    const state = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, stableRef);
    expect(state.surfaces.map((surface) => surface.id)).toEqual([
      pullRequestSurfaceId(fromServerA),
      pullRequestSurfaceId(fromServerB),
    ]);

    const refWhileBothConnected = scopeThreadRef("server-a" as EnvironmentId, panelId);
    const refAfterServerADisconnects = scopeThreadRef("server-b" as EnvironmentId, panelId);
    expect(refWhileBothConnected).not.toEqual(refAfterServerADisconnects);
    expect(
      selectThreadRightPanelState(
        useRightPanelStore.getState().byThreadKey,
        refAfterServerADisconnects,
      ).surfaces,
    ).toEqual([]);
  });

  it("closing the final terminal pane removes its surface and closes the panel", () => {
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeTerminal(refA, "terminal:term-1", "term-1");

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("closing the active surface activates a neighboring surface", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openTerminal(refA, "term-1");
    useRightPanelStore.getState().closeSurface(refA, "terminal:term-1");

    expect(selectActiveRightPanelSurface(useRightPanelStore.getState().byThreadKey, refA)?.id).toBe(
      "browser:tab-a",
    );
  });

  it("closing surfaces to the right activates the selected surface when active was removed", () => {
    useRightPanelStore.getState().openBrowser(refA, "tab-a");
    useRightPanelStore.getState().openFile(refA, "src/index.ts");
    useRightPanelStore.getState().openTerminal(refA, "term-1");

    useRightPanelStore.getState().closeSurfacesToRight(refA, "browser:tab-a");

    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "browser:tab-a",
      surfaces: [{ id: "browser:tab-a", kind: "preview", resourceId: "tab-a" }],
    });
  });

  it("does not replace a stale surface with a hidden tab, but preserves explicit opens", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "stale-tab");
    store.reconcileBrowserSurfaces(refA, ["hidden-tab"], new Set(["hidden-tab"]));
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      activeSurfaceId: null,
      surfaces: [],
    });

    store.openBrowser(refA, "hidden-tab");
    store.reconcileBrowserSurfaces(
      refA,
      ["hidden-tab", "other-tab"],
      new Set(["hidden-tab", "other-tab"]),
    );
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: true,
      activeSurfaceId: "browser:hidden-tab",
      surfaces: [{ id: "browser:hidden-tab", kind: "preview", resourceId: "hidden-tab" }],
    });
  });

  it("hides the panel when browser reconciliation removes its last session tab", () => {
    const store = useRightPanelStore.getState();
    store.openBrowser(refA, "tab-a");
    store.reconcileBrowserSurfaces(refA, []);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });

    store.openBrowser(refA, "tab-b");
    store.open(refA, "diff");
    store.reconcileBrowserSurfaces(refA, []);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA),
    ).toMatchObject({ isOpen: true, activeSurfaceId: "diff" });
  });

  it("moves a surface to a new index and keeps it there through browser reconciliation", () => {
    const store = useRightPanelStore.getState();
    store.openTerminal(refA, "term-1");
    store.openBrowser(refA, "tab-a");
    store.open(refA, "diff");
    const revision = store.getUserActionRevision(refA);
    const surfaceIds = () =>
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA).surfaces.map(
        (surface) => surface.id,
      );

    store.moveSurface(refA, "browser:tab-a", 0);
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff"]);
    store.moveSurface(refA, "browser:tab-a", 2);
    expect(surfaceIds()).toEqual(["terminal:term-1", "diff", "browser:tab-a"]);
    store.moveSurface(refA, "browser:tab-a", 0);

    store.reconcileBrowserSurfaces(refA, ["tab-a", "tab-b"]);
    expect(surfaceIds()).toEqual(["browser:tab-a", "terminal:term-1", "diff", "browser:tab-b"]);
    expect(store.getUserActionRevision(refA)).toBe(revision);
  });
});
