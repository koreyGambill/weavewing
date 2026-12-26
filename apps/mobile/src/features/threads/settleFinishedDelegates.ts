import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  canHaveDelegates,
  delegateSettlementConfirmation,
} from "@weave/client-runtime/state/thread-settled";
import { CommandId, type EnvironmentId } from "@weave/contracts";
import { Atom } from "effect/reactivity";

import * as Dialog from "../../components/ui/Dialog";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { orchestrationEnvironment } from "../../state/orchestration";
import { environmentServerConfigsAtom } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";

type DelegateThread = Pick<EnvironmentThreadShell, "environmentId" | "id" | "lineage">;

export const SETTLE_FINISHED_DELEGATES_TITLE = "Settle finished delegates";

export const delegateSettlementProgressAtom = Atom.make<ReadonlyMap<symbol, string>>(
  new Map(),
).pipe(Atom.keepAlive);

function withSettlementProgress<A>(title: string, work: () => Promise<A>): Promise<A> {
  const id = Symbol();
  const timer = setTimeout(() => {
    const next = new Map(appAtomRegistry.get(delegateSettlementProgressAtom));
    next.set(id, title);
    appAtomRegistry.set(delegateSettlementProgressAtom, next);
  }, 400);
  return work().finally(() => {
    clearTimeout(timer);
    const current = appAtomRegistry.get(delegateSettlementProgressAtom);
    if (!current.has(id)) return;
    const next = new Map(current);
    next.delete(id);
    appAtomRegistry.set(delegateSettlementProgressAtom, next);
  });
}

function useSupportsConfirmedSettlement() {
  const configs = useAtomValue(environmentServerConfigsAtom);
  return (environmentId: EnvironmentId) =>
    configs.get(environmentId)?.environment.capabilities.confirmedDelegateSettlement === true;
}

/** Whether this connection may settle the delegates below `thread`. */
export function useCanSettleDelegates(thread: DelegateThread): boolean {
  const supportsConfirmedSettlement = useSupportsConfirmedSettlement();
  const permitted = useAtomValue(
    supportsConfirmedSettlement(thread.environmentId)
      ? orchestrationEnvironment.settleFinishedDelegates.permissionAtom(thread.environmentId)
      : orchestrationEnvironment.v2.dispatchCommand.permissionAtom(thread.environmentId, {
          type: "thread.settle-delegates",
        }),
  );
  return permitted && canHaveDelegates(thread);
}

export function useSettleFinishedDelegates(): (thread: DelegateThread) => void | Promise<void> {
  const supportsConfirmedSettlement = useSupportsConfirmedSettlement();
  const review = useAtomCommand(orchestrationEnvironment.settleFinishedDelegates, {
    reportFailure: false,
  });
  const dispatch = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  return (thread) => {
    const { environmentId } = thread;
    const input = { threadId: thread.id, scope: "thread" } as const;
    const alertFailure = (
      result: Awaited<ReturnType<typeof review>> | Awaited<ReturnType<typeof dispatch>>,
    ) => {
      if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not settle finished delegates",
        error instanceof Error ? error.message : "Try again.",
      );
    };
    if (!supportsConfirmedSettlement(environmentId)) {
      Dialog.confirm({
        title: "Settle finished delegates?",
        message: "Pinned, reopened and unfinished delegates stay open.",
        confirmText: "Settle",
        onConfirm: () =>
          dispatch({
            environmentId,
            input: {
              ...input,
              type: "thread.settle-delegates",
              commandId: CommandId.make(uuidv4()),
            },
          }).then(alertFailure),
      });
      return;
    }
    return withSettlementProgress("Finding finished delegates…", () =>
      review({ environmentId, input }),
    ).then((preview) => {
      if (preview._tag !== "Success") return alertFailure(preview);
      const threadIds = preview.value.candidates;
      if (threadIds.length === 0) {
        Dialog.alert("No finished delegates to settle", "");
        return;
      }
      const { title, description, confirmLabel } = delegateSettlementConfirmation(threadIds.length);
      Dialog.confirm({
        title,
        message: description,
        confirmText: confirmLabel,
        onConfirm: () =>
          withSettlementProgress(
            `Settling ${threadIds.length} finished ${threadIds.length === 1 ? "delegate" : "delegates"}…`,
            () =>
              review({
                environmentId,
                input: { ...input, selection: { commandId: CommandId.make(uuidv4()), threadIds } },
              }),
          ).then((result) => {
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
