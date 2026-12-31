import { scopedThreadKey } from "@weave/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { RuntimeMode, ScopedThreadRef } from "@weave/contracts";
import * as Option from "effect/Option";
import { useSyncExternalStore } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { environmentShell } from "../../state/shell";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { runtimeModeConfig } from "./runtimeModeConfig";

// Threads whose Apply is saving their pending access level; sends wait for it to settle first.
const applyingByThreadKey = new Map<string, Set<Promise<RuntimeMode | undefined>>>();
// Most recent committed mode and receipt sequence from Apply/Send, used only while the shell
// projection is still strictly behind that receipt sequence.
const lastCommittedByThreadKey = new Map<
  string,
  { readonly mode: RuntimeMode; readonly sequence: number | undefined }
>();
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

export function receiptSequence(value: unknown): number | undefined {
  return typeof value === "object" &&
    value !== null &&
    "sequence" in value &&
    typeof value.sequence === "number"
    ? value.sequence
    : undefined;
}

function readLiveThreadRuntimeMode(target: ScopedThreadRef): RuntimeMode | undefined {
  return appAtomRegistry.get(environmentThreadShells.threadShellAtom(target))?.runtimeMode;
}

function readLiveShellSequence(target: ScopedThreadRef): number | undefined {
  return Option.getOrUndefined(
    appAtomRegistry.get(environmentShell.stateValueAtom(target.environmentId)).snapshot,
  )?.snapshotSequence;
}

function resolveCommittedRuntimeMode(
  target: ScopedThreadRef,
  fallbackThreadRuntimeMode: RuntimeMode,
): RuntimeMode {
  const key = scopedThreadKey(target);
  const liveMode = readLiveThreadRuntimeMode(target);
  const liveSequence = readLiveShellSequence(target);
  const lastCommitted = lastCommittedByThreadKey.get(key);
  if (lastCommitted !== undefined) {
    if (
      liveSequence !== undefined &&
      lastCommitted.sequence !== undefined &&
      liveSequence >= lastCommitted.sequence
    ) {
      lastCommittedByThreadKey.delete(key);
      return liveMode ?? fallbackThreadRuntimeMode;
    }
    return lastCommitted.mode;
  }
  return liveMode ?? fallbackThreadRuntimeMode;
}

function isApplyingRuntimeMode(target: ComposerThreadTarget): boolean {
  if (typeof target === "string") return false;
  const pending = applyingByThreadKey.get(scopedThreadKey(target));
  return pending !== undefined && pending.size > 0;
}

/**
 * Waits for any in-flight Apply on `target` to settle, returning the mode it saved (if any).
 * Sends call this before reading the draft pick so a newer pick or a failed Apply is never dropped.
 */
export async function awaitPendingRuntimeModeApply(
  target: ComposerThreadTarget,
): Promise<RuntimeMode | undefined> {
  if (typeof target === "string") return undefined;
  const key = scopedThreadKey(target);
  let lastApplied: RuntimeMode | undefined;
  while (true) {
    const pending = applyingByThreadKey.get(key);
    if (!pending || pending.size === 0) return lastApplied;
    const settled = await Promise.all(pending);
    for (const mode of settled) {
      if (mode !== undefined) lastApplied = mode;
    }
  }
}

export interface PendingRuntimeModeDispatch {
  readonly runtimeModeChange: RuntimeMode;
  readonly expectedRuntimeMode: RuntimeMode;
}

/**
 * The access level a send on a started thread applies: the user's pending pick paired with the
 * thread's latest committed mode so the server can refuse stale overwrites. Call
 * `awaitPendingRuntimeModeApply` first.
 */
export function readRuntimeModeChange(
  target: ComposerThreadTarget,
  fallbackThreadRuntimeMode: RuntimeMode,
): PendingRuntimeModeDispatch | undefined {
  if (typeof target === "string") {
    return undefined;
  }
  const committedMode = resolveCommittedRuntimeMode(target, fallbackThreadRuntimeMode);
  const pick = useComposerDraftStore.getState().getComposerDraft(target)?.runtimeMode ?? null;
  return pick !== null && pick !== committedMode
    ? { runtimeModeChange: pick, expectedRuntimeMode: committedMode }
    : undefined;
}

/** Drops the pending pick once the thread holds it, unless the user picked again meanwhile. */
export function releaseRuntimeModeChange(
  target: ComposerThreadTarget,
  runtimeMode: RuntimeMode,
  sequence?: number,
) {
  if (typeof target !== "string") {
    const key = scopedThreadKey(target);
    const existing = lastCommittedByThreadKey.get(key);
    // Keep the higher-sequence receipt so a replayed older reply cannot overwrite a newer commit.
    if (
      existing?.sequence === undefined ||
      (sequence !== undefined && sequence > existing.sequence)
    ) {
      lastCommittedByThreadKey.set(key, {
        mode: runtimeMode,
        sequence,
      });
    }
  }
  const store = useComposerDraftStore.getState();
  if (store.getComposerDraft(target)?.runtimeMode === runtimeMode) {
    store.setRuntimeMode(target, null);
  }
}

/** Saves a started thread's pending access level; the server restarts a running turn under it. */
export function useApplyThreadRuntimeMode(target: ComposerThreadTarget) {
  const applying = useSyncExternalStore(
    subscribeApplying,
    () => isApplyingRuntimeMode(target),
    () => false,
  );
  const applyRuntimeMode = useOrchestrationCommand(threadEnvironment.applyRuntimeMode, {
    reportFailure: false,
  });
  const apply = (ref: ScopedThreadRef, runtimeMode: RuntimeMode): Promise<void> => {
    const key = scopedThreadKey(ref);
    const pending = applyingByThreadKey.get(key) ?? new Set<Promise<RuntimeMode | undefined>>();
    applyingByThreadKey.set(key, pending);
    const run = applyRuntimeMode({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runtimeMode, createdAt: new Date().toISOString() },
    }).then((result): RuntimeMode | undefined => {
      if (result._tag === "Success") {
        releaseRuntimeModeChange(ref, runtimeMode, receiptSequence(result.value));
        return runtimeMode;
      }
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not apply the access level",
            description: `The change is still pending. ${error instanceof Error ? error.message : "Try again."}`,
          }),
        );
      }
      return undefined;
    });
    pending.add(run);
    notifyApplying();
    return run.then(() => {
      pending.delete(run);
      if (pending.size === 0) applyingByThreadKey.delete(key);
      notifyApplying();
    });
  };
  return { apply, applying };
}

export function pendingRuntimeModeBannerItem(input: {
  readonly runtimeMode: RuntimeMode;
  /** A turn is running, so applying restarts it at the new level. */
  readonly restartsTurn: boolean;
  readonly applying: boolean;
  readonly onApply: () => void;
  readonly onDiscard: () => void;
}): ComposerBannerStackItem {
  const { label, icon: Icon } = runtimeModeConfig[input.runtimeMode];
  return {
    id: "pending-runtime-mode",
    variant: "info",
    icon: <Icon />,
    title: `Access level pending: ${label}`,
    description: input.restartsTurn
      ? "Applying restarts the running turn at this level. Sending a message applies it too."
      : "Apply it now for every device, or it applies with your next message.",
    actions: (
      <Button size="xs" variant="ghost" disabled={input.applying} onClick={input.onApply}>
        {input.restartsTurn ? "Apply and restart" : "Apply"}
      </Button>
    ),
    dismissLabel: "Keep the current access level",
    onDismiss: input.onDiscard,
  };
}
