import "../../index.css";
import { createRef } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { removeLocalStorageItem } from "../../hooks/useLocalStorage";
import { MinimizedTileStack } from "./MinimizedTileStack";

const STORAGE_KEY = "weave:minimized-tile-stack-corner";
const groups = [
  { id: "a", title: "Alpha" },
  { id: "b", title: "Beta" },
];

async function renderStack(onRestore = vi.fn()) {
  const container = document.createElement("div");
  container.style.cssText = "position: relative; width: 800px; height: 600px;";
  const screen = await render(
    <MinimizedTileStack groups={groups} onRestore={onRestore} buttonRef={createRef()} />,
    { container },
  );
  const button = screen.getByRole("button", { name: "Minimized tiles (2)" });
  const element = button.element() as HTMLButtonElement;
  const offsetFromCorner = () => {
    const box = element.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    return {
      left: box.left - bounds.left,
      top: box.top - bounds.top,
      right: bounds.right - box.right,
      bottom: bounds.bottom - box.bottom,
    };
  };
  return { screen, button, element, container, offsetFromCorner };
}

function pointer(element: Element, type: string, clientX: number, clientY: number) {
  element.dispatchEvent(
    new PointerEvent(type, {
      bubbles: true,
      cancelable: true,
      pointerId: 7,
      pointerType: "mouse",
      button: 0,
      buttons: type === "pointerup" ? 0 : 1,
      clientX,
      clientY,
    }),
  );
}

it("opens the restore menu on a plain click and does not move", async () => {
  removeLocalStorageItem(STORAGE_KEY);
  const onRestore = vi.fn();
  const stack = await renderStack(onRestore);
  await using _screen = stack.screen;

  await userEvent.click(stack.button);
  await userEvent.click(page.getByRole("menuitem", { name: "Restore tile: Beta" }));

  expect(onRestore).toHaveBeenCalledWith("b");
  expect(stack.offsetFromCorner().right).toBe(12);
  expect(stack.offsetFromCorner().bottom).toBe(12);
  expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
});

it("snaps a dragged button to the nearest corner and remembers it", async () => {
  removeLocalStorageItem(STORAGE_KEY);
  const first = await renderStack();
  {
    await using _screen = first.screen;
    const { element, container } = first;
    // Synthetic pointers have no active pointer id to capture.
    element.setPointerCapture = () => undefined;
    const start = element.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    pointer(element, "pointerdown", start.left + 4, start.top + 4);
    pointer(element, "pointermove", bounds.left + 200, bounds.top + 150);
    pointer(element, "pointermove", bounds.left + 100, bounds.top + 120);
    pointer(element, "pointerup", bounds.left + 100, bounds.top + 120);
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    await vi.waitFor(() => expect(first.offsetFromCorner()).toMatchObject({ left: 12, top: 12 }));
    expect(element.parentElement!.style.transform).toBe("");
    await expect.element(page.getByRole("menu")).not.toBeInTheDocument();
    expect(localStorage.getItem(STORAGE_KEY)).toBe('"top-left"');
  }

  const second = await renderStack();
  await using _screen = second.screen;
  expect(second.offsetFromCorner()).toMatchObject({ left: 12, top: 12 });
});

it("moves between corners with Shift+Arrow keys and still opens from the keyboard", async () => {
  removeLocalStorageItem(STORAGE_KEY);
  const stack = await renderStack();
  await using _screen = stack.screen;
  stack.element.focus();

  await userEvent.keyboard("{Shift>}{ArrowUp}{/Shift}");
  await vi.waitFor(() => expect(stack.offsetFromCorner()).toMatchObject({ right: 12, top: 12 }));
  await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
  await vi.waitFor(() => expect(stack.offsetFromCorner()).toMatchObject({ left: 12, top: 12 }));
  await expect.element(stack.button).toHaveFocus();
  await expect.element(page.getByRole("menu")).not.toBeInTheDocument();

  await userEvent.keyboard("{Enter}");
  await expect.element(page.getByRole("menuitem", { name: "Restore all tiles" })).toBeVisible();
});
