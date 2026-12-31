import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import type { ScopedThreadRef } from "@weave/contracts";

import * as Dialog from "../../components/ui/Dialog";
import { threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";

/** Marks a thread unread, and says so when the server did not. */
export function useMarkThreadUnread() {
  const markUnread = useAtomCommand(threadEnvironment.markUnread, { reportFailure: false });
  return async ({ environmentId, threadId }: ScopedThreadRef) => {
    const result = await markUnread({ environmentId, input: { threadId } });
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    Dialog.alert(
      "Could not mark the thread unread",
      error instanceof Error ? error.message : "Try again.",
    );
  };
}
