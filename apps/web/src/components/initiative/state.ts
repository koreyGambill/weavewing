import { randomUUID } from "../../lib/utils";
import { useAtomValue } from "@effect/atom-react";
import { createGroupEnvironmentAtoms } from "@weave/client-runtime/state/groups";
import {
  createEnvironmentGuardedRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { CommandId, WS_METHODS, type EnvironmentId, type GroupCommand } from "@weave/contracts";
import { Atom } from "effect/reactivity";
import { useState } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";

export const groupSubscription = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "groups:subscribe",
  tag: WS_METHODS.groupsSubscribe,
  idleTtlMs: 0,
});

export const groupHistory = createEnvironmentGuardedRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "groups:history",
  tag: WS_METHODS.groupsHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

const { dispatch: dispatchGroups } = createGroupEnvironmentAtoms(connectionAtomRuntime);
const disabled = Atom.make(false);

function useInitiativesEnabled() {
  return useClientSettings(
    (settings) => (settings as { initiativesEnabled?: boolean }).initiativesEnabled ?? true,
  );
}

export function useGroupProjection(environmentId: EnvironmentId | null) {
  const enabled = useInitiativesEnabled();
  return useEnvironmentQuery(
    environmentId && enabled ? groupSubscription({ environmentId, input: {} }) : null,
  );
}

export function useCanEditGoals(environmentId: EnvironmentId | null) {
  return useAtomValue(environmentId ? dispatchGroups.permissionAtom(environmentId) : disabled);
}

export function useGoalMutation(environmentId: EnvironmentId) {
  const allowed = useCanEditGoals(environmentId);
  const dispatch = useAtomCommand(dispatchGroups);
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
    setError("Could not save the goal change.");
    return false;
  }

  return { allowed, pending, error, change };
}
