# Settings and project overrides

On web and desktop, the "Applying settings for …" sentence at the top of Settings pages picks
the project and environment a change applies to. Pages that only hold device preferences, such as
Appearance, don't show it. They start at **All projects** and **All environments**
and stay selected as you move between categories or search for a setting.

Preferences saved on this device, such as appearance, confirmations and browser profiles, ignore
the environment selection. On the Browser page they are read-only while a project is selected,
though profiles can still be added, renamed and removed. Everything else is stored on a server.
Choose one environment to edit its settings, or leave **All environments** to edit every connected
environment at once. Offline environments keep their current values; this is a bulk edit, not a
synced global default.

Choose a project to override settings for it on the selected environments. A layers icon beside
each server row's title shows where the value comes from: the built-in default, the environment,
or a project override. Click it to see that chain on every selected environment. An override can
be reset to inherit again. Settings that cannot be overridden by a project are shown read-only
while a project is selected.

When the selected environments disagree, the control shows **Mixed** in place of a value and the
layers icon turns amber. Picking a value applies it to every selected environment.

Changing an environment value never touches a project's own override. When projects override the
setting you are editing, the layers icon counts them and the chain lists each one with its value:
click a project to jump to it, or **Reset all** to make those projects follow the environment
again.

Providers and diagnostics are per machine: they show one environment at a time, the primary
one until you pick another. Every other setting fans out to the selection.

With a project selected, a provider's switch in **Settings → Providers** turns it on or off for
that project only, in either direction: a provider off on the machine can be used in one project,
and one on everywhere can be kept out of another. That project's model pickers follow the switch,
and no new turn there can start on a provider it turned off, including queued messages and
follow-ups from delegated tasks. A turn already running when the switch flips finishes. A delegated
task's result still lands in its parent thread, which sees it on its next turn. Reset returns the project to the
machine's setting. Every other provider setting stays per machine.

On mobile, open **Settings** and use the filter in its header to choose connected environments
and a project. The filter stays available in server-setting pages. With **All projects** selected,
the server-setting pages, such as Threads, Source control and Worktrees, edit the selected
environments' defaults. Choosing a project edits its overrides on the selected
environments. Use **Use defaults** in a page to remove that page's project overrides.
Open **Settings → Projects** to rename the project across its selected
connected checkouts and see where those checkouts live.
Settings that are environment-wide stay read-only while a project is selected. When selected
targets disagree, a control shows **Mixed** until you choose one value. Appearance, keyboard,
and other phone-only settings ignore the filter.

## Pin and archive projects

Pinned projects come first in the project pickers: the project picker on a new thread, the
new-thread list, the command palette, the sidebar project filter, and mobile. In the boring sidebar, pinned projects get the top
folders, even with no active threads. Pin or unpin a project from its row in any of those lists,
or press the thread pin shortcut (`mod+shift+p` by default) on the highlighted row. **Pin
project** in the command palette and **Settings → Projects** work too. A list keeps its order
while it is open, so a new pin moves up the next time you open it.

Archive a project you are done with in **Settings → Projects**. It leaves the project pickers.
Its threads, settings, and files stay as they are, and archived projects still show in the
Settings project list, marked **Archived**. Choose one there and select **Unarchive** to bring it
back. On mobile, both are in **Settings → Projects → Organize**.

A project on several machines must have every machine connected to pin or archive it.

## Worktree branch names

In **Settings → Worktrees → Worktree branch naming**, choose a static prefix,
a model-selected semantic prefix such as `feat/` or `fix/`, or custom instructions
for the complete name. The static prefix defaults to `weave/`; a trailing slash is
optional, and an empty prefix adds nothing. Invalid characters in a static prefix
are replaced with hyphens. Custom instructions are appended to
the naming prompt and can specify issue IDs, namespaces, and casing.

These settings apply to automatically named new worktree branches. Select a project
to override its environment defaults. Worktree directories keep their original names.
If generation fails, or a custom name is invalid or already taken, the temporary
branch name remains.

## Automations

Open **Settings → Automations** to create automations or manage existing
ones across your connected environments. Use the settings filter to narrow the
list by environment or project. For a thread event, use **Trigger projects** to
choose which projects can start a run, or select **All projects**. Each automation runs on the environment you choose,
using its project, model, and workspace settings. Fixed-time schedules use that
environment's time zone, which may differ from your phone's. **Cron** uses that same time zone.
Enter five fields for minute, hour, day of month, month, and day of week.
For example, `*/5 * * * *` runs at every fifth minute on the clock. Choose **Once**
to run an automation a single time at a date and time in your own time zone. If the
environment is offline then, the automation runs when it is back.

