import { scopeThreadRef } from "@weave/client-runtime/environment";
import { selectActiveRightPanelSurface, useRightPanelStore } from "~/rightPanelStore";
import { createMemoryHistory } from "@tanstack/react-router";
import {
  LinksError,
  WS_METHODS,
  type LinksSearchInput,
  type ThreadTimeline,
} from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { orchestrationEnvironment } from "~/state/orchestration";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";
import {
  answerRpc,
  emitThreadShell,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

async function mountTools(
  threads: ReadonlyArray<FakeThread>,
  options?: Parameters<typeof installFakeEnvironment>[1],
) {
  const stack = new AsyncDisposableStack();
  try {
    const { innerWidth, innerHeight } = window;
    stack.defer(() => page.viewport(innerWidth, innerHeight));
    await page.viewport(1280, 800);
    useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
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
    stack.use(await render(<AppRoot router={router} />, { router: false }));
    await expect.element(page.getByRole("tab", { name: "Main chat" })).toBeVisible();
    return { router, stack: stack.move() };
  } finally {
    await stack.disposeAsync();
  }
}

function expectLinkRowGeometry(row: Element, menu: Element, width: number) {
  const bounds = row.getBoundingClientRect();
  const title = row.querySelector('[data-column="title"]')!.getBoundingClientRect();
  const state = row.querySelector('[data-column="state"]')!.getBoundingClientRect();
  expect(bounds.width).toBeCloseTo(width, 0);
  expect(title.width).toBeGreaterThan(width * (width < 340 ? 0.2 : 0.3));
  expect(state.width).toBeGreaterThan(0);
  expect(state.left).toBeCloseTo(title.right, 0);
  expect(bounds.right - menu.getBoundingClientRect().right).toBeLessThan(20);
  expect(menu.getBoundingClientRect().right).toBeLessThan(bounds.right);
}

it("reads Links from the index a page at a time, with annotations, scope, kind and sources", async () => {
  const thread = threadWithHistory("indexed-links", 1);
  const source = threadWithHistory("link-source", 1);
  const name = "Design doc for the next rendering pipeline and migration";
  const title = "The agreed design for migrating long-running jobs to the new renderer";
  const entry = (key: string, target: string, label: string, lastSeenAt: string) => ({
    key,
    kind: "web" as const,
    target,
    label,
    firstSeenAt: lastSeenAt,
    lastSeenAt,
    occurrenceCount: 2,
    threadCount: 1,
    latest: {
      threadId: thread.id,
      threadTitle: thread.title,
      messageId: `message-${key}`,
      runId: null,
      role: "assistant" as const,
      occurredAt: lastSeenAt,
    },
  });
  const searches: Array<{ readonly scope: { readonly _tag: string }; readonly kinds?: unknown }> =
    [];
  using _search = answerRpc(
    WS_METHODS.linksSearch,
    (input: { scope: { _tag: string }; kinds?: unknown; cursor?: string }) =>
      Effect.sync(() => {
        searches.push(input);
        return input.cursor === "page-2"
          ? {
              entries: [
                entry("c", "https://example.test/c", "example.test/c", "2026-12-01T00:00:00.000Z"),
              ],
              nextCursor: null,
              indexing: false,
            }
          : {
              entries: [
                entry("a", "https://example.test/a", "example.test/a", "2026-12-08T00:00:00.000Z"),
                entry("b", "https://example.test/b", "example.test/b", "2026-12-05T00:00:00.000Z"),
              ],
              nextCursor: "page-2",
              indexing: true,
            };
      }),
  );
  const marks = vi.fn((_input: { threadId: string; supplementalOnly?: boolean }) =>
    Effect.succeed([
      {
        url: "https://example.test/a",
        name,
        service: "Web",
        description: title,
        timestamp: "2026-12-08T00:00:00.000Z",
      },
    ]),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, marks);
  using _sources = answerRpc(WS_METHODS.linksOccurrences, () =>
    Effect.succeed({
      occurrences: [
        {
          source: {
            threadId: source.id,
            threadTitle: "Where it was said",
            messageId: "message-a",
            runId: null,
            role: "user",
            occurredAt: "2026-12-08T00:00:00.000Z",
          },
        },
      ],
      nextCursor: null,
      indexing: false,
    }),
  );
  const { stack, router } = await mountTools([thread, source], { linksIndex: true });
  await using _app = stack;
  await act(() => {
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "show", view: "links", section: "links:links" });
    panel.dispatch({ type: "resize", width: 560 });
  });
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const table = panel.getByRole("table", { name: "Thread links" });
  // The thread's annotation names the indexed link.
  await expect.element(table.getByRole("link", { name })).toBeVisible();
  await expect.element(table.getByRole("cell", { name: title })).toBeVisible();
  await expect
    .element(panel.getByText("Still indexing older messages, so some links may be missing."))
    .toBeVisible();
  // The next page loads as the end of the list comes into view.
  await expect.element(table.getByRole("link", { name: "example.test/c" })).toBeVisible();
  expect(searches[0]).toMatchObject({ scope: { _tag: "thread" }, order: "newest" });
  expect(marks.mock.calls.every(([input]) => input.supplementalOnly === true)).toBe(true);

  await userEvent.click(panel.getByRole("tab", { name: "All threads" }));
  await vi.waitFor(() => expect(searches.at(-1)).toMatchObject({ scope: { _tag: "all" } }));
  await userEvent.click(panel.getByRole("button", { name: "Link filters" }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Files" }));
  await vi.waitFor(() =>
    expect(searches.at(-1)).toMatchObject({ scope: { _tag: "all" }, kinds: ["file"] }),
  );
  await userEvent.keyboard("{Escape}");
  const everyThread = panel.getByRole("table", { name: "Links in all threads" });
  const row = everyThread.getByRole("row").filter({ has: page.getByRole("link", { name }) });
  const menu = row.getByRole("button", { name: `Actions for ${name}` });
  for (const width of [450, 340]) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width }));
    await vi.waitFor(() => expectLinkRowGeometry(row.element(), menu.element(), width));
  }
  await userEvent.click(
    everyThread.getByRole("button", { name: "Show sources: 2 mentions" }).first(),
  );
  const link = everyThread
    .getByRole("list", { name: "Sources" })
    .getByRole("link", { name: "Where it was said" });
  await expect.element(link).toBeVisible();
  await userEvent.click(link);
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`);
  expect(
    selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      scopeThreadRef(ENVIRONMENT_ID, thread.id),
    ),
  ).toMatchObject({
    kind: "related-thread",
    threadRef: scopeThreadRef(ENVIRONMENT_ID, source.id),
  });
});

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
    panel.dispatch({ type: "show", view: "links", section: "links:links" });
    panel.dispatch({ type: "resize", width: 560 });
  });
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const tab = panel.getByRole("tab", { name: /^All / });
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByRole("cell", { name: /Design reference/ })).toBeVisible();
  const utc = panel.getByRole("button", { name: "Show times in UTC" });
  await expect.element(utc).toHaveAttribute("aria-pressed", "false");
  expect(getComputedStyle(utc.element()).borderTopColor).toBe("rgba(0, 0, 0, 0)");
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
  const title = "Preserve file links across long nested paths and inherited conversations";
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
      { url, service: "GitHub", description: title, timestamp: "2026-12-08T18:27:00.000Z" },
    ]),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, marks);
  const { stack } = await mountTools([thread]);
  await using _app = stack;
  using consoleErrors = vi.spyOn(console, "error");
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "links", section: "links:links" }),
  );
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const strip = panel.getByRole("group", { name: "Links controls" });
  const table = panel.getByRole("table", { name: "Thread links" });

  const row = table.getByRole("row").filter({ has: page.getByRole("link", { name: url }) });
  const menu = row.getByRole("button", { name: `Actions for ${url}` });
  for (const width of [280, 340, 450, 560]) {
    await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width }));
    await vi.waitFor(() => {
      const bounds = strip.element().getBoundingClientRect();
      expect(bounds.width).toBeCloseTo(width, 0);
      expect(strip.element().scrollWidth).toBeLessThanOrEqual(Math.ceil(bounds.width));
      expect(table.element().scrollWidth).toBeLessThanOrEqual(Math.ceil(bounds.width));
    });
    // Even the narrowest panel leaves Links room for the field, capped at 240px.
    // The field fills free room up to 240px, or the magnifier stands in for it.
    await vi.waitFor(() => {
      const lens = strip.getByRole("button", { name: "Filter links" }).element();
      const field = strip.getByRole("searchbox", { name: "Filter links" }).query();
      if (!field) {
        expect(lens).toHaveAttribute("aria-expanded", "false");
        expect(lens.parentElement!.getBoundingClientRect().width).toBeLessThan(120);
        return;
      }
      const bounds = document
        .getElementById(lens.getAttribute("aria-controls")!)!
        .getBoundingClientRect();
      expect(field.getBoundingClientRect().right).toBeLessThanOrEqual(bounds.right);
      expect(bounds.width).toBeGreaterThanOrEqual(120);
      expect(bounds.width).toBeLessThanOrEqual(240);
      expect(lens).toHaveAttribute("tabindex", "-1");
      expect(lens.getBoundingClientRect().right).toBeGreaterThan(bounds.right - 2);
    });
    if (width === 560) {
      const title = table.getByRole("columnheader", { name: "Title" }).element();
      const linkHeading = table.getByRole("columnheader", { name: "Link", exact: true }).element();
      expect(title.getBoundingClientRect().width).toBeGreaterThan(
        linkHeading.getBoundingClientRect().width,
      );
    } else {
      await vi.waitFor(() => expectLinkRowGeometry(row.element(), menu.element(), width));
    }
    if (width === 280) {
      const titleContent = row.getByText(title, { exact: true }).element();
      expect(titleContent.getBoundingClientRect().height).toBeGreaterThan(
        parseFloat(getComputedStyle(titleContent).lineHeight),
      );
      expect(titleContent.scrollWidth).toBeLessThanOrEqual(titleContent.clientWidth);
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
  await expect.element(table.getByRole("cell", { name: title })).toBeVisible();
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

  const lens = strip.getByRole("button", { name: "Filter links" }).element();
  const kinds = strip.getByRole("button", { name: "Link types: Files 1" }).element();
  const layout = () =>
    [lens, kinds, strip.element()].map((node) => node.getBoundingClientRect().toJSON());
  const closed = layout();
  await userEvent.click(lens);
  const search = strip.getByRole("searchbox", { name: "Filter links" });
  await expect.element(search).toHaveFocus();
  await search.fill("missing");
  await expect.element(panel.getByText("No links match.")).toBeVisible();
  expect(layout()).toEqual(closed);
  const clear = strip.getByRole("button", { name: "Clear search" });
  expect(clear.elements()).toHaveLength(1);
  await clear.click();
  await expect.element(search).toHaveValue("");
  await expect.element(search).toHaveFocus();
  expect(layout()).toEqual(closed);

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
  // At the narrowest width the summary leaves no room for a field, so the magnifier opens one over it.
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 280 }));
  await vi.waitFor(() => expect(search.query()).toBeNull());
  const lens = strip.getByRole("button", { name: "Search runs" }).element();
  const summary = strip.getByText(/^Wall/).element();
  const layout = () =>
    [lens, summary, strip.element()]
      .map((node) => node.getBoundingClientRect().toJSON())
      .concat(chart.element().getBoundingClientRect().top);
  let settled = "";
  await vi.waitFor(() => {
    const now = JSON.stringify(layout());
    const same = now === settled;
    settled = now;
    expect(same).toBe(true);
  });
  const closed = layout();
  await userEvent.click(lens);
  await expect.element(search).toHaveFocus();
  expect(lens).toHaveAttribute("aria-expanded", "true");
  await expect.element(lens).toHaveAccessibleName("Close search");
  expect(layout()).toEqual(closed);
  const overlay = document.getElementById(lens.getAttribute("aria-controls")!)!;
  const bounds = overlay.getBoundingClientRect();
  const lensBounds = lens.getBoundingClientRect();
  const stripStart = strip.element().getBoundingClientRect().left + 8;
  expect(bounds.right).toBeCloseTo(lensBounds.right, 0);
  expect(bounds.left).toBeCloseTo(Math.max(stripStart, lensBounds.right - 240), 0);
  expect(bounds.left).toBeLessThan(summary.getBoundingClientRect().right);
  expect(bounds.bottom).toBeLessThanOrEqual(chart.element().getBoundingClientRect().top);

  // Escape and a press elsewhere close the overlay but keep the query, which the magnifier shows.
  await userEvent.keyboard("second");
  await expect.element(first).not.toBeInTheDocument();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(lens).toHaveFocus();
  await expect.element(lens).toHaveAccessibleName("Search runs: “second”");
  expect(lens).toHaveAttribute("aria-expanded", "false");
  expect(useToolSidebarStore.getState().open).toBe(true);
  await expect.element(first).not.toBeInTheDocument();
  expect(layout()).toEqual(closed);
  await userEvent.keyboard("{Enter}");
  await expect.element(search).toHaveValue("second");
  await expect.element(search).toHaveFocus();
  const chartBounds = chart.element().getBoundingClientRect();
  await userEvent.click(chart, { position: { x: 16, y: chartBounds.height - 2 } });
  await expect.element(search).not.toBeInTheDocument();
  await expect.element(lens).toHaveAccessibleName("Search runs: “second”");
  await userEvent.click(lens);
  await strip.getByRole("button", { name: "Clear search" }).click();
  await expect.element(search).toHaveFocus();
  await expect.element(first).toBeVisible();
  await userEvent.click(lens);
  await expect.element(lens).toHaveAccessibleName("Search runs");
  await expect.element(lens).toHaveFocus();
  expect(layout()).toEqual(closed);

  await userEvent.click(lens);
  await expect.element(search).toHaveFocus();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 640 }));
  await vi.waitFor(() => expect(lens.hasAttribute("aria-expanded")).toBe(false));
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 280 }));
  await vi.waitFor(() => expect(lens.getAttribute("aria-expanded")).toBe("false"));
  await expect.element(search).not.toBeInTheDocument();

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

  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "links", section: "links:links" }),
  );
  const linksUtc = panel.getByRole("button", { name: "Show times in UTC" });
  await expect.element(linksUtc).toHaveAttribute("aria-pressed", "true");
  await linksUtc.click();
});

function indexedEntry(
  threadId: string,
  key: string,
  target: string,
  options: {
    readonly kind?: "web" | "github" | "linear" | "file";
    readonly label?: string;
    readonly file?: { panelPath: string; basename: string };
    readonly at?: string;
  } = {},
) {
  const at = options.at ?? "2026-12-08T00:00:00.000Z";
  return {
    key,
    kind: options.kind ?? ("web" as const),
    target,
    label: options.label ?? target.replace(/^https:\/\//u, ""),
    ...(options.file ? { file: { ...options.file, ranges: [] } } : {}),
    firstSeenAt: at,
    lastSeenAt: at,
    occurrenceCount: 1,
    threadCount: 1,
    latest: {
      threadId,
      threadTitle: `Thread ${threadId}`,
      messageId: `message-${key}`,
      runId: null,
      role: "assistant" as const,
      occurredAt: at,
    },
  };
}

async function showIndexedLinks() {
  await act(() => {
    const panel = useToolSidebarStore.getState();
    panel.dispatch({ type: "show", view: "links", section: "links:links" });
    panel.dispatch({ type: "resize", width: 560 });
  });
  return page.getByRole("complementary", { name: "Side panel" });
}

it("reads the next page of links only near the end, and restarts later pages after a refresh", async () => {
  const thread = threadWithHistory("indexed-paging", 1);
  let snapshot = 1;
  const cursors: Array<string | undefined> = [];
  using _search = answerRpc(WS_METHODS.linksSearch, (input: { cursor?: string }) =>
    Effect.sync(() => {
      cursors.push(input.cursor);
      return input.cursor
        ? {
            entries: [indexedEntry(thread.id, "late", "https://example.test/late")],
            nextCursor: null,
            indexing: false,
          }
        : {
            entries: Array.from({ length: 80 }, (_, index) =>
              indexedEntry(thread.id, `e${index}`, `https://example.test/e${index}`),
            ),
            nextCursor: `page-2@${snapshot}`,
            indexing: false,
          };
    }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByRole("link", { name: "example.test/e0" })).toBeVisible();
  const more = table.getByRole("button", { name: "Load more links" });
  await expect.element(more).toBeInTheDocument();
  expect(cursors.filter(Boolean)).toEqual([]);

  more.element().scrollIntoView();
  await expect.element(table.getByRole("link", { name: "example.test/late" })).toBeVisible();
  expect(new Set(cursors.filter(Boolean))).toEqual(new Set(["page-2@1"]));

  snapshot = 2;
  const beforeRefresh = cursors.length;
  await userEvent.click(panel.getByRole("button", { name: "Refresh links" }));
  // The end of the list is still in view, so the next page loads again under the new snapshot.
  await vi.waitFor(() => expect(cursors.slice(beforeRefresh)).toContain("page-2@2"));
  const afterRefresh = cursors.slice(beforeRefresh);
  expect(afterRefresh.slice(afterRefresh.indexOf("page-2@2"))).not.toContain("page-2@1");
  await expect.element(table.getByRole("link", { name: "example.test/late" })).toBeVisible();
});

