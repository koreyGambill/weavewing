import { formatSideToolDay, formatSideToolTime } from "../SideToolFrame";

/**
 * A post's clock time, since the day divider above it says the day. Something that happened to the
 * post on another day than `postedAt` names its date as well.
 */
export function channelPostTime(value: string, utc: boolean, postedAt = value): string {
  const day = (time: string) => formatSideToolDay(new Date(time), utc);
  const full = formatSideToolTime(value, utc);
  return day(value) === day(postedAt) ? (full.split(" ").at(-1) ?? full) : full;
}
