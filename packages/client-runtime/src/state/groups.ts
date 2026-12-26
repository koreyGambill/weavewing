import { type GroupProjection, type GroupStreamItem, WS_METHODS } from "@weave/contracts";
import * as Stream from "effect/Stream";
import type { Atom } from "effect/reactivity";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import { createEnvironmentRpcCommand } from "./runtime.ts";

/** Every answer is a full list as long as the app does not ask for changes. */
export const fullGroupLists = <E, R>(items: Stream.Stream<GroupStreamItem, E, R>) =>
  Stream.filter(items, (item): item is GroupProjection => !("kind" in item));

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
