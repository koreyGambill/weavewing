import { useAtomValue } from "@effect/atom-react";
import { minuteTickMs } from "@weave/client-runtime/clock";
import type { UpcomingEvent } from "@weave/contracts";
import { upcomingEvents } from "@weave/shared/nextEvent";
import { Atom } from "effect/reactivity";

import { useNowMinute } from "../../hooks/useNowMinute";
import { calendarAgenda } from "../../state/calendar";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { localDateKey } from "./calendar.logic";

const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const NO_CONFIG = Atom.make(null);

/**
 * The timed events of today and tomorrow that are not over, from the computer the Calendar view
 * reads. Null until it has answered, and while `enabled` is off, which asks it nothing.
 */
export function useUpcomingEvents(enabled: boolean): ReadonlyArray<UpcomingEvent> | null {
  const environmentId = usePrimaryEnvironmentId();
  const supported = useAtomValue(
    environmentId === null ? NO_CONFIG : serverEnvironment.configValueAtom(environmentId),
    (config) => config?.environment.capabilities.calendarSubscriptions === true,
  );
  const now = minuteTickMs(useNowMinute());
  const today = new Date(now);
  const startDate = localDateKey(today);
  const endDate = localDateKey(
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + 2),
  );
  const { data } = useEnvironmentQuery(
    enabled && supported && environmentId !== null
      ? calendarAgenda({ environmentId, input: { startDate, endDate, timeZone } })
      : null,
  );
  return data === null ? null : upcomingEvents(data, now);
}
