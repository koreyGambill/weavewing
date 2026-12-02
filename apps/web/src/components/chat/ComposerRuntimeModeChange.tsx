import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { RuntimeMode, ScopedThreadRef } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";
import type { ComposerBannerStackItem } from "./ComposerBannerStack";
import { runtimeModeConfig } from "./runtimeModeConfig";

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

function isApplyingRuntimeMode(target: ComposerThreadTarget): boolean {
  return typeof target !== "string" && applyingByThreadKey.has(scopedThreadKey(target));
}

/**
 * The access level a send on a started thread applies: the user's pending pick, unless an Apply
 * is already saving it. Read at send time, so neither an older render nor a finished Apply leaks in.
 */
export function readRuntimeModeChange(
  target: ComposerThreadTarget,
  threadRuntimeMode: RuntimeMode,
): RuntimeMode | undefined {
  if (typeof target === "string" || applyingByThreadKey.has(scopedThreadKey(target))) {
    return undefined;
  }
  const pick = useComposerDraftStore.getState().getComposerDraft(target)?.runtimeMode ?? null;
  return pick !== null && pick !== threadRuntimeMode ? pick : undefined;
}

/** Drops the pending pick once the thread holds it, unless the user picked again meanwhile. */
export function releaseRuntimeModeChange(target: ComposerThreadTarget, runtimeMode: RuntimeMode) {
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
  const apply = async (ref: ScopedThreadRef, runtimeMode: RuntimeMode) => {
    const key = scopedThreadKey(ref);
    applyingByThreadKey.set(key, (applyingByThreadKey.get(key) ?? 0) + 1);
    notifyApplying();
    const result = await applyRuntimeMode({
      environmentId: ref.environmentId,
      input: { threadId: ref.threadId, runtimeMode, createdAt: new Date().toISOString() },
    });
    // Commands settle into a result rather than throwing, so this always runs.
    const remaining = (applyingByThreadKey.get(key) ?? 1) - 1;
    if (remaining === 0) applyingByThreadKey.delete(key);
    else applyingByThreadKey.set(key, remaining);
    notifyApplying();
    if (result._tag === "Success") {
      releaseRuntimeModeChange(ref, runtimeMode);
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not apply the access level",
          description: `The change is still pending. ${error instanceof Error ? error.message : "Try again."}`,
        }),
      );
    }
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
