import { findThreadSearchOccurrences } from "@weave/shared/threadSearch";
import { useEffect, useEffectEvent, useRef } from "react";
import { THREAD_FIND_BLOCK_TAGS } from "@weave/shared/threadFindText";

const THREAD_FIND_HIGHLIGHT_NAME = "weave-thread-find";
const THREAD_FIND_ACTIVE_HIGHLIGHT_NAME = "weave-thread-find-active";

const THREAD_FIND_TEXT_SELECTOR = "[data-thread-find-text]";
const THREAD_FIND_IGNORE_SELECTOR = "[data-thread-find-ignore]";
const WORK_ENTRY_SELECTOR = "[data-work-entry-id]";
const TIMELINE_VIEWPORT_SELECTOR = "[data-assistant-citation-viewport]";

interface ThreadFindRange {
  readonly rowId: string;
  readonly occurrence: number;
  /** A step counts as one match, however often its text has the word. */
  readonly work: boolean;
  readonly range: Range;
}

/**
 * Every match of `query` in the text `scope` shows, in reading order. `collapseSpaces` reads a run
 * of spaces as the one the page shows; the chat's search counts them all, as its message text does.
 */
export function collectFindRanges(
  scope: Element,
  query: string,
  { collapseSpaces = false } = {},
): Range[] {
  if (query.length === 0) return [];
  const ranges: Range[] = [];
  let text = "";
  let nodes: { node: Node; start: number; end: number; offsets: number[] | null }[] = [];
  // Searched text turns a CRLF into one space, so ranges map back to the node's own offsets.
  const nodeOffset = (entry: (typeof nodes)[number], offset: number) =>
    entry.offsets?.[offset] ?? offset;
  const flush = () => {
    let startIndex = 0;
    let endIndex = 0;
    for (const offset of findThreadSearchOccurrences(text, query)) {
      while (startIndex < nodes.length && nodes[startIndex]!.end <= offset) startIndex++;
      if (endIndex < startIndex) endIndex = startIndex;
      while (endIndex < nodes.length && nodes[endIndex]!.end < offset + query.length) endIndex++;
      const start = nodes[startIndex];
      const end = nodes[endIndex];
      if (!start || !end) continue;
      const range = scope.ownerDocument.createRange();
      range.setStart(start.node, nodeOffset(start, offset - start.start));
      range.setEnd(end.node, nodeOffset(end, offset + query.length - end.start));
      ranges.push(range);
    }
    text = "";
    nodes = [];
  };
  const visit = (node: Node, inPre = false) => {
    const element = node.nodeType === 1 ? (node as Element) : null;
    if (element?.matches("svg")) return;
    if (element?.matches(`${THREAD_FIND_IGNORE_SELECTOR}, [role="toolbar"]`)) {
      flush();
      return;
    }
    const tag = element?.tagName.toLowerCase() ?? "";
    const block = THREAD_FIND_BLOCK_TAGS.has(tag);
    if (block) flush();
    if (node.nodeType === 3) {
      const value = node.nodeValue ?? "";
      const start = text.length;
      let offsets: number[] | null = null;
      if (!inPre && collapseSpaces) {
        offsets = [];
        let afterSpace = text.endsWith(" ");
        for (let index = 0; index < value.length; index++) {
          const space = " \t\r\n".includes(value[index]!);
          if (space && afterSpace) continue;
          afterSpace = space;
          offsets.push(index);
          text += space ? " " : value[index];
        }
        offsets.push(value.length);
      } else if (inPre || !value.includes("\r\n")) {
        text += inPre ? value : value.replace(/\n/g, " ");
      } else {
        offsets = [];
        for (let index = 0; index < value.length; index++) {
          offsets.push(index);
          if (value[index] === "\r" && value[index + 1] === "\n") index++;
          text += value[index] === "\n" ? " " : value[index];
        }
        offsets.push(value.length);
      }
      nodes.push({ node, start, end: text.length, offsets });
    }
    for (const child of node.childNodes) visit(child, inPre || tag === "pre");
    if (block) flush();
  };
  visit(scope);
  flush();
  return ranges;
}

