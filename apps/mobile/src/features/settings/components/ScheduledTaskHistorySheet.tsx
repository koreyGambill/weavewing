import { useNavigation } from "@react-navigation/native";
import { listsAsAutomation, runOutcomeLabel } from "@weave/client-runtime/automations";
import {
  AuthOrchestrationReadScope,
  type EnvironmentId,
  type ScheduledTask,
  type ScheduledTaskRun,
  type ScheduledTaskRunId,
  type ThreadId,
} from "@weave/contracts";
import { useEffect, useRef, useState } from "react";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../../components/ui/AppSymbol";
import { AppText as Text } from "../../../components/ui/AppText";
import { Button } from "../../../components/ui/Button";
import { FitSheet } from "../../../components/ui/FitSheet";
import { Menu } from "../../../components/ui/Menu";
import { Sheet } from "../../../components/ui/Sheet";
import { useEnvironmentQuery } from "../../../state/query";
import { serverEnvironment } from "../../../state/server";
import { readEnvironmentScope, useEnvironmentScope } from "../../../state/session";
import { createInboxDismissal } from "../../inbox/inboxDismissal";

const ALL = "all";
const EMPTY_TASKS: ReadonlyArray<ScheduledTask> = [];

function taskChoiceId(taskId: ScheduledTask["id"]): string {
  return `task:${taskId}`;
}

/**
 * Runs on one environment, for all automations or one. Listing every automation's runs needs the
 * host's `automationRunHistory` capability; older hosts list one automation at a time. Opening a
 * run's thread closes the sheet first and hands the thread to `onClose`, unless read access or
 * the route's focus is gone by then.
 */
