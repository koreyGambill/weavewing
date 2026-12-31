import {
  automationAppliesTo,
  automationOffForThread,
  type AutomationThreadContext,
} from "@weave/client-runtime/automations";
import { scopeProjectRef, scopeThreadRef } from "@weave/client-runtime/environment";
import {
  costLimitNotice,
  type EnvironmentId,
  ProjectId,
  type ScheduledTask,
  scheduledTaskThreadMode,
  scriptAutomationOf,
} from "@weave/contracts";
import { formatModelSlugName } from "@weave/shared/model";
import { ArrowLeftIcon, MoreHorizontalIcon, PencilIcon, PlayIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { useProject, useProjects, useQuietThreadShell } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { SectionHeading } from "../ThreadToolViews";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { AutomationRunList } from "./AutomationRunList";
import { automationScopeLabel } from "./automationsTool.logic";
import {
  automationHomeThread,
  automationPermissionLabel,
  THREAD_MODE_LABELS,
} from "./automationsView.logic";
import { useAutomationActions, useOpenThread } from "./useAutomations";

export function AutomationDetail({
  environmentId,
  taskId,
  thread,
  onBack,
  onEdit,
  onShowRuns,
  isNew,
}: {
  environmentId: EnvironmentId;
  taskId: string;
  thread: AutomationThreadContext | null;
  onBack: () => void;
  onEdit: (task: ScheduledTask) => void;
  /** Opens this automation's full run history. */
  onShowRuns: () => void;
  /** Created a moment ago, so it may not be in the list yet. */
  isNew: boolean;
}) {
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
  );
  const task = query.data?.tasks.find((entry) => entry.id === taskId) ?? null;
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2.5 py-2.5 text-xs">
      {task === null ? (
        <div className="space-y-2">
          <Button size="xs" variant="ghost" autoFocus onClick={onBack}>
            <ArrowLeftIcon />
            Back
          </Button>
          <p className="text-muted-foreground">
            {(isNew || query.data === null) && query.error === null
              ? "Loading automation…"
              : (query.error ?? "This automation no longer exists.")}
          </p>
        </div>
      ) : (
        <AutomationDetailBody
          environmentId={environmentId}
          task={task}
          timeZone={query.data?.timeZone}
          thread={thread}
          onBack={onBack}
          onEdit={onEdit}
          onShowRuns={onShowRuns}
        />
      )}
    </div>
  );
}

const RECENT_RUNS = 5;

