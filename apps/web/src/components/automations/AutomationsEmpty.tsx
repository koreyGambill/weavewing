import {
  CalendarClockIcon,
  LayoutTemplateIcon,
  MessageSquarePlusIcon,
  RepeatIcon,
  ZapIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import type { ScheduledTaskDraftPreset } from "../settings/scheduledTasksSettings.logic";
import { Button } from "../ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../ui/empty";
import { AUTOMATION_TEMPLATES } from "./automationTemplates";

const STARTERS: ReadonlyArray<{
  readonly label: string;
  readonly detail: string;
  readonly icon: ReactNode;
  readonly preset: ScheduledTaskDraftPreset;
}> = [
  {
    label: "Every N turns",
    detail: "Runs after every 5 turns",
    icon: <RepeatIcon />,
    preset: { scheduleMode: "event", eventKind: "run_ended", eventEveryTurns: "5" },
  },
  {
    label: "On new thread",
    detail: "Runs when a thread starts",
    icon: <MessageSquarePlusIcon />,
    preset: { scheduleMode: "event", eventKind: "thread_created" },
  },
  {
    label: "Daily at a time",
    detail: "Runs daily at 09:00",
    icon: <CalendarClockIcon />,
    preset: { scheduleMode: "fixed", timeOfDay: "09:00", weekdays: new Set() },
  },
  ...AUTOMATION_TEMPLATES.map((template) => ({ ...template, icon: <LayoutTemplateIcon /> })),
];

/** No automations anywhere: say what one is and offer a few to start from. */
export function AutomationsFirstRun({
  disabled,
  onNew,
}: {
  readonly disabled: boolean;
  readonly onNew: (preset?: ScheduledTaskDraftPreset) => void;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ZapIcon />
        </EmptyMedia>
        <EmptyTitle>No automations yet</EmptyTitle>
        <EmptyDescription>
          An automation runs a prompt for you when its trigger fires: on a schedule, after turns, or
          when a thread starts.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <div className="flex w-full max-w-xs flex-col gap-1.5">
          {STARTERS.map((starter) => (
            <Button
              key={starter.label}
              variant="outline"
              size="multiline"
              className="w-full justify-start text-left"
              disabled={disabled}
              aria-label={`New automation: ${starter.label}`}
              onClick={() => onNew(starter.preset)}
            >
              {starter.icon}
              <span className="flex min-w-0 flex-col">
                <span className="truncate">{starter.label}</span>
                <span className="truncate font-normal text-muted-foreground text-xs">
                  {starter.detail}
                </span>
              </span>
            </Button>
          ))}
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => onNew()}>
            Start from scratch
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  );
}

/** The list is scoped to a thread no automation reaches. */
export function AutomationsThreadEmpty({
  elsewhere,
  disabled,
  onShowAll,
  onNewForThread,
}: {
  /** Automations that apply to other threads and projects. */
  readonly elsewhere: number;
  readonly disabled: boolean;
  readonly onShowAll: () => void;
  readonly onNewForThread: () => void;
}) {
  return (
    <Empty size="compact">
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <ZapIcon />
        </EmptyMedia>
        <EmptyTitle>No automations apply to this thread</EmptyTitle>
        {elsewhere > 0 ? (
          <EmptyDescription>
            {elsewhere === 1
              ? "1 automation applies to other threads and projects."
              : `${elsewhere} automations apply to other threads and projects.`}
          </EmptyDescription>
        ) : null}
      </EmptyHeader>
      <EmptyContent>
        <div className="flex flex-wrap justify-center gap-1.5">
          {elsewhere > 0 ? (
            <Button variant="outline" size="sm" onClick={onShowAll}>
              Show all threads
            </Button>
          ) : null}
          <Button variant="outline" size="sm" disabled={disabled} onClick={onNewForThread}>
            New for this thread
          </Button>
        </div>
      </EmptyContent>
    </Empty>
  );
}
