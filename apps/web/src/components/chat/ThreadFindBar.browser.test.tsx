import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadFindBar } from "./ThreadFindBar";

const noop = () => {};
const counts = (above: number, below: number, total = above + below + 1) => ({
  above,
  below,
  here: 0,
  total,
});

function Bar(props: Partial<ComponentProps<typeof ThreadFindBar>>) {
  return (
    <ThreadFindBar
      open
      query="marmalade"
      counts={counts(2, 1)}
      status={null}
      focusRequestId={0}
      onRetry={noop}
      onQueryChange={noop}
      onUp={noop}
      onDown={noop}
      onClose={noop}
      {...props}
    />
  );
}

it.each([
  { name: "nothing matched", status: null, found: counts(0, 0, 0), says: true },
  { name: "something matched", status: null, found: counts(2, 0), says: false },
  { name: "the search still runs", status: "loading", found: null, says: false },
  { name: "the search failed", status: "error", found: null, says: false },
] as const)(
  "says what find leaves out only when nothing matched: $name",
  async ({ status, found, says }) => {
    await using _screen = await render(<Bar counts={found} status={status} />);
    await expect.element(page.getByRole("searchbox", { name: "Find in thread" })).toBeVisible();
    const note = page.getByText("Searches messages and visible steps, not tool output");
    if (says) await expect.element(note).toBeVisible();
    else await expect.element(note).not.toBeInTheDocument();
  },
);

it("says when a result could not be opened", async () => {
  await using _screen = await render(<Bar openFailed />);
  await expect.element(page.getByText("Couldn't open this result")).toBeVisible();
});

it("disables the way without a match, unless steps start over", async () => {
  await using screen = await render(<Bar counts={counts(14, 0)} />);
  const below = page.getByRole("button", { name: "Go to the match below, 0 below" });
  await expect.element(page.getByRole("button", { name: /14 above/ })).toBeEnabled();
  await expect.element(below).toBeDisabled();
  await screen.rerender(<Bar counts={counts(14, 0)} startsOver />);
  await expect.element(below).toBeEnabled();
});

it("names the end and offers the way to the other one only there", async () => {
  const onJump = vi.fn();
  await using screen = await render(<Bar counts={counts(14, 0)} onJump={onJump} />);
  const jump = page.getByRole("button", { name: "First match" });
  await expect.element(jump).not.toBeInTheDocument();
  await screen.rerender(
    <Bar counts={counts(14, 0)} onJump={onJump} end={{ side: "last", pushes: 1 }} />,
  );
  await expect.element(page.getByRole("status")).toHaveTextContent("Last match");
  await jump.click();
  expect(onJump).toHaveBeenCalledExactlyOnceWith("first");
});

it("goes down with Enter, up with Shift+Enter, and closes with Escape", async () => {
  const onUp = vi.fn();
  const onDown = vi.fn();
  const onClose = vi.fn();
  await using _screen = await render(<Bar onUp={onUp} onDown={onDown} onClose={onClose} />);
  await page.getByRole("searchbox").click();
  await userEvent.keyboard("{Enter}");
  expect([onUp.mock.calls.length, onDown.mock.calls.length]).toEqual([0, 1]);
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect([onUp.mock.calls.length, onDown.mock.calls.length]).toEqual([1, 1]);
  await userEvent.keyboard("{Escape}");
  expect(onClose).toHaveBeenCalledOnce();
});

it("shows its arrows while it still counts, and says how many matches are here", async () => {
  const onUp = vi.fn();
  await using screen = await render(<Bar counts={null} status="loading" onUp={onUp} />);
  await page.getByRole("button", { name: "Go to the match above" }).click();
  expect(onUp).toHaveBeenCalledOnce();
  await screen.rerender(<Bar counts={{ above: 2, here: 3, below: 1, total: 6 }} />);
  await expect.element(page.getByText("3 here")).toBeVisible();
});

it("says that it counts only once that takes a moment, and shows no number until then", async () => {
  await using screen = await render(<Bar counts={null} status="loading" />);
  // Not at once, or each letter typed would let it flicker.
  expect(page.getByText("Counting…").query()).toBeNull();
  await expect.element(page.getByText("Counting…")).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Go to the match above", exact: true }))
    .toBeEnabled();
  await screen.rerender(<Bar counts={counts(14, 0)} />);
  await expect.element(page.getByRole("button", { name: /14 above/ })).toBeVisible();
});

it("says at once that it counts when an arrow has to wait, and until it has counted", async () => {
  await using screen = await render(<Bar counts={null} status="loading" stepWaits />);
  expect(page.getByText("Counting…").query()).not.toBeNull();
  // The arrow has gone to the nearest match; the count goes on.
  await screen.rerender(<Bar counts={null} status="loading" />);
  expect(page.getByText("Counting…").query()).not.toBeNull();
  await screen.rerender(<Bar counts={counts(3, 0)} />);
  await expect.element(page.getByText("Counting…")).not.toBeInTheDocument();
});

it("keeps the word of an opened result when the reader types", async () => {
  await using screen = await render(<Bar focusSelects={false} />);
  const input = page.getByRole("searchbox").element() as HTMLInputElement;
  expect(document.activeElement).toBe(input);
  expect([input.selectionStart, input.selectionEnd]).toEqual([9, 9]);
  await screen.rerender(<Bar focusSelects focusRequestId={1} />);
  expect([input.selectionStart, input.selectionEnd]).toEqual([0, 9]);
});
