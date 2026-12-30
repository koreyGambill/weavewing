import type { ThreadFindMatch } from "@weave/client-runtime/state/thread-find";
import { collectThreadFindRanges } from "./threadFindHighlights";

type Spot = Pick<ThreadFindMatch, "entryId" | "occurrence">;

export interface ThreadFindScreen {
  /** The matches the reader can see whole, from the top down. */
  readonly visible: readonly Spot[];
  readonly lastRowId: string | null;
  /** The first place on screen in rows, but below what they show: past the edge or scrolled away. */
  readonly cut: Spot | null;
}

interface Bounds {
  readonly top: number;
  readonly bottom: number;
}

/** What `view` shows of an element, less what the lists scrolling inside the row cut off. */
function makeShownBounds(view: Bounds) {
  const scrollers = new Map<Element, Bounds | null>();
  return (element: Element | null, row: Element): Bounds => {
    let { top, bottom } = view;
    for (let at = element; at && at !== row; at = at.parentElement) {
      let bounds = scrollers.get(at);
      if (bounds === undefined) {
        const scrolls = /auto|scroll/.test(getComputedStyle(at).overflowY);
        bounds = scrolls ? at.getBoundingClientRect() : null;
        scrollers.set(at, bounds);
      }
      if (!bounds) continue;
      top = Math.max(top, bounds.top);
      bottom = Math.min(bottom, bounds.bottom);
    }
    return { top, bottom };
  };
}

/** Reads what the viewport shows. `bottomInset` is covered by the composer. */
export function readThreadFindScreen(
  container: HTMLElement,
  query: string,
  bottomInset: number,
): ThreadFindScreen {
  const { top, bottom: edge } = container.getBoundingClientRect();
  const bottom = edge - bottomInset;
  const rows = [...container.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
    .map((row) => ({ row, rect: row.getBoundingClientRect() }))
    .filter(({ rect }) => rect.height > 0 && rect.bottom > top && rect.top < bottom)
    .sort((a, b) => a.rect.top - b.rect.top);
  const shownBounds = makeShownBounds({ top, bottom });
  const visible: Spot[] = [];
  for (const { row } of rows)
    for (const { rowId, occurrence, work, range } of collectThreadFindRanges(row, query)) {
      if (work && occurrence > 0) continue;
      const rect = range.getBoundingClientRect();
      const shown = shownBounds(range.startContainer.parentElement, row);
      if (rect.height > 0 && rect.top >= shown.top && rect.bottom <= shown.bottom)
        visible.push({ entryId: rowId, occurrence });
    }
  const last = rows.at(-1);
  const lastRowId = last?.row.dataset.timelineRowId ?? null;
  if (!last || lastRowId === null) return { visible, lastRowId, cut: null };
  for (const { row } of rows) {
    const [step] = [...row.querySelectorAll<HTMLElement>("[data-work-entry-id]")]
      .map((element) => ({ element, rect: element.getBoundingClientRect() }))
      .filter(
        ({ element, rect }) =>
          rect.height > 0 && rect.bottom > shownBounds(element.parentElement, row).bottom,
      )
      .sort((a, b) => a.rect.top - b.rect.top);
    if (step)
      return {
        visible,
        lastRowId,
        cut: { entryId: step.element.dataset.workEntryId!, occurrence: 0 },
      };
  }
  if (last.rect.bottom <= bottom) return { visible, lastRowId, cut: null };
  const above = collectThreadFindRanges(last.row, query).filter(
    ({ range }) => range.getBoundingClientRect().bottom <= bottom,
  );
  return { visible, lastRowId, cut: { entryId: lastRowId, occurrence: above.length } };
}