it("searches links again while the index catches up and after the thread's next run", async () => {
  const thread = threadWithHistory("indexed-refresh", 1);
  let indexing = true;
  let searches = 0;
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.sync(() => {
      searches++;
      return {
        entries: [indexedEntry(thread.id, "a", "https://example.test/a")],
        nextCursor: null,
        indexing,
      };
    }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  const banner = panel.getByText("Still indexing older messages, so some links may be missing.");
  await expect.element(banner).toBeVisible();
  indexing = false;
  await expect.element(banner, { timeout: 6_000 }).not.toBeInTheDocument();
  const before = searches;
  await emitThreadShell(threadWithHistory("indexed-refresh", 2));
  await vi.waitFor(() => expect(searches).toBeGreaterThan(before));
});

it("lists a pull request once and keeps annotated links the index does not return", async () => {
  const pr = "https://github.com/acme/render/pull/42";
  const thread = {
    ...threadWithHistory("indexed-dedupe", 1),
    shell: {
      pullRequests: [
        {
          host: "github.com",
          repository: "acme/render",
          number: 42,
          url: pr,
          source: "manual" as const,
          linkedAt: "2026-12-01T00:00:00.000Z",
          snapshot: null,
          stack: null,
        },
      ],
    },
  };
  using _search = answerRpc(WS_METHODS.linksSearch, (input: { query?: string; cursor?: string }) =>
    Effect.sync(() => {
      const all = input.cursor
        ? [indexedEntry(thread.id, "only", "https://example.test/only")]
        : [
            indexedEntry(thread.id, "pr", pr, { kind: "github", label: "acme/render#42" }),
            indexedEntry(thread.id, "a", "https://example.test/a"),
          ];
      return {
        entries: all.filter((entry) => !input.query || entry.target.includes(input.query)),
        nextCursor: input.cursor || input.query ? null : "page-2",
        indexing: false,
      };
    }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.succeed([
      {
        url: "https://example.test/a",
        name: "Design doc",
        service: "Web",
        description: "",
        timestamp: "",
      },
      {
        url: "https://example.test/only",
        name: "Runbook",
        service: "Web",
        description: "",
        timestamp: "",
      },
    ]),
  );
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByRole("link", { name: "Design doc" })).toBeVisible();
  await expect.element(table.getByRole("link", { name: "Runbook" })).toBeVisible();
  // The short first page leaves the next one in view, so it loads without a click.
  await expect
    .element(table.getByRole("button", { name: "Load more links" }))
    .not.toBeInTheDocument();
  await expect.element(table.getByText("Loading more links…")).not.toBeInTheDocument();
  await vi.waitFor(() =>
    expect(table.element().querySelectorAll('a[href="https://example.test/only"]')).toHaveLength(1),
  );
  expect(table.element().querySelectorAll(`a[href="${pr}"]`)).toHaveLength(1);

  await userEvent.fill(panel.getByRole("searchbox", { name: "Search links" }), "Design doc");
  await expect.element(table.getByRole("link", { name: "Design doc" })).toBeVisible();
  await expect.element(table.getByRole("link", { name: "Runbook" })).not.toBeInTheDocument();
});

it("starts a link's sources again when the filter changes", async () => {
  const thread = threadWithHistory("indexed-sources", 1);
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.succeed({
      entries: [indexedEntry(thread.id, "a", "https://example.test/a")],
      nextCursor: null,
      indexing: false,
    }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const requests: Array<{ scope: { _tag: string }; cursor?: string }> = [];
  using _sources = answerRpc(
    WS_METHODS.linksOccurrences,
    (input: { scope: { _tag: string }; cursor?: string }) =>
      Effect.sync(() => {
        requests.push(input);
        return {
          occurrences: [
            {
              source: {
                threadId: thread.id,
                threadTitle: input.cursor ? "Second page" : "First page",
                messageId: input.cursor ? "message-2" : "message-1",
                runId: null,
                role: "user",
                occurredAt: "2026-12-08T00:00:00.000Z",
              },
            },
          ],
          nextCursor: input.cursor ? null : `sources-2:${input.scope._tag}`,
          indexing: false,
        };
      }),
  );
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  await userEvent.click(panel.getByRole("button", { name: /^Show sources/ }));
  await userEvent.click(panel.getByRole("button", { name: "More sources" }));
  await expect.element(panel.getByRole("link", { name: "Second page" })).toBeVisible();
  await userEvent.click(panel.getByRole("tab", { name: "All threads" }));
  await vi.waitFor(() => expect(requests.at(-1)?.scope._tag).toBe("all"));
  expect(
    new Set(requests.filter((input) => input.scope._tag === "all").map((input) => input.cursor)),
  ).toEqual(new Set([undefined]));
});

it("shows a link nobody named once, across the room of its missing title", async () => {
  const thread = threadWithHistory("unnamed-link", 1);
  const target = "https://example.test/build/guide";
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.succeed({
      entries: [indexedEntry(thread.id, "guide", target, { kind: "web", label: target })],
      nextCursor: null,
      indexing: false,
    }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 340 }));
  const link = panel.getByRole("link", { name: "example.test/build/guide" });
  await expect.element(link).toHaveAttribute("href", target);
  const row = link.element().closest("tr")!;
  const cell = link.element().closest("td")!.getBoundingClientRect();
  const state = row.querySelector('[data-column="state"]')!.getBoundingClientRect();
  expect(row.textContent!.split("example.test")).toHaveLength(2);
  expect(cell.width).toBeGreaterThan(340 * 0.45);
  expect(state.left).toBeCloseTo(cell.right, 0);
  // Whole, not cut to its two ends.
  expect(link.element().querySelector("[data-overflow]")).toBeNull();

  // Narrower, the scope tabs fold into a menu.
  await act(() => useToolSidebarStore.getState().dispatch({ type: "resize", width: 560 }));
  await userEvent.click(panel.getByRole("tab", { name: "All threads" }));
  const everyThread = panel.getByRole("table", { name: "Links in all threads" });
  await vi.waitFor(() =>
    expect(everyThread.getByRole("row").nth(1).element().textContent).toContain(thread.title),
  );
});

