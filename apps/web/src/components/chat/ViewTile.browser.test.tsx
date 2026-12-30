import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  GroupId,
  GroupMembershipId,
  WS_METHODS,
  type Group,
  type GroupMembership,
  type GroupProjection,
  type ThreadId,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import { librarySearchOf, resetLibrarySearchForTests } from "../library/librarySearchStore";
import { ThreadDetailsSlot } from "../ThreadToolViews";
import { ThreadDetailsConversations, ThreadDetailsDestination } from "./ThreadDetailsDestination";
import { ThreadDetailsSection } from "./ThreadDetailsSection";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import "~/index.css";
import { readLocalStorageValue, writeLocalStorageValue } from "~/hooks/useLocalStorage";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import {
  selectThreadRightPanelState,
  selectThreadTileLayout,
  useRightPanelStore,
} from "~/rightPanelStore";
import { getRouter } from "~/router";
import { CONVERSATION_TAB_ID, getTileGroups } from "~/threadTileLayout";
import { useDropdownTerminalStore } from "~/dropdownTerminalStore";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { useClosedViewStore } from "~/closedViewStore";
import { arcSection } from "../initiative/arcSection";
import { placeDroppedView, viewTileId } from "./viewTileActions";
import { useViewDragStore } from "~/views/viewDragStore";
import { canPromoteToTile, viewDefinition } from "~/views/viewRegistry";
import {
  EMPTY_TILE_PREFERENCES,
  TILE_PREFERENCES,
  tabNamesKey,
  tabThemesKey,
} from "./tileTabPreferences";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  answerRpc,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { act, render } from "../../../test/render";

vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const refOf = (thread: FakeThread) => scopeThreadRef(ENVIRONMENT_ID, thread.id);
// The environment keeps the thread list the first test served, so every test serves the same one.
const here = threadWithHistory("here", 1);
const elsewhere = threadWithHistory("elsewhere", 1);
const THREADS = [here, elsewhere];

async function mountApp(
  threads: ReadonlyArray<FakeThread>,
  prepare?: () => void,
  options?: Parameters<typeof installFakeEnvironment>[1],
) {
  const stack = new AsyncDisposableStack();
  const initialSize = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(initialSize.width, initialSize.height));
  await page.viewport(1280, 800);
  useToolSidebarStore.setState({
    open: false,
    view: "details",
    contextTab: "details:thread",
    width: 300,
    pinned: false,
    locked: null,
    maximized: false,
  });
  useRightPanelStore.setState({ byThreadKey: {} });
  prepare?.();
  stack.use(installFakeEnvironment(threads, options));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  const screen = stack.use(await render(<AppRoot router={router} />, { router: false }));
  stack.defer(() => useDropdownTerminalStore.getState().close());
  await expect.element(screen.getByRole("tab", { name: "Main chat" })).toBeVisible();
  return { stack, screen, router };
}

const groupsOf = (thread: FakeThread) =>
  getTileGroups(selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refOf(thread)));
const focusedTile = () =>
  document.activeElement?.closest("[data-tile-content]")?.getAttribute("data-tile-content");

/** Counts a thread RPC's requests and holds each open until its caller cancels it. */
function holdRequests(method: string) {
  const started: ThreadId[] = [];
  const saved: ThreadId[] = [];
  const open = new Set<symbol>();
  const subscription = answerRpc(
    method,
    (input: { readonly threadId: ThreadId; readonly savedOnly?: boolean }) => {
      const token = Symbol(input.threadId);
      return Effect.suspend(() => {
        started.push(input.threadId);
        if (input.savedOnly) saved.push(input.threadId);
        open.add(token);
        return Effect.never;
      }).pipe(Effect.ensuring(Effect.sync(() => open.delete(token))));
    },
  );
  return { started, saved, open, [Symbol.dispose]: () => subscription[Symbol.dispose]() };
}

it("promotes the side panel's view by keyboard into a tile beside the chat and focuses it", async () => {
  const thread = here;
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  const before = document.querySelector("[data-thread-tiling]")!.getBoundingClientRect().width;
  await userEvent.click(
    screen
      .getByRole("toolbar", { name: "Side panel views" })
      .getByRole("button", { name: "Context", exact: true }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("heading", { name: "Context", level: 2 })).toHaveFocus();
  expect(document.querySelector("[data-thread-tiling]")!.getBoundingClientRect().width).toBe(
    before,
  );
  const reached: string[] = [];
  for (let step = 0; step < 10; step += 1) {
    await userEvent.tab();
    const label = document.activeElement?.getAttribute("aria-label") ?? "";
    reached.push(label);
    if (label === "Open as tile") break;
  }
  // Header order: Pin, Lock, then Open as tile before Maximize.
  expect(reached.slice(-3)).toEqual(["Pin side panel", "Lock to thread", "Open as tile"]);
  await userEvent.keyboard("{Enter}");

  await expect.element(panel).not.toBeInTheDocument();
  const [chat, beside] = groupsOf(thread);
  expect(chat?.tabs).toEqual([CONVERSATION_TAB_ID]);
  expect(beside?.tabs).toEqual(["view:details"]);
  await expect.element(screen.getByRole("tab", { name: "Context", exact: true })).toBeVisible();
  await vi.waitFor(() => expect(focusedTile()).toBe("view:details"));

  // A pinned panel stays open and can show another view.
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "calendar" });
    useToolSidebarStore.getState().dispatch({ type: "pin" });
  });
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  expect(groupsOf(thread)[1]?.tabs).toEqual(["view:details", "view:calendar"]);
  expect(useToolSidebarStore.getState().open).toBe(true);
  await vi.waitFor(() => expect(focusedTile()).toBe("view:calendar"));
});

