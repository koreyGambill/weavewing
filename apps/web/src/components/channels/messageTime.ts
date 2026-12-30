import { messageAge } from "@weave/client-runtime/relative-time";

import { formatSideToolDay, sideToolDayHeading } from "../SideToolFrame";

const formatters = new Map<string, Intl.DateTimeFormat>();

function format(at: string, utc: boolean, options: Intl.DateTimeFormatOptions) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  const key = `${utc} ${Object.keys(options).join()}`;
  const formatter =
    formatters.get(key) ??
    new Intl.DateTimeFormat("en-GB", { ...options, ...(utc ? { timeZone: "UTC" } : {}) });
  formatters.set(key, formatter);
  return formatter.format(date);
}

const WEEKDAY = { weekday: "long" } as const;
const EXACT = {
  ...WEEKDAY,
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
} as const;

/** How long ago a message came: "23h ago", or its date once that says more. */
export const messageAgeLabel = (at: string, now: number, utc: boolean) =>
  messageAge(at, now) ?? formatSideToolDay(new Date(at), utc);

/** The full day and time, for whoever points at an age or has it read out. */
export const exactMessageTime = (at: string, utc: boolean) =>
  `${format(at, utc, EXACT)}${utc ? " UTC" : ""}`;

/** The day line above messages, with a key that is equal for two times of one day. */
export function messageDay(at: string, now: number, utc: boolean) {
  const { key, label } = sideToolDayHeading(at, now, utc);
  const near = /^(?:Today|Yesterday)\b/.exec(label)?.[0];
  return { key, label: near ?? `${format(at, utc, WEEKDAY)}, ${label}` };
}
