import { createMemoryHistory } from "@tanstack/react-router";
import { WS_METHODS, type ThreadTimeline } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";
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

async function mountTools(threads: ReadonlyArray<FakeThread>) {
  const stack = new AsyncDisposableStack();
  try {
    const { innerWidth, innerHeight } = window;
    stack.defer(() => page.viewport(innerWidth, innerHeight));
    await page.viewport(1280, 800);
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
    stack.use(installFakeEnvironment(threads));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
    );
    await router.load();
    // AppRoot brings its own router.
    stack.use(await render(<AppRoot router={router} />, { router: false }));
    await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
    return { router, stack: stack.move() };
  } finally {
    await stack.disposeAsync();
  }
}

it("opens link tab results from the keyboard and switches the displayed time zone", async () => {
  const thread = threadWithHistory("links-frame", 1);
  const timestamp = "2026-12-08T18:27:00.000Z";
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.succeed([
      {
        url: "https://example.test/design",
        service: "Web",
        description: "Design reference",
        timestamp,
      },
    ]),
  );
  const { stack } = await mountTools([thread]);
  await using _app = stack;
  using consoleErrors = vi.spyOn(console, "error");
  await act(() => {
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "show", view: "links" });
    panel.dispatch({ type: "resize", width: 560 });
  });
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const tab = panel.getByRole("tab", { name: /^All / });
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByRole("cell", { name: /Design reference/ })).toBeVisible();
  const utc = panel.getByRole("button", { name: "Show times in UTC" });
  await expect.element(utc).toHaveAttribute("aria-pressed", "false");
  await utc.click();
  await expect.element(utc).toHaveAttribute("aria-pressed", "true");
  await expect.element(table.getByText("8 Dec 18:27")).toHaveAttribute("datetime", timestamp);
  await expect.element(table.getByRole("columnheader", { name: "Added (UTC)" })).toBeVisible();
  await utc.click();
  tab.element().focus();
  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect
    .element(panel.getByRole("tab", { name: "Tickets 0" }))
    .toHaveAttribute("aria-selected", "true");
  await expect
    .element(table.getByRole("cell", { name: /Design reference/ }))
    .not.toBeInTheDocument();
  expect(
    consoleErrors.mock.calls.some(
      (args) =>
        String(args[0]).includes("Invalid values for props") &&
        args.some((arg) => String(arg).includes("cancel")),
    ),
  ).toBe(false);
});