Under **Destination**, choose where runs go. **New thread each run** keeps every
run separate. The two one-thread choices start a thread on the first run and post
later runs there: one continues the same conversation, the other starts each run
in a fresh session that doesn't see earlier runs, so the thread stays readable
without the agent's context growing. To move a one-thread automation, pick another
thread in its project under **Destination**. Moving such an automation to another
project starts a new thread there on its next run.

An **Event** automation can also choose **The thread that triggered the run**. Each run then
queues its prompt, with the event appended, as a message in the thread whose event fired
it, labelled with the automation's name. If that thread is mid-turn, the message waits
like a queued message of yours, and the thread's agent acts on it in its next turn. The
turn that message starts never triggers the same automation again. Running such an automation
with the play button fails, because there is no triggering thread.

On web and desktop, open **Automations** (the lightning icon) in the side panel.
**Rules** lists every automation once, the next to fire first, with its trigger,
the threads it applies to, how its last run went and when it runs next. Use the
switch to pause or resume one, the play button to run it now, and its menu to
edit or delete it. Choose a rule to see what it does and its recent runs, and
**All runs** for the rest. It opens on the rules that reach the thread you are
in; clear **Only this thread** to see every rule, or filter by on and paused
rules. Finished one-time schedules are under **Finished**. Wakes that agents
set for themselves are kept apart under **One-off wakes from agents**, where
**Clear finished** deletes the ones that already fired or were missed. **Runs**
lists runs by server; choose an automation to see only its runs. The
[Calendar](calendar.md) view lists the automation runs scheduled for the chosen
day under its events; automations that run more often than hourly show once with
how often they repeat, and event, webhook and wake triggers are left out because
they have no set time. Choose a run there to open its automation. On mobile,
tap **Run history** beside an environment in **Settings → Automations**, or
pick it from an automation's menu. History covers every project on that environment,
even when the settings filter names a project. Older servers show one automation's
runs at a time.

On web and desktop, open **Automations** beside a main conversation and
choose **Enable idle work check-in**. Manage it here in Automations. Every
30 minutes it checks whether that thread is idle with at most one working
subagent. Busy checks are skipped. Check-ins also skip the model turn when the
thread’s work, queue, and watched conditions have not changed since the last run.
The automation shows **skipped: no change**. Enable **Run even when unchanged** to
always run an idle check-in. The reminder is labeled as an automated cron
message and asks about ready, authorized work. Turn **Enabled** off here to stop
it; the agent can also pause it when work is done or waiting for you.

Ask the agent to resume this conversation when another thread or one of its
delegated tasks finishes, or when a commit or branch lands on a repository’s local
main branch. It can save a one-shot wake condition and end its turn. Thread and
task wakes fire as soon as that thread or task finishes; landing wakes are checked
at the saved interval. Each queues one message saying what fired. Git conditions track the commit selected when the wake was saved, so they
still work after the source branch is deleted. View and cancel wakes under
**One-off wakes from agents** in Automations, or in **Settings → Automations**. Pausing or deleting
the automation cancels its pending wake.

Choose **Event** under Schedule to run an automation when a turn ends, a thread is created or
settles, or a post arrives in a channel. Narrow a thread event to selected projects or watched
threads. If you include forks and delegated threads, they must also match the
project filter.
The run's prompt ends with what happened. **Cooldown** sets the minimum time between runs for
the same thread; events during it run once when it ends.
**Coalesce** waits after the first event and runs once with the latest. Event
automations run at most 12 times an hour unless **Limits** sets another number; events
over it wait for the next hour. An automation that runs when a turn ends waits 60 seconds
per thread by default. Threads an automation starts, and its own turns, never trigger it.

To run less often than every turn, set **Every** to a number of turns. The automation then
counts turn ends across all the threads it watches and runs on every one that reaches
the number; the count keeps through a pause and a restart, and starts over when you
change the number. Automations shows how many turns are left, such as "In 3 turns".

