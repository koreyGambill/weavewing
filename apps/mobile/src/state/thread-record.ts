import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@weave/client-runtime/state/runtime";
import { WS_METHODS } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { threadRunSignal } from "./thread-run-signal";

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
 * The override changes agents made that reach a thread, newest first. It reads on mount and when
 * the thread's run starts or ends, which is when its agent writes, never on a timer.
 */
export const threadRecordActivity = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "mobile:thread-record:activity",
  tag: WS_METHODS.threadRecordActivity,
  staleTimeMs: 0,
  idleTtlMs: 0,
  refreshTrigger: ({ environmentId, input }) => threadRunSignal(environmentId, input.threadId),
});

/**
 * Per scoped thread key, the newest activity sequence the user dismissed above the composer. It
 * lasts while the app runs; History in the thread's Overrides keeps every change.
 */
export const overrideReceiptsSeenThroughAtom = Atom.make<Readonly<Record<string, number>>>({}).pipe(
  Atom.keepAlive,
  Atom.withLabel("mobile:override-receipts:seen-through"),
);

/** The user's own override, in force once added and sent at once when they ask. */
export const threadRecordAdd = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "mobile:thread-record:add",
  tag: WS_METHODS.threadRecordAdd,
});
