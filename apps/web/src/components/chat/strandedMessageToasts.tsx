import type { OfflineOutboxEntry } from "@weave/client-runtime/state/threads";
import type { CommandId, EnvironmentId } from "@weave/contracts";
import { readableMessageText } from "@weave/shared/composerContextReferences";

import { environmentCatalog } from "../../connection/catalog";
import { writeTextToClipboard } from "../../hooks/useCopyToClipboard";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { offlineOutbox } from "../../state/offlineOutbox";
import { stackedThreadToast, toastManager } from "../ui/toast";

/** What still happens to the message, and what its user can do about it. */
function strandedState(entry: OfflineOutboxEntry, label: string) {
  if (entry.status === "failed") {
    return {
      title: `A message for ${label} was not sent`,
      outcome: `${entry.error ?? "The server refused it."} It will not be sent again.`,
      cancel: "Discard message",
    };
  }
  if (entry.attempted) {
    return {
      title: `A message for ${label} may not have arrived`,
      outcome:
        "Its machine is gone from the list. It is sent again only if that same machine comes back.",
      // A message on its way cannot be taken back.
      cancel: entry.status === "sending" ? null : "Stop retrying",
    };
  }
  return {
    title: `A message for ${label} is still waiting`,
    outcome: "Its machine is gone from the list. It goes out only if that same machine comes back.",
    cancel: "Cancel message",
  };
}

function strandedToast(
  entry: OfflineOutboxEntry,
  label: string,
  copied: boolean,
  copy: () => void,
) {
  const { title, outcome, cancel } = strandedState(entry, label);
  return stackedThreadToast({
    type: "warning",
    title,
    description: (
      <>
        {outcome}
        <span className="mt-1 block max-h-24 select-text overflow-auto whitespace-pre-wrap text-foreground">
          {readableMessageText(entry.input.message.text)}
        </span>
      </>
    ),
    timeout: 0,
    actionProps: { children: copied ? "Copied" : "Copy text", onClick: copy },
    data: {
      persistent: true,
      ...(cancel === null
        ? {}
        : {
            secondaryActionProps: {
              children: cancel,
              onClick: () => offlineOutbox.cancel(entry.input.commandId),
            },
          }),
    },
  });
}

interface Notice {
  readonly toastId: ReturnType<typeof toastManager.add>;
  readonly entry: OfflineOutboxEntry;
  readonly copied: boolean;
}

/**
 * A waiting message is shown in its thread, and the thread leaves the list with its machine. This
 * notice is then the only way to the text, so it stays for as long as that lasts, also when another
 * machine has answered in its place.
 */
export function startStrandedMessageToasts(): () => void {
  const notices = new Map<CommandId, Notice>();
  const labels = new Map<EnvironmentId, string>();

  const show = (entry: OfflineOutboxEntry, copied: boolean) => {
    const { commandId, message } = entry.input;
    const toast = strandedToast(
      entry,
      labels.get(entry.environmentId) ?? "another machine",
      copied,
      () =>
        void writeTextToClipboard(readableMessageText(message.text), "message").then(
          () => {
            const notice = notices.get(commandId);
            if (notice) show(notice.entry, true);
          },
          () =>
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: "Could not copy the message",
                description: "Select its text in the notice and copy it from there.",
              }),
            ),
        ),
    );
    const shown = notices.get(commandId);
    if (shown) toastManager.update(shown.toastId, toast);
    const toastId = shown?.toastId ?? toastManager.add(toast);
    notices.set(commandId, { toastId, entry, copied });
  };

  const update = () => {
    const { entries } = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    const stranded = new Set<CommandId>();
    for (const entry of offlineOutbox.getSnapshot()) {
      const machine = entries.get(entry.environmentId);
      if (machine !== undefined) {
        labels.set(entry.environmentId, machine.target.label);
        continue;
      }
      stranded.add(entry.input.commandId);
      const shown = notices.get(entry.input.commandId);
      if (shown?.entry !== entry) show(entry, shown?.copied ?? false);
    }
    for (const [commandId, { toastId }] of notices) {
      if (stranded.has(commandId)) continue;
      toastManager.close(toastId);
      notices.delete(commandId);
    }
  };
  const stopCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, update);
  const stopOutbox = offlineOutbox.subscribe(update);
  return () => {
    stopCatalog();
    stopOutbox();
    for (const { toastId } of notices.values()) toastManager.close(toastId);
  };
}
