import { WS_METHODS, type EnvironmentId, type ThreadId } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import type { AtomRegistry } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";

const refreshOptions = { staleTimeMs: 0, idleTtlMs: 0, refreshIntervalMs: 5_000 };

export const threadRecordRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "thread-record:read",
  tag: WS_METHODS.threadRecordRead,
  ...refreshOptions,
});

export const threadRecordPreview = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "thread-record:preview",
  tag: WS_METHODS.threadRecordPreview,
  ...refreshOptions,
});

export function pendingRecordAtom(environmentId: EnvironmentId, threadId: ThreadId) {
  return threadRecordRead({ environmentId, input: { threadId, view: "pending-count" } });
}

function refreshRecord(
  {
    environmentId,
    input: { threadId },
  }: {
    environmentId: EnvironmentId;
    input: { threadId: ThreadId };
  },
  registry: AtomRegistry.AtomRegistry,
) {
  return Effect.sync(() => {
    registry.refresh(threadRecordPreview({ environmentId, input: { threadId } }));
    registry.refresh(pendingRecordAtom(environmentId, threadId));
  });
}

export const threadRecordAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Add record entry",
  tag: WS_METHODS.threadRecordAdd,
  onSuccess: refreshRecord,
});

export const threadRecordRevise = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Update record entry",
  tag: WS_METHODS.threadRecordRevise,
  onSuccess: refreshRecord,
});

export const threadRecordRetire = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Retire record entry",
  tag: WS_METHODS.threadRecordRetire,
  onSuccess: refreshRecord,
});
