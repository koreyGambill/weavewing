import { createMemoryHistory } from "@tanstack/react-router";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { ProviderInstanceId } from "@weave/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@weave/contracts/settings";
import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import "~/index.css";
import { DEFAULT_SIDEBAR_LIST } from "~/components/sidebar/sidebarFields";
import type { SidebarList } from "@weave/contracts/settings";
import { __setClientSettingsForTests, getClientSettings } from "~/hooks/useSettings";
import { getRouter } from "~/router";
import { useThreadSelectionStore } from "~/threadSelectionStore";
import {
  CLAUDE_PROVIDER,
  CODEX_PROVIDER,
  emitThreadShell,
  ENVIRONMENT_ID,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
  type FakeThread,
} from "../../test/fakeEnvironment";
import { act, fakeTimers, render } from "../../test/render";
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

const providers = new Map<string, string>();

const keyOf = (thread: FakeThread) => scopedThreadKey(scopeThreadRef(ENVIRONMENT_ID, thread.id));
const rowOf = (thread: FakeThread) =>
  document.querySelector<HTMLElement>(`li[data-thread-item="${CSS.escape(keyOf(thread))}"]`);
const topOf = (thread: FakeThread) => Math.round(rowOf(thread)!.getBoundingClientRect().top);
const symbolOf = (thread: FakeThread, kind = "provider") =>
  rowOf(thread)!.querySelector<HTMLElement>(`button[data-row-filter="${kind}"]`)!;

/** Presses a row's symbol, and says where the row was at that moment. */
async function press(thread: FakeThread) {
  const symbol = symbolOf(thread);
  let top = Number.NaN;
  symbol.addEventListener("pointerdown", () => (top = topOf(thread)), { once: true });
  await userEvent.click(symbol);
  return top;
}

/** Holds back the second after which the list closes up, until the test lets it pass. */
const heldSecond = () => fakeTimers();

