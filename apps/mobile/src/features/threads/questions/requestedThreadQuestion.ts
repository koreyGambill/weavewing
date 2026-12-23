import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { scopedThreadKey } from "../../../lib/scopedEntities";
import { appAtomRegistry } from "../../../state/atom-registry";

const requestedAtom = Atom.make<{
  readonly threadKey: string;
  readonly questionId: string;
} | null>(null).pipe(Atom.keepAlive);

/** Asks a thread's screen to open one question, whether that screen is showing or about to. */
export function requestThreadQuestion(thread: ScopedThreadRef, questionId: string) {
  appAtomRegistry.set(requestedAtom, {
    threadKey: scopedThreadKey(thread.environmentId, thread.threadId),
    questionId,
  });
}

export function clearRequestedThreadQuestion() {
  appAtomRegistry.set(requestedAtom, null);
}

/** The question this thread's screen was asked to open, until it is cleared. */
export function useRequestedThreadQuestion(threadKey: string | null) {
  const requested = useAtomValue(requestedAtom);
  return requested !== null && requested.threadKey === threadKey ? requested.questionId : null;
}
