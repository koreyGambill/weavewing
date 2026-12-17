import {
  noteThreadRecordWrite,
  overrideActivityRefreshWindowMs,
  pendingOverrideSignal,
  threadRecordWrites,
} from "@weave/client-runtime/override-activity";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import { AsyncResult, Atom, type AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { threadOrEnvironmentRunSignal } from "./thread-run-signal";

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
 * Agent override changes that reach a thread, newest first. The first page reads on mount and once
 * per burst of this thread's run changes and environment run ends, never on a timer. A new change
 * always lands on the first page, so an older page reads again only after this client writes.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-record:activity",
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

export const threadRecordAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:add",
  tag: WS_METHODS.threadRecordAdd,
  onSuccess: noteWrite,
});
