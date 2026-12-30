import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  AuthStandardClientScopes,
  AuthOrchestrationReadScope,
  EnvironmentId,
  ProjectId,
  ThreadId,
  WS_METHODS,
  XwingEnvironmentId,
  type WorkMapEnvironmentSnapshot,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { dispatchCommandPalette } from "~/commandPaletteStore";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { startWorkspaceFocus } from "~/lib/workspaceFocus";
import { useToolSidebarStore } from "~/toolSidebarStore";
import { useRightPanelStore } from "~/rightPanelStore";
import { useViewDragStore } from "~/views/viewDragStore";
import { getRouter } from "~/router";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { ChosenViewEnvironment } from "~/views/globalViewEnvironment";
import { PullRequestsTool } from "~/components/pullRequest/PullRequestsTool";
import { environmentSession } from "~/state/session";
import { openInitiative } from "~/components/initiative/openInitiative";

import {
  answerRpc,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Bitwing's availability needs a server with Bitwing installed; the test turns it on directly. It
// stays off on another machine's environment.
const OTHER_MACHINE = "environment-other-machine";
const bitwing = vi.hoisted(() => ({ on: null as Atom.Writable<boolean> | null }));
vi.mock("../state/bitwing", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/bitwing")>();
  const { Atom: AtomModule } = await import("effect/reactivity");
  bitwing.on = AtomModule.make(false);
  const off = AtomModule.make(false);
  return {
    ...actual,
    bitwingAvailable: (environmentId: string | null) =>
      environmentId === "environment-other-machine" ? off : bitwing.on!,
  };
});

const NOW = Date.parse("2026-12-03T20:00:00.000Z");

const EMPTY_PULL_REQUEST_LIST = {
  viewers: {},
  providers: [],
  entries: [],
  errors: [],
  truncated: false,
  nextCursors: {},
};

/** Counts pull request list reads and refresh subscriptions until disposed. */
function watchPullRequestReads() {
  const lists = vi.fn(() => Effect.succeed(EMPTY_PULL_REQUEST_LIST));
  const refreshes = vi.fn(() => Stream.never);
  const answers = [
    answerRpc(WS_METHODS.pullRequestsList, lists),
    answerRpc(WS_METHODS.pullRequestsSubscribeRefreshes, refreshes),
  ];
  return {
    lists,
    refreshes,
    [Symbol.dispose]: () => {
      for (const answer of answers) answer[Symbol.dispose]();
    },
  };
}
const isoAgo = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();

/** One ready-to-land piece led by `lead`. */
function workMapWithOnePiece(lead: FakeThread): WorkMapEnvironmentSnapshot {
  return {
    generatedAt: NOW,
    xwingAvailable: true,
    lanes: [
      {
        leadThreadId: lead.id,
        title: lead.title,
        projectId: ProjectId.make("project-1"),
        state: "working",
        sinceMs: NOW - 10 * 60_000,
        updatedAt: isoAgo(0),
        activeChildCount: 0,
        finishedChildCount: 2,
      },
    ],
    pieces: [
      {
        key: "xwing:aaaa111122223333:/code/weavewing:weave/ready-work",
        laneLead: { threadId: lead.id, title: lead.title },
        kind: "xwing",
        xwingEnvironmentId: XwingEnvironmentId.make("aaaa111122223333"),
        xwingNumber: 2250,
        xwingName: "ready-work",
        pinned: true,
        projectId: ProjectId.make("project-1"),
        repositoryName: "weavewing",
        repositorySource: "/code/weavewing",
        branch: "weave/ready-work",
        title: "Deterministic piece card",
        stage: "ready_to_land",
        state: "waiting",
        waitsOn: "landing",
        blocked: false,
        sinceMs: NOW - 20 * 60_000,
        reason: "waited 20 m to land",
        participants: [
          {
            threadId: ThreadId.make("impl-thread"),
            title: "Impl",
            role: "implementation",
            status: "completed",
            startedAt: isoAgo(40),
            completedAt: isoAgo(25),
            updatedAt: isoAgo(20),
            waitingOnUserCount: 0,
            waitingOnUserSince: null,
          },
        ],
        git: {
          branch: "weave/ready-work",
          ahead: 2,
          behind: 0,
          dirty: false,
          pinned: true,
        },
        gate: {
          status: "passed",
          command: "xwing app test",
          source: "xwing_event",
          at: isoAgo(20),
          fresh: true,
          exitCode: 0,
        },
        review: {
          status: "completed",
          at: isoAgo(22),
          fresh: true,
          threadId: ThreadId.make("rev-thread"),
        },
        pullRequests: [
          {
            url: "https://github.com/org/weavewing/pull/42",
            repository: "org/weavewing",
            number: 42,
            source: "xwing_manifest",
          },
        ],
        tickets: [{ value: "BW-101", source: "xwing_manifest" }],
        updatedAt: isoAgo(20),
      },
    ],
    degraded: [],
  };
}

