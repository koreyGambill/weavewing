import { useEffect, type RefObject } from "react";

import { collectFindRanges } from "../chat/threadFindHighlights";

const HIGHLIGHT = "weave-channel-search";

/** Marks the searched words in the messages, over the text, so Markdown stays as it is. */
export function useSearchHighlight(
  viewport: RefObject<HTMLElement | null>,
  words: readonly string[],
  shown: string,
) {
  // New messages need their words marked too.
  const searched = JSON.stringify([words, shown]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- paints the browser's highlights over the rendered messages
  useEffect(() => {
    const texts = (JSON.parse(searched) as [string[], string])[0];
    if (texts.length === 0 || !("highlights" in CSS)) return;
    const frame = requestAnimationFrame(() => {
      const scopes = viewport.current?.querySelectorAll("[data-channel-search-text]") ?? [];
      CSS.highlights.set(
        HIGHLIGHT,
        new Highlight(
          ...[...scopes].flatMap((scope) =>
            texts.flatMap((text) => collectFindRanges(scope, text, { collapseSpaces: true })),
          ),
        ),
      );
    });
    return () => {
      cancelAnimationFrame(frame);
      CSS.highlights.delete(HIGHLIGHT);
    };
  }, [searched, viewport]);
}
