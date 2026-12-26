import {
  WS_METHODS,
  type EnvironmentId,
  type ListItem,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import { Atom, type AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  queryUpdatedAt,
} from "@weave/client-runtime/state/runtime";
import { connectionAtomRuntime } from "../connection/runtime";
import { useEnvironmentQuery } from "./query";

const queryOptions = { staleTimeMs: 2_000, idleTtlMs: 0 };
export const threadWorkspaceGet = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "workspace:get",
  tag: WS_METHODS.threadWorkspaceGet,
  ...queryOptions,
});
export const threadListRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "list:read",
  tag: WS_METHODS.threadListRead,
  refreshIntervalMs: 5_000,
  ...queryOptions,
});
/** The list as saved, without live link states, shown while the polled read looks them up. */
export const threadListSavedRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "list:read-saved",
  tag: WS_METHODS.threadListRead,
  ...queryOptions,
});
/** The list with its links' live states, read again after each read of the workspace. */
const threadLinkStatesRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "list:read-link-states",
  tag: WS_METHODS.threadListRead,
  refreshTrigger: ({ environmentId, input: { threadId } }) =>
    threadId === undefined
      ? undefined
      : Atom.map(threadWorkspaceGet({ environmentId, input: { threadId } }), queryUpdatedAt),
  ...queryOptions,
});
/**
 * The live states of the links on `items`, which the workspace is shown without: the ticket tracker
 * answers for them and can be slow. Reads nothing while no item links anything.
 */
export function useLiveLinkStates(
  threadRef: ScopedThreadRef,
  items: ReadonlyArray<Pick<ListItem, "links">>,
) {
  const query = useEnvironmentQuery(
    items.some((item) => item.links.length > 0)
      ? threadLinkStatesRead({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, all: true },
        })
      : null,
  );
  return {
    states: query.data?.[0]?.items.flatMap((item) => item.linkStates ?? []) ?? [],
    checking: query.isPending && query.data === null,
  };
}
/**
 * Refetches every view of a thread's list after a write: the open Checklist view, and the workspace
 * that the sidebar's attention dot and the chat's cards share, so no card acts on a stale revision.
 */
export function refreshTodos(
  registry: AtomRegistry.AtomRegistry,
  target: {
    readonly environmentId: EnvironmentId;
    readonly input: { readonly threadId: ThreadId };
  },
) {
  const { environmentId } = target;
  const { threadId } = target.input;
  registry.refresh(threadListRead({ environmentId, input: { threadId, all: true } }));
  registry.refresh(threadWorkspaceGet({ environmentId, input: { threadId } }));
}
export const threadBriefUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "brief:update",
  tag: WS_METHODS.threadBriefUpdate,
  onSuccess: (target, registry) => Effect.sync(() => refreshTodos(registry, target)),
});
export const threadListUpdate = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "list:update",
  tag: WS_METHODS.threadListUpdate,
  onSuccess: (target, registry) => Effect.sync(() => refreshTodos(registry, target)),
});
export const threadArtifactList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "artifact:list",
  tag: WS_METHODS.threadArtifactList,
  refreshIntervalMs: 5_000,
  ...queryOptions,
});
export const threadArtifactAnswer = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "artifact:answer",
  tag: WS_METHODS.threadArtifactAnswer,
});
