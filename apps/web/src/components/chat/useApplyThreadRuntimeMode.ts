import { RegistryContext } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { RuntimeMode } from "@t3tools/contracts";
import { useContext } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../../composerDraftStore";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { stackedThreadToast, toastManager } from "../ui/toast";

/**
 * Saves an access-level pick on an existing thread at once, so every device shows it. The
 * draft holds the pick until the server answers; it is then released, success or not, so the
 * shown mode follows the thread and a stale draft cannot override it on the next send.
 */
export function useApplyThreadRuntimeMode() {
  const registry = useContext(RegistryContext);
  const setRuntimeMode = useOrchestrationCommand(threadEnvironment.setRuntimeMode, {
    reportFailure: false,
  });
  return async (target: ComposerThreadTarget, runtimeMode: RuntimeMode) => {
    if (typeof target === "string") return;
    const store = useComposerDraftStore.getState();
    const thread = registry.get(environmentThreadShells.threadShellAtom(target));
    if (!thread || store.draftThreadsByThreadKey[scopedThreadKey(target)]) return;
    const result = await setRuntimeMode({
      environmentId: target.environmentId,
      input: { threadId: target.threadId, runtimeMode, createdAt: new Date().toISOString() },
    });
    const latest = useComposerDraftStore.getState();
    // A newer pick is still waiting for its own reply.
    if (latest.getComposerDraft(target)?.runtimeMode === runtimeMode) {
      latest.setRuntimeMode(target, null);
    }
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not change the access level",
          description: `The thread keeps its access level. ${error instanceof Error ? error.message : "Try again."}`,
        }),
      );
    }
  };
}
