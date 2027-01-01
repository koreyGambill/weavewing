import type * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { RuntimeRequestId } from "@weave/contracts";

import { useThreadSelectionStore } from "~/threadSelectionStore";
import {
  acknowledgePendingCommand,
  dispatchedCommands,
  emitThreadShell,
  type FakeDriver,
  type FakeThread,
  threadWithHistory,
} from "../../test/fakeEnvironment";
import { mountApp } from "./ToolSidebar.testkit";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

// Each test names its own threads, as an unanswered command holds the later ones of its thread.
const tagged = (name: string, tags: readonly string[]): FakeThread => ({
  ...threadWithHistory(name, 1),
  shell: { tags: [...tags] },
});
const list = () => page.getByRole("navigation", { name: "Threads" });
const titleOf = (thread: FakeThread) => list().getByText(thread.title, { exact: true }).first();
const bar = () => page.getByRole("toolbar", { name: "Selected threads" });
const action = (name: string) => bar().getByRole("button", { name, exact: true });
const select = async (...threads: readonly FakeThread[]) => {
  for (const thread of threads)
    await userEvent.click(titleOf(thread), { modifiers: ["ControlOrMeta"] });
};
const topsOf = (threads: readonly FakeThread[]) =>
  threads.map((thread) => titleOf(thread).element().getBoundingClientRect().top);

async function openThreads(stack: AsyncDisposableStack, threads: readonly FakeThread[]) {
  stack.defer(() => useThreadSelectionStore.getState().clearSelection());
  const app = await mountApp([...threads], 1280);
  stack.use(app.stack);
  await expect.poll(() => topsOf(threads).every((top) => top > 0)).toBe(true);
  return app;
}

/** Lets the server accept what is sent, one command of a thread at a time, and names the changes. */
async function sentLabels(count: number) {
  const sent = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "thread.tag.set"
        ? [`${command.tagged ? "+" : "-"}${command.tag} ${command.threadId}`]
        : [],
    );
  await vi.waitFor(
    async () => {
      if (sent().length < count) await acknowledgePendingCommand().catch(() => undefined);
      expect(sent()).toHaveLength(count);
    },
    { timeout: 5_000 },
  );
  return sent();
}