export function collectThreadFindRanges(container: HTMLElement, query: string): ThreadFindRange[] {
  if (query.length === 0) return [];

  const ranges: ThreadFindRange[] = [];
  const occurrenceByRowId = new Map<string, number>();

  const viewport =
    container.closest(TIMELINE_VIEWPORT_SELECTOR) ??
    container.querySelector(TIMELINE_VIEWPORT_SELECTOR);
  for (const scope of container.querySelectorAll(THREAD_FIND_TEXT_SELECTOR)) {
    if (scope.closest(TIMELINE_VIEWPORT_SELECTOR) !== viewport) continue;
    if (scope.parentElement?.closest(THREAD_FIND_TEXT_SELECTOR)) continue;
    const workId = scope.closest(WORK_ENTRY_SELECTOR)?.getAttribute("data-work-entry-id");
    const rowId =
      workId ?? scope.closest("[data-timeline-row-id]")?.getAttribute("data-timeline-row-id");
    if (!rowId) continue;

    for (const range of collectFindRanges(scope, query)) {
      const occurrence = occurrenceByRowId.get(rowId) ?? 0;
      ranges.push({ rowId, occurrence, work: workId != null, range });
      occurrenceByRowId.set(rowId, occurrence + 1);
    }
  }
  return ranges;
}

/**
 * A work row counts as one match on what it stands for, so its label may shorten or reword the
 * text. The whole label is marked then.
 */
function workEntryRange(
  container: HTMLElement,
  entryId: string,
  shown: Range | undefined,
): Range | null {
  const label = container.querySelector(
    `[data-work-entry-id="${CSS.escape(entryId)}"] ${THREAD_FIND_TEXT_SELECTOR}`,
  );
  if (!label) return shown ?? null;
  if (shown && shown.getBoundingClientRect().right <= label.getBoundingClientRect().right)
    return shown;
  const whole = label.ownerDocument.createRange();
  whole.selectNodeContents(label);
  return whole;
}

const FOLD_SELECTOR = "[hidden], [data-thread-find-fold]";

function foldsHiding(range: Range, container: HTMLElement): Element[] {
  const folds: Element[] = [];
  for (
    let fold = range.startContainer.parentElement?.closest(FOLD_SELECTOR);
    fold && container.contains(fold);
    fold = fold.parentElement?.closest(FOLD_SELECTOR)
  ) {
    if (
      fold.hasAttribute("hidden") ||
      range.getBoundingClientRect().bottom > fold.getBoundingClientRect().bottom
    )
      folds.push(fold);
  }
  return folds;
}

/** Opens the folds that hide `range`, and says whether there were any. */
export function revealFolded(range: Range, container: HTMLElement): boolean {
  const folds = foldsHiding(range, container);
  for (const fold of folds) fold.dispatchEvent(new Event("beforematch"));
  return folds.length > 0;
}

function affectsSearchableText(record: MutationRecord): boolean {
  if (record.type === "attributes") return true;
  const target =
    record.target.nodeType === 1 ? (record.target as Element) : record.target.parentElement;
  if (target?.closest(THREAD_FIND_TEXT_SELECTOR)) return true;
  const touchesScope = (node: Node) =>
    node.nodeType === 1 &&
    ((node as Element).matches(THREAD_FIND_TEXT_SELECTOR) ||
      (node as Element).querySelector(THREAD_FIND_TEXT_SELECTOR) !== null);
  return [...record.addedNodes, ...record.removedNodes].some(touchesScope);
}

