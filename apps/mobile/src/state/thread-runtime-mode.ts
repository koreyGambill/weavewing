import { runAtomCommand, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type RuntimeMode,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { scopedThreadKey } from "../lib/scopedEntities";
import * as Dialog from "../components/ui/Dialog";
import { appAtomRegistry } from "./atom-registry";
import { readEnvironmentScope } from "./session";
import { environmentShell } from "./shell";
import { environmentThreadShells, threadEnvironment } from "./threads";
import { releaseComposerDraftRuntimeMode } from "./use-composer-drafts";

// Threads whose Apply is saving their pending access level; sends wait for it to settle first.
const applyingByThreadKey = new Map<string, Promise<RuntimeMode | undefined>>();
// Most recent committed mode and receipt sequence from Apply/Send, used only while the shell
// projection is still strictly behind that receipt sequence.
const lastCommittedByThreadKey = new Map<
  string,
  { readonly mode: RuntimeMode; readonly sequence: number | undefined }
>();
const applyingListeners = new Set<() => void>();

function receiptSequence(value: unknown): number | undefined {
  return typeof value === "object" &&
    value !== null &&
    "sequence" in value &&
    typeof value.sequence === "number"
    ? value.sequence
    : undefined;
}

function readLiveThreadRuntimeMode(ref: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}): RuntimeMode | undefined {
  return environmentThreadShells?.threadShellAtom
    ? appAtomRegistry.get(environmentThreadShells.threadShellAtom(ref))?.runtimeMode
    : undefined;
}

function readLiveShellSequence(ref: { readonly environmentId: EnvironmentId }): number | undefined {
  if (!environmentShell?.stateValueAtom) return undefined;
  return Option.getOrUndefined(
    appAtomRegistry.get(environmentShell.stateValueAtom(ref.environmentId)).snapshot,
  )?.snapshotSequence;
}

/**
 * Resolves the thread's latest committed access level from the live shell and any recent local
 * Apply/Send whose receipt sequence has not yet reached the shell projection.
 */
export function resolveCommittedThreadRuntimeMode(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  fallbackThreadRuntimeMode: RuntimeMode,
): RuntimeMode {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  const liveMode = readLiveThreadRuntimeMode(ref);
  const liveSequence = readLiveShellSequence(ref);
  const lastCommitted = lastCommittedByThreadKey.get(threadKey);
  if (lastCommitted !== undefined) {
    if (
      liveSequence !== undefined &&
      lastCommitted.sequence !== undefined &&
      liveSequence >= lastCommitted.sequence
    ) {
      lastCommittedByThreadKey.delete(threadKey);
      return liveMode ?? fallbackThreadRuntimeMode;
    }
    return lastCommitted.mode;
  }
  return liveMode ?? fallbackThreadRuntimeMode;
}

export function recordCommittedThreadRuntimeMode(
  ref: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId },
  runtimeMode: RuntimeMode,
  sequence?: number,
): void {
  const threadKey = scopedThreadKey(ref.environmentId, ref.threadId);
  const existing = lastCommittedByThreadKey.get(threadKey);
  // Keep the higher-sequence receipt so a replayed older reply cannot overwrite a newer commit.
  if (
    existing?.sequence !== undefined &&
    (sequence === undefined || sequence <= existing.sequence)
  ) {
    return;
  }
  lastCommittedByThreadKey.set(threadKey, {
    mode: runtimeMode,
    sequence,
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
      recordCommittedThreadRuntimeMode(ref, runtimeMode, receiptSequence(result.value));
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