it("offers tile controls for global panel views without carrying over the thread lock", async () => {
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "links" });
    useToolSidebarStore.getState().dispatch({ type: "lock", thread: refOf(elsewhere) });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(screen.getByRole("button", { name: "Side panel settings" }));
  await expect.element(panel.getByRole("switch", { name: "Channels", exact: true })).toBeVisible();
  await expect.element(panel.getByRole("switch", { name: "Work", exact: true })).toBeVisible();
  expect(canPromoteToTile(viewDefinition("work-map"))).toBe(true);
  await userEvent.keyboard("{Escape}");

  for (const [view, title] of [
    ["inbox", "Channels"],
    ["calendar", "Calendar"],
  ] as const) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view }));
    const promote = panel.getByRole("button", { name: "Open as tile" });
    await expect.element(promote).toBeEnabled();
    expect(document.querySelector(`[data-strip-view="${view}"]`)).toHaveProperty("draggable", true);
    expect(
      panel.getByRole("button", { name: /^(Lock to|Unlock from) thread$/ }).elements(),
    ).toHaveLength(0);
    await userEvent.click(promote);
    await expect.element(screen.getByRole("tab", { name: title, exact: true })).toBeVisible();
    expect(groupsOf(here).flatMap((group) => group.tabs)).toContain(`view:${view}`);
    expect(
      page.getByText(`Locked to ${elsewhere.title}`, { exact: false }).elements(),
    ).toHaveLength(0);
  }
});

it("keeps a view promoted from a panel locked elsewhere on that thread, then moves it back locked", async () => {
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  await act(() => {
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "links", section: "links:links" });
    useToolSidebarStore.getState().dispatch({ type: "lock", thread: refOf(elsewhere) });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await vi.waitFor(() =>
    expect(document.querySelector("#side-area")?.textContent).toContain(
      `Locked to ${elsewhere.title}`,
    ),
  );
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expect.element(panel).not.toBeInTheDocument();
  const tabName = `Library · ${elsewhere.title}`;
  await expect.element(screen.getByRole("tab", { name: tabName, exact: true })).toBeVisible();
  const tile = screen.getByRole("region", { name: `Tile: ${tabName}`, exact: true });
  await expect
    .element(page.getByText(`Locked to ${elsewhere.title}`, { exact: false }).first())
    .toBeVisible();

  await userEvent.click(tile.getByRole("toolbar", { name: /^Move tile:/ }), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Move to side panel" }));
  await expect.element(panel).toBeVisible();
  expect(useToolSidebarStore.getState()).toMatchObject({
    view: "links",
    locked: refOf(elsewhere),
  });
  expect(
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refOf(here)).surfaces,
  ).toEqual([]);
  await expect.element(panel.getByRole("heading", { name: "Library", level: 2 })).toHaveFocus();
});

it("sends nothing for hidden view tabs and cancels a view's requests when its tab hides", async () => {
  const thread = here;
  using todos = holdRequests(WS_METHODS.threadListRead);
  using artifacts = holdRequests(WS_METHODS.threadArtifactList);
  const { stack, screen } = await mountApp(THREADS, () => {
    const store = useRightPanelStore.getState();
    store.openView(refOf(thread), "checklist", null, "tile-2");
    store.openView(refOf(thread), "links", null, "tile-2", "links:artifacts");
    store.openView(refOf(thread), "work-map", null, "tile-2", "work-map:activity");
  });
  await using _app = stack;
  const relatedTab = screen
    .getByRole("tablist", { name: "Tile tabs" })
    .getByRole("tab", { name: "Activity", exact: true });
  await expect.element(relatedTab).toHaveAttribute("aria-selected", "true");
  await expect.element(screen.getByRole("region", { name: "Activity" })).toBeVisible();
  expect(todos.started).toEqual([]);
  expect(artifacts.started).toEqual([]);

  await userEvent.click(screen.getByRole("tab", { name: "Marks", exact: true }));
  await vi.waitFor(() => expect(todos.started).toEqual([thread.id, thread.id]));
  expect(todos.saved).toEqual([thread.id]);
  expect(todos.open.size).toBe(2);
  await userEvent.click(relatedTab);
  await vi.waitFor(() => expect(todos.open.size).toBe(0));
  expect(artifacts.started.filter((id) => id !== thread.id)).toEqual([]);
});

it("shows a view in a narrow tile compact, with Open full size maximizing the tile", async () => {
  const thread = here;
  const { stack, screen } = await mountApp(THREADS, () => {
    useRightPanelStore
      .getState()
      .openView(refOf(thread), "work-map", null, "tile-2", "work-map:activity");
  });
  await using _app = stack;
  const split = selectThreadTileLayout(
    useRightPanelStore.getState().byThreadKey,
    refOf(thread),
  ).root;
  expect(split.kind).toBe("split");
  await act(() =>
    useRightPanelStore
      .getState()
      .applyTileAction(refOf(thread), { type: "resize", splitId: split.id, ratio: 0.82 }),
  );
  const openFull = screen.getByRole("button", { name: "Open full size" });
  await expect.element(openFull).toBeVisible();
  await userEvent.click(openFull);
  await vi.waitFor(() =>
    expect(
      selectThreadTileLayout(useRightPanelStore.getState().byThreadKey, refOf(thread))
        .maximizedGroupId,
    ).toBe(groupsOf(thread)[1]?.id),
  );
  await expect.element(openFull).not.toBeInTheDocument();
});

