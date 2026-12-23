import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { useStableCallback } from "../../hooks/useStableCallback";
import type { ArcSection } from "./arcSection";

interface ArcHistoryEntry {
  /** The panel or tile that wrote it, so another one leaves it alone. */
  readonly host: string;
  readonly section: ArcSection | null;
  /** Going back from here returns to the list. */
  readonly fromList: boolean;
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    arc?: ArcHistoryEntry;
  }
}

/**
 * Puts what the arc page shows into the browser's history, so Back and Forward walk through it. The
 * host keeps the section itself; an entry only says which one to show again.
 */
export function useArcHistory(
  host: string,
  section: ArcSection | null,
  onReturn: (section: ArcSection | null) => void,
) {
  const router = useRouter();
  const returned = useStableCallback(onReturn);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens to the browser's Back and Forward
  useEffect(
    () =>
      router.history.subscribe(({ location, action }) => {
        if (action.type === "PUSH" || action.type === "REPLACE") return;
        const { arc } = location.state;
        if (arc?.host === host) returned(arc.section);
      }),
    [router, host, returned],
  );

  const entry = () => router.history.location.state;
  /** Everything else the entry holds, and no second reveal of a message the address points at. */
  function kept() {
    const { __TSR_key, __TSR_index: _index, key: _key, ...state } = entry();
    return {
      ...state,
      ...(router.history.location.hash && __TSR_key
        ? { assistantCitationActivation: state.assistantCitationActivation ?? __TSR_key }
        : {}),
    };
  }
  const here = () => ({
    host,
    section,
    fromList: entry().arc?.host === host && entry().arc?.fromList === true,
  });

  return {
    push(next: ArcSection | null, fromList: boolean) {
      const { href } = router.history.location;
      const state = kept();
      router.history.replace(href, { ...state, arc: here() });
      // The two would otherwise merge into one entry, and this one would lose its place.
      router.history.flush();
      router.history.push(
        href,
        { ...state, arc: { host, section: next, fromList } },
        { ignoreBlocker: true },
      );
    },
    /** Returns to the list this was opened from; false when it was opened some other way. */
    backToList() {
      if (!here().fromList) return false;
      router.history.back({ ignoreBlocker: true });
      return true;
    },
  };
}