function AutomationDetailBody({
  environmentId,
  task,
  timeZone,
  thread,
  onBack,
  onEdit,
  onShowRuns,
}: {
  environmentId: EnvironmentId;
  task: ScheduledTask;
  timeZone: string | undefined;
  thread: AutomationThreadContext | null;
  onBack: () => void;
  onEdit: (task: ScheduledTask) => void;
  onShowRuns: () => void;
}) {
  const actions = useAutomationActions(environmentId);
  const openThread = useOpenThread();
  const project = useProject(scopeProjectRef(environmentId, ProjectId.make(task.projectId)));
  const boundShell = useQuietThreadShell(
    task.threadId === null ? null : scopeThreadRef(environmentId, task.threadId),
  );
  const runs = useEnvironmentQuery(
    serverEnvironment.scheduledTaskRuns({ environmentId, input: { id: task.id } }),
  );
  const refreshKey = `${task.lastRunAt ?? ""}|${task.lastRunEndedAt ?? ""}`;
  const seenKey = useRef(refreshKey);
  const { refresh } = runs;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A run that starts or ends on the server changes the task's run times; the history query refetches then.
  useEffect(() => {
    if (seenKey.current === refreshKey) return;
    seenKey.current = refreshKey;
    refresh();
  }, [refreshKey, refresh]);
  const runList = runs.data?.runs ?? [];
  const limitNotice = costLimitNotice(task);
  const home = automationHomeThread(task, runList);
  const perThread = thread !== null && automationAppliesTo(task, thread) === "event";
  const offHere = perThread && automationOffForThread(task, thread.threadId);
  const projects = useProjects();
  const scopeLabel =
    task.schedule.type === "event"
      ? automationScopeLabel(task, {
          contextThreadId: thread?.threadId,
          projectTitles: new Map(
            projects
              .filter((entry) => entry.environmentId === environmentId)
              .map((entry) => [entry.id, entry.title] as const),
          ),
        })
      : task.threadId !== null && scheduledTaskThreadMode(task) !== "new_thread"
        ? (boundShell?.title ?? "One thread")
        : (project?.title ?? "Its project");
  return (
    <div className="space-y-3">
      <div className="flex min-w-0 items-center gap-1">
        <Button
          size="xs"
          variant="ghost"
          autoFocus
          aria-label="Back to automations"
          aria-keyshortcuts="Escape"
          onClick={onBack}
        >
          <ArrowLeftIcon />
          Back
        </Button>
        <span className="flex-1" />
        <Switch
          size="sm"
          checked={task.enabled}
          disabled={!actions.canOperate || actions.busy}
          aria-label={task.enabled ? `Pause ${task.title}` : `Resume ${task.title}`}
          onCheckedChange={(enabled) => void actions.setEnabled(task, enabled)}
        />
        <Menu>
          <MenuTrigger
            render={
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={!actions.canOperate || actions.busy}
                aria-label={`Actions for ${task.title}`}
              />
            }
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            {perThread ? (
              <>
                <MenuItem
                  onClick={() => void actions.setThreadEnabled(task, thread.threadId, offHere)}
                >
                  {offHere ? "On for this thread" : "Off for this thread"}
                </MenuItem>
                <MenuSeparator />
              </>
            ) : null}
            <MenuItem
              variant="destructive"
              onClick={() =>
                void actions.remove(task).then((removed) => {
                  if (removed) useThreadContextSidebarStore.getState().selectAutomation(null);
                })
              }
            >
              Delete
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
      <h3 className="break-words text-sm font-medium text-foreground">{task.title}</h3>
      <div className="flex flex-wrap gap-1.5">
        {task.schedule.type === "webhook" ? null : (
          <Button
            size="xs"
            variant="outline"
            disabled={!actions.canOperate || actions.busy || task.lastRunStatus === "running"}
            onClick={() => void actions.runNow(task)}
          >
            <PlayIcon />
            {task.lastRunStatus === "running" ? "Running" : "Run now"}
          </Button>
        )}
        <Button
          size="xs"
          variant="outline"
          disabled={!actions.canOperate || actions.busy}
          onClick={() => onEdit(task)}
        >
          <PencilIcon />
          Edit
        </Button>
        {home !== null ? (
          <>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void openThread(environmentId, home)}
            >
              Open thread
            </Button>
            <Button
              size="xs"
              variant="outline"
              onClick={() => void openThread(environmentId, home, true)}
            >
              Message…
            </Button>
          </>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 [&_dd]:break-words [&_dt]:text-muted-foreground">
        <dt>When</dt>
        <dd>{scheduleLabel(task.schedule, timeZone, task.nextRunAt)}</dd>
        {scriptAutomationOf(task) !== null ? null : (
          <>
            <dt>Where</dt>
            <dd>{scopeLabel}</dd>
            <dt>Agent</dt>
            <dd>{formatModelSlugName(task.modelSelection.model)}</dd>
            <dt>Runs in</dt>
            <dd>{THREAD_MODE_LABELS[scheduledTaskThreadMode(task)]}</dd>
            <dt>Permissions</dt>
            <dd>{automationPermissionLabel(task, boundShell)}</dd>
          </>
        )}
        {!task.enabled || offHere || task.blockedByPolicy !== undefined ? (
          <>
            <dt>State</dt>
            <dd>{task.blockedByPolicy ?? (task.enabled ? "Off for this thread" : "Paused")}</dd>
          </>
        ) : null}
      </dl>
      <section aria-label="What it does" className="space-y-1">
        <SectionHeading>What it does</SectionHeading>
        <p className="whitespace-pre-wrap break-words rounded-md border bg-muted/30 px-2 py-1.5">
          {scriptAutomationOf(task) === null ? task.prompt : `Runs ${task.prompt} without a model.`}
        </p>
      </section>
      {limitNotice === null ? null : (
        <p className="break-words text-muted-foreground">{limitNotice}</p>
      )}
      {task.lastRunError ? (
        <p className="break-words text-destructive">{task.lastRunError}</p>
      ) : null}
      <section className="space-y-1" aria-label="Recent runs">
        <SectionHeading>Recent runs</SectionHeading>
        {runs.error !== null ? (
          <p className="text-destructive">Could not load runs: {runs.error}</p>
        ) : runs.data === null ? (
          <p className="text-muted-foreground">Loading runs…</p>
        ) : runList.length === 0 ? (
          <p className="text-muted-foreground">No runs yet.</p>
        ) : (
          <AutomationRunList environmentId={environmentId} runs={runList.slice(0, RECENT_RUNS)} />
        )}
        {runList.length > 0 ? (
          <Button size="xs" variant="ghost" onClick={onShowRuns}>
            All runs
          </Button>
        ) : null}
      </section>
    </div>
  );
}
