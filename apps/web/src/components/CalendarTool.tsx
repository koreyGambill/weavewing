import { minuteTickMs } from "@weave/client-runtime/clock";
import { useAtomValue } from "@effect/atom-react";
import type { DayButtonProps } from "@daypicker/react";
import type { CalendarEvent, CalendarSubscription, EnvironmentId } from "@weave/contracts";
import { Link } from "@tanstack/react-router";
import { MapPinIcon, PlusIcon, Settings2Icon } from "lucide-react";
import { createContext, useContext, useState } from "react";

import { usePrimaryEnvironmentId } from "../state/environments";
import { calendarAgenda, calendarRefresh, calendarSubscriptions } from "../state/calendar";
import { useEnvironmentQuery } from "../state/query";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { useNowMinute } from "../hooks/useNowMinute";
import { formatRelativeTimeLabel } from "../timestampFormat";
import {
  eventTimeOnDay,
  eventsByDay,
  localDateKey,
  monthGridRange,
  subscriptionStatusLabel,
} from "./calendar/calendar.logic";
import { AutomationDayAgenda } from "./automations/AutomationDayAgenda";
import { Button } from "./ui/button";
import { Calendar } from "./ui/calendar";
import { RefreshIcon } from "./ui/refresh-icon";

const NO_EVENTS: ReadonlyArray<CalendarEvent> = [];
const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Up to three subscription colors per local day, for the month grid's dots. */
const DayDots = createContext<ReadonlyMap<string, ReadonlyArray<string>>>(new Map());

function DayButtonWithDots({ day, modifiers: _modifiers, children, ...props }: DayButtonProps) {
  const colors = useContext(DayDots).get(localDateKey(day.date));
  return (
    <button {...props}>
      {children}
      {colors && (
        <span className="pointer-events-none absolute top-1 left-1/2 flex -translate-x-1/2 gap-0.5">
          {colors.map((color) => (
            <span key={color} className="size-1 rounded-full" style={{ backgroundColor: color }} />
          ))}
        </span>
      )}
    </button>
  );
}

const DAY_PICKER_COMPONENTS = { DayButton: DayButtonWithDots };

function formatTime(date: Date) {
  return date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function timeLabel(event: CalendarEvent, dayKey: string): string {
  const time = eventTimeOnDay(event, dayKey);
  switch (time.kind) {
    case "all-day":
      return "All day";
    case "range":
      return time.start.getTime() === time.end.getTime()
        ? formatTime(time.start)
        : `${formatTime(time.start)} – ${formatTime(time.end)}`;
    case "started":
      return `From ${formatTime(time.start)}`;
    case "continues":
      return time.end ? `Until ${formatTime(time.end)}` : "All day";
  }
}

/** Lists each day's scheduled automation runs under its events. */
interface DayAutomations {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly onShowHistory: () => void;
}

export function CalendarTool({ automations }: { automations?: DayAutomations }) {
  const environmentId = usePrimaryEnvironmentId();
  if (environmentId === null) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        Connect to an environment to see your calendar.
      </p>
    );
  }
  return (
    <EnvironmentCalendar
      key={environmentId}
      environmentId={environmentId}
      automations={automations}
    />
  );
}

function EnvironmentCalendar({
  environmentId,
  automations,
}: {
  environmentId: EnvironmentId;
  automations: DayAutomations | undefined;
}) {
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.calendarSubscriptions === true,
  );
  if (!supported) {
    return (
      <p className="p-4 text-sm text-muted-foreground">
        This environment's server does not support calendar subscriptions yet. Update it to see your
        calendar here.
      </p>
    );
  }
  return <CalendarBody environmentId={environmentId} automations={automations} />;
}