it("gives a delegated thread without a role the room of its missing title", async () => {
  const thread = threadWithHistory("delegating", 1);
  const plain = { ...threadWithHistory("plain-child", 1), subagentOf: thread.id };
  const reviewer = {
    ...threadWithHistory("review-child", 1),
    subagentOf: thread.id,
    shell: { delegateRole: "review" as const, branch: "review-branch" },
  };
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack } = await mountTools([thread, plain, reviewer]);
  await using _app = stack;
  const panel = await showIndexedLinks();
  const cellOf = (title: string) =>
    panel.getByRole("link", { name: title, exact: true }).element().closest("td")!;
  await expect.element(panel.getByRole("link", { name: plain.title, exact: true })).toBeVisible();
  expect(cellOf(plain.title).colSpan).toBe(2);
  expect(cellOf(reviewer.title).colSpan).toBe(1);
  expect(cellOf(reviewer.title).nextElementSibling!.textContent).toBe("review");
});

it("opens another thread's file through its source thread", async () => {
  const thread = threadWithHistory("indexed-files", 1);
  const source = threadWithHistory("file-source", 1);
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.succeed({
      entries: [
        indexedEntry(source.id, "file", "src/other.ts", {
          kind: "file",
          label: "other.ts:12",
          file: { panelPath: "src/other.ts", basename: "other.ts" },
        }),
        indexedEntry(source.id, "named-file", "src/entry.ts", {
          kind: "file",
          label: "Where it starts",
          file: { panelPath: "src/entry.ts", basename: "entry.ts" },
        }),
      ],
      nextCursor: null,
      indexing: false,
    }),
  );
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
    Effect.succeed({ entries: [{ kind: "file" as const }] }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack, router } = await mountTools([thread, source], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  await userEvent.click(panel.getByRole("tab", { name: "All threads" }));
  const table = panel.getByRole("table", { name: "Links in all threads" });
  await vi.waitFor(() =>
    expect(table.getByRole("row", { name: /other\.ts/ }).element().textContent).toContain(
      "src/other.ts",
    ),
  );
  const named = table.getByRole("row", { name: /entry\.ts/ }).element().textContent;
  expect(named).toContain("src/entry.ts");
  expect(named).toContain("Where it starts");
  const search = panel.getByRole("searchbox", { name: "Search links" });
  await userEvent.fill(search, "other");
  await userEvent.click(table.getByRole("link", { name: "other.ts" }));
  await expect.element(page.getByRole("tab", { name: "other.ts", exact: true })).toBeVisible();
  expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${source.id}`);
  expect(
    selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      scopeThreadRef(ENVIRONMENT_ID, source.id),
    ),
  ).toMatchObject({ kind: "file", relativePath: "src/other.ts" });
  await act(() => router.history.back());
  await expect.element(search).toHaveValue("other");
  await expect.element(table.getByRole("link", { name: "other.ts" })).toBeVisible();
});

it("returns to the same place in Links after a file opened from it", async () => {
  const thread = threadWithHistory("links-return", 1);
  const source = threadWithHistory("links-return-source", 1);
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.succeed({
      entries: Array.from({ length: 80 }, (_, index) =>
        indexedEntry(source.id, `file-${index}`, `src/file-${index}.ts`, {
          kind: "file",
          label: `file-${index}.ts`,
          file: { panelPath: `src/file-${index}.ts`, basename: `file-${index}.ts` },
        }),
      ),
      nextCursor: null,
      indexing: false,
    }),
  );
  using _metadata = answerRpc(WS_METHODS.filesystemGetMetadata, () =>
    Effect.succeed({ entries: [{ kind: "file" as const }] }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack, router } = await mountTools([thread, source], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  await userEvent.click(panel.getByRole("tab", { name: "All threads" }));
  const link = panel.getByRole("link", { name: "file-40.ts", exact: true });
  await expect.element(link).toBeInTheDocument();
  link.element().scrollIntoView({ block: "center" });
  await expect.element(link).toBeInViewport();
  const top = link.element().getBoundingClientRect().top;
  await userEvent.click(link);
  await expect.element(page.getByRole("tab", { name: "file-40.ts", exact: true })).toBeVisible();
  await act(() => router.history.back());
  await expect.element(link).toBeInViewport();
  expect(Math.abs(link.element().getBoundingClientRect().top - top)).toBeLessThan(2);
});

it("starts a link's sources from a fresh first page after its next page expires", async () => {
  const thread = threadWithHistory("indexed-sources-expired", 1);
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.succeed({
      entries: [indexedEntry(thread.id, "a", "https://example.test/a")],
      nextCursor: null,
      indexing: false,
    }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  let snapshot = 1;
  let failRefresh = false;
  const cursors: Array<string | undefined> = [];
  using _sources = answerRpc(WS_METHODS.linksOccurrences, (input: { cursor?: string }) => {
    if (failRefresh && input.cursor === undefined)
      return Effect.fail(new LinksError({ reason: "query" }));
    cursors.push(input.cursor);
    if (input.cursor !== undefined && input.cursor !== `sources-2@${snapshot}`)
      return Effect.fail(new LinksError({ reason: "invalid-cursor" }));
    return Effect.succeed({
      occurrences: [
        {
          source: {
            threadId: thread.id,
            threadTitle: input.cursor ? "Second page" : `First page ${snapshot}`,
            messageId: input.cursor ? "message-2" : "message-1",
            runId: null,
            role: "user",
            occurredAt: "2026-12-08T00:00:00.000Z",
          },
        },
      ],
      nextCursor: input.cursor ? null : `sources-2@${snapshot}`,
      indexing: false,
    });
  });
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  await userEvent.click(panel.getByRole("button", { name: /^Show sources/ }));
  await expect.element(panel.getByRole("link", { name: "First page 1" })).toBeVisible();
  snapshot = 2;
  await userEvent.click(panel.getByRole("button", { name: "More sources" }));
  failRefresh = true;
  await userEvent.click(panel.getByRole("button", { name: "Start again" }));
  const sources = panel.getByRole("list", { name: "Sources" });
  const error = sources.getByRole("alert");
  await expect.element(error.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect.element(panel.getByRole("button", { name: "More sources" })).not.toBeInTheDocument();
  failRefresh = false;
  await userEvent.click(error.getByRole("button", { name: "Retry" }));
  await expect.element(panel.getByRole("link", { name: "First page 2" })).toBeVisible();
  const afterRestart = cursors.length;
  await userEvent.click(panel.getByRole("button", { name: "More sources" }));
  await expect.element(panel.getByRole("link", { name: "Second page" })).toBeVisible();
  expect(new Set(cursors.slice(afterRestart))).toEqual(new Set(["sources-2@2"]));
});

it("offers Retry when refreshing a loaded second page of links fails", async () => {
  const thread = threadWithHistory("indexed-later-refresh", 1);
  let later: LinksSearchInput | undefined;
  let fail = false;
  using _search = answerRpc(WS_METHODS.linksSearch, (input: LinksSearchInput) => {
    if (input.cursor) {
      later = input;
      if (fail) return Effect.fail(new LinksError({ reason: "query" }));
    }
    const key = input.cursor ? "second" : "first";
    return Effect.succeed({
      entries: [indexedEntry(thread.id, key, `https://example.test/${key}`)],
      nextCursor: input.cursor ? null : "page-2",
      indexing: false,
    });
  });
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  const row = panel.getByRole("link", { name: "example.test/second" });
  await expect.element(row).toBeVisible();
  if (!later) throw new Error("Expected the second page request");
  const query = orchestrationEnvironment.linksSearch({
    environmentId: ENVIRONMENT_ID,
    input: later,
  });
  fail = true;
  await act(() => appAtomRegistry.refresh(query));
  const retry = panel.getByRole("alert").getByRole("button", { name: "Retry" });
  await expect.element(retry).toBeVisible();
  fail = false;
  await userEvent.click(retry);
  await expect.element(retry).not.toBeInTheDocument();
  await expect.element(row).toBeVisible();
});

