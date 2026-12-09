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

it("renders deterministic Work map pieces with signals, PR links, and manual refresh", async () => {
  const lead = threadWithHistory("lead-thread", 1);
  const unrelated = threadWithHistory("unrelated-thread", 1);
  const snapshot: WorkMapEnvironmentSnapshot = {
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

  const tabs = page.getByRole("group", { name: "Work tabs" });
  const side = page.getByRole("complementary", { name: "Side panel" });
  // The count reads only a list already held, so Map alone asks the host for nothing.
  await expect
    .element(tabs.getByRole("button", { name: "Pull requests", exact: true }))
    .toBeEnabled();
  expect(pullRequestReads.lists).not.toHaveBeenCalled();
  expect(pullRequestReads.refreshes).not.toHaveBeenCalled();
  expect(side.element().getBoundingClientRect().width).toBe(300);
  expect(tabs.element().scrollWidth).toBeLessThanOrEqual(tabs.element().clientWidth);
  await expect
    .element(tabs.getByRole("button", { name: "Map" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(tabs.getByRole("button", { name: /^Pull requests/ })).toBeEnabled();
  await userEvent.click(tabs.getByRole("button", { name: "Activity" }));
  await expect.element(side.getByLabelText("Work summary")).not.toBeInTheDocument();
  await userEvent.click(tabs.getByRole("button", { name: "Map" }));
  await userEvent.click(page.getByRole("link", { name: "Runs", exact: true }));
  await expect
    .element(tabs.getByRole("button", { name: "Activity" }))
    .toHaveAttribute("aria-pressed", "true");
  const summary = side.getByLabelText("Work summary");
  await expect.element(summary.getByText("Ready to land", { exact: true })).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${lead.id}`);
  await expect.element(summary.getByText("xwing app test · passed", { exact: true })).toBeVisible();
  await expect
    .element(side.getByLabelText("Work summary").getByRole("link", { name: "#42" }))
    .toBeVisible();
  await userEvent.click(tabs.getByRole("button", { name: /^Pull requests/ }));
  await expect
    .element(tabs.getByRole("button", { name: /^Pull requests/ }))
    .toHaveAttribute("aria-pressed", "true");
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
    } else if (title === "Activity") {
      await expect
        .element(tabs.getByRole("button", { name: "Activity" }))
        .toHaveAttribute("aria-pressed", "true");
    }
  }
  expect(router.state.location.pathname).toBe("/pull-requests");
  const pageHeading = page.getByRole("heading", { name: "Pull requests", level: 1 });
  await expect.element(pageHeading).toBeVisible();
  const pageTabs = page.getByRole("group", { name: "Work tabs" });
  // The page counts the list the Work tab read, and its tabs sit below the page header.
  await expect
    .element(pageTabs.getByRole("button", { name: "Pull requests 0" }))
    .toHaveAttribute("aria-pressed", "true");
  expect(pageTabs.element().getBoundingClientRect().top).toBeGreaterThanOrEqual(
    pageHeading.element().getBoundingClientRect().bottom,
  );
  await userEvent.click(pageTabs.getByRole("button", { name: "Activity" }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/view/work-map"));
  const workTabs = page.getByRole("group", { name: "Work tabs" });
  await expect
    .element(workTabs.getByRole("button", { name: "Activity" }))
    .toHaveAttribute("aria-pressed", "true");
  const workHeading = page.getByRole("heading", { name: "Work", level: 1 }).element();
  // Switching tabs keeps the page mounted, so focus stays on the tab.
  await userEvent.click(workTabs.getByRole("button", { name: "Map" }));
  await expect
    .element(workTabs.getByRole("button", { name: "Map" }))
    .toHaveAttribute("aria-pressed", "true");
  await expect.element(workTabs.getByRole("button", { name: "Map" })).toHaveFocus();
  expect(page.getByRole("heading", { name: "Work", level: 1 }).element()).toBe(workHeading);
  await userEvent.click(workTabs.getByRole("button", { name: /^Pull requests/ }));
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/pull-requests"));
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
      page.getByRole("group", { name: "Work tabs" }).getByRole("button", { name: "Activity" }),
    )
    .toHaveAttribute("aria-pressed", "true");
});

it("disables every Work tab and reads no pull requests without orchestration reads", async () => {
  const thread = threadWithHistory("restricted-work", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([thread], {
    scopes: AuthStandardClientScopes.filter((scope) => scope !== AuthOrchestrationReadScope),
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
  const tabs = page.getByRole("group", { name: "Work tabs" });
  await expect
    .element(tabs.getByRole("button", { name: "Map" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(tabs.getByRole("button", { name: "Activity" }))
    .toHaveAttribute("aria-disabled", "true");
  await expect
    .element(tabs.getByRole("button", { name: "Pull requests", exact: true }))
    .toHaveAttribute("aria-disabled", "true");
  await expect.element(page.getByText("Work is unavailable on this connection.")).toBeVisible();
  expect(deniedRead).not.toHaveBeenCalled();
  expect(pullRequestReads.lists).not.toHaveBeenCalled();
  expect(pullRequestReads.refreshes).not.toHaveBeenCalled();
});
