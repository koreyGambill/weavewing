import type { UpcomingEvent } from "@weave/contracts";
import { isMeetingUrl } from "@weave/shared/meetingUrl";
import { meetingKey } from "@weave/shared/nextEvent";

const MINUTE_MS = 60_000;
/** After this a start is old news, such as when the computer slept through it. */
const LATE_MS = 5 * MINUTE_MS;
export const SNOOZE_MS = MINUTE_MS;
const SOUND_AGAIN_MS = MINUTE_MS;

/** What every occurrence of an event shares. */
export const seriesOf = ({ id }: Pick<UpcomingEvent, "id">) => id.slice(0, id.lastIndexOf("/"));

export interface ReminderCard {
  readonly keys: ReadonlyArray<string>;
  /** When to sound once more if nobody has pressed anything; null once that is done. */
  readonly soundAgainAt: number | null;
}

export interface ReminderState {
  /** Keys of meetings that were joined or dismissed. */
  readonly answered: ReadonlySet<string>;
  /** By key, until when. */
  readonly snoozed: Readonly<Record<string, number>>;
  /** Series that never remind. */
  readonly silenced: ReadonlySet<string>;
  /** The card on screen, as this function returned it last. */
  readonly card: ReminderCard | null;
}

export interface Reminder {
  /** The meetings the card shows; none means no card. */
  readonly events: ReadonlyArray<UpcomingEvent & { readonly meetingUrl: string }>;
  readonly card: ReminderCard | null;
  readonly sound: boolean;
  /** When something next changes, for a timer. Null while only a new list can change it. */
  readonly nextAt: number | null;
}

/** Whether a meeting reminds now. A card that is up stays until it is answered or the meeting ends. */
export function meetingReminder(
  upcoming: ReadonlyArray<UpcomingEvent>,
  { answered, snoozed, silenced, card }: ReminderState,
  now: number,
): Reminder {
  const shown = new Set(card?.keys);
  const changes: number[] = [];
  const events = upcoming.filter(
    (event): event is UpcomingEvent & { readonly meetingUrl: string } => {
      const key = meetingKey(event);
      if (
        !event.meetingUrl ||
        !isMeetingUrl(event.meetingUrl) ||
        answered.has(key) ||
        silenced.has(seriesOf(event))
      )
        return false;
      const from = Math.max(event.start, snoozed[key] ?? 0);
      if (now < from) changes.push(from);
      if (now < from || now >= event.end) return false;
      if (!shown.has(key) && now - from >= LATE_MS) return false;
      changes.push(event.end);
      return true;
    },
  );
  const keys = events.map(meetingKey);
  const added = keys.some((key) => !shown.has(key));
  const againAt = card?.soundAgainAt ?? null;
  const again = againAt !== null && now >= againAt;
  const soundAgainAt = added ? now + SOUND_AGAIN_MS : again ? null : againAt;
  if (keys.length > 0 && soundAgainAt !== null) changes.push(soundAgainAt);
  return {
    events,
    card: keys.length > 0 ? { keys, soundAgainAt } : null,
    sound: keys.length > 0 && (added || (again && now - againAt < LATE_MS)),
    nextAt: changes.length > 0 ? Math.min(...changes) : null,
  };
}
