import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { ThreadGoal } from "@weave/client-runtime/state/thread-standings";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { useClientSettings } from "../../hooks/useSettings";
import { threadStandings } from "../../state/threadStandings";

const KNOWN_ATOM = Atom.make(true);
const NONE_ATOM = Atom.make<readonly ThreadGoal[]>([]);
type ThreadIdentity = { readonly environmentId: EnvironmentId; readonly id: ThreadId };

/** The open goals one thread works on; none while arcs are turned off. */
export function useOpenGoals(thread: ThreadIdentity | null | undefined) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  return useAtomValue(
    thread && enabled
      ? threadStandings.openGoalsAtom(scopeThreadRef(thread.environmentId, thread.id))
      : NONE_ATOM,
  );
}

/** Whether the goals of this computer's threads are known; there is nothing to know without arcs. */
export function useGoalsKnown(environmentId: EnvironmentId | undefined) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  return useAtomValue(
    environmentId && enabled ? threadStandings.goalsKnownAtom(environmentId) : KNOWN_ATOM,
  );
}