it("drops the side panel's view on a tile edge to split it, and cancels a drop elsewhere", async () => {
  const thread = here;
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "work-map", section: "work-map:activity" }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  const grip = document.querySelector<HTMLElement>('[data-strip-view="work-map"]')!;
  expect(grip).not.toBeNull();

  // Dropping on the thread list changes nothing.
  await userEvent.dragAndDrop(grip, screen.getByRole("navigation", { name: "Threads" }), {
    force: true,
  });
  expect(groupsOf(thread).flatMap((group) => group.tabs)).toEqual([CONVERSATION_TAB_ID]);
  expect(useToolSidebarStore.getState().open).toBe(true);

  const chat = screen.getByRole("region", { name: "Tile: Main chat", exact: true });
  const box = chat.element().getBoundingClientRect();
  await userEvent.dragAndDrop(grip, chat, {
    targetPosition: { x: 12, y: box.height / 2 },
    force: true,
  });
  await vi.waitFor(() =>
    expect(groupsOf(thread).map((group) => group.tabs)).toEqual([
      ["view:timeline"],
      [CONVERSATION_TAB_ID],
    ]),
  );
  await expect.element(panel).not.toBeInTheDocument();
  await vi.waitFor(() => expect(focusedTile()).toBe("view:timeline"));
});

it("shows Work's lock controls on Environments, Activity or under a lock, and promotes it beside a Work tile", async () => {
  const { stack, screen } = await mountApp(THREADS, () => {
    useRightPanelStore.getState().openView(refOf(here), "work-map", null, "tile-2");
  });
  await using _app = stack;
  await act(() => {
    const side = useToolSidebarStore.getState();
    side.dispatch({ type: "show", view: "work-map", section: "work-map:workmap" });
    side.dispatch({ type: "pin" });
    // Docked, the panel leaves the tiles' Work tabs uncovered.
    useToolSidebarStore.setState({ takesRoom: true });
  });
  stack.defer(() => {
    useToolSidebarStore.setState({ takesRoom: false });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const lockToggle = panel.getByRole("button", { name: /^(Lock to|Unlock from) thread$/ });
  await expect.element(panel.getByRole("heading", { name: "Work", level: 2 })).toBeVisible();
  expect(lockToggle.elements()).toHaveLength(0);

  const tabs = panel.getByRole("tablist", { name: "Work tabs" });
  await userEvent.click(tabs.getByRole("tab", { name: "Environments" }));
  await expect.element(panel.getByRole("button", { name: "Lock to thread" })).toBeVisible();
  await act(() =>
    useToolSidebarStore.getState().dispatch({ type: "lock", thread: refOf(elsewhere) }),
  );
  await expect
    .element(panel.getByText(`Locked to ${elsewhere.title}`, { exact: false }))
    .toBeVisible();
  // A lock outlives the tab that set it, so its controls stay reachable on Pull requests.
  await userEvent.click(tabs.getByRole("tab", { name: "Pull requests" }));
  await expect.element(panel.getByRole("button", { name: "Unlock from thread" })).toBeVisible();
  await expect
    .element(
      panel.getByText(`Environments and Activity are locked to ${elsewhere.title}`, {
        exact: false,
      }),
    )
    .toBeVisible();
  await userEvent.click(tabs.getByRole("tab", { name: "Environments" }));
  // Dragging Work from the rail carries the lock, as Open as tile does.
  const grip = document.querySelector<HTMLElement>('[data-strip-view="work-map"]')!;
  grip.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, dataTransfer: new DataTransfer() }),
  );
  expect(useViewDragStore.getState().drag).toEqual({
    viewId: "work-map",
    thread: refOf(elsewhere),
    tab: "work-map:map",
  });
  grip.dispatchEvent(new DragEvent("dragend", { bubbles: true }));

  await userEvent.click(tabs.getByRole("tab", { name: "Activity" }));
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  const tabName = `Activity · ${elsewhere.title}`;
  await expect.element(screen.getByRole("tab", { name: tabName, exact: true })).toBeVisible();
  await expect
    .element(
      screen
        .getByRole("tablist", { name: "Tile tabs" })
        .getByRole("tab", { name: "Environments", exact: true }),
    )
    .toBeVisible();
  const surfaces = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    refOf(here),
  ).surfaces;
  expect(surfaces).toEqual([
    { id: "view:work-map", kind: "view", viewId: "work-map" },
    {
      id: `view:timeline:${ENVIRONMENT_ID}:${elsewhere.id}`,
      kind: "view",
      viewId: "work-map",
      threadRef: refOf(elsewhere),
    },
  ]);
  expect(useToolSidebarStore.getState().workTab).toBe("work-map:activity");

  // Switched to Pull requests in its tile, the locked tile names the tabs the lock holds.
  const tileTabs = document.querySelector<HTMLElement>(
    `[data-tile-content="view:timeline:${ENVIRONMENT_ID}:${elsewhere.id}"] [role="tablist"][aria-label="Work tabs"]`,
  )!;
  await userEvent.click(page.elementLocator(tileTabs).getByRole("tab", { name: "Pull requests" }));
  const switched = document.querySelector<HTMLElement>(
    `[data-tile-content="view:pull-requests:${ENVIRONMENT_ID}:${elsewhere.id}"]`,
  );
  expect(switched).not.toBeNull();
  await expect
    .element(
      page
        .elementLocator(switched!)
        .getByText(`Environments and Activity are locked to ${elsewhere.title}`, { exact: false }),
    )
    .toBeVisible();
});

