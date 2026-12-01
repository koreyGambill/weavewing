import { useAtomValue } from "@effect/atom-react";
import { parseThreadKey, threadKey } from "@t3tools/client-runtime/state/entities";
import { AuthOrchestrationReadScope, type ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { useEffect } from "react";

import {
  deriveThreadLineage,
  threadLineageEqual,
  type ThreadLineage,
} from "../features/threads/lineage/threadLineage.logic";
import { appAtomRegistry } from "./atom-registry";
import { useEnvironmentQuery } from "./query";
import { useEnvironmentScope, useEnvironmentScopeDenied } from "./session";
import { environmentThreadShells, threadFamilies } from "./threads";

// Keyed by the scoped thread, and fed only that environment's rows, so a thread with the same ID
// elsewhere never contributes a branch.
const lineageAtomFamily = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  let previous: ThreadLineage | null = null;
  return Atom.make((get) => {
    const hidden = get(environmentThreadShells.hiddenThreadKeysAtom);
    const next = deriveThreadLineage({
      threadId: ref.threadId,
      threads: get(environmentThreadShells.environmentThreadsAtom(ref.environmentId)),
      isHidden: (threadId) =>
        hidden.size > 0 && hidden.has(threadKey({ environmentId: ref.environmentId, threadId })),
    });
    // Streaming ticks rebuild unrelated rows; keep the old value unless a lineage row changed.
    if (previous !== null && threadLineageEqual(previous, next)) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`mobile-thread-lineage:${key}`));
});

/**
 * The thread's lineage from its environment's shell rows plus its family read, which carries
 * the idle and older settled rows a newer host leaves out of the shell. An older host answers the
 * family read with nothing and sends every child in its shell instead.
 */
export function useThreadLineage(ref: ScopedThreadRef) {
  const canRead = useEnvironmentScope(ref.environmentId, AuthOrchestrationReadScope);
  const denied = useEnvironmentScopeDenied(ref.environmentId, AuthOrchestrationReadScope);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- mounts the thread's family rows into the shared thread registry while the lineage is shown
  useEffect(() => {
    if (!canRead) return;
    return threadFamilies.mount(appAtomRegistry, ref.environmentId, ref.threadId);
  }, [canRead, ref.environmentId, ref.threadId]);
  const family = useEnvironmentQuery(
    canRead ? threadFamilies.familyAtom(ref.environmentId, ref.threadId) : null,
  );
  const lineage = useAtomValue(lineageAtomFamily(threadKey(ref)));
  return {
    lineage,
    family: {
      data: family.data,
      error: family.error,
      failure: family.failure,
      denied,
      isPending: family.isPending,
    },
    canRead,
    refresh: () => threadFamilies.refresh(appAtomRegistry, ref.environmentId, ref.threadId),
  };
}
