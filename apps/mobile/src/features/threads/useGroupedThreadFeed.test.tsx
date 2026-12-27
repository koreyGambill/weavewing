import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it } from "vite-plus/test";

import { type ThreadFeedRow, useGroupedThreadFeed } from "./pending-thread-feed";

const message = (id: string) =>
  ({
    type: "message",
    id,
    createdAt: "2026-12-27T00:00:00.000Z",
    message: { id, role: "user", text: id, createdAt: "2026-12-27T00:00:00.000Z" },
  }) as ThreadFeedRow;

it("hands the list the same rows until one of them, or how they group, changes", async () => {
  const seen: Array<ReturnType<typeof useGroupedThreadFeed>> = [];
  function Feed(props: { feed: ThreadFeedRow[]; anchor?: number; renders: number }) {
    seen.push(useGroupedThreadFeed(props.feed, undefined, props.anchor));
    return null;
  }
  const root = createRoot(document.createElement("div"));
  let renders = 0;
  const render = async (feed: ThreadFeedRow[], anchor?: number) => {
    await act(async () => root.render(<Feed feed={feed} anchor={anchor} renders={renders++} />));
    return seen.at(-1)!;
  };
  const feed = [message("a"), message("b")];
  const first = await render(feed);
  expect(await render(feed)).toBe(first);

  const anchored = await render(feed, 0);
  expect(anchored).not.toBe(first);
  expect(anchored[0]!.userMessageGrouping.groupedWithNext).toBe(false);

  const longer = await render([...feed, message("c")]);
  expect(longer.map((row) => row.id)).toEqual(["a", "b", "c"]);
  await act(async () => root.unmount());
});
