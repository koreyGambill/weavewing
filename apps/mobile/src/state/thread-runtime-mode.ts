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
import { threadEnvironment } from "./threads";
import { releaseComposerDraftRuntimeMode } from "./use-composer-drafts";

// Threads whose Apply is saving their pending access level, so a send does not save it again.
const applyingByThreadKey = new Map<string, number>();
const applyingListeners = new Set<() => void>();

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
 * The access level a message on a started thread carries: the user's pending pick, unless an
 * Apply is already saving it. Messages without one leave the thread's committed level alone.
 */
export function pendingThreadRuntimeMode(
  threadKey: string,
  pick: RuntimeMode | undefined,
  threadRuntimeMode: RuntimeMode,
): RuntimeMode | undefined {
  return pick !== undefined && pick !== threadRuntimeMode && !applyingByThreadKey.has(threadKey)
    ? pick
    : undefined;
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
  applyingByThreadKey.set(threadKey, 1);
  notifyApplying();
  return runAtomCommand(
    appAtomRegistry,
    threadEnvironment.applyRuntimeMode,
    {
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runtimeMode, createdAt: new Date().toISOString() },
    },
    { label: "apply access level", reportFailure: true, reportDefect: true },
  ).then((result) => {
    applyingByThreadKey.delete(threadKey);
    notifyApplying();
    if (result._tag === "Success") {
      releaseComposerDraftRuntimeMode(threadKey, runtimeMode);
      return;
    }
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      "Could not apply the access level",
      `The change is still pending. ${error instanceof Error ? error.message : "Try again."}`,
    );
  });
}
