import { expect, it, vi } from "vite-plus/test";

import { fakeTimers } from "../../../test/render";
import { createSidebarRowPlace } from "./sidebarRowPlace";

/** A list whose last row was pressed, after which the rows above it went away. */
function pressedList(stack: DisposableStack) {
  stack.use(fakeTimers());
  const viewport = document.createElement("div");
  viewport.dataset.slot = "scroll-area-viewport";
  viewport.style.cssText = "height:400px;overflow:auto";
  const space = document.createElement("div");
  const list = document.createElement("ul");
  const room = document.createElement("div");
  list.append(
    ...Array.from({ length: 8 }, (_, index) => {
      const row = document.createElement("li");
      row.dataset.threadItem = `${index}`;
      row.style.height = "30px";
      row.append(document.createElement("button"));
      return row;
    }),
  );
  viewport.append(space, list, room);
  document.body.append(viewport);
  stack.defer(() => viewport.remove());
  const place = createSidebarRowPlace();
  stack.defer(place.attachSpace(space)!);
  stack.defer(place.attachRoom(room)!);
  const row = list.children[7] as HTMLElement;
  const beforeRest = vi.fn();
  const press = (change: () => void) => {
    place.hold(row.querySelector("button"));
    change();
    place.place(list, beforeRest);
  };
  const above = [...list.children].slice(0, 4);
  press(() => above.forEach((each) => each.remove()));
  const given = () => Number.parseFloat(space.style.height) || 0;
  expect(given()).toBe(120);
  return { above, beforeRest, given, list, press, viewport };
}

it("closes the space a second after the press, and says so before", () => {
  using stack = new DisposableStack();
  const { beforeRest, given } = pressedList(stack);
  vi.advanceTimersByTime(999);
  expect(given()).toBe(120);
  expect(beforeRest).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(given()).toBe(0);
  expect(beforeRest).toHaveBeenCalledOnce();
});

it("slides the list to its new place from where it was", () => {
  using stack = new DisposableStack();
  const { list } = pressedList(stack);
  const top = () => Math.round(list.getBoundingClientRect().top);
  const before = top();
  vi.advanceTimersByTime(1_000);
  const [slide] = list.getAnimations();
  slide!.pause();
  slide!.currentTime = 0;
  expect(top()).toBe(before);
  slide!.finish();
  expect(top()).toBe(before - 120);
});

it("holds the row where another press meets the list still sliding", () => {
  using stack = new DisposableStack();
  const { above, list, press } = pressedList(stack);
  vi.advanceTimersByTime(1_000);
  const [slide] = list.getAnimations();
  slide!.pause();
  slide!.currentTime = 50;
  const row = list.lastElementChild!;
  const top = row.getBoundingClientRect().top;
  press(() => list.prepend(...above));
  expect(row.getBoundingClientRect().top).toBeCloseTo(top, 0);
});

it("starts the second anew at another press", () => {
  using stack = new DisposableStack();
  const { above, given, press } = pressedList(stack);
  vi.advanceTimersByTime(900);
  press(() => above[0]!.remove());
  vi.advanceTimersByTime(900);
  expect(given()).toBe(120);
  vi.advanceTimersByTime(100);
  expect(given()).toBe(0);
});

it.each([
  ["a press", "pointerdown", "pointerup"],
  ["a drag", "dragstart", "dragend"],
])("waits for %s to end", (_, start, end) => {
  using stack = new DisposableStack();
  const { given, list, viewport } = pressedList(stack);
  list.dispatchEvent(new Event(start, { bubbles: true }));
  vi.advanceTimersByTime(5_000);
  viewport.dispatchEvent(new Event("pointerleave"));
  expect(given()).toBe(120);
  list.dispatchEvent(new Event(end, { bubbles: true }));
  vi.advanceTimersByTime(1_000);
  expect(given()).toBe(0);
});

it("waits for an open menu to close, also with the pointer in it", () => {
  using stack = new DisposableStack();
  const { given, viewport } = pressedList(stack);
  const menu = document.createElement("div");
  menu.role = "menu";
  menu.dataset.open = "";
  document.body.append(menu);
  stack.defer(() => menu.remove());
  viewport.dispatchEvent(new Event("pointerleave"));
  vi.advanceTimersByTime(5_000);
  expect(given()).toBe(120);
  menu.remove();
  vi.advanceTimersByTime(1_000);
  expect(given()).toBe(0);
});

it("waits until the list was not scrolled for a second", () => {
  using stack = new DisposableStack();
  const { given, viewport } = pressedList(stack);
  for (const _ of Array(5)) {
    vi.advanceTimersByTime(900);
    viewport.dispatchEvent(new Event("scroll"));
  }
  expect(given()).toBe(120);
  vi.advanceTimersByTime(1_000);
  expect(given()).toBe(0);
});
