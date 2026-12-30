const rowsOf = (list: HTMLElement, key: string) =>
  [...list.querySelectorAll<HTMLElement>("[data-thread-item]")].filter(
    (row) => row.dataset.threadItem === key,
  );

/**
 * Keeps a row where it is on screen while the list changes around it, so the same spot can be
 * pressed again. Where too few rows are left above it, empty space stands in until the pointer
 * leaves the list.
 */
export function createSidebarRowPlace() {
  let space: HTMLElement | null = null;
  let held: { readonly key: string; readonly top: number } | null = null;
  return {
    attachSpace: (node: HTMLElement | null) => {
      space = node;
      const viewport = node?.closest("[data-slot=scroll-area-viewport]");
      if (!node || !viewport) return;
      const release = () => {
        node.style.height = "";
      };
      viewport.addEventListener("pointerleave", release);
      return () => {
        viewport.removeEventListener("pointerleave", release);
        space = null;
      };
    },
    /** Before the change: remembers the row that holds `from`. False where it is in none. */
    hold: (from: Element | null) => {
      const row = from?.closest<HTMLElement>("[data-thread-item]");
      const key = row?.dataset.threadItem;
      held = row && key ? { key, top: row.getBoundingClientRect().top } : null;
      return held !== null;
    },
    /** After the change, before paint. False where no row was held or it is no longer listed. */
    place: (list: HTMLElement | null) => {
      const target = held;
      held = null;
      const viewport = list?.closest("[data-slot=scroll-area-viewport]");
      if (!target || !list || !viewport) return false;
      if (space) space.style.height = "";
      const offBy = (row: HTMLElement) => row.getBoundingClientRect().top - target.top;
      // A thread in several arcs has a row in each.
      const [row] = rowsOf(list, target.key).toSorted(
        (a, b) => Math.abs(offBy(a)) - Math.abs(offBy(b)),
      );
      if (!row) return false;
      viewport.scrollTop += offBy(row);
      const missing = -offBy(row);
      if (space && missing > 0 && viewport.matches(":hover")) {
        space.style.height = `${missing}px`;
      }
      return true;
    },
  };
}
