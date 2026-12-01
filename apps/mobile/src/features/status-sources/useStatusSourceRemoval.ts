import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, StatusSource } from "@t3tools/contracts";
import { useRef, useState } from "react";

import * as Dialog from "../../components/ui/Dialog";
import { deleteStatusSource, readRemovableStatusSource } from "../../state/status-sources";
import { useAtomCommand } from "../../state/use-atom-command";
import { statusSourceChangeErrorMessage } from "./statusSources.logic";

/**
 * Removes the environment's own source after a native confirmation. The row stays, marked as
 * removing, until the live list drops it; a refusal or failure restores it.
 */
export function useStatusSourceRemoval(
  environmentId: EnvironmentId,
  environmentLabel: string,
  source: StatusSource,
) {
  const remove = useAtomCommand(deleteStatusSource, {
    label: "status source remove",
    reportFailure: false,
    reportDefect: false,
  });
  const [removing, setRemoving] = useState(false);
  // A confirmed removal stays locked until the subscription unmounts the row.
  const busy = useRef(false);
  const { id, name } = source.config;

  const run = async () => {
    if (readRemovableStatusSource(environmentId, id) === null) {
      busy.current = false;
      Dialog.alert(
        "Check not removed",
        `${name} is no longer available to remove on ${environmentLabel}.`,
      );
      return;
    }
    setRemoving(true);
    const result = await remove({ environmentId, input: { id } });
    if (result._tag === "Success") return;
    busy.current = false;
    setRemoving(false);
    if (!isAtomCommandInterrupted(result))
      Dialog.alert(
        "Check not removed",
        statusSourceChangeErrorMessage(
          squashAtomCommandFailure(result),
          "Could not remove the check. Try again.",
        ),
      );
  };

  const confirmRemove = () => {
    if (busy.current) return;
    busy.current = true;
    let settled = false;
    Dialog.confirm({
      title: `Remove ${name}?`,
      message: `${name} stops being checked on ${environmentLabel}, and its notifications stop.`,
      confirmText: "Remove",
      destructive: true,
      onCancel: () => {
        if (settled) return;
        settled = true;
        busy.current = false;
      },
      onConfirm: () => {
        if (settled) return;
        settled = true;
        void run();
      },
    });
  };

  return { removing, confirmRemove };
}
