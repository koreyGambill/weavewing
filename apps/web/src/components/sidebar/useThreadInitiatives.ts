import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import type { ThreadArc } from "@weave/client-runtime/state/thread-standings";
import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { useClientSettings } from "../../hooks/useSettings";
import { threadStandings } from "../../state/threadStandings";

const NONE_ATOM = Atom.make<readonly ThreadArc[]>([]);

/** The open arcs one thread leads or is in; none while arcs are turned off. */
export function useThreadInitiatives(thread: { environmentId: EnvironmentId; id: ThreadId }) {
  const enabled = useClientSettings((settings) => settings.initiativesEnabled);
  return useAtomValue(
    enabled ? threadStandings.arcsAtom(scopeThreadRef(thread.environmentId, thread.id)) : NONE_ATOM,
  );
}
