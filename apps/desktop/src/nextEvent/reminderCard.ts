import type { DesktopReminder, UpcomingEvent } from "@weave/contracts";
import { eventTime, eventTimeAndCalendar, joinLabel } from "@weave/shared/nextEvent";

import type { ReminderEvent } from "./meetingReminder.ts";

const MINUTE_MS = 60_000;

/**
 * The card's controls are plain links here, caught before they load, so the page needs neither a
 * script nor a preload.
 */
const ACTION_ORIGIN = "https://reminder.invalid";

export type ReminderAction =
  | { readonly type: "join" | "silence"; readonly index: number }
  | { readonly type: "snooze" | "dismiss" };

export function parseReminderAction(rawUrl: string): ReminderAction | null {
  if (!URL.canParse(rawUrl)) return null;
  const { origin, pathname } = new URL(rawUrl);
  if (origin !== ACTION_ORIGIN) return null;
  const [, type, index] = pathname.split("/");
  if (type === "snooze" || type === "dismiss") return { type };
  return (type === "join" || type === "silence") && /^\d+$/.test(index ?? "")
    ? { type, index: Number(index) }
    : null;
}

const escapeHtml = (text: string) =>
  text.replace(
    /[&<>"']/g,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

export const REMINDER_WIDTH = 520;

/** Why the card is there, also when it comes back after a snooze. */
export function startedAgo(start: number, now: number): string {
  const minutes = Math.floor((now - start) / MINUTE_MS);
  if (minutes < 1) return "Starting now";
  return `Started ${minutes} ${minutes === 1 ? "minute" : "minutes"} ago`;
}

/** A private event tells its time only, because the card comes up in front of others. */
function details(event: UpcomingEvent): string {
  if (event.private) return eventTime(event);
  return [eventTimeAndCalendar(event), ...(event.place ? [event.place] : [])].join(" · ");
}

export function reminderCardHtml(
  events: ReadonlyArray<ReminderEvent>,
  now: number,
  { theme, sound }: Pick<DesktopReminder, "theme" | "sound">,
  { appName, icon }: { readonly appName: string; readonly icon: string | null },
): string {
  const items = events
    .map(
      (event, index) => `<li>
<i style="background:${escapeHtml(event.private ? theme.muted : event.color)}"></i>
<div><p class="since">${startedAgo(event.start, now)}</p>
<h1>${escapeHtml(event.title)}</h1>
<p>${escapeHtml(details(event))}</p>${
        event.staleSince && !event.private
          ? `
<p>Its calendar can’t be reached right now</p>`
          : ""
      }
<a class="join" href="${ACTION_ORIGIN}/join/${index}">${escapeHtml(joinLabel(event, event.meetingUrl))}</a>
<a class="quiet" href="${ACTION_ORIGIN}/silence/${index}">Don’t remind me of this event</a></div></li>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:">
<title>${escapeHtml(appName)}</title><style>
:root { color-scheme: ${theme.dark ? "dark" : "light"}; font: 15px/1.4 -apple-system, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { width: ${REMINDER_WIDTH}px; padding: 24px; border: 1px solid ${theme.border}; background: ${theme.background}; color: ${theme.foreground}; cursor: default; user-select: none; overflow: hidden; }
ul { display: grid; gap: 24px; list-style: none; max-height: 560px; overflow-y: auto; }
li { display: flex; gap: 16px; }
i { width: 5px; border-radius: 3px; flex: none; }
li div { min-width: 0; flex: 1; }
h1 { font-size: 24px; line-height: 1.25; font-weight: 650; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.since { margin: 0 0 2px; }
p { margin-top: 4px; color: ${theme.muted}; overflow-wrap: anywhere; }
a { display: inline-block; color: inherit; text-decoration: none; border-radius: 8px; -webkit-user-drag: none; }
.join { display: block; margin-top: 18px; padding: 12px 16px; background: ${theme.primary}; color: ${theme.primaryForeground}; font-size: 16px; font-weight: 600; text-align: center; overflow-wrap: anywhere; }
.quiet { margin: 8px 0 0 -8px; padding: 6px 8px; color: ${theme.muted}; font-size: 13px; }
.join:hover { filter: brightness(1.1); }
.quiet:hover, footer a:hover { background: color-mix(in srgb, ${theme.foreground} 12%, transparent); }
footer { display: flex; align-items: center; gap: 8px; margin-top: 20px; padding-top: 16px; border-top: 1px solid ${theme.border}; }
footer span { display: flex; align-items: center; gap: 8px; margin-right: auto; color: ${theme.muted}; font-size: 13px; }
footer img { width: 18px; height: 18px; }
footer a { padding: 8px 14px; border: 1px solid ${theme.border}; font-weight: 500; }
</style></head><body role="alertdialog" aria-label="A meeting starts"><ul>${items}</ul>
<footer><span>${icon === null ? "" : `<img src="${escapeHtml(icon)}" alt="">`}${escapeHtml(appName)}</span>
<a href="${ACTION_ORIGIN}/snooze">Snooze for a minute</a>
<a href="${ACTION_ORIGIN}/dismiss">Dismiss</a></footer>
${sound === null ? "" : `<audio src="${escapeHtml(sound)}"></audio>`}</body></html>`;
}