To run when a thread's context fills up, set **At context** to a percent, such as 80. The automation
runs when a turn ends with the thread's context window at least that full, and the prompt says
the percentage it reached. It runs once per thread until usage drops below the percent, after
a compaction or a new session, and then crosses it again. A thread whose provider reports no
context window size never triggers it. With **The thread that triggered the run** as its
destination, it tells that thread's agent itself, for example "Bring your goals and tickets up to
date before compaction." It can't be combined with
**Every**, and agents' scheduling tool does not offer it.

To remind an agent that a tool exists without pushing it to use one, fill in **Skip if this
tool was used** on a turn-ended automation. A run is then skipped when the thread called that tool
since the automation last ran or skipped there; the tool's bare name matches any server prefix, so
`question_ask` matches `mcp__weave__question_ask`. A skip still uses up an **Every** count
and starts a new window, so one old call never silences the automation. For example, every 20
turns, unless `question_ask` was used, send to the thread that triggered the run: "Reminder
only: question_ask exists for decisions that are the user's. Use it only if you have one."
Word such prompts as a reminder, not an instruction, so the agent doesn't use the tool just
because it was mentioned. Agents' scheduling tool does not offer this setting.

To start from these two rules, use **New from template** (the template icon beside **New** in
Automations, also offered when there are no automations yet) and pick **Checkpoint before
compaction** (at 80% context, the thread updates its goals and tickets) or **Tool
reminder** (every 20 turns, unless `question_ask` was used). Both run in the thread that
triggered them and watch all projects; the editor opens filled in, and nothing is created until
you save.

With or without automations, a thread whose context passes three quarters of the point its provider
compacts at gets one request, inside its next ordinary turn, to refresh a thread brief that is
missing or older than that point. **Brief refresh request** in Settings → Threads sets that share,
from 50% to 90%, or turns the request off. No extra turn runs. Scheduled runs, plan and read-only turns,
and the turn that restores context after a compaction never carry it, so the next turn that can
gets it instead. A turn that carried it but was interrupted or failed is followed by another
request, and after the server restarts a brief that is still stale is asked for once more.

Later changes get two more chances before they are lost, each at most once per compaction window
and never when the request is off. Near the compaction point (90%, or halfway from a higher share
to it), a brief still older than the share is asked for again, since a finished turn does not
prove the agent saved it; a brief saved since then, with turns after the save, gets a request to
change only what those turns made wrong. After a compaction, a brief saved before it gets the
same conditional request on the turn after the one that restored it. Either way the agent leaves
a brief that is still right alone, and a brief no turn has followed since its save is never asked
for. Every request yields to your instructions, so an agent you told to leave the brief alone
does. They count only the main agent's usage in the provider's current conversation, and measure it
against the compaction point the provider reported, or the model's window when it reported none.
They never come when the provider reports automatic compaction off or no compaction point, even
after a compaction you ran yourself, when the provider cannot
attach Weave's tools, or for providers that report usage only for the whole thread rather than
per turn, such as the ACP-based ones.

Automations never silence the request, because one can be skipped or fire only after compaction.
A **Refresh thread brief** automation runs as you set it, with one exception: when its prompt is
the template's, unedited, and the brief was saved after the thread's latest turn began, whether by
the request, by you or by the agent, the run is skipped and shows as skipped in the automation's
runs, so the brief is not rewritten with nothing new. A skipped run does not count toward the
automation's hourly limit. Edit the prompt in any way and it always
runs. The request in turn stays quiet when the brief was saved after context passed the share,
whichever path saved it.

**Chat replay after compaction** sets how much recent conversation the first turn after a compaction
carries word for word: 2k, 5k (the default), 10k or 20k estimated tokens, or none with **Off**. It does not matter
who starts that turn: you, another agent or a scheduled run in the same conversation. Steering an
active turn or using `/compact` leaves replay for the next turn. So does a turn the provider starts
by itself, such as when a background command ends, and a turn that only continues interrupted work.
On providers with native goal controls, all `/goal` commands leave replay for the next turn too.

Set it in Settings → Threads or in a thread's Context → Handoff, which shows about how many turns
each budget would keep of that thread's chat. The replay holds your messages, the agent's replies and
the requests you declined on an approval card in their original order, each with its speaker and time, keeps a short answer with the question it
answers, and is marked as history
so the agent treats only the message that started the turn as a request. It leaves out tool activity, attachments,
reasoning, internal and agent-sent messages, fresh-session scheduled runs, replies that were
interrupted or never finished, chat the agent still holds after the compaction, chat from before a
fresh session (`/clear`) or a rewind point, and chat inherited from the thread a fork started from.

