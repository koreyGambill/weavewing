import { useState, useSyncExternalStore } from "react";

/** Scrolling has stopped once no scroll came for this long. */
const SCROLL_REST_MS = 400;

const reasons = new Set<"pointer" | "scroll">();
const listeners = new Set<() => void>();

function setReason(reason: "pointer" | "scroll", held: boolean) {
  const before = reasons.size > 0;
  if (held) reasons.add(reason);
  else reasons.delete(reason);
  if (reasons.size > 0 !== before) for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Holds row heights while the user points at `list` or scrolls it. Returns how to stop. */
export function holdSidebarRowsInUse(list: HTMLElement): () => void {
  const viewport = list.closest('[data-slot="scroll-area-viewport"]');
  let rest: ReturnType<typeof setTimeout> | undefined;
  const onPointer = () => setReason("pointer", true);
  const onLeave = () => setReason("pointer", false);
  const onScroll = () => {
    clearTimeout(rest);
    setReason("scroll", true);
    rest = setTimeout(() => setReason("scroll", false), SCROLL_REST_MS);
  };
  list.addEventListener("pointermove", onPointer, { passive: true });
  list.addEventListener("pointerdown", onPointer, { passive: true });
  list.addEventListener("pointerleave", onLeave);
  viewport?.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    clearTimeout(rest);
    list.removeEventListener("pointermove", onPointer);
    list.removeEventListener("pointerdown", onPointer);
    list.removeEventListener("pointerleave", onLeave);
    viewport?.removeEventListener("scroll", onScroll);
    setReason("pointer", false);
    setReason("scroll", false);
  };
}

/**
 * A line that makes its row taller, kept as it was while the list is in use, so no row moves under
 * the pointer. Subscribes to the list without rendering the row unless its own line has to wait.
 */
export function useHeldRowLine(line: string | null): string | null {
  const [shown, setShown] = useState(line);
  // New words in a line that is there move nothing.
  const waits = (shown === null) !== (line === null);
  const held = useSyncExternalStore(subscribe, () => waits && reasons.size > 0);
  if (shown !== line && !held) setShown(line);
  return held ? shown : line;
}
