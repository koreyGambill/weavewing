import { WS_METHODS, type EnvironmentId, type ThreadId } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { environmentThreadShells } from "../../state/threads";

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

const pendingCounts = Atom.family((_key: string) =>
  Atom.make(0).pipe(Atom.setIdleTTL("5 minutes")),
);

/** The last count loaded by the record view, readable without starting a request. */
export function cachedPendingRecordCount(environmentId: EnvironmentId, threadId: ThreadId) {
  return pendingCounts(JSON.stringify([environmentId, threadId]));
}

const recordActivity = Atom.family((key: string) => {
  const [environmentId, threadId] = JSON.parse(key) as [EnvironmentId, ThreadId];
  return Atom.make((get) => {
    const run = get(
      environmentThreadShells.threadShellAtom({ environmentId, threadId }),
    )?.latestRun;
    return run?.completedAt ? run.runId : null;
  });
});

const pendingRecordRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "thread-record:pending",
  tag: WS_METHODS.threadRecordRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    recordActivity(JSON.stringify([environmentId, input.threadId])),
  onAnswer: ({ environmentId, input }, page, registry) =>
    Effect.sync(() =>
      registry.set(cachedPendingRecordCount(environmentId, input.threadId), page.pendingCount ?? 0),
    ),
});

/** The pending count query belongs to the mounted record view. */
export function pendingRecordAtom(environmentId: EnvironmentId, threadId: ThreadId) {
  return pendingRecordRead({ environmentId, input: { threadId, view: "pending-count" } });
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