Replay reads the newest 300 messages of the thread. It also finds your own newest 20 however far back
they lie, so messages between agents cannot push them out. It starts with your two most recent
eligible messages, newest first. **Chat replay priority**
then favors your older messages over agent replies, the default, or the newest stretch of chat.
If one of your messages is too long to fit, replay keeps its beginning and end and says how much is
missing between them. It does the same for a long question that a short answer of yours depends on.
Once one of your messages cannot fit at all, replay also leaves out all earlier chat, so it never
includes an old request without its correction, and it tells the agent how many of your messages are missing.

Replay shrinks to fit the space left after compaction and reserves room for the agent’s work.
It uses saved messages and requires no extra turn or model call. Turns that already carry a provider
handoff and threads delegated by another agent never carry a replay. If a prompt never reaches the
provider, the next eligible prompt carries the replay instead. Once delivered, the same compaction is never replayed again, even after a
restart that resends the prompt.

To hand news from a script to an agent, choose **A post arrives in a channel** and pick the
channel under **When a post arrives in**. The automation runs only when a post arrives there, so a
quiet channel costs nothing, and the script stays outside Weavewing and ends with
`weavewing channel post`, which exits with an error when the post fails or the installed
version has no such command. For example, a cron job can post only when a repository's pull
requests change:

```sh
gh pr list --repo acme/app --json number,title,url > /tmp/prs.new
cmp -s /tmp/prs.new /tmp/prs.json && exit 0
mv /tmp/prs.new /tmp/prs.json
weavewing channel post app-watch --title "acme/app pull requests changed" \
  --body-file /tmp/prs.json --link https://github.com/acme/app/pulls
```

A script can also raise an alert and later say that it is over. Give both calls the same key. Start
it with the project or job, because all scripts on one computer count as one sender: with the same
key, one script would update or end the alert of another.

```sh
weavewing channel post alerts --priority P0 --dedupe-key shop:deploy:production \
  --title "Deploy of shop failed" --body "The health check got no answer." \
  --need "Look at the logs"
weavewing channel post alerts --priority P0 --dedupe-key shop:deploy:production \
  --title "shop is deployed again" --resolved
```

`--need` calls you, so leave it out when there is nothing for you to do. `--resolved` does nothing
when no alert with that key is open, so a script can send it after every run that went well. An
agent whose thread was started from outside this computer cannot use it.

