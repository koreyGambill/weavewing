import {
  noteThreadRecordWrite,
  overrideActivityRefreshWindowMs,
  threadRecordWrites,
} from "@weave/client-runtime/override-activity";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { AuthOrchestrationReadScope, WS_METHODS, type EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import { Atom, type AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { threadOrEnvironmentRunSignal } from "./thread-run-signal";

import { environmentSession, sessionHasScope } from "./session";
import { serverEnvironment } from "./server";

// Read while Instructions is open and refreshed after each change, not on a timer.
export const threadRecordRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-record:read",
  tag: WS_METHODS.threadRecordRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

function noteWrite(
  { environmentId }: { readonly environmentId: EnvironmentId },
  registry: AtomRegistry.AtomRegistry,
) {
  return Effect.sync(() => noteThreadRecordWrite(registry, environmentId));
}

/** Revising a proposal with its own wording confirms it. */
export const threadRecordRevise = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:revise",
  tag: WS_METHODS.threadRecordRevise,
  onSuccess: noteWrite,
});

/** Retiring a proposal rejects it. */
export const threadRecordRetire = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:retire",
  tag: WS_METHODS.threadRecordRetire,
  onSuccess: noteWrite,
});

/** Restoring an entry the user or an agent withdrew puts it back in force as it was. */
export const threadRecordRestore = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:restore",
  tag: WS_METHODS.threadRecordRestore,
  onSuccess: noteWrite,
});

/**
 * Pending pages reread on notification events, including changes outside the retained inbox window.
 * History's first page follows run changes and older History pages follow local writes.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-record:activity",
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

export const threadRecordAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:add",
  tag: WS_METHODS.threadRecordAdd,
  onSuccess: noteWrite,
});
