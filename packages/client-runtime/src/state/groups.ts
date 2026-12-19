import { WS_METHODS } from "@weave/contracts";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

/** Bind group mutations to a destination environment. */
export function createGroupEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | R, E>,
) {
  return {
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
