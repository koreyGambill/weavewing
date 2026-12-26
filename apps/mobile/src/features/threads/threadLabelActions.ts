import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { canAddThreadLabel } from "@weave/client-runtime/state/sidebar-grouping";
import { ThreadTag } from "@weave/contracts";
import * as Schema from "effect/Schema";

import * as Dialog from "../../components/ui/Dialog";

const isThreadLabel = Schema.is(ThreadTag);

/** Carries out a choice from a row's Labels menu. */
export function handleThreadLabelAction(
  event: string,
  thread: Pick<EnvironmentThreadShell, "tags" | "agentTags">,
  change: (label: string, tagged: boolean) => void,
) {
  if (event === "thread-label:add") {
    Dialog.prompt({
      title: "Add label",
      initialValue: "",
      confirmText: "Add",
      onConfirm: (value) => {
        const label = value.trim();
        if (!isThreadLabel(label)) {
          Dialog.alert("Invalid label", "Use one line of text with 1 to 64 characters.");
        } else if (canAddThreadLabel(thread, label)) {
          change(label, true);
        }
      },
    });
    return;
  }
  const label = event.slice("thread-label:remove:".length);
  if (thread.tags?.includes(label)) change(label, false);
}
