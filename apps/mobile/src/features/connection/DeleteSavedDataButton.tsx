import { useAtomValue } from "@effect/atom-react";
import {
  confirmWithCurrentCounts,
  type ServerDataCounts,
  undeletedText,
} from "@weave/client-runtime/connection";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useState } from "react";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { environmentShell } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { readSavedServerData } from "../../state/use-remote-environment-registry";
import { deleteSavedDataText } from "./environmentDataTexts";

/** Deletes what this device saved from a server that took its access away. The server stays listed. */
export function DeleteSavedDataButton(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { environmentId, label } = props;
  const { snapshot } = useAtomValue(environmentShell.stateValueAtom(environmentId));
  const deleteSavedData = useAtomCommand(environmentCatalog.deleteSavedData, {
    reportFailure: false,
  });
  const [anySaved, setAnySaved] = useState(false);
  const [deleting, setDeleting] = useState(false);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- reads the database and draft files, again whenever the server's saved list changes
  useEffect(() => {
    let current = true;
    void readSavedServerData(environmentId).then(({ any }) => {
      if (current) setAnySaved(any);
    });
    return () => {
      current = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a changed saved list means the stored copy changed too
  }, [environmentId, snapshot]);
  if (!anySaved) return null;

  const ask = (counts: ServerDataCounts, grew: boolean) =>
    new Promise<"keep-unsent" | "all" | null>((resolve) => {
      const { unsent } = counts;
      const allSent = unsent !== null && unsent.drafts + unsent.queued + unsent.reviews === 0;
      Dialog.alert(
        `Delete what this device saved from ${label}?`,
        deleteSavedDataText(counts, grew),
        [
          { text: "Cancel", style: "cancel", onPress: () => resolve(null) },
          { text: "Delete", style: "destructive", onPress: () => resolve("keep-unsent") },
          ...(allSent
            ? []
            : [
                {
                  text: "Delete unsent too",
                  style: "destructive" as const,
                  onPress: () => resolve("all"),
                },
              ]),
        ],
      );
    });
  const run = async () => {
    const answer = await confirmWithCurrentCounts(() => readSavedServerData(environmentId), ask);
    if (answer === null) return;
    setDeleting(true);
    const result = await deleteSavedData({
      environmentId,
      kept: { unsent: answer === "keep-unsent", browserSignIns: true },
    });
    setAnySaved((await readSavedServerData(environmentId)).any);
    setDeleting(false);
    if (AsyncResult.isFailure(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not delete everything",
        error instanceof Error ? error.message : String(error),
      );
    } else if (result.value.length > 0) {
      Dialog.alert("Could not delete everything", `${undeletedText(result.value)} Try again.`);
    }
  };
  return (
    <Button
      label={deleting ? "Deleting…" : "Delete saved data"}
      tone="secondary"
      size="compact"
      disabled={deleting}
      onPress={() => void run()}
    />
  );
}
