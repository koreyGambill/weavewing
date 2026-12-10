import type { EnvironmentId } from "@weave/contracts";
import { useState } from "react";

import { useEnvironment } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useThreadContextSidebarStore } from "../../threadContextSidebarStore";
import { SectionHeading } from "../ThreadToolViews";
import { Button } from "../ui/button";
import { automationAgenda } from "./automationAgenda.logic";
import { automationRowKey } from "./useAutomations";

const TIME = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

function everyLabel(everyMs: number) {
  const minutes = Math.round(everyMs / 60_000);
  return minutes >= 1 ? `Every ${minutes} min` : `Every ${Math.round(everyMs / 1000)} sec`;
}

function showRuns() {
  const sidebar = useThreadContextSidebarStore.getState();
  sidebar.setAutomationTab("runs");
  sidebar.show("automations");
}

/** The automation runs each connected server has scheduled for one day, under the day's events. */
export function AutomationDayAgenda({
  day,
  environmentIds,
}: {
  day: Date;
  environmentIds: ReadonlyArray<EnvironmentId>;
}) {
  // Runs before the next scheduled one never show, so a stale `now` hides nothing still due.
  const [now] = useState(Date.now);
  const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const dayEnd = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
  return (
    <section aria-label="Automation runs" className="mt-4 space-y-2 border-t pt-3 text-xs">
      <SectionHeading>Automations</SectionHeading>
      {dayEnd <= now ? (
        <p className="text-muted-foreground">
          Runs that already happened are in{" "}
          <Button size="xs" variant="link" onClick={showRuns}>
            Automations
          </Button>
          .
        </p>
      ) : environmentIds.length === 0 ? (
        <p className="text-muted-foreground">No connected servers.</p>
      ) : (
        environmentIds.map((environmentId) => (
          <EnvironmentRuns
            key={environmentId}
            environmentId={environmentId}
            grouped={environmentIds.length > 1}
            dayStart={dayStart}
            dayEnd={dayEnd}
            now={now}
          />
        ))
      )}
    </section>
  );
}

function EnvironmentRuns(props: {
  environmentId: EnvironmentId;
  grouped: boolean;
  dayStart: number;
  dayEnd: number;
  now: number;
}) {
  const environment = useEnvironment(props.environmentId);
  const query = useEnvironmentQuery(
    serverEnvironment.scheduledTasksLive({ environmentId: props.environmentId, input: {} }),
  );
  const entries = automationAgenda({
    tasks: query.data?.tasks ?? [],
    dayStart: props.dayStart,
    dayEnd: props.dayEnd,
    now: props.now,
    timeZone: query.data?.timeZone,
  });
  return (
    <div className="space-y-1" aria-label={props.grouped ? environment?.label : undefined}>
      {props.grouped ? (
        <p className="text-muted-foreground">{environment?.label ?? "Environment"}</p>
      ) : null}
      {query.error !== null ? (
        <p className="text-destructive">Could not load automations: {query.error}</p>
      ) : query.data === undefined ? (
        <p className="text-muted-foreground">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="text-muted-foreground">No automation runs scheduled.</p>
      ) : (
        <ul>
          {entries.map((entry) => (
            <li key={`${entry.task.id}:${entry.kind === "at" ? entry.at : "every"}`}>
              <button
                type="button"
                data-automation-row={automationRowKey(props.environmentId, entry.task.id)}
                className="-mx-1.5 flex w-[calc(100%+0.75rem)] min-w-0 items-baseline gap-2 rounded-md px-1.5 py-1 text-left outline-hidden ring-ring hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset"
                onClick={() => {
                  const sidebar = useThreadContextSidebarStore.getState();
                  sidebar.selectAutomation({
                    environmentId: props.environmentId,
                    taskId: entry.task.id,
                  });
                  sidebar.show("automations");
                }}
              >
                <span className="w-16 shrink-0 text-muted-foreground tabular-nums">
                  {entry.kind === "at" ? TIME.format(entry.at) : everyLabel(entry.everyMs)}
                </span>
                <span className="min-w-0 flex-1 truncate font-medium text-foreground">
                  {entry.task.title}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
