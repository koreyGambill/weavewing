import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { use } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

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

it("shows the pull request list's loading state while the Pull requests tab loads", async () => {
  const thread = threadWithHistory("work-view", 1);
  await page.viewport(1280, 900);
  useToolSidebarStore.setState(useToolSidebarStore.getInitialState());
  using _environment = installFakeEnvironment([thread]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${thread.id}`] }),
  );
  await router.load();
  // AppRoot brings its own router.
  await using _screen = await render(<AppRoot router={router} />, { router: false });
  await act(() =>
    useToolSidebarStore
      .getState()
      .dispatch({ type: "show", view: "work-map", section: "work-map:pull-requests" }),
  );
  const panel = page
    .getByRole("complementary", { name: "Side panel" })
    .getByRole("tabpanel", { name: "Pull requests" });
  await expect.element(panel.getByRole("status", { name: "Loading pull requests…" })).toBeVisible();
});
