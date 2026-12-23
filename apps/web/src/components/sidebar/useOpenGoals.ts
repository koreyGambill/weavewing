import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { openGoalsOfThread } from "@weave/client-runtime/goals";
import type { EnvironmentId, Group, ThreadId } from "@weave/contracts";

import { useClientSettings } from "../../hooks/useSettings";
import { groupProjectionsAtom } from "../../state/groups";

const NONE: readonly Group[] = [];

/** Looks up the open goals each thread works on; none while arcs are turned off. */
export function useOpenGoals() {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  const projections = useAtomValue(groupProjectionsAtom);
  return (thread: { environmentId: EnvironmentId; id: ThreadId }) => {
    const projection = enabled ? projections.get(thread.environmentId) : undefined;
    return projection
      ? openGoalsOfThread(projection, scopeThreadRef(thread.environmentId, thread.id))
      : NONE;
  };
}
