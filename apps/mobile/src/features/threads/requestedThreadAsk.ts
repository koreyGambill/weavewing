import { useAtomValue } from "@effect/atom-react";
import type { RunId, RuntimeRequestId, ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import { scopedThreadKey } from "../../lib/scopedEntities";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentThreadDetails } from "../../state/threads";
import { messagesHeldForUser } from "./threadQueueControlPresentation";

/** What a thread's screen is asked to open. */
export type ThreadAskTarget =
  | { readonly kind: "question" | "task" | "approval"; readonly id: string }
  /**
   * The first open question, or the request the thread has stopped on. `returnTo` is where the user
   * is answering from, when the thread was opened on top of it: once answered it leaves the thread
   * again, for the screen below.
   */
  | {
      readonly kind: "questions" | "request";
      readonly returnTo: "screen" | null;
    };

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

/**
 * Gives the way back from the request this thread was opened on, once: where to go when one is
 * answered, or null to stay, as it does while the thread still waits for something else. A thread
 * left without an answer forgets it.
 */
export function useRequestReturn(thread: ScopedThreadRef | null) {
  const threadKey = thread === null ? null : scopedThreadKey(thread.environmentId, thread.threadId);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- the ask outlives the screen, and a later visit to this thread must not leave it by itself
  useEffect(
    () => () => {
      const requested = appAtomRegistry.get(requestedAtom);
      if (requested?.threadKey === threadKey && requested.ask.kind === "request")
        clearRequestedThreadAsk();
    },
    [threadKey],
  );
  return (answeredId: RuntimeRequestId | RunId) => {
    const requested = appAtomRegistry.get(requestedAtom);
    if (thread === null || requested?.threadKey !== threadKey || requested.ask.kind !== "request")
      return null;
    // Read now: another request can have arrived while this answer was on its way.
    const waiting = appAtomRegistry.get(environmentThreadDetails.pendingRequestsAtom(thread));
    if (
      waiting === null ||
      [...waiting.approvals, ...waiting.userInputs].some(
        ({ requestId }) => requestId !== answeredId,
      ) ||
      messagesHeldForUser(
        appAtomRegistry.get(environmentThreadDetails.queueWorkflowAtom(thread)),
      ).some(({ run }) => run.id !== answeredId)
    )
      return null;
    clearRequestedThreadAsk();
    return requested.ask.returnTo;
  };
}

/**
 * Whether an answered thread leaves for the screen it was opened from. Beside the thread list it
 * stays, unless the page of waiting threads lies below it, as after the window grew.
 */
export function leavesOnceAnswered(
  state: { readonly index: number; readonly routes: ReadonlyArray<{ readonly name: string }> },
  returnTo: "screen" | null,
  usesSplitView: boolean,
): boolean {
  if (returnTo === null) return false;
  return !usesSplitView || state.routes[state.index - 1]?.name === "WaitingThreads";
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