export function useThreadFindHighlights(input: {
  readonly container: HTMLElement | null;
  readonly query: string;
  readonly activeRowId: string | null;
  readonly activeOccurrence: number;
  readonly onActiveRange: (range: Range | null) => void;
}): void {
  const { container, query, activeRowId, activeOccurrence, onActiveRange } = input;

  const rangesRef = useRef<readonly ThreadFindRange[]>([]);
  const paintRef = useRef<ReturnType<typeof makeThreadFindHighlightPainter> | null>(null);
  // The observer repaints with whichever match is selected when text changes.
  const readSelection = useEffectEvent(() => ({ activeRowId, activeOccurrence, onActiveRange }));

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- paints CSS Highlight ranges for the query, repainting on DOM mutations, and clears them on cleanup
  useEffect(() => {
    if (typeof CSS === "undefined" || !CSS.highlights || typeof Highlight === "undefined") {
      readSelection().onActiveRange(null);
      return;
    }
    const clearHighlights = () => {
      CSS.highlights.delete(THREAD_FIND_HIGHLIGHT_NAME);
      CSS.highlights.delete(THREAD_FIND_ACTIVE_HIGHLIGHT_NAME);
    };
    rangesRef.current = [];
    if (!container || query.length === 0) {
      readSelection().onActiveRange(null);
      clearHighlights();
      return;
    }

    const viewport = container.closest(TIMELINE_VIEWPORT_SELECTOR);
    const cache = new Map<Element, readonly ThreadFindRange[]>();
    const paint = makeThreadFindHighlightPainter(container);
    paintRef.current = paint;
    const repaint = () => {
      const rows = new Set(
        [...container.querySelectorAll("[data-timeline-row-id]")].filter(
          (row) => row.closest(TIMELINE_VIEWPORT_SELECTOR) === viewport,
        ),
      );
      const ranges: ThreadFindRange[] = [];
      for (const row of rows) {
        let matches = cache.get(row);
        if (
          !matches ||
          matches.some(
            ({ range }) => !row.contains(range.startContainer) || !row.contains(range.endContainer),
          )
        ) {
          matches = collectThreadFindRanges(row as HTMLElement, query);
          cache.set(row, matches);
        }
        for (const match of matches) ranges.push(match);
      }
      for (const row of cache.keys()) if (!rows.has(row)) cache.delete(row);
      rangesRef.current = ranges;
      paint(ranges, readSelection());
    };
    const scheduled: { frame: number | null } = { frame: null };
    const observer = new MutationObserver((mutations) => {
      // Ignore timer and status mutations outside searchable text and folds.
      const relevant = mutations.filter((mutation) => {
        const node = mutation.target;
        const target = node instanceof Element ? node : node.parentElement;
        return (
          target?.closest(TIMELINE_VIEWPORT_SELECTOR) === viewport &&
          affectsSearchableText(mutation)
        );
      });
      if (relevant.length === 0) return;
      for (const mutation of relevant) {
        const target =
          mutation.target.nodeType === 1
            ? (mutation.target as Element)
            : mutation.target.parentElement;
        const row = target?.closest("[data-timeline-row-id]");
        if (row) cache.delete(row);
      }
      if (scheduled.frame !== null) return;
      scheduled.frame = requestAnimationFrame(() => {
        scheduled.frame = null;
        repaint();
      });
    });
    observer.observe(container, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        "data-wrap",
        "hidden",
        "data-thread-find-fold",
        "data-timeline-row-id",
        "data-thread-find-text",
        "data-thread-find-ignore",
      ],
    });
    // Revealing the first match can synchronously mount or recycle list rows.
    repaint();
    return () => {
      observer.disconnect();
      if (scheduled.frame !== null) cancelAnimationFrame(scheduled.frame);
      cache.clear();
      paintRef.current = null;
      rangesRef.current = [];
      clearHighlights();
    };
  }, [container, query]);

  // onActiveRange is read at paint time: its identity follows the caller's
  // layout inputs, and repainting the active highlight for those is wasted work.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- repaints the active CSS Highlight range when the selected match changes
  useEffect(() => {
    paintRef.current?.(rangesRef.current, {
      activeRowId,
      activeOccurrence,
      onActiveRange: readSelection().onActiveRange,
    });
  }, [activeOccurrence, activeRowId]);
}

function makeThreadFindHighlightPainter(container: HTMLElement) {
  let previousRanges: readonly ThreadFindRange[] | null = null;
  const rangesByRow = new Map<string, Range[]>();
  const inactive = new Highlight();
  const active = new Highlight();
  let previousActive: Range | null = null;
  CSS.highlights.set(THREAD_FIND_HIGHLIGHT_NAME, inactive);
  CSS.highlights.set(THREAD_FIND_ACTIVE_HIGHLIGHT_NAME, active);
  return (
    ranges: readonly ThreadFindRange[],
    selection: Pick<
      Parameters<typeof useThreadFindHighlights>[0],
      "activeRowId" | "activeOccurrence" | "onActiveRange"
    >,
  ) => {
    if (previousRanges !== ranges) {
      previousRanges = ranges;
      previousActive = null;
      rangesByRow.clear();
      inactive.clear();
      for (const match of ranges) {
        const row = rangesByRow.get(match.rowId) ?? [];
        row[match.occurrence] = match.range;
        rangesByRow.set(match.rowId, row);
        if (foldsHiding(match.range, container).length === 0) inactive.add(match.range);
      }
    }
    if (previousActive && foldsHiding(previousActive, container).length === 0)
      inactive.add(previousActive);
    const selected =
      selection.activeRowId === null
        ? null
        : workEntryRange(
            container,
            selection.activeRowId,
            rangesByRow.get(selection.activeRowId)?.[selection.activeOccurrence],
          );
    active.clear();
    if (selected) inactive.delete(selected);
    previousActive = selected;
    if (selected && revealFolded(selected, container)) {
      selection.onActiveRange(null);
    } else {
      if (selected) active.add(selected);
      selection.onActiveRange(selected);
    }
  };
}
