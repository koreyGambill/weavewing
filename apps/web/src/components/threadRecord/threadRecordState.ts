import {
  noteThreadRecordWrite,
  overrideActivityRefreshWindowMs,
  pendingOverrideSignal,
  threadRecordWrites,
} from "@weave/client-runtime/override-activity";
import { WS_METHODS, type EnvironmentId, type ThreadId } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { threadOrEnvironmentRunSignal } from "../../state/threadRunSignal";

import { serverEnvironment } from "../../state/server";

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

/**
 * Only the first page needs new changes from other threads: it reads once for each burst of run
 * starts, ends and 15-second ticks of an open run. Older pages refresh after local writes so Undo
 * reflects the latest revision.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "thread-record:activity",
  tag: WS_METHODS.threadRecordActivity,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    input.before === undefined
      ? Atom.make((get) => {
          const runSignal = get(threadOrEnvironmentRunSignal(environmentId, input.threadId));
          const inbox = get(serverEnvironment.notificationsLive({ environmentId, input: {} }));
          const items = AsyncResult.getOrElse(inbox, () => null)?.items ?? [];
          return JSON.stringify([runSignal, pendingOverrideSignal(items, input.threadId)]);
        })
      : threadRecordWrites(environmentId),
  refreshTriggerWindowMs: overrideActivityRefreshWindowMs,
});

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
    registry.refresh(threadRecordActivity({ environmentId, input: { threadId } }));
    noteThreadRecordWrite(registry, environmentId);
  });
}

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

export const threadRecordRescope = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Change record entry scope",
  tag: WS_METHODS.threadRecordRescope,
  onSuccess: refreshRecord,
});

export const threadRecordRestore = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Restore record entry",
  tag: WS_METHODS.threadRecordRestore,
  onSuccess: refreshRecord,
});

export const threadRecordAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "Add override",
  tag: WS_METHODS.threadRecordAdd,
  onSuccess: refreshRecord,
});
