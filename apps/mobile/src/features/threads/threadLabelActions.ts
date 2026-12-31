import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { canAddThreadLabel } from "@weave/client-runtime/state/sidebar-grouping";
import { ThreadTag } from "@weave/contracts";
import * as Schema from "effect/Schema";

import * as Dialog from "../../components/ui/Dialog";

const isThreadLabel = Schema.is(ThreadTag);

/** Asks for the name of a label to put on the thread. */
export function promptThreadLabel(
  thread: Pick<EnvironmentThreadShell, "tags" | "agentTags">,
  add: (label: string) => void,
) {
  Dialog.prompt({
    title: "New label",
    initialValue: "",
    confirmText: "Add",
    onConfirm: (value) => {
      const label = value.trim();
      if (!isThreadLabel(label)) {
        Dialog.alert("Invalid label", "Use one line of text with 1 to 64 characters.");
      } else if (canAddThreadLabel(thread, label)) {
        add(label);
      }
    },
  });
}
