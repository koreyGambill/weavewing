# Big change: Weavewing cleanup

**Removed:** orphaned review artifacts, Evidence, Status sources, T3 Connect, T3 Chat, guest links and upstream T3 wire compatibility. Migrations 121–123 drop their stored data.

**Rebrand:** T3 names became `weave` (`@weave/*`, `WEAVE_*`, `weave_` tools, `weave://`, `~/.weave`). `weavewing migrate-home` moves old data. Old names keep working for one release.

**Added:** iCal calendar subscriptions (Settings → Calendar), shown with each day's automation runs.

**Side panel:**

- Inbox, the bell, is always first. Its tabs are Inbox, Waiting on you, Snoozed and Dismissed.
- Alerts and Waiting merged into it; Automations moved into Calendar.
- View names can show beside the icons.
- The panel now sits above browser tiles.

**Also:**

- Thread rows say what they're waiting on.
- Forked threads no longer inherit stale questions.
- `.repos/` is fetched on demand with `vpr sync:repos`.
