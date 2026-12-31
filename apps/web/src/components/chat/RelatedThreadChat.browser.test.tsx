import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId, MessageId, type ScopedThreadRef } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppRoot } from "~/AppRoot";
// The thread route loads ChatView lazily; its first transform would eat the test's timeout.
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { messageRevealNavigation } from "~/lib/assistantCitationNavigation";
import { revealWorkspaceThread } from "~/lib/sideChatPane";
import { requestQuestionReveal } from "~/components/questions/questionReveal";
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
import { act, render } from "../../../test/render";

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

/**
 * Opens the app on the host with `tabs` remembered beside it, the last one in front. With `link`
 * the remembered tabs come from storage, as after a reload, and the address ends in the link.
 */
async function openWithTabs(
  threads: ReadonlyArray<FakeThread>,
  tabs: readonly ScopedThreadRef[],
  { width = 1400, tile = "tile-2" as "tile-1" | "tile-2", link = null as string | null } = {},
) {
  await page.viewport(width, 900);
  const stack = new AsyncDisposableStack();
  stack.use(installFakeEnvironment([host, ...threads]));
  stack.defer(() => useRightPanelStore.getState().removeThread(hostRef));
  for (const ref of tabs) {
    useRightPanelStore
      .getState()
      .openRelatedThread(hostRef, ref, "thread", `Tab ${ref.threadId}`, tile);
  }
  if (link !== null) await useRightPanelStore.persist.rehydrate();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${host.id}${link ?? ""}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  if (link === null)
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

const mainAnswer = () => page.getByText("Answer 0 for tile-host.", { exact: false });
const sideAnswer = () => page.getByText("Answer 0 for beside.", { exact: false });
const beside = threadWithHistory("beside", 1);
const besideRef = scopeThreadRef(ENVIRONMENT_ID, beside.id);

it.each([390, 420])(
  "starts on the main chat at %i px, and keeps the other a tab",
  async (width) => {
    await using _app = await openWithTabs([beside], [besideRef], { width, link: "" });
    await expect.element(mainAnswer()).toBeVisible();
    await expect.element(sideAnswer()).not.toBeInTheDocument();
    await act(() => void revealWorkspaceThread(hostRef, besideRef));
    await expect.element(sideAnswer()).toBeVisible();
    await expect.element(mainAnswer()).not.toBeVisible();
  },
);

it("leaves both chats where they were in a wide window", async () => {
  await using _app = await openWithTabs([beside], [besideRef], { link: "" });
  await expect.element(mainAnswer()).toBeVisible();
  await expect.element(sideAnswer()).toBeVisible();
});

it.each([
  ["message", (id: MessageId) => `#${messageRevealNavigation(ENVIRONMENT_ID, host.id, id).hash}`],
  ["goal", () => "?focusGoal=goal-1"],
])("brings the main chat before a tab in its own tile for a link to a %s", async (_kind, link) => {
  const message = MessageId.make("tile-host-user-0");
  await using _app = await openWithTabs([beside], [besideRef], {
    tile: "tile-1",
    link: link(message),
  });
  await expect.element(mainAnswer()).toBeVisible();
  // A chat that was covered before it was drawn has no rows yet.
  await expect.poll(() => sideAnswer().query()?.checkVisibility() ?? false).toBe(false);
  await userEvent.click(page.getByRole("tab", { name: "Thread beside" }));
  await expect.element(sideAnswer()).toBeVisible();
  await expect.element(mainAnswer()).not.toBeVisible();
});

it("brings the main chat before a tab in its own tile for a question", async () => {
  await using _app = await openWithTabs([beside], [besideRef], { tile: "tile-1", link: "" });
  await expect.element(sideAnswer()).toBeVisible();
  await act(() => void requestQuestionReveal(scopedThreadKey(hostRef), "Q1", () => {}));
  await expect.element(mainAnswer()).toBeVisible();
});
