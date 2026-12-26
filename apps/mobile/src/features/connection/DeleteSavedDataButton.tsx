import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@weave/client-runtime/state/runtime";
import type { EnvironmentId } from "@weave/contracts";
import * as Option from "effect/Option";
import { AsyncResult } from "effect/reactivity";
import { useState } from "react";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { environmentCatalog } from "../../connection/catalog";
import { environmentShell } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { readUnsent } from "../../state/use-remote-environment-registry";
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
  const [deleting, setDeleting] = useState(false);
  if (Option.isNone(snapshot)) return null;
  const threads = snapshot.value.threads.length;

  const run = async (unsent: boolean) => {
    setDeleting(true);
    const result = await deleteSavedData({
      environmentId,
      kept: { unsent: !unsent, browserSignIns: true },
    });
    setDeleting(false);
    if (AsyncResult.isFailure(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert("Could not delete it", error instanceof Error ? error.message : String(error));
    }
  };
  const ask = async () => {
    const unsent = await readUnsent(environmentId);
    Dialog.alert(
      `Delete what this device saved from ${label}?`,
      deleteSavedDataText(threads, unsent),
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete", style: "destructive", onPress: () => void run(false) },
        ...(unsent !== null && unsent.drafts + unsent.queued === 0
          ? []
          : [
              {
                text: "Delete unsent too",
                style: "destructive" as const,
                onPress: () => void run(true),
              },
            ]),
      ],
    );
  };
  return (
    <Button
      label={deleting ? "Deleting…" : "Delete this computer’s data"}
      tone="secondary"
      size="compact"
      disabled={deleting}
      onPress={() => void ask()}
    />
  );
}