it("renders deterministic Work map pieces with signals, PR links, and manual refresh", async () => {
  const lead = threadWithHistory("lead-thread", 1);
  const unrelated = threadWithHistory("unrelated-thread", 1);
  const snapshot = workMapWithOnePiece(lead);

  const calls = vi.fn(() => Effect.succeed(snapshot));
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([lead, unrelated]);
  using _workMap = answerRpc(WS_METHODS.workMapSnapshot, calls);
  using pullRequestReads = watchPullRequestReads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });

  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${unrelated.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${unrelated.id}.`)).toBeVisible();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map" }));

  await expect.element(page.getByRole("region", { name: "Work map", exact: true })).toBeVisible();
  await expect.element(page.getByText("Deterministic piece card")).toBeVisible();
  await expect.element(page.getByText("xwing app test passed")).toBeVisible();
  await expect.element(page.getByText("reviewed")).toBeVisible();
  await expect.element(page.getByText("org/weavewing#42")).toBeVisible();
  await expect.element(page.getByText("BW-101")).toBeVisible();

  const before = calls.mock.calls.length;
  await userEvent.click(page.getByRole("button", { name: "Refresh work map" }));
  await vi.waitFor(() => expect(calls.mock.calls.length).toBeGreaterThan(before));

  const tabs = page.getByRole("tablist", { name: "Work tabs" });
  const side = page.getByRole("complementary", { name: "Side panel" });
  // Map alone asks the host for no pull requests.
  await expect.element(tabs.getByRole("tab", { name: "Pull requests", exact: true })).toBeEnabled();
  expect(pullRequestReads.lists).not.toHaveBeenCalled();
  expect(pullRequestReads.refreshes).not.toHaveBeenCalled();
  expect(side.element().getBoundingClientRect().width).toBeCloseTo(300, 2);
  await expect
    .element(tabs.getByRole("tab", { name: "Environments" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(tabs.getByRole("tab", { name: "Pull requests", exact: true })).toBeEnabled();
  await userEvent.click(tabs.getByRole("tab", { name: "Activity" }));
  await expect.element(side.getByLabelText("Work summary")).not.toBeInTheDocument();
  await userEvent.click(tabs.getByRole("tab", { name: "Environments" }));
  await userEvent.click(page.getByRole("link", { name: "Runs", exact: true }));
  await expect
    .element(tabs.getByRole("tab", { name: "Activity" }))
    .toHaveAttribute("aria-selected", "true");
  const summary = side.getByLabelText("Work summary");
  await expect.element(summary.getByText("Ready to land", { exact: true })).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
  await expect.element(summary.getByText("xwing app test · passed", { exact: true })).toBeVisible();
  await expect
    .element(side.getByLabelText("Work summary").getByRole("link", { name: "#42" }))
    .toBeVisible();
  await userEvent.click(tabs.getByRole("tab", { name: "Pull requests", exact: true }));
  await expect
    .element(tabs.getByRole("tab", { name: "Pull requests", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await userEvent.click(side.getByRole("button", { name: "This project", exact: true }));
  // At 300 px the list keeps its toolbar on one row, with a placeholder that fits.
  const search = side.getByRole("searchbox", { name: "Search pull requests" });
  const toolbar = [
    search,
    side.getByRole("button", { name: /^Sort pull requests/ }),
    side.getByRole("button", { name: /^Filters/ }),
    side.getByRole("button", { name: "Refresh pull requests" }),
  ];
  for (const control of toolbar) await expect.element(control).toBeVisible();
  const middles = toolbar.map((control) => {
    const box = control.element().getBoundingClientRect();
    return box.top + box.height / 2;
  });
  for (const middle of middles) expect(Math.abs(middle - middles[0]!)).toBeLessThan(2);
  const input = search.element() as HTMLInputElement;
  const font = getComputedStyle(input);
  const context = document.createElement("canvas").getContext("2d")!;
  context.font = font.font;
  expect(context.measureText(input.placeholder).width).toBeLessThanOrEqual(
    input.clientWidth - parseFloat(font.paddingLeft) - parseFloat(font.paddingRight),
  );
  // The list keeps the tabs' inset, as Map and Activity do.
  const searchGroup = input.closest<HTMLElement>('[data-slot="input-group"]')!;
  expect(
    Math.abs(
      searchGroup.getBoundingClientRect().left - tabs.element().getBoundingClientRect().left,
    ),
  ).toBeLessThanOrEqual(2);
});

it("opens Work tabs from the palette in the side panel and offers no page", async () => {
  const lead = threadWithHistory("palette-lead", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([lead]);
  using _workMap = answerRpc(WS_METHODS.workMapSnapshot, () =>
    Effect.succeed(workMapWithOnePiece(lead)),
  );
  using _pullRequests = watchPullRequestReads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  // The app's focus requests.
  using _focus = { [Symbol.dispose]: startWorkspaceFocus() };

  await expect.element(page.getByText(`Answer 0 for ${lead.id}.`)).toBeVisible();
  const side = page.getByRole("complementary", { name: "Side panel" });
  const tabs = side.getByRole("tablist", { name: "Work tabs" });
  for (const [query, title] of [
    ["work map", "Work"],
    ["Activity", "Activity"],
    ["Pull requests", "Pull requests"],
  ] as const) {
    await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" }));
    await page.getByRole("combobox").fill(query);
    await userEvent.click(page.getByRole("option", { name: title, exact: true }));
    if (title === "Work") {
      await expect.element(side.getByRole("heading", { name: "Work", exact: true })).toBeVisible();
    } else if (title === "Activity" || title === "Pull requests") {
      // Like Map and Activity, the Pull requests entry opens its tab in the side panel.
      await expect
        .element(tabs.getByRole("tab", { name: title, exact: true }))
        .toHaveAttribute("aria-selected", "true");
      expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
    }
  }
  // No entry opens a tool as a page in place of the conversation.
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" }));
  await page.getByRole("combobox").fill("page");
  await expect.element(page.getByRole("option", { name: /as a page/ })).not.toBeInTheDocument();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
});

it("lists only the chosen computer's pull requests, and keeps its filters out of the shared list", async () => {
  const thread = threadWithHistory("beside-list", 1);
  await page.viewport(1280, 900);
  using _environment = installFakeEnvironment([thread]);
  using reads = watchPullRequestReads();
  using preferences = new DisposableStack();
  const key = "weave.pullRequests.preferences";
  const shared = JSON.stringify({
    involvement: "all",
    state: "open",
    environmentId: OTHER_MACHINE,
  });
  localStorage.setItem(key, shared);
  preferences.defer(() => localStorage.removeItem(key));
  const list = (environmentId: string) => (
    <AppAtomRegistryProvider>
      <ChosenViewEnvironment value={EnvironmentId.make(environmentId)}>
        <PullRequestsTool shared={false} />
      </ChosenViewEnvironment>
    </AppAtomRegistryProvider>
  );
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // The app connects the computer; the list beside it reads the same connection.
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${thread.id}.`)).toBeVisible();
  await using screen = await render(list(ENVIRONMENT_ID));
  await vi.waitFor(() => expect(reads.lists).toHaveBeenCalled());
  await page.getByRole("button", { name: /^Sort pull requests/ }).click();
  await page.getByRole("menuitemradio", { name: "Newest shown" }).click();
  await expect
    .element(page.getByRole("button", { name: "Sort pull requests: Newest shown" }))
    .toBeVisible();
  expect(localStorage.getItem(key)).toBe(shared);

  // A computer that is not connected leaves its list empty instead of showing another's.
  reads.lists.mockClear();
  await screen.rerender(list(OTHER_MACHINE));
  await expect.element(page.getByText("Loading pull requests…")).toBeVisible();
  expect(reads.lists).not.toHaveBeenCalled();
});

