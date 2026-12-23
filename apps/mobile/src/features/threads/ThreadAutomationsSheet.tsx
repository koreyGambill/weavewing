import { useAtomValue } from "@effect/atom-react";
import {
  automationAppliesTo,
  automationOffForThread,
  automationThreadContext,
} from "@weave/client-runtime/automations";
import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@weave/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  isListedThreadLineage,
  scheduledTaskEventLabel,
  type OrchestrationV2AppThreadLineage,
  type ScheduledTask,
} from "@weave/contracts";
import { useState } from "react";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { FitSheet } from "../../components/ui/FitSheet";
import { ListRowLayout } from "../../components/ui/ListRowLayout";
import { Sheet } from "../../components/ui/Sheet";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { useThreadShells } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { readEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

function rowDescription(task: ScheduledTask, offHere: boolean): string {
  const trigger = task.schedule.type === "event" ? scheduledTaskEventLabel(task.schedule) : "";
  const state = !task.enabled ? "Paused everywhere" : offHere ? "Off for this thread" : null;
  return state === null ? trigger : `${trigger} · ${state}`;
}

export function supportsThreadAutomations(
  eventTriggers: boolean | undefined,
  lineage: OrchestrationV2AppThreadLineage,
): boolean {
  return eventTriggers === true && isListedThreadLineage(lineage);
}

/** Event automations that reach this thread, each switched on or off for this thread only. */
export function ThreadAutomationsSheet(props: {
  readonly thread: EnvironmentThreadShell;
  readonly onClose: () => void;
}) {
  const { environmentId, id: threadId } = props.thread;
  const shells = useThreadShells();
  const context = automationThreadContext(props.thread, (id) =>
    shells.find((shell) => shell.environmentId === environmentId && shell.id === id),
  );
  const tasks = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.setScheduledTaskThreadEnabled.permissionAtom(environmentId),
  );
  const setThreadEnabled = useAtomCommand(serverEnvironment.setScheduledTaskThreadEnabled, {
    label: "thread automation toggle",
    reportFailure: false,
  });
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const rows = (tasks.data?.tasks ?? []).filter(
    (task) => automationAppliesTo(task, context) === "event",
  );

  const toggle = async (task: ScheduledTask, enabled: boolean) => {
    if (busyTaskId !== null || !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope))
      return;
    setBusyTaskId(task.id);
    const result = await setThreadEnabled({
      environmentId,
      input: { id: task.id, threadId, enabled },
    });
    setBusyTaskId(null);
    if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      Dialog.alert(
        "Could not update automation",
        error instanceof Error ? error.message : "Try again.",
      );
    }
  };

  return (
    <Sheet title="Automations" onClose={props.onClose}>
      <FitSheet header={null} contentContainerClassName="gap-2 pt-2">
        {tasks.error ? (
          <View className="items-start gap-2 px-4">
            <AppText className="text-sm text-danger-foreground">{tasks.error}</AppText>
            <Button label="Try again" onPress={tasks.refresh} />
          </View>
        ) : tasks.data === null ? (
          <AppText className="px-4 text-sm text-foreground-muted">Loading automations…</AppText>
        ) : rows.length === 0 ? (
          <AppText className="px-4 text-sm text-foreground-muted">
            No event automations run in this thread.
          </AppText>
        ) : (
          rows.map((task) => {
            const offHere = automationOffForThread(task, threadId);
            const description = rowDescription(task, offHere);
            return (
              <ListRowLayout
                key={task.id}
                icon="calendar.badge.clock"
                label={task.title}
                description={description}
                accessory={
                  <ThemedSwitch
                    accessibilityLabel={task.title}
                    accessibilityHint={description}
                    value={task.enabled && !offHere}
                    disabled={!task.enabled || !canOperate || busyTaskId !== null}
                    onValueChange={(enabled) => void toggle(task, enabled)}
                  />
                }
              />
            );
          })
        )}
      </FitSheet>
    </Sheet>
  );
}
