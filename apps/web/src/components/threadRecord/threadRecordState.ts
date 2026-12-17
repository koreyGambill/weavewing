import {
  noteThreadRecordWrite,
  overrideActivityRefreshWindowMs,
  threadRecordWrites,
} from "@weave/client-runtime/override-activity";
import {
  AuthOrchestrationReadScope,
  WS_METHODS,
  type EnvironmentId,
  type ThreadId,
} from "@weave/contracts";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";
import { connectionAtomRuntime } from "../../connection/runtime";
import { threadOrEnvironmentRunSignal } from "../../state/threadRunSignal";

import { environmentSession, sessionHasScope } from "../../state/session";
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
 * Pending pages reread on notification events, including changes outside the retained inbox window.
 * History's first page follows run changes and older History pages follow local writes.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "thread-record:activity",
  tag: WS_METHODS.threadRecordActivity,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    input.pendingOnly === true
      ? Atom.make((get) => {
          const writes = get(threadRecordWrites(environmentId));
          const session = get(environmentSession.sessionStateAtom(environmentId));
          const inbox =
            sessionHasScope(session, AuthOrchestrationReadScope) &&
            get(serverEnvironment.configValueAtom(environmentId))?.environment.capabilities
              .notifications === true
              ? get(serverEnvironment.notificationsLive({ environmentId, input: {} }))
              : null;
          return [writes, inbox];
        })
      : input.before === undefined
        ? threadOrEnvironmentRunSignal(environmentId, input.threadId)
        : threadRecordWrites(environmentId),
  refreshTriggerWindowMs: (target) =>
    target.input.pendingOnly === true ? undefined : overrideActivityRefreshWindowMs(target),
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
