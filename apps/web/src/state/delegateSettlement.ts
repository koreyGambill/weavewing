import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { CommandId, type EnvironmentId, type ThreadId } from "@weave/contracts";
import { delegateSettlementConfirmation } from "@weave/client-runtime/state/thread-settled";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { useThreadActions } from "../hooks/useThreadActions";
import { randomUUID } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { orchestrationEnvironment } from "./orchestration";
import { environmentServerConfigsAtom } from "./server";
import { useAtomCommand } from "./use-atom-command";

export function readCanSettleDelegates(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(
    supportsConfirmedSettlement(environmentId)
      ? orchestrationEnvironment.settleFinishedDelegates.permissionAtom(environmentId)
      : orchestrationEnvironment.v2.dispatchCommand.permissionAtom(environmentId, {
          type: "thread.settle-delegates",
        }),
  );
}

function supportsConfirmedSettlement(environmentId: EnvironmentId): boolean {
  return (
    appAtomRegistry.get(environmentServerConfigsAtom).get(environmentId)?.environment.capabilities
      .confirmedDelegateSettlement === true
  );
}

export interface SettleDelegatesTarget {
  readonly environmentId: EnvironmentId;
  /** For a project, any thread in it names the project. */
  readonly threadId: ThreadId;
}

function reportSettlementFailure(result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  const error = squashAtomCommandFailure(result);
  toastManager.add(
    stackedThreadToast({
      type: "error",
      title: "Failed to settle finished delegates",
      description: error instanceof Error ? error.message : "An error occurred.",
    }),
  );
}

function withSettlementProgress<A>(title: string, work: () => Promise<A>): Promise<A> {
  let toastId: ReturnType<typeof toastManager.add> | undefined;
  const timer = setTimeout(() => {
    toastId = toastManager.add(stackedThreadToast({ type: "loading", title, timeout: 0 }));
  }, 400);
  return work().finally(() => {
    clearTimeout(timer);
    if (toastId !== undefined) toastManager.close(toastId);
  });
}

export function useSettleFinishedDelegates() {
  const review = useAtomCommand(orchestrationEnvironment.settleFinishedDelegates, {
    reportFailure: false,
  });
  const dispatch = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  const { acknowledgeDelegateSettlement } = useThreadActions();
  return async (targets: ReadonlyArray<SettleDelegatesTarget>, scope: "thread" | "project") => {
    const reviewable: SettleDelegatesTarget[] = [];
    const legacy: SettleDelegatesTarget[] = [];
    for (const target of targets) {
      (supportsConfirmedSettlement(target.environmentId) ? reviewable : legacy).push(target);
    }
    if (legacy.length > 0) {
      const confirmed = await readLocalApi()?.dialogs.confirm(
        "Settle finished delegates?\n\nThey aren't shown in the thread list. Pinned, reopened and unfinished delegates stay open.",
        { confirmLabel: "Settle" },
      );
      if (confirmed) {
        const results = await Promise.all(
          legacy.map((target) =>
            dispatch({
              environmentId: target.environmentId,
              input: {
                type: "thread.settle-delegates",
                commandId: CommandId.make(randomUUID()),
                threadId: target.threadId,
                scope,
              },
            }),
          ),
        );
        const failure = results.find(
          (result) => result._tag === "Failure" && !isAtomCommandInterrupted(result),
        );
        if (failure !== undefined) reportSettlementFailure(failure);
        if (results.some((result) => result._tag === "Success")) {
          toastManager.add(
            stackedThreadToast({
              type: "success",
              title: "Settling finished delegates",
              description: "Pinned, reopened and unfinished delegates stay open.",
            }),
          );
        }
      }
    }
    if (reviewable.length === 0) return;
    const previews = await withSettlementProgress("Finding finished delegates…", () =>
      Promise.all(
        reviewable.map(async (target) => ({
          target,
          result: await review({
            environmentId: target.environmentId,
            input: { threadId: target.threadId, scope },
          }),
        })),
      ),
    );
    const failure = previews.find(({ result }) => result._tag !== "Success");
    if (failure !== undefined) return reportSettlementFailure(failure.result);
    const plans = previews.flatMap(({ target, result }) =>
      result._tag === "Success" && result.value.candidates.length > 0
        ? [{ target, threadIds: result.value.candidates }]
        : [],
    );
    const count = plans.reduce((total, { threadIds }) => total + threadIds.length, 0);
    const noChange = () =>
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: "No finished delegates to settle",
        }),
      );
    if (count === 0) {
      noChange();
      return;
    }
    const { title, description, confirmLabel } = delegateSettlementConfirmation(count);
    const confirmed = await readLocalApi()?.dialogs.confirm(`${title}\n\n${description}`, {
      confirmLabel,
    });
    if (!confirmed) return;
    const { settled, failed } = await withSettlementProgress(
      `Settling ${count} finished ${count === 1 ? "delegate" : "delegates"}…`,
      async () => {
        let settled = 0;
        let failed = 0;
        for (const { target, threadIds } of plans) {
          const result = await review({
            environmentId: target.environmentId,
            input: {
              threadId: target.threadId,
              scope,
              selection: { commandId: CommandId.make(randomUUID()), threadIds },
            },
          });
          if (result._tag !== "Success") {
            reportSettlementFailure(result);
            failed++;
            continue;
          }
          failed += result.value.failedCount;
          for (const item of result.value.settled) {
            acknowledgeDelegateSettlement(
              scopeThreadRef(target.environmentId, item.threadId),
              item,
            );
            settled++;
          }
        }
        return { settled, failed };
      },
    );
    if (failed > 0) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Some delegates could not be settled",
        }),
      );
    }
    if (settled === 0 && failed === 0) noChange();
  };
}
