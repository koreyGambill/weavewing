import { useAtomValue } from "@effect/atom-react";
import type {
  PendingThreadFind,
  ThreadFindMatch,
  ThreadFindStart,
} from "@weave/client-runtime/state/thread-find";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";

/** The open search in one thread. A step asks the server again, from the match it leaves. */
export interface ThreadFind {
  readonly threadKey: string;
  readonly query: string;
  readonly start?: ThreadFindStart | undefined;
  readonly offset: number;
  /** The message the thread already opens at, so the first answer does not go there again. */
  readonly openedAt?: string | undefined;
}

const findAtom = Atom.make<ThreadFind | null>(null).pipe(Atom.keepAlive);
const foundAtom = Atom.make<{
  readonly threadKey: string;
  readonly entryId: string;
} | null>(null).pipe(Atom.keepAlive);

export function openThreadFind(threadKey: string) {
  if (appAtomRegistry.get(findAtom)?.threadKey === threadKey) return;
  appAtomRegistry.set(foundAtom, null);
  appAtomRegistry.set(findAtom, { threadKey, query: "", offset: 0 });
}

/** Opens the search on `find`, in a thread that opens at that message itself. */
export function openThreadFindOnQuery(threadKey: string, { query, start }: PendingThreadFind) {
  appAtomRegistry.set(foundAtom, null);
  appAtomRegistry.set(findAtom, {
    threadKey,
    query,
    start,
    offset: 0,
    openedAt: start?.entryId,
  });
}

export function closeThreadFind(threadKey: string) {
  if (appAtomRegistry.get(findAtom)?.threadKey !== threadKey) return;
  appAtomRegistry.set(findAtom, null);
  appAtomRegistry.set(foundAtom, null);
}

function changeThreadFind(threadKey: string, change: (find: ThreadFind) => ThreadFind) {
  const find = appAtomRegistry.get(findAtom);
  if (find?.threadKey === threadKey) appAtomRegistry.set(findAtom, change(find));
}

/** Searches from `start`, the first message the reader can see. */
export function setThreadFindQuery(
  threadKey: string,
  query: string,
  start: ThreadFindStart | undefined,
) {
  changeThreadFind(threadKey, () => ({ threadKey, query, start, offset: 0 }));
}

/** Moves on from `shown`, or adds to the steps still waiting for their answer. */
export function stepThreadFind(threadKey: string, delta: number, shown: ThreadFindMatch | null) {
  changeThreadFind(threadKey, ({ query, start, offset }) =>
    shown === null
      ? { threadKey, query, start, offset: offset + delta }
      : {
          threadKey,
          query,
          start: { entryId: shown.entryId, occurrence: shown.occurrence },
          offset: delta,
        },
  );
}

export function markThreadFound(threadKey: string, entryId: string | null) {
  appAtomRegistry.set(foundAtom, entryId === null ? null : { threadKey, entryId });
}

export function useThreadFindState(threadKey: string): ThreadFind | null {
  const find = useAtomValue(findAtom);
  return find?.threadKey === threadKey ? find : null;
}

/** Whether the thread's search is open, for what gives way to it, without every letter typed. */
export function useThreadFindOpen(threadKey: string): boolean {
  return useAtomValue(findAtom, (find) => find?.threadKey === threadKey);
}

/** The message, plan or answer that holds the match the reader is at. */
export function useThreadFoundEntryId(threadKey: string): string | null {
  const found = useAtomValue(foundAtom);
  return found?.threadKey === threadKey ? found.entryId : null;
}
