import * as Predicate from "effect/Predicate";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { toastManager } from "../ui/toast";

/** The most history pages one reveal loads before it reports its row missing. */
export const MAX_HISTORY_SEARCH_PAGES = 20;
// A search that finds its row this quickly shows no loading toast, so the toast never flashes.
const LOADING_TOAST_DELAY_MS = 300;

export interface TimelineHistorySearchRequest<Row> {
  /** The index of the sought row in `rows`, or -1 while it is not loaded. */
  readonly locate: (rows: ReadonlyArray<Row>) => number;
  /** The history entry to load through in one request, when the caller knows it. */
  readonly throughEntryId?: string | undefined;
  /** Jump directly when the destination is outside the rendered list buffer. */
  readonly jumpIfUnbuffered?: boolean | undefined;
  /** Runs with the row the list scrolled to. */
  readonly afterScroll?: ((row: Row) => void) | undefined;
  readonly notFound: () => void;
}

export interface TimelineHistorySearchControls {
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onStopJump: (throughEntryId: string) => void;
  readonly onLoadEarlier: (throughEntryId?: string) => Promise<unknown>;
}

interface ActiveSearch<Row> extends TimelineHistorySearchRequest<Row> {
  readonly key: string;
  /** Pages this search has loaded so far. */
  readonly pages: number;
}

export type TimelineHistorySearchStep =
  | { readonly _tag: "wait" }
  | { readonly _tag: "drop" }
  | { readonly _tag: "reveal"; readonly index: number }
  | { readonly _tag: "notFound" }
  | { readonly _tag: "load" };

/** How loading through an entry ended without it, or null when the search goes on. */
export function jumpEnding(result: unknown): "notFound" | "stopped" | null {
  if (!Predicate.hasProperty(result, "value")) return null;
  if (Predicate.isTagged(result.value, "notFound")) return "notFound";
  return Predicate.isTagged(result.value, "stopped") ? "stopped" : null;
}

/** What a search for a row does next, given the rows and history the timeline has now. */
export function nextTimelineHistorySearchStep<Row>(input: {
  readonly search: Pick<ActiveSearch<Row>, "key" | "locate" | "pages">;
  readonly key: string;
  readonly rows: ReadonlyArray<Row>;
  readonly history: Omit<TimelineHistorySearchControls, "onLoadEarlier" | "onStopJump"> | undefined;
}): TimelineHistorySearchStep {
  const { search, history } = input;
  if (search.key !== input.key) return { _tag: "drop" };
  const index = search.locate(input.rows);
  if (index >= 0) return { _tag: "reveal", index };
  // A page is in flight, from this search or another request; the search resumes once it lands.
  if (history?.loading) return { _tag: "wait" };
  // An error left by an earlier page gets one retry, because loading again clears it.
  if (
    !history?.hasMoreHistory ||
    (search.pages > 0 && history.error !== null) ||
    search.pages >= MAX_HISTORY_SEARCH_PAGES
  )
    return { _tag: "notFound" };
  return { _tag: "load" };
}

/**
 * Loads earlier turns until a row a reveal asked for is in the timeline, then reveals it. The
 * returned `start` returns false when the thread has no earlier turns to load, so the caller
 * reports the row missing itself.
 */
export function useTimelineHistorySearch<Row>(input: {
  readonly key: string;
  readonly rows: ReadonlyArray<Row>;
  readonly history: TimelineHistorySearchControls | undefined;
  readonly reveal: (index: number, request: TimelineHistorySearchRequest<Row>) => boolean;
}) {
  const { key, rows, history } = input;
  // Each snapshot is examined until it loads a page or ends; the page's settle sets the next one.
  const [search, setSearch] = useState<ActiveSearch<Row> | null>(null);
  const consumedRef = useRef<ActiveSearch<Row> | null>(null);
  const loadingToastRef = useRef<{ timer?: ReturnType<typeof setTimeout>; id?: string }>({});
  const reveal = useEffectEvent(input.reveal);
  const hideLoadingToast = useEffectEvent(() => {
    const toast = loadingToastRef.current;
    clearTimeout(toast.timer);
    if (toast.id !== undefined) toastManager.close(toast.id);
    loadingToastRef.current = {};
  });
  const showLoadingToast = useEffectEvent(() => {
    if (loadingToastRef.current.timer !== undefined) return;
    loadingToastRef.current = {
      timer: setTimeout(() => {
        loadingToastRef.current.id = toastManager.add({
          type: "loading",
          title: "Loading earlier…",
        });
      }, LOADING_TOAST_DELAY_MS),
    };
  });

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- requests earlier history pages until the sought row is loaded, then scrolls the list to it
  useEffect(() => {
    if (search === null) hideLoadingToast();
    if (search === null || consumedRef.current === search) return;
    const step = nextTimelineHistorySearchStep({ search, key, rows, history });
    if (step._tag === "wait") return;
    consumedRef.current = search;
    if (step._tag === "load") {
      // The timeline itself says so where it loads through a known entry.
      if (search.throughEntryId === undefined) showLoadingToast();
      const settle = (result?: unknown) => {
        const ended = jumpEnding(result);
        setSearch((current) => {
          if (current !== search) return current;
          if (ended === "stopped") return null;
          return {
            ...search,
            pages: ended === "notFound" ? MAX_HISTORY_SEARCH_PAGES : search.pages + 1,
          };
        });
      };
      void history?.onLoadEarlier(search.throughEntryId).then(settle, () => settle());
      return;
    }
    hideLoadingToast();
    if (step._tag === "reveal" && reveal(step.index, search)) return;
    if (step._tag !== "drop") search.notFound();
  }, [search, key, rows, history]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- removes the loading toast from the external toast stack when the timeline unmounts mid-search
  useEffect(() => () => hideLoadingToast(), []);

  const leave = (next: ActiveSearch<Row> | null) => {
    const left = search?.throughEntryId;
    if (left !== undefined && left !== next?.throughEntryId) history?.onStopJump(left);
    setSearch(next);
  };
  return {
    start: (request: TimelineHistorySearchRequest<Row>) => {
      if (history?.hasMoreHistory !== true) return false;
      leave({ ...request, key, pages: 0 });
      return true;
    },
    /** The reader goes somewhere else. */
    cancel: () => {
      if (search !== null) leave(null);
    },
  };
}
