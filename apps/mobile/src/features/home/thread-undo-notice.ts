import * as ThreadUndo from "@weave/client-runtime/state/thread-undo";
import { isIndefiniteThreadSnooze } from "@weave/contracts";
import { useSyncExternalStore } from "react";

type UndoNotice = {
  readonly message: string;
  readonly claim: ReturnType<typeof ThreadUndo.begin>;
  readonly undo: () => Promise<void>;
};

const DAY_MS = 24 * 60 * 60 * 1_000;

/** Says when a snoozed thread comes back, in the fewest words that are clear on that day. */
export function snoozedNoticeMessage(snoozedUntil: string, now: Date): string {
  if (isIndefiniteThreadSnooze(snoozedUntil)) return "Snoozed until you wake it";
  const wake = new Date(snoozedUntil);
  const day: Intl.DateTimeFormatOptions =
    wake.toDateString() === now.toDateString()
      ? {}
      : wake.getTime() - now.getTime() < 6 * DAY_MS
        ? { weekday: "short" }
        : {
            month: "short",
            day: "numeric",
            ...(wake.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
          };
  return `Snoozed until ${wake.toLocaleString(undefined, { ...day, hour: "numeric", minute: "2-digit" })}`;
}

let notice: UndoNotice | null = null;
let expiry: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

export function readThreadUndoNotice() {
  return notice;
}

export function dismissThreadUndoNotice() {
  const previous = notice;
  notice = null;
  clearTimeout(expiry);
  previous?.claim.finish();
  notify();
}

ThreadUndo.subscribe(() => {
  if (notice !== null && !notice.claim.isCurrent()) dismissThreadUndoNotice();
});

export function showThreadUndoNotice(options: UndoNotice) {
  if (!options.claim.isCurrent()) return;
  dismissThreadUndoNotice();
  notice = {
    ...options,
    undo: async () => {
      if (notice?.claim !== options.claim || !options.claim.isCurrent()) return;
      dismissThreadUndoNotice();
      await options.undo();
    },
  };
  notify();
  expiry = setTimeout(dismissThreadUndoNotice, 5_000);
}

export function useThreadUndoNotice() {
  return useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, readThreadUndoNotice);
}
