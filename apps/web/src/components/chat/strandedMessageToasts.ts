import type { OfflineOutboxEntry } from "@weave/client-runtime/state/threads";
import type { CommandId, EnvironmentId } from "@weave/contracts";
import { readableMessageText } from "@weave/shared/composerContextReferences";

import { environmentCatalog } from "../../connection/catalog";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { offlineOutbox } from "../../state/offlineOutbox";
import { stackedThreadToast, toastManager } from "../ui/toast";

const SHOWN_LENGTH = 120;

const strandedToast = (entry: OfflineOutboxEntry, label: string) => {
  const text = readableMessageText(entry.input.message.text);
  return stackedThreadToast({
    type: "warning",
    title: `A message for ${label} is still waiting`,
    description: `Its machine is gone from the list, so it goes out only if that same machine comes back: “${
      text.length > SHOWN_LENGTH ? `${text.slice(0, SHOWN_LENGTH).trimEnd()}…` : text
    }”`,
    timeout: 0,
    actionProps: {
      children: "Copy text",
      onClick: () => void writeTextToClipboard(text, "message").catch(() => {}),
    },
  });
};

/**
 * A waiting message is shown in its thread, and the thread leaves the list with its machine. A
 * notice stays for as long as that lasts, also when another machine has answered in its place.
 */
export function startStrandedMessageToasts(): () => void {
  const toasts = new Map<CommandId, ReturnType<typeof toastManager.add>>();
  const labels = new Map<EnvironmentId, string>();
  const update = () => {
    const { entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    const waiting = offlineOutbox.getSnapshot();
    const stranded = new Set<CommandId>();
    for (const entry of waiting) {
      const { environmentId, input } = entry;
      const machine = entries.get(environmentId);
      if (machine !== undefined) {
        labels.set(environmentId, machine.target.label);
        continue;
      }
      stranded.add(input.commandId);
      if (toasts.has(input.commandId)) continue;
      const label = labels.get(environmentId) ?? "another machine";
      toasts.set(input.commandId, toastManager.add(strandedToast(entry, label)));
    }
    for (const [commandId, toastId] of toasts) {
      if (stranded.has(commandId)) continue;
      toastManager.close(toastId);
      toasts.delete(commandId);
    }
  };
  const stopCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, update);
  const stopOutbox = offlineOutbox.subscribe(update);
  return () => {
    stopCatalog();
    stopOutbox();
    for (const toastId of toasts.values()) toastManager.close(toastId);
  };
}
