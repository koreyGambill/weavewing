import { executeAtomQuery } from "@weave/client-runtime/state/runtime";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  AuthStandardClientScopes,
  AuthOrchestrationReadScope,
  ProjectId,
  ThreadId,
  WS_METHODS,
  XwingEnvironmentId,
  type WorkMapEnvironmentSnapshot,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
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
import { getRouter } from "~/router";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { environmentSession } from "~/state/session";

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
  expect(side.element().getBoundingClientRect().width).toBe(300);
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

it("opens Work tabs from the palette and keeps focus when crossing pages", async () => {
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
  // The app's focus requests, such as the Pull requests page's entry focus.
  using _focus = { [Symbol.dispose]: startWorkspaceFocus(router) };

  await expect.element(page.getByText(`Answer 0 for ${lead.id}.`)).toBeVisible();
  const side = page.getByRole("complementary", { name: "Side panel" });
  const tabs = side.getByRole("tablist", { name: "Work tabs" });
  for (const [query, title] of [
    ["work map", "Work"],
    ["Activity", "Activity"],
    ["Pull requests", "Pull requests"],
    ["Pull requests page", "Open Pull requests as a page"],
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
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/pull-requests"));
  const pageHeading = page.getByRole("heading", { name: "Pull requests", level: 1 });
  await expect.element(pageHeading).toBeVisible();
  const pageTabs = page.getByRole("tablist", { name: "Work tabs" });
  // The page's tabs sit below its header, and carry no count.
  await expect
    .element(pageTabs.getByRole("tab", { name: "Pull requests", exact: true }))
    .toHaveAttribute("aria-selected", "true");
  expect(pageTabs.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    pageHeading.element().getBoundingClientRect().bottom,
  );
  await expect
    .element(page.getByRole("tabpanel", { name: "Pull requests" }))
    .toContainElement(page.getByRole("searchbox", { name: "Search pull requests" }).element());
  const pageStrip = pageTabs.element().getBoundingClientRect();
  await userEvent.click(pageTabs.getByRole("tab", { name: "Activity" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/view/work-map"));
  const workTabs = page.getByRole("tablist", { name: "Work tabs" });
  await expect
    .element(workTabs.getByRole("tab", { name: "Activity" }))
    .toHaveAttribute("aria-selected", "true");
  // Crossing from the Pull requests page leaves focus on the tab, not the new page's heading.
  await expect.element(workTabs.getByRole("tab", { name: "Activity" })).toHaveFocus();
  // Both pages put the tabs in the same place, so they hold still between them.
  const workStrip = workTabs.element().getBoundingClientRect();
  expect(Math.abs(workStrip.left - pageStrip.left)).toBeLessThanOrEqual(1);
  expect(Math.abs(workStrip.top - pageStrip.top)).toBeLessThanOrEqual(1);
  const workHeading = page.getByRole("heading", { name: "Work", level: 1 }).element();
  // Switching tabs keeps the page mounted, so focus stays on the tab.
  await userEvent.click(workTabs.getByRole("tab", { name: "Environments" }));
  await expect
    .element(workTabs.getByRole("tab", { name: "Environments" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(workTabs.getByRole("tab", { name: "Environments" })).toHaveFocus();
  expect(page.getByRole("heading", { name: "Work", level: 1 }).element()).toBe(workHeading);
  await userEvent.click(workTabs.getByRole("tab", { name: "Pull requests", exact: true }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/pull-requests"));
  await expect
    .element(
      page
        .getByRole("tablist", { name: "Work tabs" })
        .getByRole("tab", { name: "Pull requests", exact: true }),
    )
    .toHaveFocus();
  await act(() =>
    router.navigate({
      to: "/view/$viewId",
      params: { viewId: "work-map" },
      search: { tab: "work-map:pull-requests" },
    }),
  );
  expect(router.state.location.pathname).toBe("/pull-requests");
  await act(() => router.navigate({ to: "/view/$viewId", params: { viewId: "activity" } }));
  expect(router.state.location.pathname).toBe("/view/work-map");
  await expect
    .element(
      page.getByRole("tablist", { name: "Work tabs" }).getByRole("tab", { name: "Activity" }),
    )
    .toHaveAttribute("aria-selected", "true");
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
    expect(side.element().getBoundingClientRect().width).toBe(width);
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

  // The full page opened without a tab shows Environments, and hands it back to the side panel.
  await act(() => router.navigate({ to: "/view/$viewId", params: { viewId: "work-map" } }));
  await userEvent.click(page.getByRole("button", { name: "Open in side panel" }));
  await vi.waitFor(() =>
    expect(useToolSidebarStore.getState()).toMatchObject({
      open: true,
      view: "work-map",
      workTab: "work-map:map",
    }),
  );

  await act(() => dispatchCommandPalette({ _tag: "ToggleMode", mode: "command" }));
  await page.getByRole("combobox").fill("Workmap page");
  await userEvent.click(page.getByRole("option", { name: "Open Workmap as a page", exact: true }));
  await expect.element(page.getByRole("heading", { name: "Work", level: 1 })).toBeVisible();
  expect(router.state.location.pathname).toBe("/view/work-map");
  expect(router.state.location.search).toMatchObject({ tab: "work-map:workmap" });
});
