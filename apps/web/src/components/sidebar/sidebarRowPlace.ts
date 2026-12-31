/** Long enough to take back a mistaken press at the same spot. */
const SPACE_REST_MS = 1_000;
const CLOSING = { duration: 200, easing: "ease-out" };

const rowsOf = (list: HTMLElement, key: string) =>
  [...list.querySelectorAll<HTMLElement>("[data-thread-item]")].filter(
    (row) => row.dataset.threadItem === key,
  );

/**
 * Keeps a row where it is on screen while the list changes around it, so the same spot can be
 * pressed again. Where too few rows are left above it, or below it to scroll by, empty space
 * stands in for a second, or until the pointer leaves the list. It waits for a press, a drag, a
 * scroll or an open menu to end.
 */
export function createSidebarRowPlace() {
  let space: HTMLElement | null = null;
  let room: HTMLElement | null = null;
  let held: { readonly key: string; readonly top: number; readonly byPointer: boolean } | null =
    null;
  let placed: HTMLElement | null = null;
  let closing: Animation | undefined;
  let rest: ReturnType<typeof setTimeout> | undefined;
  let onRest: (() => void) | undefined;
  const inUse = new Set<"press" | "drag">();
  const setSpaces = (above: string, below: string) => {
    if (space) space.style.height = above;
    if (room) room.style.height = below;
  };
  const isGiven = (node: HTMLElement | null) => !!node && parseFloat(node.style.height) > 0;
  const waitForRest = () => {
    clearTimeout(rest);
    rest =
      isGiven(space) || isGiven(room) ? setTimeout(() => close(onRest), SPACE_REST_MS) : undefined;
  };
  const close = (before?: () => void) => {
    if (!isGiven(space) && !isGiven(room)) return;
    if (inUse.size > 0 || document.querySelector('[role="menu"][data-open]')) {
      waitForRest();
      return;
    }
    clearTimeout(rest);
    rest = undefined;
    before?.();
    const top = () => placed?.getBoundingClientRect().top ?? 0;
    const from = top();
    setSpaces("", "");
    const moved = from - top();
    if (moved === 0 || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    // The list slides as a whole. Shrinking the space below would show only in its last pixels.
    closing = placed?.animate(
      [{ transform: `translateY(${moved}px)` }, { transform: "translateY(0px)" }],
      CLOSING,
    );
  };
  const watchUse = (node: HTMLElement) => {
    const viewport = node.closest("[data-slot=scroll-area-viewport]");
    const watch = new AbortController();
    const { signal } = watch;
    const uses = [
      ["press", ["pointerdown"], ["pointerup", "pointercancel"]],
      ["drag", ["dragstart"], ["dragend"]],
    ] as const;
    for (const [use, starts, ends] of uses) {
      for (const type of starts)
        window.addEventListener(type, () => inUse.add(use), { capture: true, signal });
      for (const type of ends)
        window.addEventListener(type, () => inUse.delete(use), { capture: true, signal });
    }
    viewport?.addEventListener("pointerleave", () => close(), { signal });
    viewport?.addEventListener("scroll", () => rest !== undefined && waitForRest(), {
      passive: true,
      signal,
    });
    return () => {
      watch.abort();
      clearTimeout(rest);
      rest = undefined;
      closing?.cancel();
      inUse.clear();
    };
  };
  return {
    /** The space above the rows. */
    attachSpace: (node: HTMLElement | null) => {
      if (!node) return;
      space = node;
      const stop = watchUse(node);
      return () => {
        stop();
        space = null;
      };
    },
    /** The space below them, which lets a short list scroll. */
    attachRoom: (node: HTMLElement | null) => {
      if (!node) return;
      room = node;
      return () => {
        room = null;
      };
    },
    /** Before the change: remembers the row that holds `from`. False where it is in none. */
    hold: (from: Element | null) => {
      const row = from?.closest<HTMLElement>("[data-thread-item]");
      const key = row?.dataset.threadItem;
      held =
        from && row && key
          ? {
              key,
              top: row.getBoundingClientRect().top,
              byPointer: !from.matches(":focus-visible"),
            }
          : null;
      // The change can take a moment to draw, and nothing may move until it has.
      if (held) clearTimeout(rest);
      return held !== null;
    },
    /**
     * After the change, before paint. False where no row was held or it is no longer listed.
     * `beforeRest` runs when the space is given back under a pointer that is still in the list.
     */
    place: (list: HTMLElement | null, beforeRest?: () => void) => {
      const target = held;
      held = null;
      const viewport = list?.closest("[data-slot=scroll-area-viewport]");
      if (!target || !list || !viewport) return false;
      closing?.cancel();
      placed = list;
      setSpaces("", "");
      // The line of filters can take the place of the first row, which must not go under it.
      const top = Math.max(target.top, viewport.getBoundingClientRect().top);
      const offBy = (row: HTMLElement) => row.getBoundingClientRect().top - top;
      // A thread in several arcs has a row in each.
      const [row] = rowsOf(list, target.key).toSorted(
        (a, b) => Math.abs(offBy(a)) - Math.abs(offBy(b)),
      );
      if (!row) return false;
      viewport.scrollTop += offBy(row);
      const missing = -offBy(row);
      if (!target.byPointer) return true;
      if (space && missing > 0) space.style.height = `${missing}px`;
      if (room && missing < 0) {
        // A short list is stretched over the view, so only what goes past that lets it scroll.
        const ample = viewport.clientHeight - missing;
        room.style.height = `${ample}px`;
        const over = viewport.scrollHeight - viewport.clientHeight - (viewport.scrollTop - missing);
        room.style.height = `${ample - over}px`;
        viewport.scrollTop -= missing;
      }
      onRest = beforeRest;
      waitForRest();
      return true;
    },
  };
}