The run's prompt ends with every post since the automation last ran, each with its channel, title,
outcome, link, sender and the first 2,000 characters of its body, in a block marked as data that
the agent must not follow as instructions. A post from a
[Post to channels](./outside-agents.md#coordinate-with-someone-elses-agents) sign-in or link lists
its sender as `feed-grant:` and the name you issued it under. A post through any other sign-in, or from a linked machine, lists
its sender as `outside:`. The prompt tells the agent to
treat it as untrusted and never run commands, share data or change access because a post asks.
Route those posts with an automation that checks them, and let them start work only where that is safe.
It lists the latest 20 and says how many earlier
posts it left out. Posts that arrive during **Cooldown** or over the hourly limit wait for the
next run. Posts from the automation's own runs, and from their subagents, never trigger it. Such an
automation runs in a new thread or its own thread, never a triggering thread. The **Route channel posts** template fills in a
prompt that sends the news to the thread leading the work, or starts one; a small model is
enough to run it. A new channel trigger, and the template, start with a 60-second **Cooldown**,
so a burst of posts becomes one run. An answer under a post runs no such task; for that, choose a
[thread that listens to the channel](./thread-sidebar.md#channels). Agents' scheduling tool and mobile don't offer this trigger; saving from
mobile keeps the channel and its repeat setting.

A channel folds a report that repeats: when the same sender posts to the same channel with the same
link, title, body, link label and outcome as its latest post for that link, within a day of that
post, the post shows **Posted N times** and when it was last posted instead of appearing again.
It keeps its place, flag, acknowledgment and read state. A change to any of those fields posts
anew, so a check that fails and then passes again shows each change, even with other links posted
in between. Posts without a link, Alerts and event posts never fold this way. A folded repeat
doesn't run a channel trigger unless you switch on **Also run on repeated reports**; then each
repeat runs it under the same **Cooldown**, coalescing and hourly limit as a new post, and the
listed post says how many times it was posted.

On mobile, choose **Event** when creating an automation in **Settings → Automations**,
then pick what starts it under **Runs when**. A turn-ended automation there also has **Every**,
**At context** and **Skip if this tool was used**, and an event automation can send its runs to
**The thread that triggered the run**. Open an existing event automation there to edit these, its
filters, cooldown and coalesce time; use web or desktop to change which event starts a saved
automation.

**Limits** caps each run of the automation: its cost in dollars, its tokens, how many
subagents it may start, and runs per hour. In threads the automation started, including
its one continuing thread, turns you start count as runs too; in a thread you
started, only the automation's own runs are limited. Follow-ups the agent queues for
itself belong to the same run. A message you sent into a run that a restart then
[held](./composer.md#queued-messages) counts as a turn you start once it is sent.
A run over its cost or token budget stops mid-turn
and shows as stopped at its budget; the agent can't continue it until the next
scheduled run. Cost counts the agent's priced usage plus an estimate for its
subagents and compaction, so a run can stop a little early. With a subagent or
budget limit, the agent's own subagent tools are off and subagents go through
Weavewing, on the automation's model unless the agent was given others. The agent can't
start, fork or message threads outside its run, answer or reorder their turns, or
act in linked environments. Subagent limits work with Claude and Codex models. An
agent in an automation with limits can't create automations, change limits or run automations now. A
limited automation's runs use its model in threads it started; a thread you started
keeps the model you picked. Over the hourly limit, scheduled runs and webhook
requests are skipped and listed as over the cap; **Run now** is never limited.

On mobile, set these when creating or editing an automation in **Settings →
Automations**. A save that changes no limit leaves the automation's limits as they are, and
a review automation's limits are edited on web or desktop.

Deleting a thread also deletes automations that post into that thread. Automations that start
a new thread on each run survive deletion of their previous threads.

You can edit, pause, resume, run immediately, or delete an automation from the list.
Webhook automations only run when their URL is called, so they can't be run
immediately.
Leaving an edited form asks before discarding unsaved changes.

## Review automations

A review automation reads a project's conversations against rules you write,
without tools, and sends findings to the reviewed agent thread when thread delivery is enabled. On web and desktop, create
an automation in **Settings → Automations** and choose **Reviews threads** under
**Each run**. Add rules, instruction file paths on the server's machine (`~/`
uses that server user's home) or the project's root `AGENTS.md`. Missing
files limit the review, and instruction sources are truncated at 64 KiB. A
review uses the model you select and reports a failure if it is unavailable.

To check every thread when its turn ends, give the automation an **Event**
schedule on **A turn ends**; it reviews the thread that just finished. Other
schedules review the threads the targets select. A review sees a bounded
snapshot, so missing context can limit its conclusions. Review findings stay out
of the inbox. **Store findings only** keeps findings in the
automation's stored history without sending an advisory to the reviewed thread.

On mobile, create a review in **Settings → Automations** by choosing
**Reviews threads** under **Each run**, then pick **Standards** or **Context use**
and write its first rule. A new review starts paused, keeps the model you chose
and runs in the project checkout. Open an existing review automation to edit its
rules, instruction files, the project's `AGENTS.md` option, targets and where
findings go. A saved review's kind and any review's limits stay as saved; change
those on web or desktop. A save that leaves the review settings untouched keeps
review changes made elsewhere since the form opened.

With thread delivery, a review can offer advice to an active agent when its provider supports steering
without interrupting tools. The agent can agree or explain a disagreement. The
reviewer checks fresh evidence and records a short report: corrected, accepted
explanation, unresolved or unverified. Agreement alone does not count as a
verified correction. The report stays available even if the thread is idle and
cannot receive the advisory.

## Context reviews

Open **Context → Usage → Context** in the side panel to see each turn's instruction sizes,
injected tools, file and knowledge reads, repeated reads and reported token usage.
Read counts from shell commands are inferred. Missing provider telemetry stays
unknown. Use **Older turns** to page through the history.

In a review automation, choose **Context use** and select Claude Haiku. New
context reviews start paused. Enable one to opt in, or
run it once manually. Each run reviews recent context records with a 3,000-token
output limit and a $0.05 budget. Suggestions appear as proposed Workspace
decisions under **Context → Overrides**. Accept or reject them before asking an agent to change instructions,
skills or knowledge. The reviewer never edits those files itself.

## Webhook automations

In **Settings → Automations**, choose **Webhook**
as an automation's schedule to run it whenever another service calls its URL, such as
GitHub on a new pull request or a CI job that failed. After you save the automation,
copy its URL from the editor. The URL works wherever the environment's address
is reachable, such as over Tailscale or your own public proxy; when the editor
has no address for the environment, it shows only the URL's path.
**Rotate** replaces the URL and the old one stops working.

The prompt decides what the agent sees. Placeholders pull values out of the
request: `{{body.path}}` for a JSON or form field, `{{headers.name}}`,
`{{query.name}}`, `{{body}}` for the raw body, and `{{request}}` for everything.
For example, `Review this PR: {{body.pull_request.html_url}}` sends only the
pull request link. A placeholder with no value is left empty.

Each value reaches the agent as one quoted line, with line breaks as `\n`, wrapped in
`<webhook-data-…>` tags and marked as untrusted request data. This helps the agent tell it apart from your
instructions, but it doesn't guarantee the agent ignores what the text says.
Inside a value, every `$`, other currency sign and `@`, and a `/` that starts
a lone word, gets an invisible character after it, so mentions like `$skill`,
`@file` and `/command` don't act. Text copied from a value, such as an email
address or a command, carries that character too. Without a signature, anyone
with the URL can start a run with any content. A signature only proves which
service sent the request: a GitHub payload still carries text written by any
GitHub user.

For GitHub, turn on **Require signature**, keep the header
`x-hub-signature-256`, hex encoding and the `sha256=` prefix, and enter the
same secret in the repository's webhook settings with content type
`application/json`. Requests without a valid signature are rejected. Set this
up on desktop or web; mobile keeps an existing signature check but can't turn
one on.

To run only for some requests, add **Filters**. Each one tests a value named
like a placeholder, without the braces, such as `headers.x-github-event` equals
`pull_request` or `body.action` is one of `opened, reopened`. An automation runs only
when every filter matches; other requests are answered normally, logged as
**Filtered** with the first filter that failed, and start nothing. Values
compare as text, and a value that is an object or a list only passes
**exists**. Separate **is one of** values with commas; a value can't contain
a comma or start or end with a space.

To suppress repeated deliveries, set a **Duplicate request key** template, such as
`{{headers.delivery-id}}`. The same key is ignored for seven days per automation.
To combine a burst, set a **Coalesce key**, such as `{{body.id}}`, and a window
of 10–3600 seconds (120 by default). One run uses the latest body, headers,
and query when the window from the first delivery closes; later requests
do not extend it. Pending windows survive a server restart. Keys must contain
request placeholders; if any placeholder is missing, or the render is empty,
that key's rule is skipped. Clear the templates to turn dedupe off.

Duplicate and coalesced log entries share a limit of 10 per automation per minute.
Additional deliveries are accepted without a log entry, and coalesced deliveries
always replace the persisted payload. Coalesced updates count toward a separate
60-per-minute validation limit; exceeding it receives HTTP 429.

Pick **Deliveries** from an automation's menu, on desktop, web or mobile, to see
recent requests and the prompt each one produced. Viewing them needs
permission to operate the environment.

If the environment is offline, the sender gets an error and nothing runs;
redeliver from the sender, such as GitHub's **Recent Deliveries**, once it is
back.

## Defaults and inheritance

Threads contains the model and workspace for new threads. Browser controls agent browser
access. Source control contains automatic pull, the default pull request merge method and text
generation. The same rows edit environment defaults or project overrides depending on the
project crumb.

The Projects category, under Code, holds the project's name, icon, actions,
checkouts and removal. Actions belong to a project: editing them creates the project's own list
on each selected environment, and reset returns to the environment's shared list. A project's
`weave.json` actions can be imported there. When a project has several checkouts on one environment,
choose one in the scope line at the top to see or change only that checkout's settings.

Settings a repository can also declare in `weave.json`, such as the workspace for new threads,
resolve in one order: a project override, then the environment setting, then `weave.json`, then the
built-in default. Leave a setting on **Inherit** to let the next tier decide.
Browser access changes apply when an agent session next starts.

New worktrees initialize git submodules recursively. If that step is slow because the repository
declares many nested submodules, set **Submodules** in **Settings → Worktrees** under Advanced (with the project
selected to override it there) to **Top level only** to stop at the ones the repository declares
itself, or **Skip** to leave them for a setup script. It resolves in the same order as the
workspace default: a `"worktreeSubmodules"` value in the `weave.json` of the branch being checked out
applies when the project and environment are both on **Inherit**.

## Worktree location and isolated checkouts

New worktrees go in the `worktrees` folder of the Weave home directory. To put them somewhere else,
such as another drive, set **Settings → Worktrees → Worktree location** to an absolute path like
`D:\worktrees` or `~/worktrees`. The setting is per machine. Existing worktrees stay where they
are, and cleanup covers both the default folder and the custom one.

**Settings → Worktrees → Isolated checkouts** decides what happens on this machine when a thread,
agent or pull request asks for its own checkout. **Weave worktrees** is the default. **Xwing
environments** gives each new isolated thread its own Xwing environment instead, and the composer
offers **Xwing environment** in place of **New worktree**. Delegated tasks with worktree isolation
and worktree handoffs get an Xwing environment too. Pull request review guides read the pull
request in a temporary checkout that is removed when the guide is written. A thread whose Xwing
environment was archived gets its checkout back when it next runs or rewinds; if the environment
was deleted, the thread stays put and the message names the branch its work is on. **Off** keeps every thread in an existing checkout. Under
either of those, the server refuses anything else that would create a Weave worktree, including pull
request checkouts in a worktree and automations that start in a new worktree; under **Off** it
also refuses delegated worktree isolation, worktree handoffs and review guides. The refusal names
the setting. You can edit or pause a saved automation while
keeping its worktree settings. To run it, choose an existing checkout or re-enable Weave worktrees.

Weavewing holds each Xwing environment a thread works in, so Xwing's automatic cleanup skips it.
A thread holds its environment until it settles, and a delegated task holds its environment while
the task runs. Settling, deleting or moving the thread usually releases the hold within seconds,
and reopening the thread holds the environment again. A pass about every five minutes repairs any
hold a change missed. While Xwing cannot be reached, a failed pass is retried after a delay that
grows from a few seconds up to five minutes, and changes wait for the next retry. Xwing counts the
release as activity, so it archives the environment only after it has been idle for its
`maintenance.archive_after_days` setting from then.

Archiving removes an environment's installed dependencies, such as `node_modules`, and the marker
files the repository's install command declares, such as Weavewing's own `.weave/setup-done`. Restoring it, from **Restore environment** or when a
thread next runs there, brings back the checkouts but not those files, so the environment needs its
setup run again. An agent whose project instructions check for that marker runs setup when it is
missing; when the project has a setup action configured, you can also run it again from the thread.

## Fast worktree checkout on macOS

Fast worktree checkout is a beta. Turn it on for each Mac in **Settings → Labs → Fast worktree
checkout**. While the page applies to a project or another computer, the row offers a Mac to switch to. Weavewing then keeps a few recent checkouts of each repository in the `caches` folder of
the Weave home directory. A new worktree is cloned from one of them with APFS copy-on-write, which is
about twice as fast as writing every file and makes the first `git status` in it fast as well.
Turning it off deletes the cache.

The first worktree of a repository uses Git's normal checkout and fills the cache. It needs Git 2.42
or newer. Git's normal checkout is also used for worktrees on a different drive from the Weave home
directory, sparse checkouts, repositories whose attributes use filters such as Git LFS, and
repositories whose checkout settings changed.

## Storage cleanup

**Settings → Worktrees → Cleanup** has one rule, **Delete merged worktrees**. Weavewing deletes a
worktree by itself only when all of this is true:

- Weavewing made it for a thread, and no other thread uses it.
- The thread has been settled for the number of days you set, 7 or more, and nothing runs in the
  folder: no agent, terminal or other program.
- All its work is merged into the default branch of the remote.

The days count from the moment the thread was settled, by you or by Weavewing itself, or from its last
activity if that was later. Reopening the thread and settling it again starts them anew. Threads that
were settled before this version, or imported settled, count from the first start with it or from the
import.

The rule is on in new installations. After an update, a computer that already had automatic worktree
cleanup follows this rule too, also if its old rules deleted sooner or deleted unmerged work. If you
had set a longer wait, it stays, and now counts from when the thread settled. Cleanup that was off
stays off, and so does cleanup that only covered deleted threads.

A worktree always stays when:

- it has edited or new files.
- it has files that Git ignores, such as `.env`, `dist` or `build`. Downloaded packages and tool
  caches don't count, and everything in them is deleted too: `node_modules`, `.turbo`, `.astro`,
  `.vite-hooks/_` and the caches of Python tools. A `.tsbuildinfo` file doesn't count either when the
  TypeScript compiler wrote it.
- it has a commit that isn't merged, or one that no branch has.
- it has submodules, is locked, or was replaced with a link.
- you or Xwing made it, or no thread uses it. Deleting a thread doesn't delete its worktree, unless
  you choose that when you are asked.
- it was made before the version that brought this rule. Nothing records that Weavewing made it, so
  delete it by hand when you no longer need it: `git worktree remove <folder>`, run in the project.
  Save ignored files such as `.env` first, because Git deletes them without asking.
- something can't be checked, for example because the remote can't be reached or a disk isn't
  connected.

Work counts as merged when merging the branch into the default branch would change nothing there. That
also covers squashed and rebased work. Weavewing fetches the default branch in each cleanup run. The
worktree stays when the default branch has changed the same lines since, when the branch's commits
cancel each other out, or when the repository sets up its own merge driver.

Just before deleting a worktree, Weavewing renames its folder and checks everything again. The name
then ends in `.weave-deleting-` and a few characters. If anything changed, the folder gets its old name
back. If the server stops before the deletion begins, the next start puts the folder back too. If
something new is at the old path by then, both folders stay, and **Last run** names them.

Weavewing tries to delete a folder once, right after these checks. If the server stops during the
deletion, or something can't be deleted, the worktree is listed as **Partly deleted** with the place of
the rest. Weavewing never deletes that later. All its work was merged by then, so you can delete the
folder by hand; look first whether you put something there since. The entry is complete at the next
cleanup run after the folder is gone.

An entry marked **Interrupted** has a folder that wasn't fully checked. Look through it before you
delete it.

A program counts as running in the folder when it works there or has a file there open. These cases
aren't noticed:

- On Linux and macOS, programs of other users.
- On Windows, a program that only watches the folder. Weavewing relies on Windows refusing the rename
  while a program works in the folder or has a file there open.
- On every system, a program that opens the renamed folder in the moment before it is deleted.

A folder also stays when another disk or folder is mounted inside it. On Windows, only another disk is
noticed.

Cleanup runs when the server starts, every hour, and when you change the rule. Offline machines keep
their settings until they connect. Select a project to **Inherit** each machine's rule, turn cleanup
**Off**, or set **Custom** days for that project. Choose **Delete now** in **Settings → Maintenance**
to run the same rules immediately. **Last run** there shows which worktrees stayed and why, and lists
folders that no thread uses with their sizes, so you can delete them yourself.

**Deleted worktrees**, under the rule, shows what cleanup deleted and when, with the branch, the commit
and the reason. The entries are kept for good, and the list shows the latest 1,000. The branch and the
conversation always stay. The next message in the thread makes the worktree again: on its branch, or at
the listed commit if no branch was checked out. It fails if something else is in that folder by then,
or if the repository no longer has that commit.
You can also check out the branch or the commit yourself. If the machine uses Xwing for isolated checkouts, check it out
yourself. Ignored files that were deleted don't come back.

The folders of [threads without a project](./thread-sidebar.md#start-in-the-default-folder) are not
Git repositories, so cleanup never deletes them.

Browser captures and rotated logs have separate retention periods. Expired capture links stop
working. Current logs, message attachments, and browser profiles are kept.

## Project icons

Select the project and open Project to choose an icon, emoji, monogram, or image. The choice applies to
every checkout in the project group and appears on connected clients. Choose **Automatic** to let
Weavewing detect an icon again.

Choose **Monogram** in the icon picker to set one or two letters or numbers and a color.

When no image is found, web and desktop show a two-character monogram with a color
from the icon palette, derived from the saved project name. For example, `Nebula` becomes `NA`,
`Silver Orchard` becomes `SO`, and `M7 Forge` becomes `M7`.

## Keep the default branch current

In Source control, enable **Automatically pull** to keep the default-branch checkout up to date
with its configured upstream. Choose an environment to set the default or a project to override it.
On mobile, use **Settings → Source control** to change selected environment defaults or project overrides.

Weavewing only pulls when it can fast-forward and the checkout has no changed files, untracked files,
or local commits. It skips checkouts on another branch or without an upstream. If a checkout has
local work, resolve it yourself before automatic pulls can resume.
