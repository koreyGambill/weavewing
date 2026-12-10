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
    orchestrationEnvironment.v2.dispatchCommand.permissionAtom(thread.environmentId, {
      type: "thread.settle-delegates",
    }),
  );
  return permitted && canHaveDelegates(thread);
}

/**
 * Asks, then settles the finished delegates below a thread. The server settles them in the
 * background and keeps pinned, reopened and unfinished ones open.
 */
export function useSettleFinishedDelegates(): (thread: DelegateThread) => void {
  const dispatch = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  return (thread) =>
    Dialog.confirm({
      title: "Settle finished delegates?",
      message: "Pinned, reopened and unfinished delegates stay open.",
      confirmText: "Settle",
      onConfirm: () =>
        void dispatch({
          environmentId: thread.environmentId,
          input: {
            type: "thread.settle-delegates",
            commandId: CommandId.make(uuidv4()),
            threadId: thread.id,
            scope: "thread",
          },
        }).then((result) => {
          if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
          const error = squashAtomCommandFailure(result);
          Dialog.alert(
            "Could not settle finished delegates",
            error instanceof Error ? error.message : "Try again.",
          );
        }),
    });
}