it("keeps a failed link search from reading on with its old cursor or retrying by itself", async () => {
  const thread = threadWithHistory("indexed-failed-refresh", 1);
  let failing = false;
  const cursors: Array<string | undefined> = [];
  using _search = answerRpc(WS_METHODS.linksSearch, (input: { cursor?: string }) => {
    cursors.push(input.cursor);
    if (failing) return Effect.fail(new LinksError({ reason: "query" }));
    return Effect.succeed(
      input.cursor
        ? {
            entries: [indexedEntry(thread.id, "late", "https://example.test/late")],
            nextCursor: null,
            indexing: false,
          }
        : {
            entries: [indexedEntry(thread.id, "a", "https://example.test/a")],
            nextCursor: "page-2",
            indexing: true,
          },
    );
  });
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByRole("link", { name: "example.test/late" })).toBeVisible();
  using _timers = fakeTimers();

  failing = true;
  const beforeRefresh = cursors.length;
  await userEvent.click(panel.getByRole("button", { name: "Refresh links" }));
  await expect.element(panel.getByRole("alert").getByText(/Could not search links/)).toBeVisible();
  expect(table.getByRole("button", { name: "Load more links" }).query()).toBeNull();
  expect(table.getByText("Loading more links…").query()).toBeNull();
  expect(
    panel.getByText("Still indexing older messages, so some links may be missing.").query(),
  ).toBeNull();
  const afterFailure = cursors.length;
  await vi.advanceTimersByTimeAsync(10_000);
  expect(cursors.length).toBe(afterFailure);
  expect(cursors.slice(beforeRefresh)).not.toContain("page-2");
});

