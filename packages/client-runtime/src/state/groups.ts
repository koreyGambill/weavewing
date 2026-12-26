import { type EnvironmentId, WS_METHODS } from "@weave/contracts";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { groupList } from "./groupList.ts";
import { createEnvironmentRpcCommand, createEnvironmentSubscriptionAtomFamily } from "./runtime.ts";

/** Each environment's arcs and goals, live. */
export function createGroupListAtoms<R, E>(runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>) {
  const live = createEnvironmentSubscriptionAtomFamily(runtime, {
    label: "environment-groups",
    idleTtlMs: 0,
    subscribe: (_input: Record<string, never>) => groupList,
  });
  return (environmentId: EnvironmentId) => live({ environmentId, input: {} });
}

/** Bind group mutations to a destination environment. */
export function createGroupEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
    createDesignDocument: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:create-design-document",
      tag: WS_METHODS.groupsCreateDesignDocument,
    }),
    attachExternalDocument: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:attach-external-document",
      tag: WS_METHODS.groupsAttachExternalDocument,
    }),
    dispatch: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:dispatch",
      tag: WS_METHODS.groupsDispatch,
    }),
    importGroups: createEnvironmentRpcCommand(runtime, {
      label: "environment-command:groups:import",
      tag: WS_METHODS.groupsImport,
    }),
  };
}