function CalendarBody({
  environmentId,
  automations,
}: {
  environmentId: EnvironmentId;
  automations: DayAutomations | undefined;
}) {
  const [day, setDay] = useState(() => new Date());
  const [month, setMonth] = useState(day);
  const range = monthGridRange(month);
  const subscriptionsQuery = useEnvironmentQuery(
    calendarSubscriptions({ environmentId, input: {} }),
  );
  const agendaQuery = useEnvironmentQuery(
    calendarAgenda({ environmentId, input: { ...range, timeZone } }),
  );
  const canRefresh = useAtomValue(calendarRefresh.permissionAtom(environmentId));
  const refresh = useAtomCommand(calendarRefresh, { reportFailure: true });
  const [refreshing, setRefreshing] = useState(false);
  const now = useNowMinute();

  const subscriptions = subscriptionsQuery.data ?? agendaQuery.data?.subscriptions ?? null;
  const byId = new Map(subscriptions?.map((entry) => [entry.id, entry]));
  // Days outside the range asked for would read as empty, so only this range's answer counts.
  const agenda =
    agendaQuery.data !== null &&
    agendaQuery.data.startDate === range.startDate &&
    agendaQuery.data.endDate === range.endDate
      ? agendaQuery.data
      : null;
  const days = eventsByDay(agenda?.events ?? NO_EVENTS);
  const dots = new Map(
    [...days].map(([key, events]) => [
      key,
      [
        ...new Set(events.map((event) => byId.get(event.subscriptionId)?.color ?? "currentColor")),
      ].slice(0, 3),
    ]),
  );
  const dayKey = localDateKey(day);
  const events = days.get(dayKey) ?? NO_EVENTS;
  const failing = subscriptions?.filter((entry) => entry.status.error !== null) ?? [];
  const anyRefreshing =
    refreshing || (subscriptions?.some((entry) => entry.status.refreshing) ?? false);
  const label = day.toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const selectMonth = (next: Date) => {
    setMonth(next);
    const grid = monthGridRange(next);
    if (dayKey < grid.startDate || dayKey >= grid.endDate) {
      setDay(new Date(next.getFullYear(), next.getMonth(), 1));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-auto">
      <div className="flex flex-col items-center gap-2 border-b p-3">
        <DayDots value={dots}>
          <Calendar
            mode="single"
            required
            selected={day}
            onSelect={setDay}
            month={month}
            onMonthChange={selectMonth}
            components={DAY_PICKER_COMPONENTS}
          />
        </DayDots>
        <div className="flex items-center gap-1">
          <Button
            size="xs"
            variant="ghost"
            onClick={() => {
              const today = new Date();
              setDay(today);
              setMonth(today);
            }}
          >
            Today
          </Button>
          {subscriptions !== null && subscriptions.length > 0 && (
            <Button
              size="xs"
              variant="ghost"
              disabled={!canRefresh || anyRefreshing}
              title={
                canRefresh ? "Fetch every calendar now" : "Refreshing needs the operate permission"
              }
              onClick={async () => {
                setRefreshing(true);
                await refresh({ environmentId, input: {} });
                setRefreshing(false);
              }}
            >
              <RefreshIcon refreshing={anyRefreshing} />
              Refresh
            </Button>
          )}
          <Button size="xs" variant="ghost" render={<Link to="/settings/calendar" />}>
            <Settings2Icon />
            Calendars
          </Button>
        </div>
      </div>
      <section className="p-4" aria-label="Day agenda">
        <h3 className="text-sm font-medium" aria-live="polite">
          {label}
        </h3>
        {subscriptions !== null && subscriptions.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-6 text-center">
            <p className="text-sm text-muted-foreground">
              No calendars yet. Subscribe to an iCal link, such as Google Calendar's secret address,
              to see your events here.
            </p>
            <Button
              size="xs"
              variant="outline"
              render={<Link to="/settings/calendar" search={{ add: true }} />}
            >
              <PlusIcon />
              Add calendar
            </Button>
          </div>
        ) : agendaQuery.error !== null && agenda === null ? (
          <div role="alert" className="flex flex-col items-center gap-2 py-6 text-center">
            <p className="text-sm text-destructive">{agendaQuery.error}</p>
            <Button size="xs" variant="outline" onClick={agendaQuery.refresh}>
              Try again
            </Button>
          </div>
        ) : agenda === null ? (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">
            Loading events…
          </p>
        ) : events.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">No events</p>
        ) : (
          <ul className="mt-3 space-y-3">
            {events.map((event) => (
              <AgendaItem
                key={event.id}
                event={event}
                dayKey={dayKey}
                subscription={byId.get(event.subscriptionId)}
              />
            ))}
          </ul>
        )}
        {agenda?.truncated && (
          <p className="mt-3 text-xs text-muted-foreground">
            This month has more events than one view shows; some are left out.
          </p>
        )}
        {failing.length > 0 && (
          <ul className="mt-4 space-y-1 border-t pt-3" aria-label="Calendars with problems">
            {failing.map((entry) => (
              <li key={entry.id} className="text-xs text-destructive">
                <span className="font-medium">{entry.name}:</span>{" "}
                {
                  subscriptionStatusLabel(entry.status, (iso) =>
                    formatRelativeTimeLabel(iso, minuteTickMs(now)),
                  ).text
                }
              </li>
            ))}
          </ul>
        )}
        {automations ? (
          <AutomationDayAgenda
            day={day}
            environmentIds={automations.environmentIds}
            onShowHistory={automations.onShowHistory}
          />
        ) : null}
      </section>
    </div>
  );
}

function AgendaItem({
  event,
  dayKey,
  subscription,
}: {
  event: CalendarEvent;
  dayKey: string;
  subscription: CalendarSubscription | undefined;
}) {
  return (
    <li className="flex gap-2 text-sm">
      <span
        aria-hidden
        className="mt-0.5 w-1 shrink-0 self-stretch rounded-full"
        style={{ backgroundColor: subscription?.color }}
      />
      <div className="min-w-0 flex-1">
        <p className="break-words">
          {event.title || "Untitled event"}
          {event.status === "tentative" && (
            <span className="text-xs text-muted-foreground"> · Tentative</span>
          )}
        </p>
        <p className="text-xs text-muted-foreground">
          {timeLabel(event, dayKey)}
          {subscription && ` · ${subscription.name}`}
        </p>
        {event.location && (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <MapPinIcon className="size-3 shrink-0" aria-hidden />
            <span className="truncate">{event.location}</span>
          </p>
        )}
      </div>
    </li>
  );
}
