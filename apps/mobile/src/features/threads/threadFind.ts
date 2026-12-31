import { useAtomValue } from "@effect/atom-react";
import type {
  PendingThreadFind,
  ThreadFindMatch,
  ThreadFindStart,
} from "@weave/client-runtime/state/thread-find";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "../../state/atom-registry";
import { THREAD_END_VIEW, type ThreadFindSpot, type ThreadFindView } from "./threadFindPosition";

/** Where the search counts from. Typing and scrolling keep to the screen; only a step leaves it. */
export type ThreadFindPlace =
  | { readonly kind: "view"; readonly view: ThreadFindView }
  | {
      readonly kind: "match";
      readonly match: ThreadFindMatch;
      /** The reader has been taken there. Until then no scrolling or keyboard gives it up. */
      readonly arrived?: boolean;
    }
  /** Waits for the server to name the match `offset` away from `start`. */
  | {
      readonly kind: "seek";
      readonly start?: ThreadFindStart | undefined;
      readonly offset: number;
    };

export type ThreadFindStep = 1 | -1;

/** The open search in one thread. */
export interface ThreadFind {
  readonly threadKey: string;
  readonly query: string;
  readonly place: ThreadFindPlace;
  /** Steps that wait for their counts, in their order. */
  readonly queued: readonly ThreadFindStep[];
  /** The end the reader stepped against, with how often. */
  readonly end: { readonly side: "first" | "last"; readonly pushes: number } | null;
  /** The message the thread opens at. The reader came to read it, so the keyboard stays away. */
  readonly openedAt?: string | undefined;
}

const newThreadFind = (threadKey: string): ThreadFind => ({
  threadKey,
  query: "",
  place: { kind: "view", view: THREAD_END_VIEW },
  queued: [],
  end: null,
});

/** The match the reader is at. Its message, plan or answer is marked. */
export interface ThreadFound {
  readonly match: ThreadFindSpot;
  readonly query: string;
}

const findAtom = Atom.make<ThreadFind | null>(null).pipe(Atom.keepAlive);
const foundAtom = Atom.make<{
  readonly threadKey: string;
  readonly found: ThreadFound;
} | null>(null).pipe(Atom.keepAlive);

export function openThreadFind(threadKey: string) {
  if (appAtomRegistry.get(findAtom)?.threadKey === threadKey) return;
  appAtomRegistry.set(foundAtom, null);
  appAtomRegistry.set(findAtom, newThreadFind(threadKey));
}

/** Opens the search on `find`, in a thread that opens at that message itself. */
export function openThreadFindOnQuery(threadKey: string, { query, start }: PendingThreadFind) {
  appAtomRegistry.set(foundAtom, null);
  appAtomRegistry.set(findAtom, {
    ...newThreadFind(threadKey),
    query,
    ...(start === undefined ? {} : { place: { kind: "seek", start, offset: 0 } }),
    openedAt: start?.entryId,
  });
}

export function closeThreadFind(threadKey: string) {
  if (appAtomRegistry.get(findAtom)?.threadKey !== threadKey) return;
  appAtomRegistry.set(findAtom, null);
  appAtomRegistry.set(foundAtom, null);
}

export function changeThreadFind(threadKey: string, change: (find: ThreadFind) => ThreadFind) {
  const find = appAtomRegistry.get(findAtom);
  if (find?.threadKey === threadKey) appAtomRegistry.set(findAtom, change(find));
}

/** Searches from what is on screen. The thread stays where it is. */
export function setThreadFindQuery(threadKey: string, query: string, view: ThreadFindView) {
  changeThreadFind(threadKey, () => ({
    ...newThreadFind(threadKey),
    query,
    place: { kind: "view", view },
  }));
}

export function queueThreadFindStep(threadKey: string, step: ThreadFindStep) {
  changeThreadFind(threadKey, (find) => ({ ...find, queued: [...find.queued, step] }));
}

export function goToThreadFindPlace(
  threadKey: string,
  place: Exclude<ThreadFindPlace, { kind: "view" }>,
  queued: readonly ThreadFindStep[] = [],
) {
  changeThreadFind(threadKey, (find) => ({ ...find, place, queued, end: null }));
}

const sameSpot = (a: ThreadFindView["end"], b: ThreadFindView["end"]) =>
  a?.entryId === b?.entryId && a?.occurrence === b?.occurrence;

/** The reader has been taken to `match`, unless they went on to another one meanwhile. */
export function arriveAtThreadFindMatch(threadKey: string, match: ThreadFindMatch) {
  changeThreadFind(threadKey, (find) =>
    find.place.kind === "match" && find.place.match === match && !find.place.arrived
      ? { ...find, place: { ...find.place, arrived: true } }
      : find,
  );
}

/**
 * Counts from the screen again once the reader has scrolled away from the match they were at. One
 * still on its way there stays the one to go to, and one the keyboard covers stays too: a step has
 * sent the keyboard away, but it takes a moment to go.
 */
export function followThreadFindView(
  threadKey: string,
  readView: (keyboard: "covers" | "ignored") => ThreadFindView,
) {
  changeThreadFind(threadKey, (find) => {
    const { place } = find;
    if (place.kind === "seek") return find;
    if (
      place.kind === "match" &&
      (!place.arrived || readView("ignored").sideOf(place.match) === "here")
    )
      return find;
    const view = readView("covers");
    const keepsEnd = place.kind === "view" && sameSpot(place.view.end, view.end);
    return { ...find, place: { kind: "view", view }, end: keepsEnd ? find.end : null };
  });
}

// The counts follow the reader once scrolling rests, not with every frame.
const SCROLL_REST_MS = 120;
let scrollRest: ReturnType<typeof setTimeout> | undefined;
const restListeners = new Set<(threadKey: string) => void>();

/** Called with every scroll of a thread's list. */
export function noteThreadFindScroll(threadKey: string) {
  if (restListeners.size === 0) return;
  clearTimeout(scrollRest);
  scrollRest = setTimeout(() => {
    for (const listener of restListeners) listener(threadKey);
  }, SCROLL_REST_MS);
}

export function subscribeThreadFindScrollRest(listener: (threadKey: string) => void): () => void {
  restListeners.add(listener);
  return () => {
    restListeners.delete(listener);
    if (restListeners.size === 0) clearTimeout(scrollRest);
  };
}

export function markThreadFound(threadKey: string, found: ThreadFound | null) {
  appAtomRegistry.set(foundAtom, found === null ? null : { threadKey, found });
}

export function useThreadFindState(threadKey: string): ThreadFind | null {
  const find = useAtomValue(findAtom);
  return find?.threadKey === threadKey ? find : null;
}

/** Whether the thread's search is open, for what gives way to it, without every letter typed. */
export function useThreadFindOpen(threadKey: string): boolean {
  return useAtomValue(findAtom, (find) => find?.threadKey === threadKey);
}

export function useThreadFound(threadKey: string): ThreadFound | null {
  const marked = useAtomValue(foundAtom);
  return marked?.threadKey === threadKey ? marked.found : null;
}
