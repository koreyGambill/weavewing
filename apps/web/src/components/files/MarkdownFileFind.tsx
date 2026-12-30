import { useEffect, useState } from "react";

import { ThreadFindBar } from "../chat/ThreadFindBar";
import { collectFindRanges, revealFolded } from "../chat/threadFindHighlights";

const canPaint = typeof Highlight !== "undefined" && CSS.highlights !== undefined;
// Files in several tiles can be searched at once, so they share these and add only their own marks.
const marks = canPaint ? new Highlight() : null;
const activeMark = canPaint ? new Highlight() : null;

// The bar lies over the top of the file.
const BAR_HEIGHT = 56;

/** Scrolls the file, and a wide table or code block inside it, no further than the match needs. */
function scrollToMatch(range: Range) {
  for (
    let box = range.startContainer.parentElement;
    box !== null && !box.matches("[data-file-find-scope]");
    box = box.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(box);
    const match = range.getBoundingClientRect();
    const view = box.getBoundingClientRect();
    const scrolls = (overflow: string) => overflow === "auto" || overflow === "scroll";
    if (scrolls(overflowY) && (match.top < view.top + BAR_HEIGHT || match.bottom > view.bottom))
      box.scrollTop += (match.top + match.bottom - view.top - view.bottom) / 2;
    if (scrolls(overflowX) && (match.left < view.left || match.right > view.right))
      box.scrollLeft += (match.left + match.right - view.left - view.right) / 2;
  }
}

/** Finds text in a formatted file: marks every match and steps through them. */
export function MarkdownFileFind(props: {
  readonly container: HTMLElement;
  readonly focusRequestId: number;
  readonly onClose: () => void;
}) {
  const { container } = props;
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<readonly Range[]>([]);
  const [index, setIndex] = useState(0);
  const activeIndex = Math.max(0, Math.min(index, matches.length - 1));
  const active = matches[activeIndex] ?? null;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the matches from the formatted DOM, again whenever its text or folds change
  useEffect(() => {
    let frame = 0;
    const read = () => setMatches(collectFindRanges(container, query, { collapseSpaces: true }));
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(read);
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["hidden"],
    });
    read();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [container, query]);

  // Stepping moves two marks, however many matches there are. This effect comes first, so that its
  // cleanup hands the selected mark back before the one below clears them all.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- paints the selected CSS Highlight range and scrolls to it
  useEffect(() => {
    if (active === null) return;
    if (!revealFolded(active, container)) scrollToMatch(active);
    marks?.delete(active);
    activeMark?.add(active);
    return () => {
      activeMark?.delete(active);
      marks?.add(active);
    };
  }, [active, container]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- paints the CSS Highlight ranges of all matches
  useEffect(() => {
    if (marks === null || activeMark === null) return;
    CSS.highlights.set("weave-file-find", marks);
    CSS.highlights.set("weave-file-find-active", activeMark);
    for (const match of matches) if (!activeMark.has(match)) marks.add(match);
    return () => {
      for (const match of matches) marks.delete(match);
    };
  }, [matches]);

  const step = (by: 1 | -1) =>
    setIndex(matches.length === 0 ? 0 : (activeIndex + by + matches.length) % matches.length);
  return (
    <ThreadFindBar
      open
      label="Find in file"
      emptyHint="Searches the text as shown, not its Markdown source"
      query={query}
      startsOver
      counts={{
        above: active === null ? 0 : activeIndex,
        below: active === null ? 0 : matches.length - 1 - activeIndex,
        here: 0,
        total: matches.length,
      }}
      status={null}
      onRetry={() => {}}
      focusRequestId={props.focusRequestId}
      onQueryChange={(next) => {
        setQuery(next);
        setIndex(0);
      }}
      onDown={() => step(1)}
      onUp={() => step(-1)}
      onClose={props.onClose}
    />
  );
}
