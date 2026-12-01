import { useEffect, useEffectEvent, useState } from "react";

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
  readonly afterScroll?: (() => void) | undefined;
  readonly notFound: () => void;
}

export interface TimelineHistorySearchControls {
  readonly hasMoreHistory: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly onLoadEarlier: (throughEntryId?: string) => Promise<unknown>;
}

interface ActiveSearch<Row> extends TimelineHistorySearchRequest<Row> {
  readonly key: string;
  readonly pages: number;
  readonly loading: boolean;
}

export type TimelineHistorySearchStep =
  | { readonly _tag: "wait" }
  | { readonly _tag: "drop" }
  | { readonly _tag: "reveal"; readonly index: number }
  | { readonly _tag: "notFound" }
  | { readonly _tag: "load" };

/** What a search for a row does next, given the rows and history the timeline has now. */
export function nextTimelineHistorySearchStep<Row>(input: {
  readonly search: Pick<ActiveSearch<Row>, "key" | "locate" | "pages" | "loading">;
  readonly key: string;
  readonly rows: ReadonlyArray<Row>;
  readonly history: Omit<TimelineHistorySearchControls, "onLoadEarlier"> | undefined;
}): TimelineHistorySearchStep {
  const { search, history } = input;
  if (search.key !== input.key) return { _tag: "drop" };
  if (search.loading) return { _tag: "wait" };
  const index = search.locate(input.rows);
  if (index >= 0) return { _tag: "reveal", index };
  // Another request's page is in flight; the search resumes once it lands.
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
 * returned function starts a search and returns false when the thread has no earlier turns to
 * load, so the caller reports the row missing itself.
 */
export function useTimelineHistorySearch<Row>(input: {
  readonly key: string;
  readonly rows: ReadonlyArray<Row>;
  readonly history: TimelineHistorySearchControls | undefined;
  readonly reveal: (index: number, afterScroll?: () => void) => boolean;
}) {
  const { key, rows, history } = input;
  const [search, setSearch] = useState<ActiveSearch<Row> | null>(null);
  const reveal = useEffectEvent(input.reveal);
  const advance = useEffectEvent(() => {
    if (search === null) return;
    const step = nextTimelineHistorySearchStep({ search, key, rows, history });
    switch (step._tag) {
      case "wait":
        return;
      case "drop":
        setSearch(null);
        return;
      case "reveal":
        setSearch(null);
        if (!reveal(step.index, search.afterScroll)) search.notFound();
        return;
      case "notFound":
        setSearch(null);
        search.notFound();
        return;
      case "load": {
        const loading = { ...search, pages: search.pages + 1, loading: true };
        setSearch(loading);
        const settle = () =>
          setSearch((current) => (current === loading ? { ...loading, loading: false } : current));
        void history?.onLoadEarlier(search.throughEntryId).then(settle, settle);
      }
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- requests earlier history pages until the sought row is loaded, then scrolls the list to it
  useEffect(() => {
    advance();
  }, [search, key, rows, history?.loading, history?.hasMoreHistory, history?.error]);

  const showsLoading = search !== null && search.pages > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows a toast in the external toast stack while a search pages history
  useEffect(() => {
    if (!showsLoading) return;
    let toastId: string | undefined;
    const timer = setTimeout(() => {
      toastId = toastManager.add({ type: "loading", title: "Loading earlier turns…" });
    }, LOADING_TOAST_DELAY_MS);
    return () => {
      clearTimeout(timer);
      if (toastId !== undefined) toastManager.close(toastId);
    };
  }, [showsLoading]);

  return (request: TimelineHistorySearchRequest<Row>) => {
    if (history?.hasMoreHistory !== true) return false;
    setSearch({ ...request, key, pages: 0, loading: false });
    return true;
  };
}