it("keeps one Work tile per tab, renaming a tile whose tab changes and focusing an open one", async () => {
  const { stack, screen } = await mountApp(THREADS, () => {
    useRightPanelStore
      .getState()
      .openView(refOf(here), "work-map", null, "tile-2", "work-map:pull-requests");
  });
  await using _app = stack;
  using _focus = { [Symbol.dispose]: startWorkspaceFocus() };
  const tileTabs = screen.getByRole("tablist", { name: "Tile tabs" });
  await expect
    .element(tileTabs.getByRole("tab", { name: "Pull requests", exact: true }))
    .toBeVisible();
  await act(() => {
    const side = useToolSidebarStore.getState();
    side.dispatch({ type: "show", view: "work-map", section: "work-map:activity" });
    side.dispatch({ type: "pin" });
    // Docked, the panel leaves the tiles' Work tabs uncovered.
    useToolSidebarStore.setState({ takesRoom: true });
  });
  stack.defer(() => {
    useToolSidebarStore.setState({ takesRoom: false });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expect.element(tileTabs.getByRole("tab", { name: "Activity", exact: true })).toBeVisible();
  const state = () =>
    selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refOf(here));
  expect(state().surfaces.map((surface) => surface.id)).toEqual([
    "view:pull-requests",
    "view:timeline",
  ]);

  // Switching the Activity tile to Environments renames it in place, keeping its name, theme and focus.
  const names = tabNamesKey(refOf(here));
  const themes = tabThemesKey(refOf(here));
  stack.defer(() => {
    localStorage.removeItem(names);
    localStorage.removeItem(themes);
  });
  for (const [key, value] of [
    [names, "Runs board"],
    [themes, "theme-1"],
  ] as const)
    writeLocalStorageValue(
      key,
      { "view:timeline": value },
      EMPTY_TILE_PREFERENCES,
      TILE_PREFERENCES,
    );
  await expect
    .element(tileTabs.getByRole("tab", { name: "Runs board", exact: true }))
    .toBeVisible();
  const workTabsIn = (id: string) =>
    page.elementLocator(
      document.querySelector<HTMLElement>(`[data-tile-content="${id}"] [aria-label="Work tabs"]`)!,
    );
  await userEvent.click(workTabsIn("view:timeline").getByRole("tab", { name: "Environments" }));
  expect(state().surfaces.map((surface) => surface.id)).toEqual([
    "view:pull-requests",
    "view:work-map",
  ]);
  await expect
    .element(tileTabs.getByRole("tab", { name: "Runs board", exact: true }))
    .toBeVisible();
  expect(readLocalStorageValue(themes, EMPTY_TILE_PREFERENCES, TILE_PREFERENCES)).toEqual({
    "view:work-map": "theme-1",
  });
  await expect
    .element(workTabsIn("view:work-map").getByRole("tab", { name: "Environments" }))
    .toHaveFocus();
  // Pull requests already has its tile, so that tile takes focus and Environments stays as it is.
  await act(() =>
    useRightPanelStore
      .getState()
      .selectViewTab(refOf(here), "view:work-map", "work-map:pull-requests"),
  );
  expect(state().surfaces.map((surface) => surface.id)).toEqual([
    "view:pull-requests",
    "view:work-map",
  ]);
  expect(state().activeSurfaceId).toBe("view:pull-requests");

  // With all three open, Open as tile focuses the tile for the side panel's tab.
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  for (const [tab, id] of [
    ["work-map:map", "view:work-map"],
    ["work-map:pull-requests", "view:pull-requests"],
    ["work-map:activity", "view:timeline"],
  ] as const) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "selectWorkTab", tab }));
    await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
    expect(state().surfaces).toHaveLength(3);
    expect(state().activeSurfaceId).toBe(id);
  }
});

it("opens a second Library tile for the documents beside one for everything", async () => {
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  resetLibrarySearchForTests();
  stack.defer(resetLibrarySearchForTests);
  const surfaces = () =>
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refOf(here),
    ).surfaces.map(({ id }) => id);
  const side = useToolSidebarStore.getState();
  await act(() => {
    side.dispatch({ type: "show", view: "links" });
    side.dispatch({ type: "pin" });
    useToolSidebarStore.setState({ takesRoom: true });
  });
  stack.defer(() => {
    useToolSidebarStore.setState({ takesRoom: false });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  expect(surfaces()).toEqual(["view:library-everything"]);
  await act(() => side.dispatch({ type: "show", view: "links", section: "links:artifacts" }));
  await expect.element(panel.getByRole("button", { name: "Kinds: Documents" })).toBeVisible();
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  expect(surfaces()).toEqual(["view:library-everything", "view:artifacts"]);
  await expect
    .element(
      page
        .elementLocator(document.querySelector('[data-tile-content="view:artifacts"]')!)
        .getByRole("button", { name: "Kinds: Documents" }),
    )
    .toBeVisible();
});

it("gives each search of the Library its own tile, and goes to the one that has it", async () => {
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  resetLibrarySearchForTests();
  stack.defer(resetLibrarySearchForTests);
  const promote = async (kind: "ticket" | "file") => {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
    const panel = screen.getByRole("complementary", { name: "Side panel" });
    await expect.element(panel.getByRole("button", { name: /^Kinds:/ })).toBeVisible();
    await act(() => librarySearchOf(null).store.setState({ kinds: [kind] }));
    await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
    await expect.element(panel).not.toBeInTheDocument();
  };
  const tiles = () =>
    selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refOf(here),
    ).surfaces.map(({ id }) => [
      id,
      librarySearchOf(viewTileId(refOf(here), id))
        .store.getState()
        .kinds.join(),
    ]);
  await promote("ticket");
  await promote("file");
  const both = [
    ["view:library-everything", "ticket"],
    ["view:links", "file"],
  ];
  expect(tiles()).toEqual(both);
  await promote("ticket");
  expect(tiles()).toEqual(both);
});

