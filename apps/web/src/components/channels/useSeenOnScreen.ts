import { useEffect, useRef, type RefObject } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";

/** Long enough to notice what is new before its dot fades, and scrolling past never counts. */
const SEEN_AFTER_MS = 1500;
/** What covers a message says nothing about it, so it is looked for this often. */
const LOOK_MS = 250;
const ROW = "[data-channel-post-key]";

/**
 * Whether the user has the message before them: all of it, or its end where it is taller than the
 * page, and the page itself lies on top there, not a dialog, a menu or anything else over it.
 */
function isShown(row: HTMLElement, scroller: HTMLElement): boolean {
  const box = row.getBoundingClientRect();
  const view = scroller.getBoundingClientRect();
  const viewTop = Math.max(view.top, 0);
  const viewBottom = Math.min(view.bottom, window.innerHeight);
  if (box.height === 0 || box.bottom > viewBottom + 1 || box.bottom <= viewTop) return false;
  if (box.top < viewTop - 1 && box.height <= viewBottom - viewTop) return false;
  // A panel that sticks out of the window sideways can still be read.
  const left = Math.max(box.left, view.left, 0);
  const width = Math.min(box.right, view.right, window.innerWidth) - left;
  const top = Math.max(box.top, viewTop);
  const height = Math.min(box.bottom, viewBottom) - top;
  if (width <= 0) return false;
  return [0.1, 0.5, 0.9].every((down) =>
    [0.1, 0.5, 0.9].every((across) =>
      scroller.contains(document.elementFromPoint(left + width * across, top + height * down)),
    ),
  );
}

/**
 * Calls `onSeen` with those of the messages `keys` that the user had before them for a while without
 * a break, in the window they work in.
 */
export function useSeenOnScreen(
  viewport: RefObject<HTMLElement | null>,
  keys: readonly string[],
  onSeen: (keys: readonly string[]) => void,
) {
  const wanted = useRef<ReadonlySet<string>>(new Set());
  const near = useRef(new Map<string, HTMLElement>());
  // Since when each message shows, and how tall it was. One that grows has more to read.
  const since = useRef(new Map<string, { at: number; height: number }>());
  const told = useRef(new Set<string>());
  const timer = useRef<number | undefined>(undefined);
  const again = useRef<() => void>(() => undefined);

  const look = useStableCallback(() => {
    window.clearTimeout(timer.current);
    const scroller = viewport.current;
    const { visible, focused } = getDocumentActivity();
    if (!scroller || !visible || !focused) return since.current.clear();
    const now = performance.now();
    const seen: string[] = [];
    let waits = false;
    for (const [key, row] of near.current) {
      if (!wanted.current.has(key) || told.current.has(key)) continue;
      waits = true;
      const { height } = row.getBoundingClientRect();
      const before = since.current.get(key);
      if (!isShown(row, scroller)) since.current.delete(key);
      else if (!before || height > before.height + 1) since.current.set(key, { at: now, height });
      else if (now - before.at >= SEEN_AFTER_MS) seen.push(key);
    }
    for (const key of seen) told.current.add(key);
    if (waits) timer.current = window.setTimeout(() => again.current(), LOOK_MS);
    if (seen.length > 0) onSeen(seen);
  });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- lets the timer call the look that set it
  useEffect(() => {
    again.current = look;
  }, [look]);

  const watched = JSON.stringify(keys);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- starts the clock of the messages that began to count
  useEffect(() => {
    wanted.current = new Set(JSON.parse(watched) as string[]);
    for (const key of since.current.keys()) if (!wanted.current.has(key)) since.current.delete(key);
    // Marked as unread, it can be seen once more.
    for (const key of told.current) if (!wanted.current.has(key)) told.current.delete(key);
    look();
  }, [watched, look]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- watches the messages' elements and the window's focus while the page is mounted
  useEffect(() => {
    const scroller = viewport.current;
    if (!scroller) return;
    const rowsNear = near.current;
    const times = since.current;
    const observer = new IntersectionObserver((entries) => {
      for (const { target, isIntersecting } of entries) {
        const row = target as HTMLElement;
        const key = row.dataset.channelPostKey!;
        if (isIntersecting) rowsNear.set(key, row);
        else if (rowsNear.get(key) === row) {
          rowsNear.delete(key);
          times.delete(key);
          told.current.delete(key);
        }
      }
      look();
    });
    const rows = (node: ParentNode) => node.querySelectorAll<HTMLElement>(ROW);
    for (const row of rows(scroller)) observer.observe(row);
    const appearing = new MutationObserver((records) => {
      for (const { addedNodes } of records)
        for (const node of addedNodes) {
          if (!(node instanceof HTMLElement)) continue;
          if (node.matches(ROW)) observer.observe(node);
          for (const row of rows(node)) observer.observe(row);
        }
    });
    appearing.observe(scroller, { childList: true, subtree: true });
    const stop = subscribeDocumentActivity(() => {
      // Nobody watched meanwhile, so each message starts anew.
      times.clear();
      look();
    });
    return () => {
      observer.disconnect();
      appearing.disconnect();
      stop();
      rowsNear.clear();
      times.clear();
      window.clearTimeout(timer.current);
    };
  }, [viewport, look]);
}