export function ScheduledTaskHistorySheet({
  environmentId,
  environmentLabel,
  canListAll,
  initialTaskId,
  projectFiltered,
  onClose,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly canListAll: boolean;
  /** The automation to show first, or null for all automations. */
  readonly initialTaskId: ScheduledTask["id"] | null;
  /** The screen is narrowed to a project; the history still covers the whole environment. */
  readonly projectFiltered: boolean;
  readonly onClose: (threadId: ThreadId | null) => void;
}) {
  const canRead = useEnvironmentScope(environmentId, AuthOrchestrationReadScope);
  const inventory = useEnvironmentQuery(
    canRead ? serverEnvironment.scheduledTasksLive({ environmentId, input: {} }) : null,
  );
  const tasks = inventory.data?.tasks ?? EMPTY_TASKS;
  const [selection, setSelection] = useState(initialTaskId);
  // Until the live list arrives the requested automation is trusted; once it has, a deleted
  // automation falls back to all runs, or to no query where the host cannot list them.
  const taskId =
    selection === null
      ? undefined
      : inventory.data === null
        ? selection
        : tasks.find((task) => task.id === selection && listsAsAutomation(task))?.id;
  const scope = taskId !== undefined ? taskChoiceId(taskId) : canListAll ? ALL : null;

  const [page, setPage] = useState<{
    readonly scope: string | null;
    readonly cursors: ReadonlyArray<ScheduledTaskRunId>;
  }>({ scope, cursors: [] });
  // Any change of what the list covers starts over at the newest page.
  if (page.scope !== scope) setPage({ scope, cursors: [] });
  const cursors = page.scope === scope ? page.cursors : [];
  const before = cursors.at(-1);
  const query = useEnvironmentQuery(
    canRead && scope !== null
      ? serverEnvironment.scheduledTaskRuns({
          environmentId,
          input: { ...(taskId === undefined ? {} : { id: taskId }), ...(before ? { before } : {}) },
        })
      : null,
  );

  const { refresh } = query;
  const runMarks = JSON.stringify(
    tasks
      .filter((task) => scope === ALL || task.id === taskId)
      .map((task) => [task.id, task.lastRunAt, task.lastRunEndedAt]),
  );
  const seenRuns = useRef({ scope, runMarks });
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A run starting or ending changes the live task list and invalidates the newest history page.
  useEffect(() => {
    const seen = seenRuns.current;
    if (seen.scope !== scope) {
      seenRuns.current = { scope, runMarks };
      return;
    }
    if (!canRead || before !== undefined || seen.runMarks === runMarks) return;
    seenRuns.current = { scope, runMarks };
    refresh();
  }, [scope, runMarks, before, canRead, refresh]);

  const navigation = useNavigation();
  const [open, setOpen] = useState(true);
  const pending = useRef<{ threadId: ThreadId; cancelled: boolean } | null>(null);
  const [dismissal] = useState(createInboxDismissal);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A route blur cancels a thread waiting on the sheet's dismissal; unmounting also clears the dismissal fallback timer.
  useEffect(() => {
    const cancel = () => {
      if (pending.current) pending.current.cancelled = true;
    };
    const unsubscribe = navigation.addListener("blur", cancel);
    return () => {
      unsubscribe();
      cancel();
      dismissal.dispose();
    };
  }, [dismissal, navigation]);
  const finish = () => {
    const target = pending.current;
    onClose(
      target &&
        !target.cancelled &&
        navigation.isFocused() &&
        readEnvironmentScope(environmentId, AuthOrchestrationReadScope)
        ? target.threadId
        : null,
    );
  };
  const openThread = (threadId: ThreadId) => {
    if (pending.current || !navigation.isFocused()) return;
    if (!readEnvironmentScope(environmentId, AuthOrchestrationReadScope)) return;
    pending.current = { threadId, cancelled: false };
    setOpen(false);
    dismissal.arm(finish);
  };

  const titles = new Map(tasks.map((task) => [task.id, task.title]));
  const automations = tasks.filter(listsAsAutomation);
  const choices = [
    ...(canListAll ? [{ id: ALL, title: "All automations" }] : []),
    ...automations
      .map((task) => ({ id: taskChoiceId(task.id), title: task.title }))
      .sort((a, b) => a.title.localeCompare(b.title)),
  ];
  const choiceLabel =
    scope === ALL
      ? "All automations"
      : taskId !== undefined
        ? (titles.get(taskId) ?? "Automation")
        : "Choose automation";
  const choose = (id: string) => {
    const next =
      id === ALL && canListAll ? null : tasks.find((task) => taskChoiceId(task.id) === id)?.id;
    if (next === undefined) return;
    setSelection(next);
    setPage({ scope: next === null ? ALL : taskChoiceId(next), cursors: [] });
  };
  const runs = query.data?.runs ?? [];
  const oldest = runs.at(-1)?.id;

  return (
    <Sheet title="Run history" open={open} onClose={() => dismissal.complete(finish)}>
      <FitSheet
        key={JSON.stringify([scope, before])}
        header={null}
        contentContainerClassName="gap-3 px-5 pt-4"
      >
        <Text className="font-weave-medium text-base">{environmentLabel}</Text>
        {projectFiltered ? (
          <Text className="text-sm text-foreground-muted">
            Shows runs from every project on this environment.
          </Text>
        ) : null}
        {!canRead ? (
          <Text className="text-sm text-foreground-muted">
            Viewing run history needs read access to this environment.
          </Text>
        ) : (
          <>
            <Menu
              actions={choices.map((choice) => ({
                id: choice.id,
                title: choice.title,
                ...(choice.id === (scope ?? "") ? { state: "on" as const } : {}),
              }))}
              onPressAction={({ nativeEvent }) => choose(nativeEvent.event)}
            >
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`Automation, ${choiceLabel}`}
                className="min-h-11 flex-row items-center gap-2 active:opacity-70"
              >
                <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
                  {choiceLabel}
                </Text>
                <SymbolView
                  name="chevron.down"
                  size={14}
                  tintColorClassName="accent-chevron"
                  type="monochrome"
                />
              </Pressable>
            </Menu>
            {inventory.error ? (
              <Text className="text-sm text-danger-foreground">
                Could not load automation names: {inventory.error}
              </Text>
            ) : null}
            {scope !== null && (before !== undefined || query.data?.hasMore) ? (
              <View className="flex-row items-center justify-between gap-2">
                <Button
                  label="Newer"
                  size="compact"
                  disabled={before === undefined}
                  onPress={() => setPage({ scope, cursors: cursors.slice(0, -1) })}
                />
                <Text className="text-sm text-foreground-muted">Page {cursors.length + 1}</Text>
                <Button
                  label="Older"
                  size="compact"
                  disabled={!query.data?.hasMore || oldest === undefined}
                  onPress={() => {
                    if (oldest !== undefined) setPage({ scope, cursors: [...cursors, oldest] });
                  }}
                />
              </View>
            ) : null}
            {scope === null ? (
              <Text className="text-sm text-foreground-muted">
                {inventory.data === null
                  ? "Loading automations…"
                  : automations.length === 0
                    ? "No automations on this environment."
                    : "Choose an automation to see its runs."}
              </Text>
            ) : query.error ? (
              <View className="items-start gap-3">
                <Text className="text-sm text-danger-foreground">
                  Could not load runs: {query.error}
                </Text>
                <Button label="Try again" loading={query.isPending} onPress={refresh} />
              </View>
            ) : query.data === null ? (
              <Text className="text-sm text-foreground-muted">Loading runs…</Text>
            ) : runs.length === 0 ? (
              <Text className="text-sm text-foreground-muted">
                {before === undefined ? "No runs yet." : "No runs on this page."}
              </Text>
            ) : (
              runs.map((run) => (
                <RunRow
                  key={run.id}
                  run={run}
                  automation={
                    scope === ALL
                      ? (titles.get(run.taskId) ??
                        (inventory.isSuccess ? "Deleted automation" : "Automation"))
                      : null
                  }
                  disabled={!open}
                  onOpenThread={openThread}
                />
              ))
            )}
          </>
        )}
      </FitSheet>
    </Sheet>
  );
}

const runTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

function RunRow({
  run,
  automation,
  disabled,
  onOpenThread,
}: {
  readonly run: ScheduledTaskRun;
  /** The automation's live title when the list mixes automations. */
  readonly automation: string | null;
  readonly disabled: boolean;
  readonly onOpenThread: (threadId: ThreadId) => void;
}) {
  const outcome = runOutcomeLabel(run);
  const startedAt = new Date(run.startedAt);
  const time = Number.isNaN(startedAt.getTime()) ? run.startedAt : runTime.format(startedAt);
  const detail = run.error ?? run.trigger.summary;
  const content = (
    <View className="min-w-0 flex-1 gap-1">
      {automation === null ? null : (
        <Text className="font-weave-medium text-sm text-foreground">{automation}</Text>
      )}
      <Text
        className={automation === null ? "font-weave-medium text-sm" : "text-sm text-foreground"}
      >
        {outcome}
      </Text>
      <Text className="text-sm text-foreground-secondary">{time}</Text>
      {detail ? <Text className="text-sm text-foreground-secondary">{detail}</Text> : null}
    </View>
  );
  const label = [automation, outcome, time].filter(Boolean).join(", ");
  const threadId = run.threadId;
  return threadId === null ? (
    <View accessible accessibilityLabel={detail ? `${label}, ${detail}` : label} className="py-2">
      {content}
    </View>
  ) : (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${label}. Open thread`}
      accessibilityHint={detail || undefined}
      disabled={disabled}
      onPress={() => onOpenThread(threadId)}
      className="min-h-11 flex-row items-center gap-2 py-2 active:opacity-60"
    >
      {content}
      <SymbolView
        name="chevron.right"
        size={14}
        type="monochrome"
        tintColorClassName="accent-icon-muted"
      />
    </Pressable>
  );
}
