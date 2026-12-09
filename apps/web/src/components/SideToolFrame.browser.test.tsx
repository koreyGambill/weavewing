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
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "links" }));
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const tab = panel.getByRole("tab", { name: /^All / });
  const table = panel.getByRole("table", { name: "Thread links" });
  await expect.element(table.getByText("Design reference")).toBeVisible();
  const utc = panel.getByRole("button", { name: "Show times in UTC" });
  await expect.element(utc).toHaveAttribute("aria-pressed", "false");
  await utc.click();
  await expect.element(utc).toHaveAttribute("aria-pressed", "true");
  await expect.element(table.getByText(/8 Dec.*18:27/)).toHaveAttribute("datetime", timestamp);
  await utc.click();
  tab.element().focus();
  await userEvent.keyboard("{ArrowRight}{Enter}");
  await expect
    .element(panel.getByRole("tab", { name: "Tickets 0" }))
    .toHaveAttribute("aria-selected", "true");
  await expect.element(table.getByText("Design reference")).not.toBeInTheDocument();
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
    .element(panel.getByRole("table", { name: "Thread links" }).getByText(`Link for ${next.id}`))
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
  await act(() => useToolSidebarStore.getState().dispatch({ type: "show", view: "activity" }));
  const panel = page.getByRole("complementary", { name: "Side panel" });
  const chart = panel.getByRole("table", { name: "Thread activity" });
  const first = chart.getByRole("row", { name: /Delegate review first-model/ });
  const second = chart.getByRole("row", { name: /Delegate review second-model/ });
  await expect.element(first).toBeVisible();
  await expect.element(second).toBeVisible();
  const search = panel.getByRole("searchbox", { name: "Search runs" });
  await search.fill("review second-model");
  await expect.element(first).not.toBeInTheDocument();
  await expect.element(second).toBeVisible();
  search.element().focus();
  await userEvent.keyboard("{Escape}");
  await expect.element(first).toBeVisible();
});
