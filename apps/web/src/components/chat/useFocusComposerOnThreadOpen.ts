import type { ScopedThreadRef } from "@weave/contracts";
import { useEffect } from "react";

import { threadHandoffStore } from "../../threadHandoff";
import { restoreFocusOnThreadEnter } from "../../lib/terminalFocus";

/** Restores thread focus, landing the caret a frame after composer entry. */
export function useFocusComposerOnThreadOpen(
  threadRef: ScopedThreadRef | null,
  root: HTMLElement | null,
  enabled: boolean,
  terminalOpen: boolean,
  focusComposer: () => void,
) {
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- restores DOM focus on thread entry and after the drawer opens or closes
  useEffect(() => {
    if (!threadRef || !enabled || !root) return;
    let frame: number | undefined;
    const leave = restoreFocusOnThreadEnter(threadRef, {
      root,
      focusComposer: () => {
        frame = window.requestAnimationFrame(() => {
          // Double-clicking a sidebar row opens its thread and its rename field in one gesture.
          if (document.activeElement?.matches("[data-sidebar-row] input")) return;
          // The user went to another field while this thread was opening.
          const { claimedFocus } = threadHandoffStore.getState();
          if (claimedFocus !== null && document.activeElement === claimedFocus) return;
          // Focus the side panel took, such as a legacy tool link opening its view, stays there.
          if (document.activeElement?.closest("[data-side-area]")) return;
          // A message result opened find along with its thread, to step on from there.
          if (document.activeElement?.closest("[data-thread-find-bar]")) return;
          // A card outside the tab order has focus only because the user jumped to it.
          if (document.activeElement?.closest('[data-timeline-root] [tabindex="-1"]')) return;
          focusComposer();
        });
      },
    });
    return () => {
      leave();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, [
    threadRef,
    root,
    enabled,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Drawer visibility changes also restore focus after explicit open/close actions.
    terminalOpen,
    focusComposer,
  ]);
}
