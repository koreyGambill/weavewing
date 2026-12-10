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

## Agents

Agents on the same environment can read your agenda with the `calendar_agenda` tool, which
defaults to today and the next seven days. They cannot add, change, or remove calendars, and
agents reaching the environment through a link cannot read them.
