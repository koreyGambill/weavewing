import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";

/** What a thread's screen is asked to open. */
export type ThreadAskTarget =
  | { readonly kind: "question" | "task" | "approval"; readonly id: string }
  /**
   * The first open question. `returnTo` is where the user is answering from, when the thread was
   * opened on top of it: closing the questions leaves the thread again, for the screen below or for
   * the list of waiting threads that was open on it.
   */
  | { readonly kind: "questions"; readonly returnTo: "screen" | "waiting-list" | null };

const requestedAtom = Atom.make<{
  readonly threadKey: string;
  readonly ask: ThreadAskTarget;
} | null>(null).pipe(Atom.keepAlive);

/** Asks a thread's screen to open one ask, whether that screen is showing or about to. */
export function requestThreadAsk(thread: ScopedThreadRef, ask: ThreadAskTarget) {
  appAtomRegistry.set(requestedAtom, {
    threadKey: scopedThreadKey(thread.environmentId, thread.threadId),
    ask,
  });
}

export function clearRequestedThreadAsk() {
  appAtomRegistry.set(requestedAtom, null);
}

/** Asks the thread list to show its waiting threads again, once it is back in front. */
export const waitingListRequestedAtom = Atom.make(false).pipe(Atom.keepAlive);

export function requestWaitingList(requested: boolean) {
  appAtomRegistry.set(waitingListRequestedAtom, requested);
}

/** The ask this thread's screen was asked to open, until it is cleared. */
export function useRequestedThreadAsk(threadKey: string | null): ThreadAskTarget | null {
  const requested = useAtomValue(requestedAtom);
  return requested !== null && requested.threadKey === threadKey ? requested.ask : null;
}

/**
 * The approval card to show: the requested one, never another in its place while it may still
 * arrive. `gone` says the requested one no longer waits, so the first of the rest shows instead.
 */
export function requestedApproval<A extends { readonly requestId: string }>(input: {
  readonly approvals: ReadonlyArray<A>;
  readonly requested: ThreadAskTarget | null;
  /** The request the thread's summary says is waiting, which can be ahead of its details. */
  readonly summaryRequestId: string | null;
  readonly loaded: boolean;
}): { readonly approval: A | null; readonly gone: boolean } {
  const { approvals, requested } = input;
  const first = approvals[0] ?? null;
  if (requested?.kind !== "approval") return { approval: first, gone: false };
  const chosen = approvals.find(({ requestId }) => requestId === requested.id);
  if (chosen) return { approval: chosen, gone: false };
  if (!input.loaded || input.summaryRequestId === requested.id)
    return { approval: null, gone: false };
  return { approval: first, gone: true };
}
