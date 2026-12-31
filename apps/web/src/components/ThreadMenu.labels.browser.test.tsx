import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import {
  acknowledgePendingCommand,
  dispatchedCommands,
  emitThreadShell,
  type FakeDriver,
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

const thread = { ...threadWithHistory("gift-cards", 1), shell: { tags: ["shop"] } };
const other = { ...threadWithHistory("other", 1), shell: { tags: ["support", "team"] } };
const label = (name: string) => page.getByRole("menuitemcheckbox", { name });
const sentLabels = () =>
  dispatchedCommands().flatMap((command) =>
    command.type === "thread.tag.set" ? [`${command.tagged ? "+" : "-"}${command.tag}`] : [],
  );

/** Waits for the change and lets the server accept it; a thread sends one command at a time. */
async function expectSent(change: string) {
  await vi.waitFor(
    async () => {
      // Opening the thread marked it as read, which waits in front of the first change.
      if (sentLabels().at(-1) !== change) await acknowledgePendingCommand().catch(() => undefined);
      expect(sentLabels().at(-1)).toBe(change);
    },
    { timeout: 5_000 },
  );
  await acknowledgePendingCommand();
}

it.each(["the thread list", "the title"])(
  "sets and removes labels from the menu of %s",
  async (place) => {
    const { stack, screen } = await mountApp([thread, other], 1280);
    await using _app = stack;
    if (place === "the title")
      await screen.getByRole("button", { name: "Thread actions for Thread gift-cards" }).click();
    else
      await page
        .getByRole("navigation", { name: "Threads" })
        .getByText("Thread gift-cards")
        .first()
        .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Labels", exact: true }).click();
    await expect.element(label("shop")).toBeChecked();
    await expect.element(label("support")).not.toBeChecked();

    await label("support").click();

    await expectSent("+support");

    await label("shop").click();

    await expectSent("-shop");
    await emitThreadShell({ ...thread, shell: { tags: ["support"] } });
    await expect.element(label("support")).toBeChecked();
    await expect.element(label("shop")).not.toBeChecked();

    // Its own dialog, apart from the list's.
    if (place === "the thread list") return;
    await page.getByRole("menuitem", { name: "New label…" }).click();
    await expect.element(page.getByRole("dialog", { name: "Edit labels" })).toBeVisible();
  },
);

it("chooses labels with the keyboard, and has Pin above Archive", async () => {
  const { stack } = await mountApp([thread, other], 1280);
  await using _app = stack;
  await page
    .getByRole("navigation", { name: "Threads" })
    .getByText("Thread gift-cards")
    .first()
    .click({ button: "right" });
  const names = () =>
    page
      .getByRole("menu", { name: "Thread actions" })
      .getByRole("menuitem")
      .elements()
      .map((item) => item.getAttribute("aria-label") ?? item.textContent);
  await expect.element(page.getByRole("menuitem", { name: "Labels", exact: true })).toBeVisible();
  expect(names().slice(-2)).toEqual(["Pin", "Archive"]);
  expect(names().filter((name) => /label/i.test(name ?? ""))).toEqual(["Labels"]);
  await userEvent.keyboard("{ArrowDown}");
  (page.getByRole("menuitem", { name: "Labels", exact: true }).element() as HTMLElement).focus();
  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("menuitem", { name: "New label…" })).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{ArrowDown}{Enter}");
  await expectSent("+support");
  await expect.element(label("support")).toHaveFocus();
});

it("scrolls a long list of labels, and leaves the menu's own lines reachable", async () => {
  const many = Array.from(
    { length: 40 },
    (_, index) => `label-${String(index + 1).padStart(2, "0")}`,
  );
  const { stack } = await mountApp(
    [thread, { ...threadWithHistory("other", 1), shell: { tags: many } }],
    1280,
  );
  await using _app = stack;
  await page
    .getByRole("navigation", { name: "Threads" })
    .getByText("Thread gift-cards")
    .first()
    .click({ button: "right" });
  const labels = page.getByRole("menuitem", { name: "Labels", exact: true });
  await labels.click();
  await expect.element(label("label-01")).toBeInViewport();
  await expect.element(label("label-40")).not.toBeInViewport();

  await userEvent.wheel(label("label-01"), { delta: { y: 5_000 } });
  await expect.element(label("label-40")).toBeInViewport({ ratio: 1 });
  await label("label-40").click();
  await expectSent("+label-40");
  await expect.element(label("label-40")).toBeInViewport({ ratio: 1 });

  await userEvent.keyboard("{ArrowLeft}");
  await expect.element(label("label-40")).not.toBeInTheDocument();
  await expect
    .element(page.getByRole("menuitem", { name: "Archive" }))
    .toBeInViewport({ ratio: 1 });
});
