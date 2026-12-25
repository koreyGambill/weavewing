import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { environmentThreadDetails } from "../../state/threads";

const DRAFT_ATOM = Atom.make<boolean | null>(false).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:draft-thread-looks-only"),
);

/**
 * The environment whose consent setting may load a thread's remote media, or null when each item
 * needs a tap: in a thread whose agent may read but not send, an address could carry out what it
 * read. A thread that has not loaded yet might be one.
 */
export function useThreadMediaEnvironment(
  environmentId: EnvironmentId,
  threadRef: ScopedThreadRef | null,
): EnvironmentId | null {
  const looksOnly = useAtomValue(
    threadRef === null ? DRAFT_ATOM : environmentThreadDetails.looksOnlyAtom(threadRef),
  );
  return looksOnly === false ? environmentId : null;
}
