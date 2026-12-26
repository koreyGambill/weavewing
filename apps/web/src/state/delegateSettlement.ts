import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { CommandId, type EnvironmentId, type ThreadId } from "@weave/contracts";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import { useThreadActions } from "../hooks/useThreadActions";
import { randomUUID } from "../lib/utils";
import { readLocalApi } from "../localApi";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { orchestrationEnvironment } from "./orchestration";
import { useAtomCommand } from "./use-atom-command";

export function readCanSettleDelegates(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(
    orchestrationEnvironment.settleFinishedDelegates.permissionAtom(environmentId),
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

export function useSettleFinishedDelegates() {
  const review = useAtomCommand(orchestrationEnvironment.settleFinishedDelegates, {
    reportFailure: false,
  });
  const { acknowledgeDelegateSettlement } = useThreadActions();
  return async (targets: ReadonlyArray<SettleDelegatesTarget>, scope: "thread" | "project") => {
    const previews = await Promise.all(
      targets.map(async (target) => ({
        target,
        result: await review({
          environmentId: target.environmentId,
          input: { threadId: target.threadId, scope },
        }),
      })),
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
    const confirmed = await readLocalApi()?.dialogs.confirm(
      `Check ${count} ${count === 1 ? "delegate" : "delegates"} hidden from the thread list?\n\nOnly eligible finished delegates will settle. Pinned, reopened and unfinished delegates stay open.`,
      { confirmLabel: "Settle finished delegates" },
    );
    if (!confirmed) return;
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
        acknowledgeDelegateSettlement(scopeThreadRef(target.environmentId, item.threadId), item);
        settled++;
      }
    }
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
