import { randomUUID } from "../../lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentGuardedRpcQueryAtomFamily } from "@weave/client-runtime/state/runtime";
import { CommandId, WS_METHODS, type EnvironmentId, type GroupCommand } from "@weave/contracts";
import { useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useClientSettings } from "../../hooks/useSettings";
import { groupEnvironment, groupProjectionQueryAtom } from "../../state/groups";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

export const groupHistory = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:history",
  tag: WS_METHODS.groupsHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

export function useInitiativesEnabled() {
  return useClientSettings((settings) => settings.initiativesEnabled);
}

export function useGroupProjection(environmentId: EnvironmentId | null) {
  const enabled = useInitiativesEnabled();
  return useEnvironmentQuery(
    enabled && environmentId ? groupProjectionQueryAtom(environmentId) : null,
  );
}

export function useCanEditGoals(environmentId: EnvironmentId | null) {
  return useAtomValue(groupEnvironment.dispatch.permissionAtom(environmentId));
}

export function useGoalMutation(environmentId: EnvironmentId) {
  const allowed = useCanEditGoals(environmentId);
  const dispatch = useAtomCommand(groupEnvironment.dispatch);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(...commands: GroupCommand[]) {
    if (!allowed || pending) return false;
    const commandId = CommandId.make(randomUUID());
    setPending(true);
    setError(null);
    const result = await dispatch({ environmentId, input: { commandId, commands } });
    setPending(false);
    if (result._tag === "Success") return true;
    setError("Could not save the change.");
    return false;
  }

  return { allowed, pending, error, change };
}