it.each([
  ["everything", "ticket", "Tickets"],
  ["documents", "document", "Documents"],
] as const)("takes the Library's search of %s along to a tile and back", async (_, kind, label) => {
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  resetLibrarySearchForTests();
  stack.defer(resetLibrarySearchForTests);
  const range = { choice: "7d" as const, bounds: { since: "2026-12-01T00:00:00.000Z" } };
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "links", section: "links:everything" }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(panel.getByRole("button", { name: "All threads", exact: true }));
  await panel.getByRole("searchbox", { name: "Search the Library" }).fill("late orders");
  await act(() => librarySearchOf(null).store.setState({ kinds: [kind], range }));

  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expect.element(panel).not.toBeInTheDocument();
  const search = (within: typeof panel) =>
    within.getByRole("searchbox", { name: "Search the Library" });
  const tile = screen.getByRole("region", { name: "Library", exact: true });
  await expect.element(search(tile)).toHaveValue("late orders");
  await expect.element(tile.getByRole("button", { name: `Kinds: ${label}` })).toBeVisible();
  await expect
    .element(tile.getByRole("button", { name: "All threads", exact: true }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(tile.getByText("Last 7 days")).toBeVisible();

  await search(tile).fill("refunds");
  await userEvent.click(screen.getByRole("toolbar", { name: /^Move tile: Library/ }), {
    button: "right",
  });
  await userEvent.click(page.getByRole("menuitem", { name: "Move to side panel" }));
  await expect.element(search(panel)).toHaveValue("refunds");
  await expect.element(panel.getByRole("button", { name: `Kinds: ${label}` })).toBeVisible();
});

it("offers no split of a tile too narrow to divide when a view is dragged onto its edge", async () => {
  const thread = here;
  const { stack, screen } = await mountApp(THREADS, () => {
    useRightPanelStore.getState().openView(refOf(thread), "checklist", null, "tile-2");
  });
  await using _app = stack;
  const split = selectThreadTileLayout(
    useRightPanelStore.getState().byThreadKey,
    refOf(thread),
  ).root;
  await act(() =>
    useRightPanelStore
      .getState()
      .applyTileAction(refOf(thread), { type: "resize", splitId: split.id, ratio: 0.02 }),
  );
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "work-map", section: "work-map:activity" }),
  );
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel).toBeVisible();
  const grip = document.querySelector<HTMLElement>('[data-strip-view="work-map"]')!;
  const chat = screen.getByRole("region", { name: "Tile: Main chat", exact: true });
  const box = chat.element().getBoundingClientRect();
  await userEvent.dragAndDrop(grip, chat, {
    targetPosition: { x: 2, y: box.height / 2 },
    force: true,
  });
  expect(groupsOf(thread).map((group) => group.tabs)).toEqual([
    [CONVERSATION_TAB_ID],
    ["view:todos"],
  ]);
  expect(useToolSidebarStore.getState().open).toBe(true);
});

it("names a side chat tab of a thread outside the host's side chats by that thread's title", async () => {
  const { stack, screen } = await mountApp(THREADS, () => {
    useRightPanelStore.getState().openSideChat(refOf(here), elsewhere.id, "tile-2");
  });
  await using _app = stack;
  await expect
    .element(screen.getByRole("tab", { name: elsewhere.title, exact: true }))
    .toBeVisible();
});

it("points to related threads rendered as a list in another tile", async () => {
  const threadRef = refOf(here);
  await using tile = await render(
    <div data-context-thread-details="lineage">
      <ThreadDetailsSection headingId="test-lineage" title="Lineage">
        <ul>
          <li>Parent thread</li>
        </ul>
      </ThreadDetailsSection>
    </div>,
  );
  await using panel = await render(
    <ThreadDetailsConversations value={[threadRef]}>
      <ThreadDetailsDestination
        value={[{ threadRef, host: "tile", part: "lineage", element: tile.container }]}
      >
        <ThreadDetailsSlot threadRef={threadRef} part="lineage" host="panel" />
      </ThreadDetailsDestination>
    </ThreadDetailsConversations>,
  );
  await expect
    .element(panel.getByRole("button", { name: /related threads are in the tile/ }))
    .toBeVisible();
});

it("points to no other host for related threads when the thread has none", async () => {
  const { stack, screen } = await mountApp(THREADS, () => {
    useRightPanelStore.getState().openView(refOf(here), "work-map", null, "tile-2");
  });
  await using _app = stack;
  await act(() => {
    const side = useToolSidebarStore.getState();
    side.dispatch({ type: "show", view: "work-map", section: "work-map:activity" });
    side.dispatch({ type: "pin" });
    useToolSidebarStore.setState({ takesRoom: true });
  });
  stack.defer(() => {
    useToolSidebarStore.setState({ takesRoom: false });
  });
  const tileTabs = () =>
    document.querySelector<HTMLElement>(
      '[data-tile-content="view:work-map"] [role="tablist"][aria-label="Work tabs"]',
    );
  await vi.waitFor(() => expect(tileTabs()).not.toBeNull());
  await userEvent.click(page.elementLocator(tileTabs()!).getByRole("tab", { name: "Activity" }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByRole("region", { name: "Activity" })).toBeVisible();
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[data-details-part="lineage"]')).toHaveLength(2),
  );
  expect(document.body.textContent).not.toContain("related threads are in");
});

const fullDetailsCards = () => [
  ...document.querySelectorAll('[data-context-thread-details="context"]'),
];

/** Lays out the selected thread's Details and another thread's beside the chat, one hidden in the chat's tile. */
function layOutTwoDetailsTiles(hidden: "own" | "other") {
  const store = useRightPanelStore.getState();
  store.openView(refOf(here), "details", null, "tile-2");
  store.openView(refOf(here), "details", refOf(elsewhere), "tile-2");
  const own = "view:details";
  const other = `view:details:${ENVIRONMENT_ID}:${elsewhere.id}`;
  const chatGroup = groupsOf(here).find((group) => group.tabs.includes(CONVERSATION_TAB_ID))!;
  store.applyTileAction(refOf(here), {
    type: "move",
    tabId: hidden === "own" ? own : other,
    targetGroupId: chatGroup.id,
  });
  store.applyTileAction(refOf(here), {
    type: "activate",
    groupId: chatGroup.id,
    tabId: CONVERSATION_TAB_ID,
  });
  return { own, other };
}

