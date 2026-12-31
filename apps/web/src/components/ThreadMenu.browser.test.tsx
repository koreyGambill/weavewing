import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { showThreadMenu, ThreadMenuHost } from "./ThreadMenu";
import type { ThreadMenuItem } from "./threadActionMenu.logic";

const items: ThreadMenuItem[] = [
  { id: "settle", label: "Settle", icon: "check", inRow: true },
  {
    id: "snooze",
    label: "Snooze",
    icon: "clock",
    inRow: true,
    children: [{ id: "snooze:hour", label: "In 1 hour", detail: "3 PM" }],
  },
  { id: "rename", label: "Rename", icon: "pencil", inRow: true, disabled: true },
  { id: "delete", label: "Delete", icon: "trash", inRow: true, destructive: true },
  {
    id: "filter",
    label: "Filter by",
    icon: "list-filter",
    children: [
      { id: "filter:project:shop", label: "Project", detail: "shop", filterMode: null },
      { id: "filter:label:team", label: "Label", detail: "team", filterMode: "hide" },
    ],
  },
  { id: "archive", label: "Archive", icon: "archive", separatorBefore: true },
];

const item = (name: string) => page.getByRole("menuitem", { name });

async function setUp() {
  const chosen = vi.fn();
  const screen = await render(
    <>
      <button
        type="button"
        onContextMenu={(event) => {
          event.preventDefault();
          void showThreadMenu(items, { x: event.clientX, y: event.clientY }).then(chosen);
        }}
        onKeyDown={(event) => {
          if (event.key === "F10") void showThreadMenu(items, { x: 20, y: 20 }).then(chosen);
        }}
      >
        Thread
      </button>
      <p className="fixed right-0 bottom-0">Elsewhere</p>
      <ThreadMenuHost />
    </>,
  );
  return { chosen, screen, thread: screen.getByRole("button", { name: "Thread" }) };
}

it("opens at the pointer, inside the window, and answers with the symbol pressed", async () => {
  const { chosen, screen, thread } = await setUp();
  await using _screen = screen;
  await userEvent.click(thread, { button: "right" });
  await expect.element(item("Settle")).toBeVisible();
  const box = page.getByRole("menu").element().getBoundingClientRect();
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.bottom).toBeLessThanOrEqual(window.innerHeight);
  await expect.element(item("Rename")).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(item("Delete"));
  await vi.waitFor(() => expect(chosen).toHaveBeenCalledOnce());
  expect(chosen.mock.calls[0]![0]).toMatchObject({ id: "delete" });
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
});

it("tells a held key with a filter value, and marks one that is on", async () => {
  const { chosen, screen, thread } = await setUp();
  await using _screen = screen;
  await userEvent.click(thread, { button: "right" });
  await userEvent.click(item("Filter by"));
  await expect.element(item("Label, team, hidden")).toBeVisible();
  await userEvent.click(item("Project, shop"), { modifiers: ["Control"] });
  await vi.waitFor(() => expect(chosen).toHaveBeenCalledOnce());
  expect(chosen).toHaveBeenCalledWith({
    id: "filter:project:shop",
    event: { ctrlKey: true, metaKey: false },
  });
});

it("works with the keyboard alone, along the symbols and down the lines", async () => {
  const { chosen, screen, thread } = await setUp();
  await using _screen = screen;
  await userEvent.keyboard("{Tab}");
  await expect.element(thread).toHaveFocus();
  await userEvent.keyboard("{F10}");
  await expect.element(item("Settle")).toHaveFocus();
  // Rename is not allowed here, so the arrows pass it.
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(item("Snooze")).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(item("Delete")).toHaveFocus();
  await userEvent.keyboard("{ArrowRight}");
  await expect.element(item("Settle")).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(item("Filter by")).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(item("Settle")).toHaveFocus();
  await userEvent.keyboard("{ArrowUp}");
  await expect.element(item("Archive")).toHaveFocus();
  await userEvent.keyboard("{ArrowDown}{ArrowRight}");
  await expect.element(item("Snooze")).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await expect.element(item("In 1 hour, 3 PM")).toHaveFocus();
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(chosen).toHaveBeenCalledOnce());
  expect(chosen.mock.calls[0]![0]).toMatchObject({ id: "snooze:hour" });
  await expect.element(thread).toHaveFocus();
});

it.each([
  ["Escape", () => userEvent.keyboard("{Escape}")],
  ["a press elsewhere", () => userEvent.click(page.getByText("Elsewhere"))],
  [
    "scrolling elsewhere",
    async () => void document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true })),
  ],
])("closes on %s without an action", async (_name, leave) => {
  const { chosen, screen, thread } = await setUp();
  await using _screen = screen;
  await userEvent.click(thread, { button: "right" });
  await expect.element(item("Settle")).toBeVisible();
  await leave();
  await vi.waitFor(() => expect(chosen).toHaveBeenCalledWith(null));
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
});
