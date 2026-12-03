import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "./atom-registry";
import { readEnvironmentScope } from "./session";
import { environmentThreadShells, threadEnvironment } from "./threads";
import { releaseComposerDraftRuntimeMode } from "./use-composer-drafts";

// Threads whose Apply is saving their pending access level; sends wait for it to settle first.
const applyingByThreadKey = new Map<string, Promise<RuntimeMode | undefined>>();
// Most recent committed mode from Apply/Send, used if the thread shell projection lags behind.
const lastCommittedByThreadKey = new Map<
  string,
  { readonly from: RuntimeMode | undefined; readonly to: RuntimeMode }
>();
const applyingListeners = new Set<() => void>();

function readLiveThreadRuntimeMode(ref: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): RuntimeMode | undefined {
  return environmentThreadShells?.threadShellAtom
    ? appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))?.runtimeMode
    : undefined;
}

/**
 * Resolves the thread's latest committed access level from the live shell and any recent local
 * Apply that has not yet echoed back through the projection.
 */
export function resolveCommittedThreadRuntimeMode(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  fallbackThreadRuntimeMode: RuntimeMode,
): RuntimeMode {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  const liveMode = readLiveThreadRuntimeMode(ref);
  const lastCommitted = lastCommittedByThreadKey.get(threadKey);
  if (lastCommitted !== undefined) {
    if (liveMode === lastCommitted.to) {
      lastCommittedByThreadKey.delete(threadKey);
      return liveMode;
    }
    if (liveMode === undefined || liveMode === lastCommitted.from) {
      return lastCommitted.to;
    }
    lastCommittedByThreadKey.delete(threadKey);
    return liveMode;
  }
  return liveMode ?? fallbackThreadRuntimeMode;
}

export function recordCommittedThreadRuntimeMode(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  runtimeMode: RuntimeMode,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  lastCommittedByThreadKey.set(threadKey, {
    from: readLiveThreadRuntimeMode(ref),
    to: runtimeMode,
  });
}

function subscribeApplying(listener: () => void) {
  applyingListeners.add(listener);
  return () => {
    applyingListeners.delete(listener);
  };
}

function notifyApplying() {
  for (const listener of applyingListeners) listener();
}

export function isApplyingThreadRuntimeMode(threadKey: string): boolean {
  return applyingByThreadKey.has(threadKey);
}

/** Whether an Apply is currently saving the access level for `threadKey`. */
export function useApplyingThreadRuntimeMode(threadKey: string): boolean {
  return useSyncExternalStore(
    subscribeApplying,
    () => applyingByThreadKey.has(threadKey),
    () => false,
  );
}

/**
 * Waits for any in-flight Apply on `threadKey` to settle, returning the mode it saved (if any).
 * Sends call this before reading the pending pick so a newer pick or a failed Apply is never dropped.
 */
export async function awaitPendingThreadRuntimeModeApply(
  threadKey: string,
): Promise<RuntimeMode | undefined> {
  let lastApplied: RuntimeMode | undefined;
  while (true) {
    const pending = applyingByThreadKey.get(threadKey);
    if (!pending) return lastApplied;
    const applied = await pending;
    if (applied !== undefined) lastApplied = applied;
  }
}

/**
 * The access level a message on a started thread carries: the user's pending pick, if it still
 * differs from the thread's committed level. Call `awaitPendingThreadRuntimeModeApply` first.
 */
export function pendingThreadRuntimeMode(
  pick: RuntimeMode | undefined,
  threadRuntimeMode: RuntimeMode,
): RuntimeMode | undefined {
  return pick !== undefined && pick !== threadRuntimeMode ? pick : undefined;
}

/** Saves a started thread's pending access level; the server restarts a running turn under it. */
export function applyThreadRuntimeMode(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  runtimeMode: RuntimeMode,
): Promise<void> {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  if (!readEnvironmentScope(ref.environmentId, AuthOrchestrationOperateScope)) {
    return Promise.resolve();
  }
  if (applyingByThreadKey.has(threadKey)) {
    return Promise.resolve();
  }
  const run = runAtomCommand(
    appAtomRegistry,
    threadEnvironment.applyRuntimeMode,
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runtimeMode, createdAt: new Date().toISOString() },
    },
    { label: "apply access level", reportFailure: true, reportDefect: true },
  ).then((result): RuntimeMode | undefined => {
    if (result._tag === "Success") {
      recordCommittedThreadRuntimeMode(ref, runtimeMode);
      releaseComposerDraftRuntimeMode(threadKey, runtimeMode);
      return runtimeMode;
    }
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      "Could not apply the access level",
      `The change is still pending. ${error instanceof Error ? error.message : "Try again."}`,
    );
    return undefined;
  });
  applyingByThreadKey.set(threadKey, run);
  notifyApplying();
  return run.then(() => {
    if (applyingByThreadKey.get(threadKey) === run) {
      applyingByThreadKey.delete(threadKey);
      notifyApplying();
    }
  });
}