it.each(["own", "other"] as const)(
  "keeps the selected thread's full details card in its own tile when the %s Details tile shows second",
  async (hidden) => {
    let ids = { own: "", other: "" };
    const { stack, screen } = await mountApp(THREADS, () => {
      ids = layOutTwoDetailsTiles(hidden);
    });
    await using _app = stack;
    const ownContent = () => document.querySelector(`[data-tile-content="${ids.own}"]`);
    const shownFirst = hidden === "own" ? ids.other : ids.own;
    await vi.waitFor(() =>
      expect(
        document.querySelector(`[data-tile-content="${shownFirst}"] [data-view-tile]`),
      ).not.toBeNull(),
    );
    await userEvent.click(
      screen.getByRole("tab", {
        name: hidden === "own" ? "Context" : `Context · ${elsewhere.title}`,
        exact: true,
      }),
    );
    await vi.waitFor(() => {
      expect(fullDetailsCards()).toHaveLength(1);
      expect(ownContent()?.contains(fullDetailsCards()[0]!)).toBe(true);
    });
    const otherTile = document.querySelector(`[data-tile-content="${ids.other}"]`)!;
    expect(otherTile.textContent).not.toContain("usage and history are in");
  },
);

it("names no place for the full details card when only another thread's Details is shown", async () => {
  const { stack, screen } = await mountApp(THREADS, () => {
    useRightPanelStore.getState().openView(refOf(here), "details", refOf(elsewhere), "tile-2");
  });
  await using _app = stack;
  await act(() => {
    useToolSidebarStore.getState().dispatch({ type: "show", view: "details" });
    useToolSidebarStore.getState().dispatch({ type: "lock", thread: refOf(elsewhere) });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expect.element(panel.getByText("Open conversation details")).toBeVisible();
  expect(panel.element().textContent).not.toContain("usage and history are in");
  expect(fullDetailsCards()).toHaveLength(0);
});

const timestamp = "2026-01-01T00:00:00.000Z";
const initiative = (
  id: string,
  name: string,
  order: number,
  leadThread: Group["leadThread"],
): Group => ({
  id: GroupId.make(id),
  name,
  parentId: null,
  kind: "initiative",
  order,
  homeProject: { environmentId: ENVIRONMENT_ID, projectId: PROJECT_ID },
  notes: "",
  notesEditedAt: null,
  status: "active",
  statusChangedAt: null,
  leadThread,
  briefRef: null,
  trackerLinks: [],
  createdAt: timestamp,
  updatedAt: timestamp,
});
const member = (id: string, groupId: string, thread: FakeThread): GroupMembership => ({
  id: GroupMembershipId.make(id),
  groupId: GroupId.make(groupId),
  order: 0,
  thread: refOf(thread),
  relation: "member",
  addedBy: { kind: "user" },
  createdAt: timestamp,
  updatedAt: timestamp,
});
const ALPHA = "00000000-0000-4000-8000-0000000000a1";
const BETA = "00000000-0000-4000-8000-0000000000b2";
const GAMMA = "00000000-0000-4000-8000-0000000000c3";
// The tile's thread leads Alpha and Beta; Gamma holds only another thread it shares with Alpha.
const INITIATIVES: GroupProjection = {
  sequence: 1,
  groups: [
    initiative(ALPHA, "Alpha initiative", 0, refOf(here)),
    initiative(BETA, "Beta initiative", 1, refOf(here)),
    initiative(GAMMA, "Gamma initiative", 2, null),
  ],
  memberships: [
    member("00000000-0000-4000-8000-0000000000d1", ALPHA, elsewhere),
    member("00000000-0000-4000-8000-0000000000d2", GAMMA, elsewhere),
  ],
};
const groups = {
  snapshot: INITIATIVES,
  importGroups: () => INITIATIVES,
  dispatch: () => INITIATIVES,
};

/** An element in the content of the tile tab `tabId`, once it shows. */
async function inTile(tabId: string, selector: string) {
  const find = () =>
    document.querySelector<HTMLElement>(`[data-tile-content="${tabId}"]:not([hidden]) ${selector}`);
  await vi.waitFor(() => expect(find()).not.toBeNull());
  return find()!;
}
const initiativeTile = async () =>
  page.elementLocator(await inTile("view:initiative", '[aria-label="Arc"]'));

type ArcHost = Awaited<ReturnType<typeof initiativeTile>>;

/** The arc page's list keeps the chosen arc marked, also while its other side covers it. */
const chosenArcs = (scope: ArcHost) =>
  [...scope.element().querySelectorAll('[role="treeitem"][aria-selected="true"]')].map(
    (row) => row.getAttribute("aria-label")?.split(",")[0],
  );
const expectShows = (scope: () => ArcHost | Promise<ArcHost>, names: string[]) =>
  vi.waitFor(async () => {
    const host = await scope();
    expect(host.element().querySelector('[role="tree"]')).not.toBeNull();
    expect(chosenArcs(host)).toEqual(names);
  });
const expectTileShows = (name: string) => expectShows(initiativeTile, [name]);

async function chooseInitiative(scope: ArcHost, name: string) {
  const back = scope.getByRole("button", { name: "All arcs", exact: true });
  if (back.query()) await back.click();
  await scope.getByRole("treeitem", { name: new RegExp(`^${name}`) }).click();
}

/** Goes to an arc that shares a thread with `from`, from that arc's summary. */
async function chooseRelated(scope: ArcHost, from: string, name: string) {
  await scope.getByRole("treeitem", { name: `About ${from}` }).click();
  await scope.getByRole("button", { name: `More about ${from}` }).click();
  await scope.getByRole("button", { name: /^Related arcs/ }).click();
  await scope.getByRole("button", { name, exact: true }).click();
}

it("keeps an Initiative tile's choice in the tile", async () => {
  const { stack } = await mountApp(
    THREADS,
    () =>
      useRightPanelStore
        .getState()
        .openView(refOf(here), "work-map", null, "tile-2", "work-map:initiative"),
    { groups },
  );
  await using _app = stack;
  await expect
    .element((await initiativeTile()).getByRole("treeitem", { name: /^Gamma initiative/ }))
    .toBeVisible();
  await chooseInitiative(await initiativeTile(), "Beta initiative");
  await expectTileShows("Beta initiative");
  expect(useToolSidebarStore.getState().open).toBe(false);

  await chooseInitiative(await initiativeTile(), "Alpha initiative");
  await expectTileShows("Alpha initiative");
  await chooseRelated(await initiativeTile(), "Alpha initiative", "Gamma initiative");
  await expectTileShows("Gamma initiative");
  expect(useToolSidebarStore.getState().open).toBe(false);
  expect(groupsOf(here)[1]?.tabs).toEqual(["view:initiative"]);
});

it("carries an initiative from a tile into the side panel and back out", async () => {
  const { stack, screen } = await mountApp(
    THREADS,
    () =>
      useRightPanelStore
        .getState()
        .openView(refOf(here), "work-map", null, "tile-2", "work-map:initiative"),
    { groups },
  );
  await using _app = stack;
  await chooseInitiative(await initiativeTile(), "Gamma initiative");
  await expectTileShows("Gamma initiative");

  const frame = screen.getByRole("region", { name: "Tile: Arc", exact: true });
  await userEvent.click(frame.getByRole("toolbar", { name: /^Move tile:/ }), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Move to side panel" }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  const panelShows = (name: string) =>
    expectShows(() => panel.getByRole("region", { name: "Arc", exact: true }), [name]);
  await panelShows("Gamma initiative");

  await act(() => useToolSidebarStore.getState().dispatch({ type: "pin" }));
  await chooseInitiative(panel, "Beta initiative");
  await panelShows("Beta initiative");
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expectTileShows("Beta initiative");

  // A drop carries the panel's initiative too, here one the tile's thread is not in.
  await chooseInitiative(panel, "Alpha initiative");
  await chooseRelated(panel, "Alpha initiative", "Gamma initiative");
  await panelShows("Gamma initiative");
  await act(() => useRightPanelStore.getState().closeSurface(refOf(here), "view:initiative"));
  const grip = document.querySelector<HTMLElement>('[data-strip-view="work-map"]')!;
  const chat = screen.getByRole("region", { name: "Tile: Main chat", exact: true });
  const box = chat.element().getBoundingClientRect();
  await userEvent.dragAndDrop(grip, chat, {
    targetPosition: { x: 12, y: box.height / 2 },
    force: true,
  });
  await expectTileShows("Gamma initiative");
  // The panel keeps its own choice while the tile changes.
  await (await initiativeTile()).getByRole("button", { name: "All arcs", exact: true }).click();
  await chooseInitiative(await initiativeTile(), "Beta initiative");
  await expectTileShows("Beta initiative");
  await panelShows("Gamma initiative");
});

it("moves a tile that shows no arc back to the side panel as a list, not the panel's last arc", async () => {
  const { stack, screen } = await mountApp(
    THREADS,
    () =>
      useRightPanelStore
        .getState()
        .openView(refOf(here), "work-map", null, "tile-2", "work-map:initiative"),
    { groups },
  );
  await using _app = stack;
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "selectArc", arc: arcSection(ENVIRONMENT_ID, GAMMA) }),
  );
  await expectShows(initiativeTile, []);
  const frame = screen.getByRole("region", { name: "Tile: Arc", exact: true });
  await userEvent.click(frame.getByRole("toolbar", { name: /^Move tile:/ }), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Move to side panel" }));
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await expectShows(() => panel.getByRole("region", { name: "Arc", exact: true }), []);
});

it("forgets an Initiative tile's choice when the tile closes or changes tab, and carries none from a closed panel", async () => {
  const ref = refOf(here);
  const unlinked = {
    ...INITIATIVES,
    groups: INITIATIVES.groups.map((group) => ({ ...group, leadThread: null })),
  };
  const { stack, screen } = await mountApp(
    THREADS,
    () =>
      useRightPanelStore
        .getState()
        .openView(ref, "work-map", null, "tile-2", "work-map:initiative"),
    { groups: { ...groups, snapshot: unlinked } },
  );
  await using _app = stack;
  const expectList = () => expectShows(initiativeTile, []);
  const chooseInTile = async (name: string) => {
    await chooseInitiative(await initiativeTile(), name);
    await expectTileShows(name);
  };
  await expectList();
  await chooseInTile("Beta initiative");
  expect(localStorage.getItem("weave:right-panel-state:v2")).not.toContain(BETA);

  // Showing another tab and coming back starts from the catalogue.
  await act(() =>
    useRightPanelStore.getState().selectViewTab(ref, "view:initiative", "work-map:workmap"),
  );
  await act(() =>
    useRightPanelStore.getState().selectViewTab(ref, "view:thread-map", "work-map:initiative"),
  );
  await expectList();

  // A closed tile forgets its choice, so neither reopening it nor opening a new one brings it back.
  await chooseInTile("Beta initiative");
  await act(() => useRightPanelStore.getState().closeSurface(ref, "view:initiative"));
  const closed = useClosedViewStore
    .getState()
    .entries.find((entry) => entry.kind === "panel-tab" && entry.surface.id === "view:initiative");
  expect(closed?.kind === "panel-tab" ? closed.surface : null).toEqual({
    id: "view:initiative",
    kind: "view",
    viewId: "work-map",
  });
  await act(() => {
    if (closed?.kind === "panel-tab")
      useRightPanelStore.getState().restoreSurface(ref, closed.surface);
  });
  await expectList();
  await chooseInTile("Beta initiative");
  await act(() => useRightPanelStore.getState().closeSurface(ref, "view:initiative"));
  await act(() =>
    useRightPanelStore.getState().openView(ref, "work-map", null, "tile-2", "work-map:initiative"),
  );
  await expectList();

  // Dragging Work from the rail with the panel closed ignores the initiative it last showed.
  await act(() => useRightPanelStore.getState().closeSurface(ref, "view:initiative"));
  await act(() => {
    const side = useToolSidebarStore.getState();
    side.dispatch({
      type: "show",
      view: "work-map",
      section: arcSection(ENVIRONMENT_ID, GAMMA),
    });
    side.dispatch({ type: "close" });
  });
  expect(useToolSidebarStore.getState().open).toBe(false);
  const grip = document.querySelector<HTMLElement>('[data-strip-view="work-map"]')!;
  const chat = screen.getByRole("region", { name: "Tile: Main chat", exact: true });
  const box = chat.element().getBoundingClientRect();
  await userEvent.dragAndDrop(grip, chat, {
    targetPosition: { x: 12, y: box.height / 2 },
    force: true,
  });
  await expectList();
});

it("says a restored Bitwing tile is unavailable without reading Bitwing, and keeps the other Work tabs", async () => {
  using tickets = holdRequests(WS_METHODS.bitwingTickets);
  const { stack } = await mountApp(THREADS, () =>
    useRightPanelStore
      .getState()
      .openView(refOf(here), "work-map", null, "tile-2", "work-map:bitwing"),
  );
  await using _app = stack;
  const status = await inTile("view:bitwing", '[role="status"]');
  expect(status.textContent).toBe("Bitwing is not available on this connection.");
  const tabNames = async (tabId: string) =>
    [...(await inTile(tabId, '[aria-label="Work tabs"]')).querySelectorAll('[role="tab"]')].map(
      (tab) =>
        `${tab.getAttribute("data-work-tab")}${tab.getAttribute("aria-selected") === "true" ? "*" : ""}`,
    );
  expect(await tabNames("view:bitwing")).toContain("work-map:bitwing*");
  expect(tickets.started).toEqual([]);

  await userEvent.click(await inTile("view:bitwing", '[data-work-tab="work-map:workmap"]'));
  await vi.waitFor(async () =>
    expect(await tabNames("view:thread-map")).toEqual([
      "work-map:workmap*",
      "work-map:initiative",
      "work-map:map",
      "work-map:activity",
      "work-map:pull-requests",
    ]),
  );
  expect(tickets.started).toEqual([]);
});

it("carries Context's tab into a tile and back, keeping the tile's choice its own", async () => {
  const { stack, screen } = await mountApp(THREADS);
  await using _app = stack;
  const lockedId = `view:details:${ENVIRONMENT_ID}:${elsewhere.id}`;
  const contextTabIn = (tabId: string, name: string) =>
    page
      .elementLocator(
        document.querySelector<HTMLElement>(
          `[data-tile-content="${tabId}"] [aria-label="Context tabs"]`,
        )!,
      )
      .getByRole("tab", { name, exact: true });
  await act(() => {
    const side = useToolSidebarStore.getState();
    side.dispatch({ type: "show", view: "details", section: "details:instructions" });
    side.dispatch({ type: "lock", thread: refOf(elsewhere) });
  });
  const panel = screen.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(panel.getByRole("button", { name: "Open as tile" }));
  await expect.element(panel).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(document.querySelector(`[data-tile-content="${lockedId}"]`)).not.toBeNull(),
  );
  await expect
    .element(contextTabIn(lockedId, "Overrides"))
    .toHaveAttribute("aria-selected", "true");

  await userEvent.click(contextTabIn(lockedId, "Usage"));
  await expect.element(contextTabIn(lockedId, "Usage")).toHaveAttribute("aria-selected", "true");
  expect(useToolSidebarStore.getState().contextTab).toBe("details:instructions");

  const tile = screen.getByRole("region", {
    name: `Tile: Context · ${elsewhere.title}`,
    exact: true,
  });
  await userEvent.click(tile.getByRole("toolbar", { name: /^Move tile:/ }), { button: "right" });
  await userEvent.click(page.getByRole("menuitem", { name: "Move to side panel" }));
  await expect.element(panel).toBeVisible();
  expect(useToolSidebarStore.getState()).toMatchObject({
    view: "details",
    locked: refOf(elsewhere),
    contextTab: "details:inspect",
  });
  await expect
    .element(panel.getByRole("tab", { name: "Usage", exact: true }))
    .toHaveAttribute("aria-selected", "true");

  // A drop opens the tile on the panel's tab too.
  await act(() => {
    const side = useToolSidebarStore.getState();
    side.dispatch({ type: "selectContextTab", tab: "details:brief" });
    side.dispatch({ type: "lock", thread: null });
  });
  await act(() => placeDroppedView(refOf(here), { viewId: "details", thread: null }, () => {}));
  await vi.waitFor(() =>
    expect(document.querySelector('[data-tile-content="view:details"]')).not.toBeNull(),
  );
  await expect
    .element(contextTabIn("view:details", "Brief"))
    .toHaveAttribute("aria-selected", "true");
});
