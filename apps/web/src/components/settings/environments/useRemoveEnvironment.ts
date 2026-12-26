import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import { useState } from "react";

import { countUnsentDrafts } from "~/composerDraftStore";
import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { usePromptStashStore } from "~/promptStashStore";
import { useAtomCommand } from "~/state/use-atom-command";
import { previewBridge } from "../../preview/previewBridge";
import { stackedThreadToast, toastManager } from "../../ui/toast";

/** Forgets a saved server on this device, once the user confirms. */
export function useRemoveEnvironment() {
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const [removingId, setRemovingId] = useState<EnvironmentId | null>(null);
  const requestRemove = async (environmentId: EnvironmentId, label: string) => {
    const count = countUnsentDrafts(environmentId);
    const drafts = `${count} unsent ${count === 1 ? "draft" : "drafts"}`;
    const confirmed = await (requestConfirmDialog(
      `Remove ${label} from this device?\n${
        count === 0 ? "" : `This permanently deletes ${drafts} for it. `
      }This device forgets its pairing, credentials, saved copies of its threads and what you opened there${
        previewBridge ? ", including sign-ins in the built-in browser" : ""
      }.${
        usePromptStashStore.getState().entries.length === 0
          ? ""
          : " Prompts you set aside stay on this device."
      } The threads on that server stay. Switch it off instead to keep everything here.`,
      {
        variant: "destructive",
        confirmLabel: count === 0 ? "Remove" : `Remove and delete ${drafts}`,
      },
    ) ?? Promise.resolve(false));
    if (!confirmed) return;
    setRemovingId(environmentId);
    const result = await removeEnvironment(environmentId);
    setRemovingId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not remove it",
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };
  return { removingId, requestRemove };
}
