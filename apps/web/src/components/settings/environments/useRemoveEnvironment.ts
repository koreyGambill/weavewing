import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { useAtomCommand } from "~/state/use-atom-command";
import { stackedThreadToast, toastManager } from "../../ui/toast";

/** Forgets a saved server on this device, once the user confirms. */
export function useRemoveEnvironment() {
  const removeEnvironment = useAtomCommand(environmentCatalog.remove, { reportFailure: false });
  const [removingId, setRemovingId] = useState<EnvironmentId | null>(null);
  const requestRemove = async (environmentId: EnvironmentId, label: string) => {
    const confirmed = await (requestConfirmDialog(
      `Remove ${label} from this device?\nThis forgets its pairing, credentials, and cached threads here. Switch it off instead to keep it saved.`,
      { variant: "destructive" },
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
