import { useRef } from "react";
import { expect, it, vi } from "vite-plus/test";

import { fakeTimers, render, stubGlobal } from "../../../test/render";
import { useSeenOnScreen } from "./useSeenOnScreen";

function Rows({
  shown,
  wanted = ["first", "later"],
  onSeen,
}: {
  shown: readonly string[];
  wanted?: readonly string[];
  onSeen: (keys: readonly string[]) => void;
}) {
  const viewport = useRef<HTMLDivElement>(null);
  useSeenOnScreen(viewport, wanted, onSeen);
  return (
    <div ref={viewport} style={{ height: 200, overflow: "auto" }}>
      {shown.map((key) => (
        <div key={key} data-channel-post-key={key} style={{ height: 40 }}>
          {key}
        </div>
      ))}
    </div>
  );
}

it("sees a message that is drawn later", async () => {
  using _focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const onSeen = vi.fn();
  await using screen = await render(<Rows shown={["first"]} onSeen={onSeen} />);
  await vi.waitFor(() => expect(onSeen).toHaveBeenCalledWith(["first"]), { timeout: 5_000 });
  await screen.rerender(<Rows shown={["first", "later"]} onSeen={onSeen} />);
  await vi.waitFor(() => expect(onSeen).toHaveBeenLastCalledWith(["later"]), { timeout: 5_000 });
  expect(onSeen).toHaveBeenCalledTimes(2);
});

/** Puts the clock and the browser's reports on what is near the page into the test's hands. */
function controlled() {
  const stack = new DisposableStack();
  const focus = stack.use(vi.spyOn(document, "hasFocus").mockReturnValue(true));
  stack.use(fakeTimers());
  const reports: ((row: Element) => void)[] = [];
  stack.use(
    stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: (entries: object[]) => void) {
          reports.push((target) => callback([{ target, isIntersecting: true }]));
        }
        observe() {}
        disconnect() {}
      },
    ),
  );
  return {
    focus,
    near: (row: Element) => reports.at(-1)!(row),
    [Symbol.dispose]: () => stack.dispose(),
  };
}

it("starts the time anew when the user comes back to the window", async () => {
  using control = controlled();
  control.focus.mockReturnValue(false);
  const onSeen = vi.fn();
  await using screen = await render(<Rows shown={["first"]} onSeen={onSeen} />);
  control.near(screen.getByText("first").element());
  vi.advanceTimersByTime(10_000);
  expect(onSeen).not.toHaveBeenCalled();
  control.focus.mockReturnValue(true);
  window.dispatchEvent(new Event("focus"));
  vi.advanceTimersByTime(1_250);
  expect(onSeen).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(onSeen).toHaveBeenCalledExactlyOnceWith(["first"]);
});

it("does not count a message while anything lies over it", async () => {
  using control = controlled();
  const onSeen = vi.fn();
  await using screen = await render(<Rows shown={["first"]} onSeen={onSeen} />);
  const row = screen.getByText("first").element();
  control.near(row);
  vi.advanceTimersByTime(1_000);
  // Any layer, for example a menu, also one that covers only a part.
  const { left, top, width } = row.getBoundingClientRect();
  const cover = document.createElement("div");
  cover.style.cssText = `position:fixed;left:${left + width / 2}px;top:${top}px;width:400px;height:400px`;
  document.body.append(cover);
  using _cover = { [Symbol.dispose]: () => cover.remove() };
  vi.advanceTimersByTime(10_000);
  expect(onSeen).not.toHaveBeenCalled();
  cover.remove();
  vi.advanceTimersByTime(1_250);
  expect(onSeen).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(onSeen).toHaveBeenCalledExactlyOnceWith(["first"]);
});

it("counts a message taller than the page once its end was there, and anew when it grows", async () => {
  using control = controlled();
  const onSeen = vi.fn();
  await using screen = await render(<Rows shown={["first"]} onSeen={onSeen} />);
  const row = screen.getByText("first").element() as HTMLElement;
  const scroller = row.parentElement!;
  row.style.height = "900px";
  control.near(row);
  vi.advanceTimersByTime(10_000);
  expect(onSeen).not.toHaveBeenCalled();
  scroller.scrollTop = 900;
  vi.advanceTimersByTime(1_000);
  // Its end stays in view, as in a list that follows its newest message.
  row.style.height = "1000px";
  scroller.scrollTop = 1_000;
  vi.advanceTimersByTime(1_250);
  expect(onSeen).not.toHaveBeenCalled();
  vi.advanceTimersByTime(500);
  expect(onSeen).toHaveBeenCalledExactlyOnceWith(["first"]);
});

it("can see a message once more after it was read and marked as unread", async () => {
  using control = controlled();
  const onSeen = vi.fn();
  await using screen = await render(<Rows shown={["first"]} onSeen={onSeen} />);
  control.near(screen.getByText("first").element());
  vi.advanceTimersByTime(2_000);
  expect(onSeen).toHaveBeenCalledTimes(1);
  await screen.rerender(<Rows shown={["first"]} wanted={[]} onSeen={onSeen} />);
  await screen.rerender(<Rows shown={["first"]} onSeen={onSeen} />);
  vi.advanceTimersByTime(2_000);
  expect(onSeen).toHaveBeenCalledTimes(2);
});
