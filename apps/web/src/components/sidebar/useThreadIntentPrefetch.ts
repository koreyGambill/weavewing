import type { ScopedThreadRef } from "@t3tools/contracts";
import { type PointerEvent, useEffect, useRef } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { mountThreadDetail } from "~/state/threads";

const HOVER_DELAY_MS = 150;
const RELEASE_DELAY_MS = 1_000;

/** Warms a listed thread on pointer intent so its timeline can render on navigation. */
export function useThreadIntentPrefetch({ environmentId, threadId }: ScopedThreadRef) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const release = useRef<(() => void) | undefined>(undefined);
  const start = () => {
    clearTimeout(timer.current);
    if (release.current === undefined) {
      release.current = mountThreadDetail({ environmentId, threadId });
    }
  };
  const stop = useStableCallback(() => {
    clearTimeout(timer.current);
    release.current?.();
    release.current = undefined;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The row is keyed by scoped thread and releases its subscription on unmount.
  useEffect(() => stop, [stop]);

  const leave = () => {
    clearTimeout(timer.current);
    // Touch can leave the row before click, so give the timeline time to take over.
    if (release.current !== undefined) timer.current = setTimeout(stop, RELEASE_DELAY_MS);
  };
  return {
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "mouse") return;
      clearTimeout(timer.current);
      if (release.current === undefined) timer.current = setTimeout(start, HOVER_DELAY_MS);
    },
    onPointerLeave: leave,
    onPointerCancel: leave,
    onPointerDown: (event: PointerEvent) => {
      if (event.button === 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey) start();
    },
  };
}
