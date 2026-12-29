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

  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  await panel.getByRole("button", { name: "Library options" }).click();
  const linksUtc = page.getByRole("menuitemcheckbox", { name: "Show times in UTC" });
  await expect.element(linksUtc).toHaveAttribute("aria-checked", "true");
  await linksUtc.click();
});
