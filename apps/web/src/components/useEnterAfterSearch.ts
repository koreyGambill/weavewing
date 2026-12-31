import { useEffect, useEffectEvent, useRef } from "react";

/**
 * Lets Enter wait for hits that are still on their way, then opens the first one. A search that
 * changes meanwhile forgets it. `search` names everything the hits depend on, not only the text.
 *
 * @returns Handles an Enter; false when the hits are there and it is not needed.
 */
export function useEnterAfterSearch(
  search: string,
  isSearching: boolean,
  openFirst: () => void,
): () => boolean {
  const enteredFor = useRef<string | null>(null);
  const openFirstNow = useEffectEvent(openFirst);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the server's answer, not an event here, is what the Enter waits for
  useEffect(() => {
    if (enteredFor.current !== search) {
      enteredFor.current = null;
      return;
    }
    if (isSearching) return;
    enteredFor.current = null;
    openFirstNow();
  }, [search, isSearching]);
  return () => {
    if (!isSearching) return false;
    enteredFor.current = search;
    return true;
  };
}
