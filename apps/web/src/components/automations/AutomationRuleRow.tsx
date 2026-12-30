import {
  automationOffForThread,
  type AutomationThreadContext,
} from "@weave/client-runtime/automations";
import { type ProjectId, type ScheduledTask, scriptAutomationOf } from "@weave/contracts";
import { MoreHorizontalIcon, PlayIcon } from "lucide-react";
import type { ReactNode } from "react";

import { scheduleLabel } from "../settings/scheduledTasksSettings.logic";
import { formatSideToolTime } from "../SideToolFrame";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  automationScopeLabel,
  type AutomationListRow,
  lastRunLabel,
  nextFiring,
  nextFiringLabel,
  scriptRowName,
} from "./automationsTool.logic";
import { compactScheduleLabel } from "./automationsView.logic";
import { automationRowKey, useAutomationActions } from "./useAutomations";

/** The columns every automation table shares, keyed for the container width rules. */
export const AUTOMATION_COLUMNS = {
  toggle: <span className="sr-only">On</span>,
  automation: "Automation",
  trigger: "Trigger",
  scope: "Applies to",
  last: "Last run",
  next: "Next",
  actions: <span className="sr-only">Actions</span>,
} as const;

// Columns a narrow table hides; a spanning row adds a cell for each so it spans every width.
const FOLDING_COLUMNS = ["trigger", "scope", "last", "next"] as const;

/** Below 560 px the trigger, scope and run columns fold under each title. */
export const AUTOMATION_TABLE_CLASS =
  "table-fixed [&_[data-column=toggle]]:w-11 [&_[data-column=actions]]:w-16 [&_[data-column=trigger]]:hidden [&_[data-column=scope]]:hidden [&_[data-column=last]]:hidden [&_[data-column=next]]:hidden @min-[560px]/side-tool:[&_[data-column=trigger]]:table-cell @min-[560px]/side-tool:[&_[data-column=scope]]:table-cell @min-[560px]/side-tool:[&_[data-column=last]]:table-cell @min-[560px]/side-tool:[&_[data-column=next]]:table-cell @min-[560px]/side-tool:[&_[data-column=trigger]]:w-[17%] @min-[560px]/side-tool:[&_[data-column=scope]]:w-[15%] @min-[560px]/side-tool:[&_[data-column=last]]:w-[15%] @min-[560px]/side-tool:[&_[data-column=next]]:w-[12%] [&_td]:align-top";

const LAST_RUN_TONES = {
  failed: "text-destructive",
  skipped: "text-muted-foreground",
  running: "text-info",
  plain: "",
} as const;

