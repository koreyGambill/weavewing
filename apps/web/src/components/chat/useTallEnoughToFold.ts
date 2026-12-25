import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";

// The folds clip with `max-h-44`, which is 11rem.
const FOLDED_HEIGHT_REM = 11;
const DEFAULT_MINIMUM_HEIGHT_REM = FOLDED_HEIGHT_REM * 2;

/**
 * Put `ref` on the unclipped content inside a fold. `tallEnough` is true when that content is at
 * least twice the default folded height. Other cards can provide their own minimum height.
 */
export function useTallEnoughToFold(enabled = true, minimumHeightRem = DEFAULT_MINIMUM_HEIGHT_REM) {
  const ref = useRef<HTMLDivElement>(null);
  const [tallEnough, setTallEnough] = useState(false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the fold depends on the rendered height, which only the DOM knows
  useLayoutEffect(() => {
    const content = ref.current;
    if (!enabled || !content) return;
    const fold = content.closest("[data-tall-fold]");
    const measure = () => {
      const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const tall = content.offsetHeight >= minimumHeightRem * remPx;
      // The message list measures its rows before React renders the state again. Styles that change
      // the height follow this attribute, so the list never sees the unfolded height.
      fold?.toggleAttribute("data-tall", tall);
      setTallEnough(tall);
    };
    // Reading the height here lays out the page. Outside a list, the observer's first report does.
    if (fold) measure();
    return observeResize(content, measure);
  }, [enabled, minimumHeightRem]);
  return { ref, tallEnough: enabled && tallEnough };
}
