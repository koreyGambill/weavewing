import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { CommandId, type EnvironmentId, type ThreadId } from "@weave/contracts";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { randomUUID } from "../lib/utils";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { orchestrationEnvironment } from "./orchestration";
import { useAtomCommand } from "./use-atom-command";

export function readCanSettleDelegates(environmentId: EnvironmentId): boolean {
  return appAtomRegistry.get(
    orchestrationEnvironment.v2.dispatchCommand.permissionAtom(environmentId, {
      type: "thread.settle-delegates",
    }),
  );
}

export interface SettleDelegatesTarget {
  readonly environmentId: EnvironmentId;
  /** For a project, any thread in it names the project. */
  readonly threadId: ThreadId;
}

/**
 * Settles the finished delegates below a thread, or in each target's project. The server
 * settles them in the background and keeps pinned, reopened and unfinished ones open.
 */
export function useSettleFinishedDelegates() {
  const dispatch = useAtomCommand(orchestrationEnvironment.v2.dispatchCommand, {
    reportFailure: false,
  });
  return async (targets: ReadonlyArray<SettleDelegatesTarget>, scope: "thread" | "project") => {
    const results = await Promise.all(
      targets.map((target) =>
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
    if (failure !== undefined && failure._tag === "Failure") {
      const error = squashAtomCommandFailure(failure);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Failed to settle finished delegates",
          description: error instanceof Error ? error.message : "An error occurred.",
        }),
      );
      return;
    }
    if (results.some((result) => result._tag === "Success")) {
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title: "Settling finished delegates",
          description: "Pinned, reopened and unfinished delegates stay open.",
        }),
      );
    }
  };
}
