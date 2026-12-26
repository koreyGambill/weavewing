import { useAtomValue } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import {
  automationThreadContext,
  type AutomationThreadContext,
} from "@weave/client-runtime/automations";
import { scopeThreadRef } from "@weave/client-runtime/environment";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ScheduledTask,
  type ScopedThreadRef,
  ThreadId,
} from "@weave/contracts";
import { parseThreadKey, threadKey } from "@weave/client-runtime/state/entities";
import { Atom } from "effect/reactivity";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { requestWorkspaceFocus } from "../../lib/workspaceFocus";
import { useOpenThread as useOpenThreadInTile } from "../ThreadOpenLink";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { environmentThreadShells } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { stackedThreadToast, toastManager } from "../ui/toast";

export const automationRowKey = (environmentId: string, taskId: string) =>
  `${environmentId}\n${taskId}`;

const NO_THREAD_CONTEXT = Atom.make<AutomationThreadContext | null>(null);
/** Reads only the thread and its ancestors: the chat view holds this, and any other thread's update would redraw it. */
const threadContextAtom = Atom.family((key: string) => {
  const ref = parseThreadKey(key);
  return Atom.make((get): AutomationThreadContext | null => {
    const shell = get(environmentThreadShells.quietThreadShellAtom(ref));
    return shell === null
      ? null
      : automationThreadContext(shell, (id) => {
          const parent = { ...ref, threadId: ThreadId.make(id) };
          return get(environmentThreadShells.hiddenThreadKeysAtom).has(threadKey(parent))
            ? null
            : get(environmentThreadShells.quietThreadShellAtom(parent));
        });
  });
});

/** The open thread's project and ancestors, as the server's event filters see them. */
export function useThreadContext(
  threadRef: ScopedThreadRef | null,
): AutomationThreadContext | null {
  return useAtomValue(
    threadRef === null ? NO_THREAD_CONTEXT : threadContextAtom(threadKey(threadRef)),
  );
}

export type AutomationActions = ReturnType<typeof useAutomationActions>;

export function useAutomationActions(environmentId: EnvironmentId) {
  const [busy, setBusy] = useState(false);
  const canOperate = useAtomValue(
    serverEnvironment.setScheduledTaskEnabled.permissionAtom(environmentId),
  );
  const setEnabled = useAtomCommand(serverEnvironment.setScheduledTaskEnabled, {
    label: "automation toggle",
  });
  const setThreadEnabled = useAtomCommand(serverEnvironment.setScheduledTaskThreadEnabled, {
    label: "automation thread toggle",
  });
  const runNow = useAtomCommand(serverEnvironment.runScheduledTaskNow, {
    label: "automation run now",
  });
  const remove = useAtomCommand(serverEnvironment.deleteScheduledTask, {
    label: "automation delete",
  });
  const act = async (
    title: string,
    command: () => Promise<AtomCommandResult<unknown, unknown>>,
  ): Promise<boolean> => {
    if (busy || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)) return false;
    setBusy(true);
    const result = await command();
    setBusy(false);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title,
          description: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    return result._tag === "Success";
  };
  return {
    busy,
    canOperate,
    setEnabled: (task: ScheduledTask, enabled: boolean) =>
      act("Could not update automation", () =>
        setEnabled({ environmentId, input: { id: task.id, enabled } }),
      ),
    setThreadEnabled: (task: Pick<ScheduledTask, "id">, threadId: string, enabled: boolean) =>
      act("Could not update automation", () =>
        setThreadEnabled({
          environmentId,
          input: { id: task.id, threadId: ThreadId.make(threadId), enabled },
        }),
      ),
    runNow: async (task: ScheduledTask) => {
      const started = await act("Could not run automation", () =>
        runNow({ environmentId, input: { id: task.id } }),
      );
      if (started) {
        toastManager.add(stackedThreadToast({ type: "success", title: `Started ${task.title}` }));
      }
      return started;
    },
    remove: async (task: ScheduledTask) => {
      const message = `Delete "${task.title}"?\nThis cannot be undone.`;
      const confirmed =
        (await requestConfirmDialog(message, { variant: "destructive" })) ??
        window.confirm(message);
      if (!confirmed) return false;
      return act("Could not delete automation", () =>
        remove({ environmentId, input: { id: task.id } }),
      );
    },
    cancelWake: (wake: Pick<ScheduledTask, "id">) =>
      act("Could not cancel wake", () => remove({ environmentId, input: { id: wake.id } })),
  };
}

/** Opens a task's thread in a tile; messaging it navigates there so its composer takes focus. */
export function useOpenThread() {
  const navigate = useNavigate();
  const openThread = useOpenThreadInTile();
  return async (environmentId: EnvironmentId, threadId: string, focusComposer = false) => {
    const thread = scopeThreadRef(environmentId, ThreadId.make(threadId));
    if (!focusComposer) {
      openThread(thread);
      return;
    }
    await navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(thread) });
    requestWorkspaceFocus({ area: "composer" });
  };
}