it("keeps a thread's Environments and Activity open without orchestration reads, reading no map or pull requests, and claiming no Xwing state", async () => {
  const thread = threadWithHistory("restricted-work", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([thread], {
    scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationReadScope),
    xwingEnvironments: true,
  });
  const sessionAtom = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  if (appAtomRegistry.getNodes().has(sessionAtom)) {
    await executeAtomQuery(appAtomRegistry, sessionAtom, { refresh: true });
  }
  const deniedRead = vi.fn(() => Effect.die("Unexpected work map read"));
  using _map = answerRpc(WS_METHODS.workMapSnapshot, deniedRead);
  using pullRequestReads = watchPullRequestReads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({
      initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`],
    }),
  );
  await router.load();
  // AppRoot brings its own router.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map" }));
  const tabs = page.getByRole("tablist", { name: "Work tabs" });
  await expect
    .element(tabs.getByRole("tab", { name: "Pull requests", exact: true }))
    .toHaveAttribute("aria-disabled", "true");
  await userEvent.click(tabs.getByRole("tab", { name: "Environments" }));
  const thisThread = page.getByRole("region", { name: "This thread", exact: true });
  await expect.element(thisThread).toBeVisible();
  expect(thisThread.getByRole("button", { name: "Browse Xwing" }).elements()).toHaveLength(0);
  expect(thisThread.element().textContent).not.toContain("No Xwing environment");
  await userEvent.click(tabs.getByRole("tab", { name: "Activity" }));
  await expect.element(page.getByText("This connection cannot read runs.")).toBeVisible();
  expect(deniedRead).not.toHaveBeenCalled();
  expect(pullRequestReads.lists).not.toHaveBeenCalled();
  expect(pullRequestReads.refreshes).not.toHaveBeenCalled();
});

it("keeps the side panel's Work and its focus while switching tabs by click and arrow key", async () => {
  const lead = threadWithHistory("tab-lead", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([lead]);
  using _workMap = answerRpc(WS_METHODS.workMapSnapshot, () =>
    Effect.succeed(workMapWithOnePiece(lead)),
  );
  // An earlier test leaves a restricted session and a failed map read in the shared registry.
  const sessionAtom = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  if (appAtomRegistry.getNodes().has(sessionAtom)) {
    await executeAtomQuery(appAtomRegistry, sessionAtom, { refresh: true });
  }
  using _pullRequests = watchPullRequestReads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await act(() => {
    const { dispatch } = useToolSidebarStore.getState();
    dispatch({ type: "show", view: "work-map", section: "work-map:map" });
    dispatch({ type: "pin" });
  });
  const side = page.getByRole("complementary", { name: "Side panel" });
  await userEvent.click(side.getByRole("button", { name: "Refresh work map" }));
  await expect.element(side.getByText("Deterministic piece card")).toBeVisible();
  const tabs = side.getByRole("tablist", { name: "Work tabs" });
  for (const width of [280, 360, 390, 300]) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width }));
    expect(side.element().getBoundingClientRect().width).toBeCloseTo(width, 2);
    expect(tabs.element().scrollWidth).toBeLessThanOrEqual(tabs.element().clientWidth);
    for (const tab of tabs.getByRole("tab").elements()) {
      const label = document.createRange();
      const visible = Array.from(tab.children).find((child) => child.clientWidth > 1);
      label.selectNodeContents(visible ?? tab);
      const padding = parseFloat(getComputedStyle(tab).paddingInlineStart);
      expect(label.getBoundingClientRect().width + 2 * padding).toBeLessThanOrEqual(
        tab.clientWidth + 1,
      );
    }
  }
  const strip = tabs.element();
  const tab = (name: string) => tabs.getByRole("tab", { name, exact: true });

  for (const name of ["Activity", "Pull requests", "Environments"]) {
    await userEvent.click(tab(name));
    await expect.element(tab(name)).toHaveAttribute("aria-selected", "true");
    await expect.element(tab(name)).toHaveFocus();
    expect(tabs.element()).toBe(strip);
  }
  // Back on Environments, the pieces already read stay on screen.
  expect(side.getByText("Deterministic piece card").elements()).toHaveLength(1);

  for (const name of ["Activity", "Pull requests"]) {
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(tab(name)).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await expect.element(tab(name)).toHaveAttribute("aria-selected", "true");
    await expect.element(tab(name)).toHaveFocus();
    expect(tabs.element()).toBe(strip);
  }
});

it("holds Initiative and optional Bitwing as Work tabs, with no rail buttons of their own, at every panel width", async () => {
  const lead = threadWithHistory("folded-tabs", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([lead]);
  using _workMap = answerRpc(WS_METHODS.workMapSnapshot, () =>
    Effect.succeed(workMapWithOnePiece(lead)),
  );
  const sessionAtom = environmentSession.sessionStateAtom(ENVIRONMENT_ID);
  if (appAtomRegistry.getNodes().has(sessionAtom)) {
    await executeAtomQuery(appAtomRegistry, sessionAtom, { refresh: true });
  }
  using _pullRequests = watchPullRequestReads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${lead.id}.`)).toBeVisible();

  const rail = page.getByRole("toolbar", { name: "Side panel views" });
  await expect.element(rail.getByRole("button", { name: "Work", exact: true })).toBeVisible();
  expect(rail.getByRole("button", { name: "Work", exact: true }).elements()).toHaveLength(1);
  expect(rail.getByRole("button", { name: /^Arc/ }).elements()).toHaveLength(0);
  expect(rail.getByRole("button", { name: /^Bitwing/ }).elements()).toHaveLength(0);

  await act(() => openInitiative(ENVIRONMENT_ID, "missing-initiative"));
  const side = page.getByRole("complementary", { name: "Side panel" });
  const tabs = side.getByRole("tablist", { name: "Work tabs" });
  const tab = (name: string) => tabs.getByRole("tab", { name, exact: true });
  await expect.element(tab("Arc")).toHaveAttribute("aria-selected", "true");
  await expect.element(side.getByText("Arc not found.")).toBeVisible();
  expect(tab("Bitwing").elements()).toHaveLength(0);

  await act(() => appAtomRegistry.set(bitwing.on!, true));
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" }));
  await page.getByRole("combobox").fill("tickets");
  await userEvent.click(page.getByRole("option", { name: "Bitwing", exact: true }));
  await expect.element(tab("Bitwing")).toHaveAttribute("aria-selected", "true");
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
  await act(() => useToolSidebarStore.getState().dispatch({ type: "pin" }));
  const names = ["Workmap", "Arc", "Environments", "Activity", "Pull requests", "Bitwing"];
  for (const width of [280, 300, 390, 480, 640]) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width }));
    expect(side.element().getBoundingClientRect().width).toBeCloseTo(width, 2);
    const list = tabs.element().getBoundingClientRect();
    expect(tabs.element().scrollWidth).toBeLessThanOrEqual(tabs.element().clientWidth);
    for (const name of names) {
      const target = tab(name).element();
      const box = target.getBoundingClientRect();
      expect(getComputedStyle(target).getPropertyValue("-webkit-app-region")).toBe("no-drag");
      for (const y of [box.top + 2, box.top + box.height / 2, box.bottom - 2]) {
        const hit = document.elementFromPoint(box.left + box.width / 2, y);
        expect(target.contains(hit), name).toBe(true);
      }
      expect(box.left).toBeGreaterThanOrEqual(list.left - 0.5);
      expect(box.right).toBeLessThanOrEqual(list.right + 0.5);
      const label = document.createRange();
      const visible = Array.from(tab(name).element().children).find(
        (child) => child.clientWidth > 1,
      );
      label.selectNodeContents(visible ?? tab(name).element());
      expect(label.getBoundingClientRect().width).toBeLessThanOrEqual(box.width);
    }
  }

  await act(() => appAtomRegistry.set(bitwing.on!, false));
  await expect.element(tab("Workmap")).toHaveAttribute("aria-selected", "true");
  expect(tab("Bitwing").elements()).toHaveLength(0);
});

