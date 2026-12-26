import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId, type ScopedThreadRef } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  goOffline,
  installFakeEnvironment,
  isThreadSubscribed,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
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

const host = threadWithHistory("tile-host", 1);
const hostRef = scopeThreadRef(ENVIRONMENT_ID, host.id);

/** Opens the app on the host with `tabs` remembered beside it, the last one in front. */
async function openWithTabs(threads: ReadonlyArray<FakeThread>, tabs: readonly ScopedThreadRef[]) {
  await page.viewport(1400, 900);
  const stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([host, ...threads]));
  stack.defer(() => useRightPanelStore.getState().removeThread(hostRef));
  for (const ref of tabs) {
    useRightPanelStore
      .getState()
      .openRelatedThread(hostRef, ref, "thread", `Tab ${ref.threadId}`, "tile-2");
  }
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${host.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  await expect.element(page.getByText("Answer 0 for tile-host.", { exact: false })).toBeVisible();
  return stack;
}

it("loads only the chat in front of ten remembered tabs, and another once its tab opens", async () => {
  const threads = Array.from({ length: 10 }, (_, index) => threadWithHistory(`tab-${index}`, 1));
  await using _app = await openWithTabs(
    threads,
    threads.map(({ id }) => scopeThreadRef(ENVIRONMENT_ID, id)),
  );
  await expect.element(page.getByText("Answer 0 for tab-9.", { exact: false })).toBeVisible();
  const loaded = () => threads.filter(({ id }) => isThreadSubscribed(id)).map(({ id }) => id);
  expect(loaded()).toEqual(["tab-9"]);

  await userEvent.click(page.getByRole("tab", { name: "Thread tab-8" }));
  await expect.element(page.getByText("Answer 0 for tab-8.", { exact: false })).toBeVisible();
  expect(loaded()).toEqual(["tab-8", "tab-9"]);
});

it("says that a remembered thread was deleted or its computer removed, beside a working chat", async () => {
  const deleted = {
    ...threadWithHistory("tab-deleted", 1),
    deletedAt: DateTime.makeUnsafe("2026-12-26T12:00:00.000Z"),
  };
  await using _app = await openWithTabs(
    [deleted],
    [
      scopeThreadRef(EnvironmentId.make("removed-computer"), ThreadId.make("tab-elsewhere")),
      scopeThreadRef(ENVIRONMENT_ID, deleted.id),
    ],
  );
  await expect.element(page.getByText("This thread was deleted.")).toBeVisible();
  await expect.element(page.getByText("Answer 0 for tab-deleted.")).not.toBeInTheDocument();

  await userEvent.click(page.getByRole("tab", { name: "Tab tab-elsewhere" }));
  await expect
    .element(page.getByText("This thread is on a computer that is no longer added here."))
    .toBeVisible();
  await expect.element(page.getByText("Answer 0 for tile-host.", { exact: false })).toBeVisible();
});

it("says that a remembered thread's computer is not connected", async () => {
  await using _app = await openWithTabs(
    [],
    [scopeThreadRef(ENVIRONMENT_ID, ThreadId.make("tab-not-loaded"))],
  );
  using _offline = await goOffline();
  await expect
    .element(page.getByText(/ is not connected\. The chat returns when it is\./))
    .toBeVisible();
});