it("files an annotated link under its service's kind by its host", async () => {
  const thread = threadWithHistory("indexed-annotated-kind", 1);
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.succeed({ entries: [], nextCursor: null, indexing: false }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.succeed([
      {
        url: "https://linear.app/acme/issue/ACM-1",
        name: "Roadmap issue",
        service: "Mark",
        description: "",
        timestamp: "",
      },
      {
        url: "https://example.test/doc",
        name: "Design doc",
        service: "Mark",
        description: "",
        timestamp: "",
      },
    ]),
  );
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByRole("link", { name: "Roadmap issue" })).toBeVisible();

  await userEvent.click(panel.getByRole("button", { name: "Link filters" }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Other web links" }));
  await expect.element(table.getByRole("link", { name: "Design doc" })).toBeVisible();
  await expect.element(table.getByRole("link", { name: "Roadmap issue" })).not.toBeInTheDocument();
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Other web links" }));
  await userEvent.click(page.getByRole("menuitemcheckbox", { name: "Linear" }));
  await expect.element(table.getByRole("link", { name: "Roadmap issue" })).toBeVisible();
  await expect.element(table.getByRole("link", { name: "Design doc" })).not.toBeInTheDocument();
});

it("says why it cannot copy every link while the list spans pages", async () => {
  const thread = threadWithHistory("indexed-copy-pages", 1);
  using _search = answerRpc(WS_METHODS.linksSearch, (input: { cursor?: string }) =>
    Effect.succeed(
      input.cursor
        ? {
            entries: [indexedEntry(thread.id, "late", "https://example.test/late")],
            nextCursor: null,
            indexing: false,
          }
        : {
            entries: [indexedEntry(thread.id, "a", "https://example.test/a")],
            nextCursor: "page-2",
            indexing: false,
          },
    ),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () => Effect.succeed([]));
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  // Every page is loaded, and the list still spans two of them.
  await expect
    .element(panel.getByRole("table").getByRole("link", { name: "example.test/late" }))
    .toBeVisible();
  const copyAll = panel.getByRole("button", { name: "Copy all links" });
  await expect.element(copyAll).toBeDisabled();
  // The disabled button takes no pointer events, so its wrapper is what a pointer reaches.
  await userEvent.hover(copyAll.element().parentElement ?? copyAll.element());
  await expect
    .element(page.getByText("Narrow the list to one page to copy its links"))
    .toBeVisible();
  await expect.element(page.getByText(/once every page is loaded/)).not.toBeInTheDocument();
});

it("lists an annotated pull request once and finds it by its annotation", async () => {
  const pr = "https://github.com/acme/render/pull/7";
  const thread = {
    ...threadWithHistory("indexed-annotated-pr", 1),
    shell: {
      pullRequests: [
        {
          host: "github.com",
          repository: "acme/render",
          number: 7,
          url: pr,
          source: "manual" as const,
          linkedAt: "2026-12-01T00:00:00.000Z",
          snapshot: null,
          stack: null,
        },
      ],
    },
  };
  using _search = answerRpc(WS_METHODS.linksSearch, () =>
    Effect.succeed({ entries: [], nextCursor: null, indexing: false }),
  );
  using _marks = answerRpc(WS_METHODS.threadMarksGet, () =>
    Effect.succeed([
      {
        url: pr,
        name: "Renderer rewrite",
        service: "Mark",
        description: "The big one",
        timestamp: "",
      },
    ]),
  );
  const { stack } = await mountTools([thread], { linksIndex: true });
  await using _app = stack;
  const panel = await showIndexedLinks();
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByRole("link", { name: "acme/render#7" })).toBeVisible();
  expect(table.element().querySelectorAll(`a[href="${pr}"]`)).toHaveLength(1);

  await userEvent.fill(panel.getByRole("searchbox", { name: "Search links" }), "Renderer rewrite");
  await expect.element(table.getByRole("link", { name: "acme/render#7" })).toBeVisible();
  expect(table.element().querySelectorAll(`a[href="${pr}"]`)).toHaveLength(1);
});
