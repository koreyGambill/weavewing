import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";

import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { RememberedTimelinePosition } from "./timelineScrollAnchoring";
import type { TimelineViewport } from "./timelineViewport";
import {
  jumpEnding,
  MAX_HISTORY_SEARCH_PAGES,
  type TimelineHistorySearchControls,
} from "./useTimelineHistorySearch";

/**
 * Loads earlier history until the row the reader left is there, so the restore can land on it.
 * With a known message there, one jump gets it however far back it is; without, page by page.
 * Returns true while the restore has to wait. Any navigation gives up waiting.
 */
export function useRememberedRowHistory(input: {
  readonly identity: string;
  /** The place to restore, or undefined when the thread opens at its end. */
  readonly position: RememberedTimelinePosition | undefined;
  readonly rows: ReadonlyArray<MessagesTimelineRow>;
  readonly history: TimelineHistorySearchControls | undefined;
  readonly viewportRef: RefObject<TimelineViewport | null>;
  readonly onAbandoned: (identity: string) => void;
}): boolean {
  const { identity, position, rows, history, viewportRef, onAbandoned } = input;
  const [loaded, setLoaded] = useState({ identity, pages: 0 });
  const pages = loaded.identity === identity ? loaded.pages : 0;
  const oldest = rows.find((row) => row.createdAt !== null)?.createdAt;
  const olderThanLoaded =
    position?.rowCreatedAt === undefined || oldest == null || position.rowCreatedAt <= oldest;
  const waiting =
    position !== undefined &&
    history?.hasMoreHistory === true &&
    history.error === null &&
    pages < MAX_HISTORY_SEARCH_PAGES &&
    rows.length > 0 &&
    olderThanLoaded &&
    !rows.some((row) => row.id === position.rowId);
  const request = waiting && !history.loading ? `${identity}:${pages}` : null;
  const requestedRef = useRef<string | null>(null);
  const load = useEffectEvent((next: string) => {
    if (requestedRef.current === next) return;
    requestedRef.current = next;
    const settle = (result?: unknown) => {
      const ended = jumpEnding(result);
      setLoaded({ identity, pages: ended === null ? pages + 1 : MAX_HISTORY_SEARCH_PAGES });
      if (ended === "stopped") onAbandoned(identity);
    };
    void history?.onLoadEarlier(position?.throughEntryId).then(settle, () => settle());
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- requests the next history page while the row to restore is not loaded
  useEffect(() => {
    if (request !== null) load(request);
  }, [request]);
  // The restore announces its own navigation from a layout effect once the row is there. Ending this
  // subscription any later would take that for the reader's and cut the restore off.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- subscribes to the viewport, so a reader who scrolls while the row loads keeps the new place
  useLayoutEffect(() => {
    if (!waiting) return;
    return viewportRef.current?.subscribe(() => onAbandoned(identity));
  }, [identity, onAbandoned, viewportRef, waiting]);
  return waiting;
}
