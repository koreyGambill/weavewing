import { useSyncExternalStore } from "react";

const writing = new Set<string>();
/** The list revision each task was last written from, which its next write must have moved past. */
const writtenFrom = new Map<string, number>();
const listeners = new Set<() => void>();

const notify = () => listeners.forEach((listener) => listener());

/**
 * Claims the task for one write, before anything renders: null while any card of it is writing, or
 * when `revision` is one the task was already written from, as for a tap on a card that has not
 * redrawn yet. Call the result with whether the server took the write.
 */
export function claimTaskWrite(
  key: string,
  revision: number,
): ((succeeded: boolean) => void) | null {
  if (writing.has(key) || (writtenFrom.get(key) ?? -1) >= revision) return null;
  writing.add(key);
  notify();
  return (succeeded) => {
    writing.delete(key);
    if (succeeded) writtenFrom.set(key, revision);
    notify();
  };
}

/** Whether any card of the task is writing it. */
export function useTaskWriting(key: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => writing.has(key),
  );
}