async function openList(
  stack: AsyncDisposableStack,
  isClaude = (index: number) => index % 2 === 0,
  list: Partial<SidebarList> = {},
) {
  const settings = getClientSettings();
  stack.defer(() => __setClientSettingsForTests(settings));
  stack.defer(() => localStorage.clear());
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    sidebarList: {
      ...DEFAULT_SIDEBAR_LIST,
      group: "none",
      order: "fixed",
      changes: { compact: { provider: true }, detailed: {} },
      ...list,
    },
  });
  const threads = Array.from({ length: 14 }, (_, index) => {
    const instanceId = isClaude(index) ? "claudeAgent" : "codex";
    const base = threadWithHistory(`thread ${index}`, 1);
    const thread = threadWithHistory(`thread ${index}`, 1, {
      ...base.modelSelection!,
      instanceId: ProviderInstanceId.make(instanceId),
    });
    providers.set(thread.id, instanceId);
    return thread;
  });
  stack.use(
    installFakeEnvironment(threads, {
      acceptCommands: true,
      providers: [CODEX_PROVIDER, CLAUDE_PROVIDER],
    }),
  );
  const viewport = { width: window.innerWidth, height: window.innerHeight };
  stack.defer(() => page.viewport(viewport.width, viewport.height));
  await page.viewport(1440, 900);
  const mount = async () => {
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/${threads[1]!.id}`] }),
    );
    await router.load();
    const screen = await render(<AppRoot router={router} />, { router: false });
    await expect
      .element(page.getByRole("button", { name: new RegExp(`^${threads[1]!.title}`) }).first())
      .toBeVisible();
    return { router, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
  };
  const shown = () => threads.filter((thread) => rowOf(thread) !== null);
  const of = (provider: string) =>
    threads.filter((thread) => providers.get(thread.id) === provider);
  return { mount, of, shown };
}

it("filters by a pressed symbol, and takes the filter off at the same spot", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  await using app = await mount();
  using _clock = heldSecond();
  const path = app.router.state.location.pathname;
  const all = shown();
  // The last row on screen has the most rows above it that go away.
  const pressed = of("claudeAgent").toSorted((a, b) => topOf(b) - topOf(a))[0]!;

  const top = await press(pressed);
  await expect.poll(shown).toEqual(of("claudeAgent"));
  expect(topOf(pressed)).toBe(top);
  expect(symbolOf(pressed).ariaPressed).toBe("true");
  await expect
    .element(page.getByRole("button", { name: "Clear provider filter Claude" }))
    .toBeVisible();

  expect(await press(pressed)).toBe(top);
  await expect.poll(shown).toEqual(all);
  expect(topOf(pressed)).toBe(top);
  expect(app.router.state.location.pathname).toBe(path);
});

it("holds a row that the line of filters pushes down, though the list is too short to scroll", async () => {
  await using stack = new AsyncDisposableStack();
  // The one row that goes away is below, so nothing makes up for the line.
  const { mount, of, shown } = await openList(stack, (index) => index !== 5);
  await using _app = await mount();
  using _clock = heldSecond();
  const byPlace = shown().toSorted((a, b) => topOf(a) - topOf(b));
  const pressed = byPlace[2]!;
  const top = await press(pressed);
  await expect.poll(shown).toEqual(of("claudeAgent"));
  expect(topOf(pressed)).toBe(top);
  await userEvent.hover(page.getByRole("button", { name: /^Filter threads/ }));
  await expect.poll(() => topOf(pressed)).toBeGreaterThan(top);
});

it("keeps the first row in view where the line of filters takes its place", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack, (index) => index !== 5);
  await using _app = await mount();
  const first = shown().toSorted((a, b) => topOf(a) - topOf(b))[0]!;
  await press(first);
  await vi.waitFor(() => expect(shown()).toEqual(of("claudeAgent")));
  const viewport = rowOf(first)!.closest("[data-slot=scroll-area-viewport]")!;
  expect(topOf(first)).toBeGreaterThanOrEqual(Math.round(viewport.getBoundingClientRect().top));
});

it("gives back the space above the pressed row once the pointer leaves the list", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  await using _app = await mount();
  using _clock = heldSecond();
  const pressed = of("claudeAgent").toSorted((a, b) => topOf(b) - topOf(a))[0]!;
  const top = await press(pressed);
  await expect.poll(shown).toEqual(of("claudeAgent"));
  await userEvent.hover(page.getByRole("button", { name: /^Filter threads/ }));
  await expect.poll(() => topOf(pressed)).toBeLessThan(top);
});

it("closes up a second after the press, though the pointer stays in the list", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  await using _app = await mount();
  using _clock = heldSecond();
  const pressed = of("claudeAgent").toSorted((a, b) => topOf(b) - topOf(a))[0]!;
  const top = await press(pressed);
  await expect.poll(shown).toEqual(of("claudeAgent"));
  await userEvent.hover(symbolOf(pressed), { position: { x: 3, y: 3 } });
  const hasButtons = () =>
    rowOf(pressed)!.querySelector("[data-row-actions]:popover-open") !== null;
  await expect.poll(hasButtons).toBe(true);
  vi.advanceTimersByTime(900);
  expect(topOf(pressed)).toBe(top);

  vi.advanceTimersByTime(100);

  expect(hasButtons()).toBe(false);
  await expect.poll(() => topOf(pressed)).toBeLessThan(top);
  const list = rowOf(pressed)!.closest("ul")!;
  await expect.poll(() => list.previousElementSibling!.getBoundingClientRect().height).toBe(0);
});

it("lists the threads in their own order at once when a filter goes", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack, undefined, { order: "recency" });
  await using _app = await mount();
  using _clock = heldSecond();
  const inPlace = () => shown().toSorted((a, b) => topOf(a) - topOf(b));
  const all = inPlace();
  const pressed = of("claudeAgent")[0]!;
  await press(pressed);
  await expect.poll(shown).toEqual(of("claudeAgent"));
  // Coming back, the pointer finds only the filtered rows to keep in their places.
  await userEvent.hover(page.getByTestId("composer-editor"));
  await press(pressed);
  await expect.poll(shown).toHaveLength(all.length);
  expect(inPlace()).toEqual(all);
});

it.each([
  ["at the usual width", "", false],
  ["in the narrowest list", "152px", false],
  ["beside a title of several lines", "152px", true],
])("draws a thread's symbol beside the first two lines %s", async (_, width, wrap) => {
  await using stack = new AsyncDisposableStack();
  const { mount, of } = await openList(stack, undefined, {
    density: "detailed",
    changes: { compact: {}, detailed: { wrap } },
  });
  await using app = await mount();
  if (width)
    document
      .querySelector<HTMLElement>('[style*="--sidebar-width"]')!
      .style.setProperty("--sidebar-width", width);
  const thread = of("claudeAgent")[2]!;
  const row = rowOf(thread)!.querySelector<HTMLElement>("[data-sidebar-row]")!;
  const title = row.querySelector("span[dir]")!;
  const symbol = row.querySelector("[role=img]")!;
  await expect.poll(() => title.getBoundingClientRect().height > 20).toBe(wrap);
  const [rowBox, titleBox, box] = [row, title, symbol].map((each) => each.getBoundingClientRect());

  expect(box!.height).toBe(24);
  expect(box!.right).toBeLessThanOrEqual(titleBox!.left);
  // In the middle of the two lines, also where the title takes more.
  expect(box!.top + box!.height / 2 - rowBox!.top).toBeCloseTo(25, 0);
  // The two lines and the padding around them, as without the symbol.
  if (!wrap) expect(rowBox!.height).toBe(48);
  await userEvent.click(symbol);
  await expect.poll(() => app.router.state.location.pathname).toContain(thread.id);
});

/** Selects or takes out a thread, away from its symbols. */
const ctrlClick = (thread: FakeThread) =>
  userEvent.click(rowOf(thread)!.querySelector("span[dir]")!, { modifiers: ["ControlOrMeta"] });
const selected = (threads: readonly FakeThread[]) => {
  const keys = useThreadSelectionStore.getState().selectedThreadKeys;
  return threads.filter((thread) => keys.has(keyOf(thread)));
};
const looksOf = (thread: FakeThread) => {
  const { outlineStyle, backgroundColor } = getComputedStyle(
    rowOf(thread)!.querySelector("[data-sidebar-row]")!,
  );
  return { outline: outlineStyle, fill: backgroundColor };
};

it("selects the open thread with the first other one, and outlines the others with dots", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => useThreadSelectionStore.getState().clearSelection());
  const { mount, shown } = await openList(stack);
  await using _app = await mount();
  const threads = shown();
  const [first, open, second, plain] = threads;
  // The rows slide into place when the list opens.
  await expect.poll(() => rowOf(first!)!.getAnimations()).toEqual([]);
  const tops = threads.map(topOf);

  await ctrlClick(first!);
  await ctrlClick(second!);

  expect(selected(threads)).toEqual([first, open, second]);
  await expect.poll(() => looksOf(second!).outline).toBe("dotted");
  expect(looksOf(first!).outline).toBe("dotted");
  expect(looksOf(open!).outline).toBe("none");
  expect(looksOf(open!).fill).toBe(looksOf(second!).fill);
  expect(threads.map(topOf)).toEqual(tops);

  await ctrlClick(open!);

  expect(selected(threads)).toEqual([first, second]);
  await userEvent.hover(page.getByTestId("composer-editor"));
  await expect.poll(() => looksOf(open!)).toEqual(looksOf(plain!));
});

it("names how many threads Delete takes, with the open one only while it is selected", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => useThreadSelectionStore.getState().clearSelection());
  const { mount, shown } = await openList(stack);
  await using _app = await mount();
  const [first, open, second] = shown();
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  await ctrlClick(first!);
  await ctrlClick(second!);
  await userEvent.click(rowOf(second!)!.querySelector("span[dir]")!, { button: "right" });
  await expect.element(item("Delete (3)")).toBeVisible();
  await userEvent.keyboard("{Escape}");

  await ctrlClick(open!);
  await userEvent.click(rowOf(second!)!.querySelector("span[dir]")!, { button: "right" });
  await userEvent.click(item("Delete (2)"));

  await expect.element(page.getByText("Delete 2 threads?")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Cancel" }));
  expect(shown()).toHaveLength(14);
});

it("selects with Ctrl on a symbol once a thread is selected, and filters by it before", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => useThreadSelectionStore.getState().clearSelection());
  const { mount, of, shown } = await openList(stack);
  await using _app = await mount();
  const all = shown();
  const hint = () => symbolOf(all[4]!).getAttribute("aria-description");
  expect(hint()).toMatch(/to hide$/);
  await ctrlClick(all[0]!);
  await expect.poll(hint).toMatch(/to select the thread$/);
  await userEvent.click(symbolOf(all[4]!), { modifiers: ["ControlOrMeta"] });
  expect(selected(all)).toEqual([all[0], all[1], all[4]]);
  expect(shown()).toEqual(all);

  await userEvent.keyboard("{Escape}");
  expect(selected(all)).toEqual([]);
  await userEvent.click(symbolOf(of("claudeAgent")[0]!), { modifiers: ["ControlOrMeta"] });
  await expect.poll(shown).toEqual(of("codex"));
});

it("leaves the open thread out where it could not be dragged with the other", async () => {
  await using stack = new AsyncDisposableStack();
  stack.defer(() => useThreadSelectionStore.getState().clearSelection());
  const { mount, shown } = await openList(stack);
  await using _app = await mount();
  const threads = shown();
  const [other, open] = threads;
  const top = topOf(open!);
  await act(() =>
    emitThreadShell({
      ...open!,
      shell: { pinnedAt: DateTime.makeUnsafe("2026-03-18T00:00:00.000Z") },
    }),
  );
  await expect.poll(() => topOf(open!)).not.toBe(top);
  using _clock = runningClock();

  await ctrlClick(other!);

  expect(selected(threads)).toEqual([other]);
});

it("adds no Tab stop to a row, and leaves the focus where it is", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  await using _app = await mount();
  const composer = page.getByTestId("composer-editor");
  await userEvent.click(composer);
  const focused = document.activeElement;
  const pressed = of("claudeAgent")[0]!;
  expect(symbolOf(pressed).tabIndex).toBe(-1);
  await press(pressed);
  await vi.waitFor(() => expect(shown()).toEqual(of("claudeAgent")));
  expect(document.activeElement).toBe(focused);
});

it("drags the row by a symbol, without filtering", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, shown } = await openList(stack);
  await using _app = await mount();
  const all = shown();
  const symbol = symbolOf(all[2]!);
  const from = symbol.getBoundingClientRect();
  const x = from.x + from.width / 2;
  const y = from.y + from.height / 2;
  const pointer = (type: string, by: number) =>
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      isPrimary: true,
      pointerId: 1,
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX: x,
      clientY: y + by,
    });
  using _clock = runningClock();
  await act(() => {
    symbol.dispatchEvent(pointer("pointerdown", 0));
    document.dispatchEvent(pointer("pointermove", 20));
  });
  // Rows let go of the pointer while one of them is dragged.
  await vi.waitFor(() => expect(getComputedStyle(symbol).pointerEvents).toBe("none"));
  await act(() => {
    document.dispatchEvent(pointer("pointerup", 20));
    symbol.click();
  });
  expect(shown()).toHaveLength(all.length);
  expect(symbolOf(all[2]!).ariaPressed).toBe("false");
});

it("leaves no empty space for a symbol pressed with the keyboard", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  await using _app = await mount();
  const [first, ...rest] = of("claudeAgent").toSorted((a, b) => topOf(a) - topOf(b));
  const pressed = rest.at(-1)!;
  // Tab makes the focus one that shows, as it is for somebody without a pointer.
  await userEvent.tab();
  symbolOf(pressed).focus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(shown()).toEqual(of("claudeAgent")));
  const list = rowOf(first!)!.closest("ul")!;
  expect(list.previousElementSibling?.getBoundingClientRect().height ?? 0).toBe(0);
  await expect.element(symbolOf(pressed)).toHaveFocus();
});

it("says that nothing is left, and offers to clear the filters", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  await using _app = await mount();
  await userEvent.click(page.getByRole("button", { name: /^Filter threads/ }));
  const providersRow = page.getByRole("region", { name: "Providers" });
  for (const name of ["Claude", "Codex"]) {
    await userEvent.click(providersRow.getByRole("button", { name }), {
      modifiers: ["ControlOrMeta"],
    });
  }
  await expect.element(page.getByText("No open threads match the filters")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Clear filters" }));
  await vi.waitFor(() =>
    expect(shown()).toHaveLength(of("claudeAgent").length + of("codex").length),
  );
});

it("shares its filter with the thread's menu, which opens on a symbol too", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  await using app = await mount();
  const path = app.router.state.location.pathname;
  const all = shown();
  const pressed = of("claudeAgent").toSorted((a, b) => topOf(a) - topOf(b))[2]!;
  const inMenu = async (name: string) => {
    await userEvent.click(symbolOf(pressed), { button: "right" });
    await userEvent.click(page.getByRole("menuitem", { name: "Filter by" }));
    return page.getByRole("menuitem", { name, exact: true });
  };

  await userEvent.click(await inMenu("Provider, Claude"));
  await vi.waitFor(() => expect(shown()).toEqual(of("claudeAgent")));
  expect(symbolOf(pressed).ariaPressed).toBe("true");
  await press(pressed);
  await vi.waitFor(() => expect(shown()).toEqual(all));

  await press(pressed);
  await vi.waitFor(() => expect(shown()).toEqual(of("claudeAgent")));
  await userEvent.click(await inMenu("Provider, Claude, shown only"));
  await vi.waitFor(() => expect(shown()).toEqual(all));
  expect(symbolOf(pressed).ariaPressed).toBe("false");

  await userEvent.click(await inMenu("Provider, Claude"), { modifiers: ["ControlOrMeta"] });
  await vi.waitFor(() => expect(shown()).toEqual(of("codex")));
  expect(app.router.state.location.pathname).toBe(path);
});

it("leaves a value out with the modifier, and remembers it", async () => {
  await using stack = new AsyncDisposableStack();
  const { mount, of, shown } = await openList(stack);
  {
    await using _app = await mount();
    await userEvent.click(symbolOf(of("claudeAgent")[0]!), { modifiers: ["ControlOrMeta"] });
    await vi.waitFor(() => expect(shown()).toEqual(of("codex")));
  }
  await using _again = await mount();
  expect(shown()).toEqual(of("codex"));
  const pill = page.getByRole("button", { name: "Clear provider filter not Claude" });
  await expect.element(pill).toHaveTextContent("Not Claude");
  await userEvent.click(pill);
  await vi.waitFor(() => expect(shown()).toHaveLength(14));
});