it("shows how many threads are selected, moves none of them, and goes with Escape", async () => {
  await using stack = new AsyncDisposableStack();
  const threads = ["open", "one", "two"].map((name) => threadWithHistory(name, 1));
  await openThreads(stack, threads);
  const row = titleOf(threads[1]!).element().closest("li")!;
  await expect.poll(() => row.getAnimations()).toEqual([]);
  const tops = topsOf(threads);
  await expect.element(bar()).not.toBeInTheDocument();

  await select(threads[1]!, threads[2]!);

  await expect.element(bar()).toHaveTextContent("3 selected");
  expect(topsOf(threads)).toEqual(tops);
  (action("Snooze").element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("menu")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
  await expect.element(bar()).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(bar()).not.toBeInTheDocument();
});

it("clears the selection with Escape from the message box, after the box's own menu", async () => {
  await using stack = new AsyncDisposableStack();
  const threads = ["typing-open", "typing-one"].map((name) => threadWithHistory(name, 1));
  await openThreads(stack, threads);
  await select(threads[1]!);
  const editor = page.getByTestId("composer-editor");
  await userEvent.click(editor);
  await userEvent.keyboard("hello /");
  const commands = page.getByRole("listbox");
  await expect.element(commands).toBeVisible();

  await userEvent.keyboard("{Escape}");
  await expect.element(commands).not.toBeInTheDocument();
  await expect.element(bar()).toHaveTextContent("2 selected");

  await userEvent.keyboard("{Escape}");
  await expect.element(bar()).not.toBeInTheDocument();
  await expect.element(editor).toHaveTextContent("hello /");
  await expect.element(editor).toHaveFocus();
});

it("has room for a long number in the narrowest list", async () => {
  await using stack = new AsyncDisposableStack();
  const threads = Array.from({ length: 15 }, (_, index) => threadWithHistory(`many-${index}`, 1));
  await openThreads(stack, threads);
  const tops = topsOf(threads);
  const byPlace = threads.toSorted((a, b) => tops[threads.indexOf(a)]! - tops[threads.indexOf(b)]!);
  await select(byPlace[1]!);
  await userEvent.click(titleOf(byPlace[0]!), { modifiers: ["Shift"] });
  await userEvent.click(titleOf(byPlace[14]!), { modifiers: ["Shift"] });
  document
    .querySelector<HTMLElement>('[style*="--sidebar-width"]')!
    .style.setProperty("--sidebar-width", "152px");

  await expect.element(bar()).toHaveTextContent("15 selected");
  // The list takes a moment to get there.
  await expect.poll(() => bar().element().getBoundingClientRect().width).toBe(140);
  const number = bar().element().firstElementChild!;
  expect(number.scrollWidth).toBeLessThanOrEqual(number.clientWidth);
  const { left, right } = bar().element().getBoundingClientRect();
  for (const button of bar().getByRole("button").elements()) {
    const box = button.getBoundingClientRect();
    expect(box.left).toBeGreaterThanOrEqual(left);
    expect(box.right).toBeLessThanOrEqual(right);
  }
  await expect.element(action("Labels")).not.toBeInTheDocument();
  await userEvent.click(action("More actions"));
  await expect.element(page.getByRole("menuitem", { name: "Labels", exact: true })).toBeVisible();
});

it("offers Settle only while one of the selected threads is not settled", async () => {
  await using stack = new AsyncDisposableStack();
  const at = DateTime.makeUnsafe("2026-03-18T00:00:00.000Z");
  const names = ["settle-open", "settle-one"];
  const threads = names.map((name) => threadWithHistory(name, 1));
  await openThreads(stack, threads);
  await select(threads[1]!);
  await expect.element(action("Settle")).toBeEnabled();

  const settle = (thread: FakeThread) =>
    emitThreadShell({ ...thread, shell: { settledOverride: "settled", settledAt: at } });
  await settle(threads[0]!);
  await expect.element(action("Settle")).toBeEnabled();
  await settle(threads[1]!);

  await expect.element(action("Settle")).toBeDisabled();
});

it("gives a label of some selected threads to all, and then takes it from all", async () => {
  await using stack = new AsyncDisposableStack();
  const threads = [
    tagged("label-open", []),
    tagged("label-one", ["shop"]),
    tagged("label-two", []),
  ];
  await openThreads(stack, threads);
  await select(threads[1]!, threads[2]!);
  await userEvent.click(action("Labels"));
  const shop = page.getByRole("menuitemcheckbox", { name: "shop" });
  await expect.element(shop).not.toBeChecked();
  await expect.element(shop).toHaveAccessibleDescription("On some of them");

  await userEvent.click(shop);

  expect((await sentLabels(2)).toSorted()).toEqual([
    `+shop ${threads[0]!.id}`,
    `+shop ${threads[2]!.id}`,
  ]);
  for (const thread of threads)
    await emitThreadShell(tagged(thread.title.replace("Thread ", ""), ["shop"]));
  await expect.element(shop).toBeChecked();

  await userEvent.click(shop);

  expect((await sentLabels(5)).slice(2).toSorted()).toEqual(
    threads.map((thread) => `-shop ${thread.id}`).toSorted(),
  );
});

it("snoozes the selected threads it can, and says how many those are", async () => {
  await using stack = new AsyncDisposableStack();
  const waiting: FakeThread = {
    ...threadWithHistory("asks", 1),
    shell: {
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("request"),
        kind: "command",
        createdAt: DateTime.makeUnsafe("2026-01-01T00:00:00.000Z"),
      },
    },
  };
  const threads = [
    threadWithHistory("snooze-open", 1),
    waiting,
    threadWithHistory("snooze-two", 1),
  ];
  await openThreads(stack, threads);
  await select(waiting, threads[2]!);
  await userEvent.click(action("Snooze"));
  await expect.element(page.getByText("Snooze (2 of 3)")).toBeVisible();

  await userEvent.click(page.getByRole("menuitem", { name: /^Tomorrow/ }));

  const snoozed = () =>
    dispatchedCommands().flatMap((command) =>
      command.type === "thread.snooze" ? [command.threadId] : [],
    );
  await vi.waitFor(
    async () => {
      if (snoozed().length < 2) await acknowledgePendingCommand().catch(() => undefined);
      expect(snoozed().toSorted()).toEqual([threads[0]!.id, threads[2]!.id].toSorted());
    },
    { timeout: 5_000 },
  );
  await expect.element(bar()).not.toBeInTheDocument();
});
