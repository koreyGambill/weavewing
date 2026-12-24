import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";

import { collectThreadFindRanges, useThreadFindHighlights } from "./threadFindHighlights";

function row(html: string) {
  const container = document.createElement("div");
  container.innerHTML = `<div data-timeline-row-id="row"><div data-thread-find-text>${html}</div></div>`;
  return container;
}

describe("collectThreadFindRanges", () => {
  it("finds matches split across inline token spans, in order", () => {
    const container = row(
      "<pre><code><span>con</span><span>st</span> a = <span>c</span>onst; const</code></pre>",
    );
    const ranges = collectThreadFindRanges(container, "const");
    expect(ranges.map((match) => [match.occurrence, match.range.toString()])).toEqual([
      [0, "const"],
      [1, "const"],
      [2, "const"],
    ]);
  });

  it("selects the matched characters after a CRLF line ending", () => {
    const container = row("<div></div>");
    // React writes text nodes directly, so a CRLF survives that HTML parsing would normalize.
    container
      .querySelector("[data-thread-find-text] div")!
      .append(document.createTextNode("alpha\r\nbeta crlfneedle\r\ngamma"));
    expect(
      collectThreadFindRanges(container, "crlfneedle").map(({ range }) => range.toString()),
    ).toEqual(["crlfneedle"]);
    expect(
      collectThreadFindRanges(container, "alpha beta").map(({ range }) => range.toString()),
    ).toEqual(["alpha\r\nbeta"]);
  });
});

function Highlights(props: Parameters<typeof useThreadFindHighlights>[0]) {
  useThreadFindHighlights(props);
  return null;
}

it("paints every match when one row has more matches than a call can take as arguments", async () => {
  const count = 200_000;
  const onActiveRange = vi.fn<(range: Range | null) => void>();
  await using _screen = await render(
    <Highlights
      container={row("e x".repeat(count))}
      query="e"
      activeRowId="row"
      activeOccurrence={count - 1}
      onActiveRange={onActiveRange}
    />,
  );
  expect(CSS.highlights.get("weave-thread-find")?.size).toBe(count - 1);
  expect(CSS.highlights.get("weave-thread-find-active")?.size).toBe(1);
  expect(onActiveRange.mock.lastCall?.[0]?.startOffset).toBe((count - 1) * 3);
});

it.each([
  "weave-thread-find",
  "weave-thread-find-active",
  "weave-bookmark",
  "weave-comment",
  "weave-comment-active",
  "weave-assistant-citation-comment",
])("styles %s in the thread's rows, and costs the rest of the app nothing", async (name) => {
  await using screen = await render(
    <>
      <div data-timeline-row-id="row">
        <p>In a row</p>
      </div>
      <p>Elsewhere</p>
    </>,
  );
  const [inRow, elsewhere] = [...screen.container.querySelectorAll("p")].map(
    (text) => getComputedStyle(text, `::highlight(${name})`).backgroundColor,
  );
  expect(inRow).not.toBe("rgba(0, 0, 0, 0)");
  expect(elsewhere).toBe("rgba(0, 0, 0, 0)");
});
