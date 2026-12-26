import {
  WS_METHODS,
  type EnvironmentId,
  type ListItem,
  type ScopedThreadRef,
  type ThreadId,
} from "@weave/contracts";
import type { AtomRegistry } from "effect/reactivity";
import * as Effect from "effect/Effect";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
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
/**
 * The states of the links on `items`, from the live list the Checklist polls. The workspace carries
 * only the title the server remembers of a ticket, which stands in until the live answer. Reads
 * nothing while no item links anything.
 */
export function useLinkStates(
  threadRef: ScopedThreadRef,
  items: ReadonlyArray<Pick<ListItem, "links" | "linkStates">>,
) {
  const query = useEnvironmentQuery(
    items.some((item) => item.links.length > 0)
      ? threadListRead({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, all: true },
        })
      : null,
  );
  const live = query.data?.[0]?.items.flatMap((item) => item.linkStates ?? []) ?? [];
  const states = [...live, ...items.flatMap((item) => item.linkStates ?? [])];
  const liveStateOf = (target: string) => live.find((state) => state.target === target);
  return {
    stateOf: (target: string) => states.find((state) => state.target === target),
    liveStateOf,
    /** Its title and address, which a live answer lacks while the tracker is unreachable. */
    titledStateOf: (target: string) =>
      states.find((state) => state.target === target && state.title !== undefined),
    /** Whether a lookup of this link is still to answer; one no item links is never looked up. */
    checking: (target: string) =>
      query.error === null &&
      items.some((item) => item.links.some((link) => link.target === target)) &&
      liveStateOf(target) === undefined,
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
