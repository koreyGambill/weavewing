import { type ReactNode, useLayoutEffect, useRef } from "react";

import { ROW_MOVED_EVENT } from "../Sidebar.shiftGuard";

/** How far it reaches into the row, over the time at its end. */
const OVER_ROW = 32;

/**
 * The button of the row it is in, on a small raised pill. The browser's top layer draws it; it stays
 * in the row's own markup, so the pointer on it is still on the row and the Tab key goes from one to
 * the other.
 */
export function SidebarRowPill({ children }: { readonly children: ReactNode }) {
  const pillRef = useRef<HTMLSpanElement>(null);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- follows the pointer, the focus and the list's scrolling, which React does not hold
  useLayoutEffect(() => {
    const pill = pillRef.current;
    const row = pill?.closest<HTMLElement>("[data-sidebar-row]");
    const anchor = pill?.parentElement;
    if (!pill || !row || !anchor) return;
    const list = row.closest<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? row;
    let frame = 0;
    const isOpen = () => pill.matches(":popover-open");
    const place = () => {
      const { right } = row.getBoundingClientRect();
      const { top, height } = anchor.getBoundingClientRect();
      const next = `translate(${Math.round(right - OVER_ROW)}px, ${Math.round(top + (height - pill.offsetHeight) / 2)}px)`;
      if (pill.style.transform === next) return false;
      pill.style.transform = next;
      return true;
    };
    // Rows still slide into place after one above them left.
    const settleIn = () => {
      if (isOpen() && place()) frame = requestAnimationFrame(settleIn);
    };
    const show = () => {
      if (!isOpen()) {
        pill.showPopover();
        row.toggleAttribute("data-row-pill", true);
      }
      cancelAnimationFrame(frame);
      place();
      frame = requestAnimationFrame(settleIn);
    };
    const hide = () => {
      cancelAnimationFrame(frame);
      if (isOpen()) pill.hidePopover();
      row.toggleAttribute("data-row-pill", false);
    };
    const hasKeyboard = () => row.matches(":focus-visible") || row.querySelector(":focus-visible");
    const onPointer = (event: PointerEvent) => {
      if (event.pointerType !== "touch" && event.buttons === 0) show();
    };
    const onLeave = () => {
      if (!hasKeyboard()) hide();
    };
    const onFocus = () => {
      if (hasKeyboard()) show();
    };
    const onBlur = (event: FocusEvent) => {
      const stays = event.relatedTarget instanceof Node && row.contains(event.relatedTarget);
      if (!stays && !row.matches(":hover")) hide();
    };
    // A resting pointer gets no event when its row leaves it. Its next move shows the right buttons.
    const onMoved = () => {
      if (!isOpen()) return;
      if (hasKeyboard()) show();
      else hide();
    };
    const listening = new AbortController();
    const { signal } = listening;
    row.addEventListener("pointerenter", onPointer, { signal });
    row.addEventListener("pointermove", onPointer, { signal, passive: true });
    row.addEventListener("pointerleave", onLeave, { signal });
    row.addEventListener("focusin", onFocus, { signal });
    row.addEventListener("focusout", onBlur, { signal });
    row.closest("[data-thread-item]")?.addEventListener(ROW_MOVED_EVENT, onMoved, { signal });
    list.addEventListener("scroll", hide, { signal, passive: true });
    if (row.matches(":hover")) show();
    // In a layout effect this runs before the pill leaves the page. The rename field that takes its
    // place takes the focus at once, which would show a pill that is no longer there.
    return () => {
      listening.abort();
      hide();
    };
  }, []);
  return (
    <span
      ref={pillRef}
      popover="manual"
      data-row-actions
      className="fixed inset-auto top-0 left-0 m-0 h-5 overflow-hidden rounded-md border-0 bg-popover p-0 text-muted-foreground shadow-md/10 ring-1 ring-border open:flex"
      // The row under it opens the thread and starts a drag.
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
    >
      {children}
    </span>
  );
}

/** Its button, as wide as the time it covers. */
export const rowPillButtonClass =
  "inline-flex h-full w-7 cursor-pointer items-center justify-center outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
