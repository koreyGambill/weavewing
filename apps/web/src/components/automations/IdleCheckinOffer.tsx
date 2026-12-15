import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import { ScheduledTaskId, type ScopedThreadRef } from "@weave/contracts";
import { useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { resolveThreadDetailsVisibility } from "../chat/threadDetailsItems";
import { Button } from "../ui/button";
import { stackedThreadToast, toastManager } from "../ui/toast";

/**
 * Offers a thread with no idle work check-in one, where its server supports them. Side chats and
 * subagents end with their task, so they get none.
 */
export function IdleCheckinOffer({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { environmentId, threadId } = threadRef;
  const shown = useClientSettings(resolveThreadDetailsVisibility).automations;
  const environment = useEnvironment(environmentId);
  const supported = environment?.serverConfig?.environment.capabilities.idleWorkCheckins === true;
  const shell = useThreadShell(scopeThreadRef(environmentId, threadId));
  const tasksQuery = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const createCheckin = useAtomCommand(serverEnvironment.upsertScheduledTask, {
    label: "idle work check-in",
  });
  const canCreate = useAtomValue(
    serverEnvironment.upsertScheduledTask.permissionAtom(environmentId),
  );
  const [busy, setBusy] = useState(false);

  const hasCheckin = (tasksQuery.data?.tasks ?? []).some(
    (task) =>
      task.threadId === threadId &&
      task.schedule.type === "interval" &&
      task.schedule.idleCheckin === true,
  );
  if (
    !shown ||
    !supported ||
    shell === null ||
    shell.lineage.relationshipToParent === "subagent" ||
    shell.lineage.sideChat ||
    tasksQuery.data === undefined ||
    hasCheckin
  )
    return null;

  const enable = async () => {
    if (busy || !canCreate) return;
    setBusy(true);
    const result = await createCheckin({
      environmentId,
      input: {
        id: ScheduledTaskId.make(`idle-checkin:${threadId}`),
        title: "Idle work check-in",
        prompt: "Check whether authorized work is ready to continue.",
        enabled: true,
        schedule: { type: "interval", everyMs: 1_800_000, idleCheckin: true },
        projectId: shell.projectId,
        threadId,
        threadMode: "continue",
        workspaceStrategy: { type: "root" },
        modelSelection: shell.modelSelection,
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
      },
    });
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not enable idle check-in",
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
  };

  return (
    <div className="px-2 pt-2">
      <Button
        size="xs"
        variant="outline"
        disabled={!canCreate || busy}
        onClick={() => void enable()}
      >
        Enable idle work check-in · after 30 min idle
      </Button>
    </div>
  );
}
