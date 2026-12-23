import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { initiativesByThread } from "@weave/client-runtime/goals";
import type { EnvironmentId, ThreadId } from "@weave/contracts";

import { useClientSettings } from "../../hooks/useSettings";
import { groupProjectionsAtom } from "../../state/groups";

export function useThreadInitiatives(thread: { environmentId: EnvironmentId; id: ThreadId }) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  const projection = useAtomValue(groupProjectionsAtom).get(thread.environmentId);
  if (!enabled || !projection) return undefined;
  return initiativesByThread(projection).get(
    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
  );
}
