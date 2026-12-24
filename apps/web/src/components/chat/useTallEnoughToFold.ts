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
    const measure = () => {
      const remPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      setTallEnough(content.offsetHeight >= minimumHeightRem * remPx);
    };
    // The observer also reports the first height, before the paint. Reading it here would lay out
    // the whole page again for every round of rows the message list mounts.
    return observeResize(content, measure);
  }, [enabled, minimumHeightRem]);
  return { ref, tallEnough: enabled && tallEnough };
}
