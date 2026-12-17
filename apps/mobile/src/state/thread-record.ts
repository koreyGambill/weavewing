import {
  noteThreadRecordWrite,
  threadRecordWrites,
} from "@weave/client-runtime/override-activity";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import type { AtomRegistry } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { threadOrEnvironmentRunSignal } from "./thread-run-signal";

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
 * The override changes agents made that reach a thread, newest first. The first page reads on
 * mount, when the thread's run starts or ends, and when any run in the environment ends, since
 * another thread's agent may have changed one; never on a timer. A new change always lands on the
 * first page, so an older page reads again only after this client writes the record.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-record:activity",
  tag: WS_METHODS.threadRecordActivity,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    input.before === undefined
      ? threadOrEnvironmentRunSignal(environmentId, input.threadId)
      : threadRecordWrites(environmentId),
});