it("offers Bitwing from the palette and names it in the lock only where the locked thread's machine has it", async () => {
  const lead = threadWithHistory("lock-lead", 1);
  const other = threadWithHistory("lock-other", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([lead, other]);
  using _workMap = answerRpc(WS_METHODS.workMapSnapshot, () =>
    Effect.succeed(workMapWithOnePiece(lead)),
  );
  using _pullRequests = watchPullRequestReads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${lead.id}.`)).toBeVisible();
  const side = page.getByRole("complementary", { name: "Side panel" });
  const tabs = side.getByRole("tablist", { name: "Work tabs" });
  const sideText = () => document.querySelector("#side-area")?.textContent ?? "";

  await act(() => {
    const store = useToolSidebarStore.getState();
    store.dispatch({ type: "show", view: "work-map", section: "work-map:bitwing" });
    store.dispatch({ type: "lock", thread: { environmentId: ENVIRONMENT_ID, threadId: other.id } });
  });
  await act(() => appAtomRegistry.set(bitwing.on!, true));
  await expect
    .element(tabs.getByRole("tab", { name: "Bitwing", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  // Bitwing follows the lock like the other thread tabs, so its own bar names only the thread.
  await vi.waitFor(() => expect(sideText()).toContain(`Locked to ${other.title}`));
  await userEvent.click(tabs.getByRole("tab", { name: "Workmap", exact: true }));
  await expect
    .element(tabs.getByRole("tab", { name: "Workmap", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  await vi.waitFor(() =>
    expect(sideText()).toContain(
      `Arc, Environments, Activity and Bitwing are locked to ${other.title}`,
    ),
  );
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" }));
  await page.getByRole("combobox").fill("tickets");
  await expect.element(page.getByRole("option", { name: "Bitwing", exact: true })).toBeVisible();
  await userEvent.keyboard("{Escape}");

  // Locked to a thread on a machine without Bitwing, the palette and the tabs agree it is off.
  await act(() =>
    useToolSidebarStore.getState().dispatch({
      type: "lock",
      thread: {
        environmentId: EnvironmentId.make(OTHER_MACHINE),
        threadId: ThreadId.make("remote-thread"),
      },
    }),
  );
  await vi.waitFor(() =>
    expect(sideText()).toContain("Arc, Environments and Activity are locked to"),
  );
  expect(tabs.getByRole("tab", { name: "Bitwing", exact: true }).elements()).toHaveLength(0);
  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" }));
  await page.getByRole("combobox").fill("work");
  await expect.element(page.getByRole("option", { name: "Work", exact: true })).toBeVisible();
  expect(page.getByRole("option", { name: "Bitwing", exact: true }).elements()).toHaveLength(0);
  await userEvent.keyboard("{Escape}");
});

it("treats a stored Bitwing tab as the Workmap the panel shows where Bitwing is off", async () => {
  const lead = threadWithHistory("off-lead", 1);
  const other = threadWithHistory("off-other", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  useRightPanelStore.setState({ byThreadKey: {} });
  using _environment = installFakeEnvironment([lead, other]);
  using _workMap = answerRpc(WS_METHODS.workMapSnapshot, () =>
    Effect.succeed(workMapWithOnePiece(lead)),
  );
  using _pullRequests = watchPullRequestReads();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${lead.id}`] }),
  );
  await router.load();
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await expect.element(page.getByText(`Answer 0 for ${lead.id}.`)).toBeVisible();
  const side = page.getByRole("complementary", { name: "Side panel" });
  const tabs = side.getByRole("tablist", { name: "Work tabs" });
  const sideText = () => document.querySelector("#side-area")?.textContent ?? "";

  await act(() => appAtomRegistry.set(bitwing.on!, false));
  await act(() => {
    const store = useToolSidebarStore.getState();
    store.dispatch({ type: "show", view: "work-map", section: "work-map:bitwing" });
    store.dispatch({ type: "pin" });
  });
  expect(useToolSidebarStore.getState().workTab).toBe("work-map:bitwing");
  await expect
    .element(tabs.getByRole("tab", { name: "Workmap", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  // Workmap spans threads, so the header offers no lock.
  expect(side.getByRole("button", { name: "Lock to thread" }).elements()).toHaveLength(0);

  // The rail and Open as tile both open the Workmap the panel shows.
  const grip = document.querySelector<HTMLElement>('[data-strip-view="work-map"]')!;
  grip.dispatchEvent(
    new DragEvent("dragstart", { bubbles: true, dataTransfer: new DataTransfer() }),
  );
  expect(useViewDragStore.getState().drag).toEqual({
    viewId: "work-map",
    thread: null,
    tab: "work-map:workmap",
  });
  grip.dispatchEvent(new DragEvent("dragend", { bubbles: true }));
  await userEvent.click(side.getByRole("button", { name: "Open as tile" }));
  await vi.waitFor(() =>
    expect(
      useRightPanelStore
        .getState()
        .byThreadKey[
          scopedThreadKey({ environmentId: ENVIRONMENT_ID, threadId: lead.id })
        ]?.surfaces.map((surface) => surface.id),
    ).toEqual(["view:thread-map"]),
  );

  // Locked, the bar names the tabs the lock holds while Workmap shows.
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "lock", thread: { environmentId: ENVIRONMENT_ID, threadId: other.id } }),
  );
  await vi.waitFor(() =>
    expect(sideText()).toContain(`Arc, Environments and Activity are locked to ${other.title}`),
  );
  await expect
    .element(tabs.getByRole("tab", { name: "Workmap", exact: true }))
    .toHaveAttribute("aria-selected", "true");
});
