# Calendar

The **Calendar** view in the side panel shows your agenda for a day, merged from calendars you
subscribe to by their iCal (`.ics`) link, followed by the automation runs scheduled that day.
Manage the automations themselves, and see their past runs, in the **Automations** view; see
[Project settings](project-settings.md). Days with events get a dot in the month grid. Calendars
are read-only: Weavewing never changes them. The view is in the web and desktop apps; the mobile app
does not show calendars yet.

## Subscribe to a calendar

Open **Settings > Calendar**, select an environment, and choose **Add calendar**, or run **Add
calendar subscription** from the command palette. Give the calendar a name and color, and paste
its iCal link. `webcal://` links work as they are.

- **Google Calendar:** on the web, open Settings, choose the calendar under **Settings for my
  calendars**, then **Integrate calendar**, and copy **Secret address in iCal format**.
- **Outlook:** **Settings > Calendar > Shared calendars > Publish a calendar**. Publish with
  **Can view all details** and copy the ICS link.
- **iCloud:** share the calendar as a **Public Calendar** and copy its link.

A private link works like a password: anyone with it can read the calendar. Weavewing keeps it in
the server's secret store and shows only its host afterwards. You can keep it in a
[secret provider](./secrets.md) instead by picking the provider next to the link field. If a link
leaks, reset it in your calendar (Google: **Reset** next to the secret address) and edit the
subscription with the new one.

Managing calendars requires the **settings** permission; **Refresh** needs **operate**.

## How fresh events are

The environment's server fetches each calendar when you look at it, at most about every 10
minutes. Select **Refresh** in the view or in Settings to fetch now; calendar providers can take
a while to publish changes to their iCal feeds. If a fetch fails, Settings and the view say why
and keep showing the events from the last successful fetch.

## The next event in the title bar

Once a calendar is subscribed, **Settings > Calendar > Show the next event** says at the end of the
title bar what comes next, such as "Platform standup in 53m". It is off by default and set for each
device. The text appears an hour before an event, stays for the first 10 minutes after it begins,
and gives way when the title needs the room. While an incident is open, its label takes the place.

Select it for the time, place and calendar, and to join. **Join** appears for links to known meeting
services, such as Google Meet, Zoom, Microsoft Teams and Webex, and names the address it opens.

In the desktop app on a Mac, the text is in the menu bar at the top of the screen instead, once for
the whole app. It stays while every window is closed, for up to an hour, because only an open window
brings new events. macOS hides menu bar entries that don't fit.

- All-day events are never announced.
- An event its calendar marks as private shows as "Private event", without its place or the address its
  **Join** opens. A server too old to know the mark announces nothing.
- A calendar feed doesn't say which guest you are, so events you declined are announced too.
- With several computers connected, only the main one's calendars count, as in the Calendar view.

## Agents

Agents on the same environment can read your agenda with the `calendar_agenda` tool, which
defaults to today and the next seven days. They cannot add, change, or remove calendars, and
agents reaching the environment through a link cannot read them.
