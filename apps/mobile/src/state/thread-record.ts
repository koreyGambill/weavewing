import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { WS_METHODS } from "@weave/contracts";

import { connectionAtomRuntime } from "../connection/runtime";
import { threadOrEnvironmentRunSignal } from "./thread-run-signal";

// Read while Instructions is open and refreshed after each change, not on a timer.
export const threadRecordRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-record:read",
  tag: WS_METHODS.threadRecordRead,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

/** Revising a proposal with its own wording confirms it. */
export const threadRecordRevise = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:revise",
  tag: WS_METHODS.threadRecordRevise,
});

/** Retiring a proposal rejects it. */
export const threadRecordRetire = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:retire",
  tag: WS_METHODS.threadRecordRetire,
});

/** Restoring an entry the user or an agent withdrew puts it back in force as it was. */
export const threadRecordRestore = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:restore",
  tag: WS_METHODS.threadRecordRestore,
});

/**
 * The override changes agents made that reach a thread, newest first. It reads on mount, when the
 * thread's run starts or ends, and when any run in the environment ends, since another thread's
 * agent may have changed one; never on a timer.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-record:activity",
  tag: WS_METHODS.threadRecordActivity,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) =>
    threadOrEnvironmentRunSignal(environmentId, input.threadId),
});
