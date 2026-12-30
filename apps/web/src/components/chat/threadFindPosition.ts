import type { ThreadFindMatch, ThreadFindStart } from "@weave/client-runtime/state/thread-find";
import { collectThreadFindRanges } from "./threadFindHighlights";

const visibleRows = (container: HTMLElement, bottomInset: number) => {
  const { top, bottom: edge } = container.getBoundingClientRect();
  const bottom = edge - bottomInset;
  const rows = [...container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
    .map((row) => ({ row, rect: row.getBoundingClientRect() }))
    .filter(({ rect }) => rect.height > 0 && rect.bottom > top && rect.top < bottom)
    .sort((a, b) => a.rect.top - b.rect.top);
  return { rows, top, bottom };
};

/** The matches the reader can see whole, from the top down. */
export function readVisibleMatches(
  container: HTMLElement,
  query: string,
  bottomInset: number,
): readonly Pick<ThreadFindMatch, "entryId" | "occurrence">[] {
  const { rows, top, bottom } = visibleRows(container, bottomInset);
  return rows.flatMap(({ row }) =>
    collectThreadFindRanges(row, query).flatMap(({ rowId, occurrence, range }) => {
      const rect = range.getBoundingClientRect();
      return rect.height > 0 && rect.top >= top && rect.bottom <= bottom
        ? [{ entryId: rowId, occurrence }]
        : [];
    }),
  );
}

/**
 * Where the view ends: the matches before this place are on screen or above it, the others below.
 * Undefined at the thread's end. `entryFrom` names the first message in or after a row.
 */
export function readThreadFindViewEnd(
  container: HTMLElement,
  query: string,
  entryFrom: (rowId: string, offset: 0 | 1) => string | undefined,
  bottomInset: number,
): ThreadFindStart | undefined {
  const { rows, bottom } = visibleRows(container, bottomInset);
  const last = rows.at(-1);
  const rowId = last?.row.dataset.timelineRowId;
  if (!last || !rowId) return undefined;
  if (last.rect.bottom > bottom && entryFrom(rowId, 0) === rowId) {
    const before = collectThreadFindRanges(last.row, query).filter(
      ({ range }) => range.getBoundingClientRect().bottom <= bottom,
    );
    return { entryId: rowId, occurrence: before.length };
  }
  const next = entryFrom(rowId, 1);
  return next === undefined ? undefined : { entryId: next, occurrence: 0 };
}
