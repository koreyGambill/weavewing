import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { canHaveDelegates } from "@weave/client-runtime/state/thread-settled";
import { CommandId } from "@weave/contracts";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { orchestrationEnvironment } from "../../state/orchestration";
import { useAtomCommand } from "../../state/use-atom-command";

type DelegateThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "lineage">;

export const SETTLE_FINISHED_DELEGATES_TITLE = "Settle finished delegates";

/** Whether this connection may settle the delegates below `thread`. */
export function useCanSettleDelegates(thread: DelegateThread): boolean {
  const permitted = useAtomValue(
    orchestrationEnvironment.settleFinishedDelegates.permissionAtom(thread.environmentId),
  );
  return permitted && canHaveDelegates(thread);
}

export function useSettleFinishedDelegates(): (thread: DelegateThread) => void {
  const review = useAtomCommand(orchestrationEnvironment.settleFinishedDelegates, {
    reportFailure: false,
  });
  return (thread) => {
    const { environmentId } = thread;
    const input = { threadId: thread.id, scope: "thread" } as const;
    const alertFailure = (result: Awaited<ReturnType<typeof review>>) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not settle finished delegates",
        error instanceof Error ? error.message : "Try again.",
      );
    };
    void review({ environmentId, input }).then((preview) => {
      if (preview._tag !== "Success") return alertFailure(preview);
      const threadIds = preview.value.candidates;
      if (threadIds.length === 0) {
        Dialog.alert("No finished delegates to settle", "");
        return;
      }
      Dialog.confirm({
        title: "Settle finished delegates?",
        message: `Check ${threadIds.length} ${threadIds.length === 1 ? "delegate" : "delegates"} hidden from the thread list? Pinned, reopened and unfinished delegates stay open.`,
        confirmText: "Settle",
        onConfirm: () =>
          void review({
            environmentId,
            input: { ...input, selection: { commandId: CommandId.make(uuidv4()), threadIds } },
          }).then((result) => {
            if (result._tag !== "Success") return alertFailure(result);
            const count = result.value.settled.length;
            Dialog.alert(
              count === 0
                ? "No finished delegates settled"
                : `Settled ${count} ${count === 1 ? "thread" : "threads"}`,
              result.value.failedCount > 0 ? "Some delegates could not be settled." : "",
            );
          }),
      });
    });
  };
}
