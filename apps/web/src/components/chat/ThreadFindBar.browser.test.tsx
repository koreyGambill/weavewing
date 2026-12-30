import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { ThreadFindBar } from "./ThreadFindBar";

it.each([
  { name: "nothing matched", status: null, matchCount: 0, says: true },
  { name: "something matched", status: null, matchCount: 2, says: false },
  { name: "the search still runs", status: "loading", matchCount: 0, says: false },
  { name: "the search failed", status: "error", matchCount: 0, says: false },
] as const)(
  "says what find leaves out only when nothing matched: $name",
  async ({ status, matchCount, says }) => {
    const noop = () => {};
    await using _screen = await render(
      <ThreadFindBar
        open
        query="marmalade"
        matchCount={matchCount}
        status={status}
        activeIndex={0}
        focusRequestId={0}
        onRetry={noop}
        onQueryChange={noop}
        onNext={noop}
        onPrevious={noop}
        onClose={noop}
      />,
    );
    await expect.element(page.getByRole("searchbox", { name: "Find in thread" })).toBeVisible();
    const note = page.getByText("Searches messages and visible steps, not tool output");
    if (says) await expect.element(note).toBeVisible();
    else await expect.element(note).not.toBeInTheDocument();
  },
);

it("says when a result could not be opened", async () => {
  const noop = () => {};
  await using _screen = await render(
    <ThreadFindBar
      open
      openFailed
      query="marmalade"
      matchCount={3}
      status={null}
      activeIndex={0}
      focusRequestId={0}
      onRetry={noop}
      onQueryChange={noop}
      onNext={noop}
      onPrevious={noop}
      onClose={noop}
    />,
  );
  await expect.element(page.getByText("Couldn't open this result")).toBeVisible();
});