/** One automation in the tool's table: its switch, what it does, when, and its actions. */
export function AutomationRuleRow({
  row,
  nowMs,
  utc,
  thread,
  contextThreadId,
  projectTitles,
  timeZone,
  environmentLabel,
  scriptPaths,
  onOpen,
  onEdit,
}: {
  row: AutomationListRow;
  nowMs: number;
  utc: boolean;
  /** The thread the list is scoped to; event rules then switch on and off for it alone. */
  thread: AutomationThreadContext | null;
  contextThreadId: string | undefined;
  projectTitles: ReadonlyMap<ProjectId, string>;
  timeZone: string | undefined;
  /** Set when the list spans several environments. */
  environmentLabel: string | null;
  /** Every listed automation's script, to tell two files of one name apart. */
  scriptPaths: ReadonlyArray<string>;
  onOpen: () => void;
  onEdit: (task: ScheduledTask) => void;
}) {
  const { task, environmentId } = row;
  const script = scriptAutomationOf(task);
  const actions = useAutomationActions(environmentId);
  const offHere =
    row.applies === "event" && thread !== null && automationOffForThread(task, thread.threadId);
  const perThread = row.applies === "event" && thread !== null;
  const lit = task.enabled && !offHere;
  const trigger =
    compactScheduleLabel(task.schedule) ?? scheduleLabel(task.schedule, timeZone, task.nextRunAt);
  const fullTrigger = scheduleLabel(task.schedule, timeZone, task.nextRunAt);
  const scope = automationScopeLabel(task, { contextThreadId, projectTitles });
  const last = lastRunLabel(task, nowMs);
  const firing = nextFiring(task);
  const next = nextFiringLabel(firing, nowMs);
  const running = task.lastRunStatus === "running";
  const canRunNow = task.schedule.type !== "webhook";
  const disabled = !actions.canOperate || actions.busy;
  const pausedEverywhere = perThread && !task.enabled;
  const toggle = (
    <Switch
      size="sm"
      checked={lit}
      disabled={pausedEverywhere || disabled}
      aria-label={
        perThread
          ? `${lit ? "Turn off" : "Turn on"} ${task.title} for this thread`
          : `${task.enabled ? "Pause" : "Resume"} ${task.title}`
      }
      onCheckedChange={(next) =>
        perThread && thread !== null
          ? void actions.setThreadEnabled(task, thread.threadId, next)
          : void actions.setEnabled(task, next)
      }
    />
  );
  const lastCell = (
    <Tooltip>
      <TooltipTrigger render={<span className={LAST_RUN_TONES[last.tone]} />}>
        {last.text}
      </TooltipTrigger>
      <TooltipPopup>
        {task.lastRunAt === null ? "It has not run yet." : formatSideToolTime(task.lastRunAt, utc)}
        {task.lastRunError ? <span className="block">{task.lastRunError}</span> : null}
      </TooltipPopup>
    </Tooltip>
  );
  const nextCell =
    firing.kind === "at" ? (
      <Tooltip>
        <TooltipTrigger render={<span className="tabular-nums" />}>{next}</TooltipTrigger>
        <TooltipPopup>{formatSideToolTime(firing.at, utc)}</TooltipPopup>
      </Tooltip>
    ) : (
      next
    );
  return (
    <tr data-paused={lit ? undefined : ""} className="data-paused:text-muted-foreground">
      <td data-column="toggle">
        {pausedEverywhere ? (
          <Tooltip>
            {/* A disabled switch takes no pointer events, so the wrapper carries the hint. */}
            <TooltipTrigger render={<span className="flex" />}>{toggle}</TooltipTrigger>
            <TooltipPopup>Paused everywhere. Resume it in its detail.</TooltipPopup>
          </Tooltip>
        ) : (
          toggle
        )}
      </td>
      <td data-column="automation" className="min-w-0">
        <button
          type="button"
          data-automation-row={automationRowKey(environmentId, task.id)}
          className="block w-full min-w-0 rounded-sm text-left outline-hidden ring-ring focus-visible:ring-2 focus-visible:ring-inset"
          onClick={onOpen}
        >
          <span className="block font-medium break-words text-foreground">{task.title}</span>
          {script === null ? (
            <span className="line-clamp-2 break-words text-muted-foreground">{task.prompt}</span>
          ) : (
            <Tooltip>
              <TooltipTrigger
                render={<span className="line-clamp-2 break-words text-muted-foreground" />}
              >
                {scriptRowName(script.path, scriptPaths)}
              </TooltipTrigger>
              <TooltipPopup>{script.path}</TooltipPopup>
            </Tooltip>
          )}
        </button>
        <div className="mt-0.5 space-y-0.5 text-muted-foreground @min-[560px]/side-tool:hidden">
          <p className="break-words">
            <span className="text-foreground">{trigger}</span> · {scope}
          </p>
          <p>
            {lastCell} · Next: {nextCell}
          </p>
        </div>
        {environmentLabel ? (
          <p className="break-words text-muted-foreground">{environmentLabel}</p>
        ) : null}
      </td>
      <td data-column="trigger" className="break-words">
        {trigger === fullTrigger ? (
          trigger
        ) : (
          <Tooltip>
            <TooltipTrigger render={<span />}>{trigger}</TooltipTrigger>
            <TooltipPopup>{fullTrigger}</TooltipPopup>
          </Tooltip>
        )}
      </td>
      <td data-column="scope" className="break-words">
        {scope}
      </td>
      <td data-column="last">{lastCell}</td>
      <td data-column="next">{nextCell}</td>
      <td data-column="actions">
        <div className="flex items-center justify-end">
          {canRunNow ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Run ${task.title} now`}
                    disabled={disabled || running}
                    onClick={() => void actions.runNow(task)}
                  />
                }
              >
                <PlayIcon />
              </TooltipTrigger>
              <TooltipPopup>{running ? "Running" : "Run now"}</TooltipPopup>
            </Tooltip>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${task.title}`} />
              }
            >
              <MoreHorizontalIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              <MenuItem onClick={onOpen}>Open</MenuItem>
              <MenuItem disabled={disabled} onClick={() => onEdit(task)}>
                Edit
              </MenuItem>
              <MenuItem
                disabled={disabled}
                onClick={() => void actions.setEnabled(task, !task.enabled)}
              >
                {task.enabled ? "Pause" : "Resume"}
              </MenuItem>
              {perThread && thread !== null ? (
                <MenuItem
                  disabled={disabled || !task.enabled}
                  onClick={() => void actions.setThreadEnabled(task, thread.threadId, offHere)}
                >
                  {offHere ? "On for this thread" : "Off for this thread"}
                </MenuItem>
              ) : null}
              <MenuSeparator />
              <MenuItem
                variant="destructive"
                disabled={disabled}
                onClick={() => void actions.remove(task)}
              >
                Delete
              </MenuItem>
            </MenuPopup>
          </Menu>
        </div>
      </td>
    </tr>
  );
}

/**
 * A heading row that spans the table, for the sections below the rules. A colSpan wider than the
 * visible columns would add empty columns to the fixed layout, so it spans the columns that always
 * show and leaves one empty cell for each column that folds away.
 */
export function AutomationSectionRow({ children }: { children: ReactNode }) {
  return (
    <tr>
      <td
        colSpan={Object.keys(AUTOMATION_COLUMNS).length - FOLDING_COLUMNS.length}
        className="pt-3"
      >
        {children}
      </td>
      {FOLDING_COLUMNS.map((column) => (
        <td key={column} data-column={column} />
      ))}
    </tr>
  );
}
