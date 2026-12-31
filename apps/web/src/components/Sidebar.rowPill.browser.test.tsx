import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { DEFAULT_SIDEBAR_LIST } from "~/components/sidebar/sidebarFields";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import {
  emitThreadShell,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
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

const rowOf = (thread: FakeThread) =>
  document.querySelector<HTMLElement>(
    `[data-sidebar-row="${CSS.escape(scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id)))}"]`,
  );
/** A row hides its time under the buttons, so it must know when they are gone. */
const pills = () => ({
  open: document.querySelectorAll("[data-row-actions]:popover-open").length,
  rowsWithout: [...document.querySelectorAll("[data-row-pill]")].filter(
    (row) => !row.querySelector("[data-row-actions]:popover-open"),
  ).length,
});

/** Opens a list of four threads with the pointer on the second, whose buttons then show. */
async function pointAtRow(stack: AsyncDisposableStack) {
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarList: { ...DEFAULT_SIDEBAR_LIST, group: "none", order: "fixed" },
  });
  const threads = ["one", "two", "three", "four"].map((name) => threadWithHistory(name, 1));
  stack.use(installFakeEnvironment(threads, { acceptCommands: true }));
  await page.viewport(1440, 900);
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => {
    errors.push(event.message);
    event.preventDefault();
  };
  window.addEventListener("error", onError);
  stack.defer(() => window.removeEventListener("error", onError));
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[0]!.id}`] }),
  );
  await router.load();
  stack.use(await render(<AppRoot router={router} />, { router: false }));
  const thread = threads[1]!;
  await expect
    .element(page.getByRole("button", { name: new RegExp(`^${thread.title}`) }).first())
    .toBeVisible();
  const clock = runningClock();
  stack.defer(() => clock.mockRestore());
  await userEvent.hover(rowOf(thread)!);
  await vi.waitFor(() => expect(pills()).toEqual({ open: 1, rowsWithout: 0 }));
  return { thread, threads, errors };
}

it("offers only to settle the thread", async () => {
  await using stack = new AsyncDisposableStack();
  const { thread } = await pointAtRow(stack);
  const buttons = [...rowOf(thread)!.querySelectorAll<HTMLElement>("[data-row-actions] button")];
  expect(buttons.map((button) => button.ariaLabel)).toEqual(["Settle thread"]);
});

it("lets go of its buttons when the rename field takes their place and the focus", async () => {
  await using stack = new AsyncDisposableStack();
  const { thread, errors } = await pointAtRow(stack);
  await userEvent.dblClick(rowOf(thread)!.querySelector("span[dir]")!);
  const field = page.getByRole("textbox", { name: "Thread title" });
  await expect.element(field).toHaveFocus();
  expect(pills()).toEqual({ open: 0, rowsWithout: 0 });
  await userEvent.keyboard("{Escape}");
  await expect.element(field).not.toBeInTheDocument();
  expect(errors).toEqual([]);
});

it("lets go of its buttons when the row leaves the list under the pointer", async () => {
  await using stack = new AsyncDisposableStack();
  const { thread, errors } = await pointAtRow(stack);
  const at = DateTime.makeUnsafe("2026-03-18T00:00:00.000Z");
  await act(() =>
    emitThreadShell({ ...thread, shell: { settledOverride: "settled", settledAt: at } }),
  );
  await vi.waitFor(() => expect(rowOf(thread)).toBeNull());
  await userEvent.hover(page.getByTestId("composer-editor"));
  await vi.waitFor(() => expect(pills()).toEqual({ open: 0, rowsWithout: 0 }));
  expect(errors).toEqual([]);
});

it("lets go of its buttons when the row moves away from a resting pointer", async () => {
  await using stack = new AsyncDisposableStack();
  const { threads } = await pointAtRow(stack);
  const topOf = (each: FakeThread) => rowOf(each)!.getBoundingClientRect().top;
  const [above, pointed, below] = threads.toSorted((a, b) => topOf(a) - topOf(b));
  const row = rowOf(pointed!)!;
  const { x, y, width, height } = row.getBoundingClientRect();
  const at = DateTime.makeUnsafe("2026-03-18T00:00:00.000Z");
  const withButtons = () =>
    document
      .querySelector("[data-row-actions]:popover-open")
      ?.closest<HTMLElement>("[data-sidebar-row]");

  await userEvent.hover(row);
  await vi.waitFor(() => expect(withButtons()).toBe(row));

  await act(() =>
    emitThreadShell({ ...above!, shell: { settledOverride: "settled", settledAt: at } }),
  );

  await vi.waitFor(() => expect(row.getBoundingClientRect().top).toBeLessThan(y));
  expect(withButtons()).not.toBe(row);
  const under = () =>
    document
      .elementFromPoint(x + width / 2, y + height / 2)
      ?.closest<HTMLElement>("[data-sidebar-row]");
  await vi.waitFor(() => expect(under()).toBe(rowOf(below!)));
  await userEvent.hover(rowOf(below!)!);
  await vi.waitFor(() => expect(withButtons()).toBe(rowOf(below!)));
});

it("lets go of its buttons while the row is dragged", async () => {
  await using stack = new AsyncDisposableStack();
  const { thread, errors } = await pointAtRow(stack);
  const row = rowOf(thread)!;
  const { x, y } = row.getBoundingClientRect();
  const pointer = (type: string, by: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x + 40,
      clientY: y + 10 + by,
    });
  await act(() => {
    row.firstElementChild!.dispatchEvent(pointer("pointerdown", 0));
    document.dispatchEvent(pointer("pointermove", 20));
  });
  await vi.waitFor(() => expect(getComputedStyle(row).pointerEvents).toBe("none"));
  await act(() => document.dispatchEvent(pointer("pointermove", 40)));
  await act(() => document.dispatchEvent(pointer("pointerup", 40)));
  await userEvent.hover(page.getByTestId("composer-editor"));
  await vi.waitFor(() => expect(pills()).toEqual({ open: 0, rowsWithout: 0 }));
  expect(errors).toEqual([]);
});
