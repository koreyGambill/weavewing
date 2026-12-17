import {
  noteThreadRecordWrite,
  threadRecordWrites,
} from "@weave/client-runtime/override-activity";
import { WS_METHODS, type EnvironmentId, type ThreadId } from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import type { AtomRegistry } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { threadOrEnvironmentRunSignal } from "../../state/threadRunSignal";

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
 * The override changes agents made that reach a thread, newest first. The first page reads on
 * mount, when the thread's run starts or ends and while it runs, when any run in the environment
 * ends, since another thread's agent may have changed one, and after an undo here; never on a timer
 * for an idle chat. A new change always lands on the first page, so an older page reads again only
 * after this client writes the record.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "thread-record:activity",
  tag: WS_METHODS.threadRecordActivity,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    input.before === undefined
      ? threadOrEnvironmentRunSignal(environmentId, input.threadId)
      : threadRecordWrites(environmentId),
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