it("keeps link controls and rows within the host and groups references from messages", async () => {
  const source = threadWithHistory("links-source", 1);
  const url = "https://github.com/ExampleOrg/Long-Project-Name/pull/439";
  const inheritedUrl = "https://github.com/ExampleOrg/Long-Project-Name/pull/440";
  const thread = {
    ...threadWithHistory("compact-links", 1),
    worktreePath: "/repo/worktree",
    inheritedItems: source.items.map((item) =>
      item.type === "user_message"
        ? {
            ...item,
            text: `See BW-123, [file](/repo/worktree/src/components/LongFileName.tsx:13), ${url} and ${inheritedUrl}.`,
          }
        : item,
    ),
  };
  const marks = vi.fn(() =>
    Effect.succeed([
      { url, service: "GitHub", description: "", timestamp: "2026-12-08T18:27:00.000Z" },
    ]),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, marks);
  const { stack } = await mountTools([thread]);
  await using _app = stack;
  using consoleErrors = vi.spyOn(console, "error");
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const strip = panel.getByRole("group", { name: "Links controls" });
  const table = panel.getByRole("table", { name: "Thread links" });

  for (const width of [300, 364, 560]) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width }));
    await vi.waitFor(() => {
      const bounds = strip.element().getBoundingClientRect();
      expect(bounds.width).toBeCloseTo(width, 0);
      expect(strip.element().scrollWidth).toBeLessThanOrEqual(Math.ceil(bounds.width));
      expect(table.element().scrollWidth).toBeLessThanOrEqual(Math.ceil(bounds.width));
    });
    if (width === 560) {
      const title = table.getByRole("columnheader", { name: "Title" }).element();
      const linkHeading = table.getByRole("columnheader", { name: "Link", exact: true }).element();
      expect(title.getBoundingClientRect().width).toBeGreaterThan(
        linkHeading.getBoundingClientRect().width,
      );
    }
    const link = table.getByRole("link", { name: url }).element();
    expect(getComputedStyle(link).whiteSpace).toBe("nowrap");
    expect(link.querySelector("[title]")?.getAttribute("title")).toBe(url);
  }

  await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
  await vi.waitFor(() => {
    const width = strip.element().getBoundingClientRect().width;
    expect(width).toBeGreaterThan(640);
    expect(table.element().scrollWidth).toBeLessThanOrEqual(Math.ceil(width));
  });
  expect(getComputedStyle(table.getByRole("link", { name: url }).element()).whiteSpace).toBe(
    "nowrap",
  );

  await act(() => {
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "restore" });
    panel.dispatch({ type: "resize", width: 300 });
  });
  const selector = strip.getByRole("button", { name: /^Link types: All / });
  await selector.click();
  await page.getByRole("menuitemradio", { name: "Pull requests 2" }).click();
  await expect
    .element(table.getByRole("cell", { name: /ExampleOrg\/Long-Project-Name #439/ }))
    .toBeVisible();
  await expect.element(table.getByRole("link", { name: inheritedUrl })).toBeVisible();
  expect(table.getByRole("link", { name: url }).elements()).toHaveLength(1);
  const prs = strip.getByRole("button", { name: "Link types: Pull requests 2" });
  prs.element().focus();
  await userEvent.keyboard("{Enter}");
  await page.getByRole("menuitemradio", { name: "Tickets 1" }).click();
  await expect.element(table.getByText("BW-123")).toBeVisible();
  const tickets = strip.getByRole("button", { name: "Link types: Tickets 1" });
  tickets.element().focus();
  await userEvent.keyboard("{Enter}");
  await page.getByRole("menuitemradio", { name: "Files 1" }).click();
  const fileRow = table.getByRole("row", { name: /LongFileName/ });
  await expect
    .element(fileRow.getByRole("button", { name: "Copy path: LongFileName.tsx" }))
    .toBeVisible();
  expect(
    fileRow.element().querySelector('[title="src/components/LongFileName.tsx"]'),
  ).not.toBeNull();

  using clipboard = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
  await fileRow.getByRole("button", { name: "Copy path: LongFileName.tsx" }).click();
  await vi.waitFor(() =>
    expect(clipboard).toHaveBeenCalledWith("src/components/LongFileName.tsx:13"),
  );
  await fileRow.getByRole("button", { name: "Actions for LongFileName.tsx" }).click();
  await page.getByRole("menuitem", { name: "Copy absolute path" }).click();
  await vi.waitFor(() =>
    expect(clipboard).toHaveBeenCalledWith("/repo/worktree/src/components/LongFileName.tsx"),
  );

  await strip.getByRole("button", { name: "Filter links" }).click();
  const search = strip.getByRole("searchbox", { name: "Filter links" });
  await expect.element(search).toHaveFocus();
  await expect
    .element(strip.getByRole("button", { name: "Link types: Files 1" }))
    .not.toBeInTheDocument();
  expect(search.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
    table.element().getBoundingClientRect().top,
  );
  await search.fill("missing");
  await expect.element(panel.getByText("No links match.")).toBeVisible();
  expect(strip.getByRole("button", { name: "Close search" }).elements()).toHaveLength(0);
  const clear = strip.getByRole("button", { name: "Clear search" });
  expect(clear.elements()).toHaveLength(1);
  await clear.click();
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
  await userEvent.keyboard("{Escape}");
  await expect.element(strip.getByRole("button", { name: "Link types: Files 1" })).toBeVisible();

  const before = marks.mock.calls.length;
  await strip.getByRole("button", { name: "Links actions" }).click();
  await expect
    .element(page.getByRole("menuitemcheckbox", { name: "Show times in UTC" }))
    .toBeVisible();
  await expect.element(page.getByRole("menuitem", { name: "Copy shown links" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Refresh links" }).click();
  await vi.waitFor(() => expect(marks.mock.calls.length).toBeGreaterThan(before));
  expect(
    consoleErrors.mock.calls.some((args) => String(args[0]).includes("Invalid values for props")),
  ).toBe(false);
});

it("applies a Related reveal to the pinned Links panel for the current thread only", async () => {
  const first = threadWithHistory("first-links", 1);
  const next = threadWithHistory("next-links", 1);
  using _marks = answerRpc(WS_METHODS.threadMarksGet, ({ threadId }: { threadId: string }) =>
    Effect.succeed([
      {
        url: `https://example.test/${threadId}`,
        service: "Web",
        description: `Link for ${threadId}`,
        timestamp: "2026-12-08T18:27:00.000Z",
      },
    ]),
  );
  const { router, stack } = await mountTools([first, next]);
  await using _app = stack;
  await act(() => {
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "show", view: "links", section: "links:threads" });
    panel.dispatch({ type: "pin" });
  });
  const panel = page.getByRole("complementary", { name: "Side panel" });
  await expect
    .element(panel.getByText("Threads this one delegates to, forks or messages appear here."))
    .toBeVisible();

  await act(() => router.navigate({ to: `/${ENVIRONMENT_ID}/${next.id}` }));
  await expect
    .element(
      panel
        .getByRole("table", { name: "Thread links" })
        .getByRole("cell", { name: new RegExp(`Link for ${next.id}`) }),
    )
    .toBeVisible();
});

it("finds a delegated role and the model used in each run after the thread switches models", async () => {
  const thread = threadWithHistory("activity-frame", 1);
  const role = { delegateRole: "review" as const, branch: "review-branch" };
  const child = { ...threadWithHistory("review-child", 1), shell: role };
  const startedAt = Date.parse("2026-12-08T00:00:00Z");
  const timeline: ThreadTimeline = {
    threadId: thread.id,
    lanes: [
      { threadId: thread.id, title: thread.title, relation: "self", parent: null, depth: 0 },
      { threadId: child.id, title: child.title, relation: "delegate", parent: 0, depth: 1 },
    ],
    models: ["first-model", "second-model"],
    runs: [
      {
        lane: 1,
        ordinal: 1,
        status: "completed",
        model: 0,
        startedAt,
        queuedMs: 0,
        durationMs: 1000,
      },
      {
        lane: 1,
        ordinal: 2,
        status: "completed",
        model: 1,
        startedAt: startedAt + 2000,
        queuedMs: 0,
        durationMs: 1000,
      },
    ],
    totals: {
      runs: 2,
      firstStartedAt: startedAt,
      lastCompletedAt: startedAt + 3000,
      finishedMs: 2000,
      finishedMsByModel: [],
    },
  };
  using _timeline = answerRpc(WS_METHODS.threadTimelineGet, () => Effect.succeed(timeline));
  const { stack } = await mountTools([thread, child]);
  await using _app = stack;
  await act(() => {
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "show", view: "work-map", section: "work-map:activity" });
    panel.dispatch({ type: "resize", width: 560 });
  });
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const chart = panel.getByRole("table", { name: "Thread activity" });
  const first = chart.getByRole("row", { name: /Delegate review first-model/ });
  const second = chart.getByRole("row", { name: /Delegate review second-model/ });
  await expect.element(first).toBeVisible();
  await expect.element(second).toBeVisible();
  const roleHeading = chart.getByRole("columnheader", { name: "Role" }).element();
  expect(roleHeading.getBoundingClientRect().width).toBeLessThan(90);
  const search = panel.getByRole("searchbox", { name: "Search runs" });
  await search.fill("review second-model");
  await expect.element(first).not.toBeInTheDocument();
  await expect.element(second).toBeVisible();
  search.element().focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(first).toBeVisible();

  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 300 }));
  await expect.element(panel.getByRole("button", { name: "Activity actions" })).toBeVisible();
  await expect.element(panel.getByRole("button", { name: "Search runs" })).toBeVisible();
  const strip = panel.getByRole("group", { name: "Activity controls" });
  expect(chart.element().scrollWidth).toBeLessThanOrEqual(strip.element().clientWidth);
  const run = chart.getByRole("link", { name: child.title }).first().element();
  expect(getComputedStyle(run).whiteSpace).toBe("nowrap");
  const timelineCell = first.element().querySelector("td:nth-last-child(2)")!;
  const narrowTimelineWidth = timelineCell.getBoundingClientRect().width;

  await act(() => useToolSidebarStore.getState().dispatch({ type: "maximize" }));
  await vi.waitFor(() =>
    expect(timelineCell.getBoundingClientRect().width).toBeGreaterThan(narrowTimelineWidth * 2),
  );
  expect(
    timelineCell.getBoundingClientRect().width / chart.element().getBoundingClientRect().width,
  ).toBeGreaterThan(0.5);

  await panel.getByRole("button", { name: "Show times in UTC" }).click();
  const bar = timelineCell.querySelector("[data-run]")!;
  await userEvent.hover(bar);
  await expect.element(page.getByText("Started 8 Dec 00:00 UTC", { exact: true })).toBeVisible();

  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  const linksUtc = panel.getByRole("button", { name: "Show times in UTC" });
  await expect.element(linksUtc).toHaveAttribute("aria-pressed", "true");
  await linksUtc.click();
});
