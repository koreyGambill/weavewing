import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useMemo } from "react";

import { environmentThreadDetails } from "../../../state/threads";
import { questionDismissalRows } from "./questionDismissedRows";

const NO_THREAD_ATOM = Atom.make(null).pipe(Atom.withLabel("mobile-question-dismissals:none"));

/**
 * The questions the user dismissed in a thread, as rows for its chat. They come from the loaded
 * thread: the thread list's summary of it keeps only items that still wait.
 */
export function useQuestionDismissalRows(threadRef: ScopedThreadRef | null) {
  const thread = useAtomValue(
    threadRef === null ? NO_THREAD_ATOM : environmentThreadDetails.quietThreadAtom(threadRef),
  );
  const waiting = thread?.projection.thread.waiting;
  return useMemo(() => questionDismissalRows(waiting), [waiting]);
}
