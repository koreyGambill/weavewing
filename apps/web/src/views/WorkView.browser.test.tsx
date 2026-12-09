import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { use } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/components/ChatView";
import "~/index.css";
import { AppRoot } from "~/AppRoot";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useToolSidebarStore } from "~/toolSidebarStore";

import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import type { FakeDriver } from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// The Pull requests tab's code never finishes loading.
vi.mock(import("~/components/pullRequest/PullRequestsPage"), () => {
  const never = new Promise<never>(() => {});
  return { PullRequestsPage: () => null, PullRequestsTool: () => use(never) };
});

const thread = threadWithHistory("work-view", 1);

/** Mounts the app on `thread` with Work's side panel on `tab`. */
async function mountWork(tab: "work-map:activity" | "work-map:pull-requests") {
  await using stack = new AsyncDisposableStack();
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  stack.use(installFakeEnvironment([thread]));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await act(() =>
    useToolSidebarStore.getState().dispatch({ type: "show", view: "work-map", section: tab }),
  );
  return { stack: stack.move(), router };
}

const sidePanel = () => page.getByRole("complementary", { name: "Side panel" });

it("shows the pull request list's loading state while the Pull requests tab loads", async () => {
  const { stack } = await mountWork("work-map:pull-requests");
  await using _app = stack;
  const panel = sidePanel().getByRole("tabpanel", { name: "Pull requests" });
  await expect.element(panel.getByRole("status", { name: "Loading pull requests…" })).toBeVisible();
});

it("returns from the Activity page to its thread with Activity in the side panel", async () => {
  const { stack, router } = await mountWork("work-map:activity");
  await using _app = stack;
  await expect
    .element(sidePanel().getByRole("tab", { name: "Activity" }))
    .toHaveAttribute("aria-selected", "true");
  await act(() =>
    router.navigate({
      to: "/view/$viewId",
      params: { viewId: "work-map" },
      search: { tab: "work-map:activity" },
    }),
  );
  await userEvent.click(page.getByRole("button", { name: "Return to thread" }));
  await vi.waitFor(() =>
    expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/${thread.id}`),
  );
  await expect
    .element(sidePanel().getByRole("tab", { name: "Activity" }))
    .toHaveAttribute("aria-selected", "true");
});
