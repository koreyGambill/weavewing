const rowsOf = (list: HTMLElement, key: string) =>
  [...list.querySelectorAll<HTMLElement>("[data-thread-item]")].filter(
    (row) => row.dataset.threadItem === key,
  );

/**
 * Keeps a row where it is on screen while the list changes around it, so the same spot can be
 * pressed again. Where too few rows are left above it, or below it to scroll by, empty space
 * stands in until the pointer leaves the list.
 */
export function createSidebarRowPlace() {
  let space: HTMLElement | null = null;
  let room: HTMLElement | null = null;
  let held: { readonly key: string; readonly top: number; readonly byPointer: boolean } | null =
    null;
  /** Measuring needs the height at once; giving the space back takes the element's transition. */
  const setSpace = (node: HTMLElement, height: string, at: "once" | "smoothly") => {
    node.style.transition = at === "once" ? "none" : "";
    node.style.height = height;
  };
  /** Gives the space back once the pointer leaves the list. */
  const releaseOnLeave = (node: HTMLElement) => {
    const viewport = node.closest("[data-slot=scroll-area-viewport]");
    const release = () => {
      if (node.style.height !== "") setSpace(node, "0px", "smoothly");
    };
    viewport?.addEventListener("pointerleave", release);
    return () => viewport?.removeEventListener("pointerleave", release);
  };
  return {
    /** The space above the rows. */
    attachSpace: (node: HTMLElement | null) => {
      if (!node) return;
      space = node;
      const stop = releaseOnLeave(node);
      return () => {
        stop();
        space = null;
      };
    },
    /** The space below them, which lets a short list scroll. */
    attachRoom: (node: HTMLElement | null) => {
      if (!node) return;
      room = node;
      const stop = releaseOnLeave(node);
      return () => {
        stop();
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
      return held !== null;
    },
    /** After the change, before paint. False where no row was held or it is no longer listed. */
    place: (list: HTMLElement | null) => {
      const target = held;
      held = null;
      const viewport = list?.closest("[data-slot=scroll-area-viewport]");
      if (!target || !list || !viewport) return false;
      if (space) setSpace(space, "", "once");
      if (room) setSpace(room, "", "once");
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
      if (space && missing > 0) setSpace(space, `${missing}px`, "once");
      if (room && missing < 0) {
        // A short list is stretched over the view, so only what goes past that lets it scroll.
        const ample = viewport.clientHeight - missing;
        setSpace(room, `${ample}px`, "once");
        const over = viewport.scrollHeight - viewport.clientHeight - (viewport.scrollTop - missing);
        setSpace(room, `${ample - over}px`, "once");
        viewport.scrollTop -= missing;
      }
      return true;
    },
  };
}
