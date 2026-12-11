import { useEffect, useLayoutEffect, useRef } from "react";

// A virtualized row can mount long after its move; only a move this recent still pulses.
const PULSE_WINDOW_MS = 1000;
const relocatedAtByRowId = new Map<string, number>();

/**
 * Records the rows of a list the app just moved, for {@link useRelocationPulse}: rows present in
 * the previous render of the same list whose `placement` changed to a new one. A first render
 * records nothing, so a thread loading already in its final order never pulses.
 */
export function useRecordRelocatedRows<Row extends { readonly id: string }>(
  rows: ReadonlyArray<Row>,
  placement: (row: Row) => string | null,
  listKey: string,
) {
  const previousRef = useRef<{
    readonly listKey: string;
    readonly placements: ReadonlyMap<string, string | null>;
  } | null>(null);
  // Layout effect: it must record before the moved rows' passive effects read the record.
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- keeps the module's moved-row registry in step with committed rows; a discarded render must not record a move
  useLayoutEffect(() => {
    const previous = previousRef.current;
    const placements = new Map(rows.map((row) => [row.id, placement(row)] as const));
    previousRef.current = { listKey, placements };
    if (previous?.listKey !== listKey) return;
    const now = performance.now();
    for (const [id, next] of placements) {
      if (next !== null && previous.placements.has(id) && previous.placements.get(id) !== next)
        relocatedAtByRowId.set(id, now);
    }
  }, [rows, placement, listKey]);
}

/**
 * Plays one brief highlight on the element `ref` points at when {@link useRecordRelocatedRows}
 * has just recorded this row as moved, so the reader sees what the app inserted. It does nothing
 * under reduced motion, on first load, or when the row scrolls into view later.
 */
export function useRelocationPulse<Element extends HTMLElement>(
  rowId: string,
  placement: string | null,
) {
  const ref = useRef<Element>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts and clears the pulse attribute and its animationend listener on the row's DOM node
  useEffect(() => {
    const element = ref.current;
    const relocatedAt = relocatedAtByRowId.get(rowId);
    if (placement === null || element === null || relocatedAt === undefined) return;
    relocatedAtByRowId.delete(rowId);
    if (performance.now() - relocatedAt > PULSE_WINDOW_MS) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const stop = () => element.removeAttribute("data-relocation-pulse");
    const onAnimationEnd = (event: AnimationEvent) => {
      if (event.target === element) stop();
    };
    element.setAttribute("data-relocation-pulse", "");
    element.addEventListener("animationend", onAnimationEnd);
    return () => {
      element.removeEventListener("animationend", onAnimationEnd);
      stop();
    };
  }, [rowId, placement]);
  return ref;
}
