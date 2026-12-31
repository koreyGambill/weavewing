import { createMemoryHistory } from "@tanstack/react-router";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { ThreadId } from "@weave/contracts";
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
  dispatchedCommands,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { act, render } from "../../test/render";
import { runningClock } from "../../test/runningClock";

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

const paint = vi.hoisted(() => ({ held: null as Array<() => void> | null }));
// While held, a chosen thread stays "opening", as it does until the browser has painted the choice.
vi.mock(import("~/lib/runAfterPaint"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    runAfterPaint: (callback) => {
      if (paint.held === null) return actual.runAfterPaint(callback);
      const { held } = paint;
      held.push(callback);
      return () => void held.splice(held.indexOf(callback), 1);
    },
  };
});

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
  const clock = runningClock();
  stack.defer(() => clock.mockRestore());
  return { list, row, editor, router, path };
}

it("gives letters typed after a click on the open thread's row to the message box", async () => {
  await using stack = new AsyncDisposableStack();
  const { row, editor, router, path } = await openList(stack);
  await userEvent.click(row("one").first());
  await userEvent.keyboard("hello");
  await expect.element(editor).toHaveTextContent("hello");
  expect(router.state.location.pathname).toBe(path);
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

/** Presses keys on an element within one task, before the page can answer the first of them. */
const pressAt = (element: HTMLElement, keys: readonly string[]) => {
  for (const key of keys)
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, composed: true }),
    );
};
const promptOf = (name: string) =>
  useComposerDraftStore
    .getState()
    .getComposerDraft(scopeThreadRef(ENVIRONMENT_ID, ThreadId.make(name)))?.prompt ?? "";
const sentMessages = () => dispatchedCommands().filter(({ type }) => type.startsWith("message."));

/** Lets a chosen thread be drawn that `paint.held` has kept waiting. */
const draw = () =>
  act(() => {
    const held = paint.held ?? [];
    paint.held = null;
    held.splice(0).forEach((run) => run());
  });
const opening = () =>
  vi.waitFor(() => expect(document.querySelector("[data-outgoing-conversation]")).not.toBeNull());

it("keeps what is typed while another thread opens for that thread, and sends nothing", async () => {
  await using stack = new AsyncDisposableStack();
  const { row, editor } = await openList(stack);
  const other = row("two").first().element() as HTMLElement;
  paint.held = [];
  stack.defer(() => void (paint.held = null));
  other.focus();

  // Still in the task of the click: the address has changed, the page has not.
  await act(() => {
    other.click();
    pressAt(other, [..."Hel"]);
  });
  // The page names the other thread, whose conversation is yet to be drawn.
  await opening();
  pressAt(other, [..."lp", "Backspace", ..."o you", "Enter"]);
  expect(promptOf("one")).toBe("");

  await draw();
  await vi.waitFor(() => expect(promptOf("two")).toBe("Hello you"));
  await expect.element(editor).toHaveTextContent("Hello you");
  await expect.element(editor).toHaveFocus();
  await userEvent.keyboard("!");
  await vi.waitFor(() => expect(promptOf("two")).toBe("Hello you!"));
  expect(promptOf("one")).toBe("");
  expect(sentMessages()).toEqual([]);
});

it("drops what was typed for a thread the reader leaves before it is drawn", async () => {
  await using stack = new AsyncDisposableStack();
  const { row, editor } = await openList(stack);
  const [two, three] = (["two", "three"] as const).map(
    (name) => row(name).first().element() as HTMLElement,
  );
  paint.held = [];
  stack.defer(() => void (paint.held = null));
  two!.focus();
  await act(() => two!.click());
  await opening();
  pressAt(two!, [..."lost"]);
  three!.focus();
  await act(() => three!.click());
  pressAt(three!, [..."new"]);
  await draw();
  await vi.waitFor(() => expect(promptOf("three")).toBe("new"));
  await expect.element(editor).toHaveTextContent("new");
  expect(promptOf("one")).toBe("");
  expect(promptOf("two")).toBe("");
});

it("leaves the keys of a field alone that the reader went to while a thread opens", async () => {
  await using stack = new AsyncDisposableStack();
  const { list, row, editor } = await openList(stack);
  const two = row("two").first().element() as HTMLElement;
  paint.held = [];
  stack.defer(() => void (paint.held = null));
  two.focus();
  await act(() => two.click());
  await opening();
  pressAt(two, [..."hi"]);
  const search = list.getByRole("combobox", { name: "Search threads" });
  await act(() => (search.element() as HTMLElement).focus());
  await userEvent.keyboard("th");
  await draw();
  await vi.waitFor(() => expect(promptOf("two")).toBe("hi"));
  await expect.element(editor).toHaveTextContent("hi");
  await expect.element(search).toHaveFocus();
  await expect.element(search).toHaveValue("th");
});

it("puts nothing typed right after New thread into the thread still shown", async () => {
  await using stack = new AsyncDisposableStack();
  const { list } = await openList(stack);
  const button = list.getByRole("button", { name: /^New thread/ }).first();
  (button.element() as HTMLElement).focus();
  pressAt(button.element() as HTMLElement, [..."hello"]);
  expect(promptOf("one")).toBe("");
});
