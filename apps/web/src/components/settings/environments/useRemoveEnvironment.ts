import {
  confirmWithCurrentCounts,
  COUNTS_GREW_TEXT,
  undeletedText,
  unsentDataText,
} from "@weave/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { useSavedServerData } from "~/environments/useSavedServerData";
import { usePromptStashStore } from "~/promptStashStore";
import { useAtomCommand } from "~/state/use-atom-command";
import { previewBridge } from "../../preview/previewBridge";
import { stackedThreadToast, toastManager } from "../../ui/toast";

/** Forgets a saved server on this device, once the user confirms. */
export function useRemoveEnvironment() {
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const { readSaved, reviewsToClear } = useSavedServerData();
  const [removingId, setRemovingId] = useState<EnvironmentId | null>(null);
  const requestRemove = async (environmentId: EnvironmentId, label: string) => {
    const confirmed = await confirmWithCurrentCounts(
      () => readSaved(environmentId),
      async ({ threads, unsent }, grew) => {
        const lost = unsentDataText(unsent);
        const answer = await requestConfirmDialog(
          `Remove ${label} from this device?\n${grew ? `${COUNTS_GREW_TEXT} ` : ""}${
            lost === null ? "" : `This permanently deletes ${lost} for it. `
          }This device forgets its pairing, credentials, ${
            threads === 0
              ? ""
              : `saved copies of ${threads} ${threads === 1 ? "thread" : "threads"}, `
          }saved settings, what you opened there and your tab names, tile themes and checklists for it${
            previewBridge ? ", including sign-ins in the built-in browser" : ""
          }.${
            usePromptStashStore.getState().entries.length === 0
              ? ""
              : " Prompts you set aside stay on this device."
          } The threads on that server stay. Switch it off instead to keep everything here. If Weavewing is open in another window, close that window first. Otherwise it can save this data again.`,
          {
            variant: "destructive",
            confirmLabel: lost === null ? "Remove" : `Remove and delete ${lost}`,
          },
        );
        return answer === true ? answer : null;
      },
    );
    if (!confirmed) return;
    setRemovingId(environmentId);
    const clearReviews = reviewsToClear(environmentId);
    const result = await removeEnvironment(environmentId);
    setRemovingId(null);
    if (result._tag === "Success") {
      clearReviews();
      if (result.value.length > 0)
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: "Could not delete everything",
            description: `${undeletedText(result.value)} The app tries again when it next starts.`,
          }),
        );
    }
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
