import type { ComponentProps } from "react";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadFindBar } from "./ThreadFindBar";

const noop = () => {};
const counts = (above: number, below: number, visible = 0) => ({ above, below, visible });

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
  { name: "nothing matched", status: null, found: counts(0, 0), says: true },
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

it("goes down with Enter and up with Shift+Enter", async () => {
  const onUp = vi.fn();
  const onDown = vi.fn();
  await using _screen = await render(<Bar onUp={onUp} onDown={onDown} />);
  await page.getByRole("searchbox").click();
  await userEvent.keyboard("{Enter}");
  expect([onUp.mock.calls.length, onDown.mock.calls.length]).toEqual([0, 1]);
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect([onUp.mock.calls.length, onDown.mock.calls.length]).toEqual([1, 1]);
});
