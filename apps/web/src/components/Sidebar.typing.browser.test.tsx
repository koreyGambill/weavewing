import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { useComposerDraftStore } from "~/composerDraftStore";
import { DEFAULT_SIDEBAR_LIST } from "~/components/sidebar/sidebarFields";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

// The socket is the only fake layer; see test/appScenarios.renders.tsx.
vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

/** Opens a list of threads, the first of which is open with an empty message box. */
async function openList(stack: AsyncDisposableStack) {
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  const drafts = useComposerDraftStore.getState();
  stack.defer(() => {
    useComposerDraftStore.setState(drafts, true);
  });
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarList: { ...DEFAULT_SIDEBAR_LIST, group: "project", order: "fixed" },
  });
  const threads = ["one", "two", "three"].map((name) => threadWithHistory(name, 1));
  stack.use(installFakeEnvironment(threads, { acceptCommands: true }));
  await page.viewport(1440, 900);
  const path = `/${ENVIRONMENT_ID}/${threads[0]!.id}`;
  const router = getRouter(createMemoryHistory({ initialEntries: [path] }));
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const list = page.getByRole("navigation", { name: "Threads" });
  const row = (name: string) => list.getByRole("button", { name: new RegExp(`^Thread ${name}`) });
  await expect.element(row("one").first()).toBeVisible();
  const editor = page.getByTestId("composer-editor");
  await expect.element(editor).toBeVisible();
  // The shift guard ignores presses on rows that moved in the last 500ms, as these did on load.
  const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 1e9);
  stack.defer(() => clock.mockRestore());
  return { list, row, editor, router, path };
}

type List = Awaited<ReturnType<typeof openList>>;

it.each<readonly [string, (list: List) => Promise<unknown>]>([
  ["the open thread's row", ({ row }) => userEvent.click(row("one").first())],
  [
    "the filter button, whose panel is closed again",
    async ({ list }) => {
      const button = list.getByRole("button", { name: /^Filter threads/ });
      await userEvent.click(button);
      await userEvent.keyboard("{Escape}");
      await expect.element(button).toHaveFocus();
    },
  ],
])("gives letters typed after a click on %s to the message box", async (_where, click) => {
  await using stack = new AsyncDisposableStack();
  const list = await openList(stack);
  await click(list);
  await userEvent.keyboard("hello");
  await expect.element(list.editor).toHaveTextContent("hello");
  expect(list.router.state.location.pathname).toBe(list.path);
});

it("keeps the list's own keys, and the letters of its fields", async () => {
  await using stack = new AsyncDisposableStack();
  const { list, row, editor, router } = await openList(stack);
  await userEvent.dblClick(row("one").first().getByText("Thread one"));
  const title = page.getByRole("textbox", { name: "Thread title" });
  await expect.element(title).toHaveFocus();
  await userEvent.keyboard("renamed");
  await expect.element(title).toHaveValue("renamed");
  await userEvent.keyboard("{Escape}");

  const search = list.getByRole("combobox", { name: "Search threads" });
  await userEvent.click(search);
  await userEvent.keyboard("two");
  await expect.element(search).toHaveValue("two");
  await userEvent.keyboard("{Escape}");

  await expect.element(row("two").first()).toBeVisible();
  (row("two").first().element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await vi.waitFor(() => expect(router.state.location.pathname).toBe(`/${ENVIRONMENT_ID}/two`));
  await expect.element(editor).toHaveTextContent("");
});
