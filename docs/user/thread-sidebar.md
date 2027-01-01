# Working with threads

Use a new thread for a separate task. Choose **New worktree** when its code changes
need a separate branch and working directory.

On web and desktop, **Settings → General → Thread glyph alerts** controls the
one-second glyph flash when a thread replies or needs attention. It appears over
the whole application, including when you are viewing that thread, and respects
reduced motion. A dot on the thread's glyph marks an unread reply or a request
that still needs attention. System notifications and sounds have separate controls.

On mobile, each chat has the same glyph as on desktop. An orbit around it shows
that its agent is working. The chat stays in its group while it runs. Its row has two lines: the
title with how the chat is doing, then the project and one symbol each for its arc, labels,
provider and computer, which keep their places from row to row. A pull request, working agents and
an automation show beside the project. The computer shows while the list has chats from two or more.

Touch and hold a chat to open its actions in a sheet: **Labels**, **Settle**, **Snooze**,
**Unread**, **Rename** and **Delete** on top, everything else as a list below. **Filter by** in the
same sheet leaves only the chats that share this one's arc, label, project, provider or computer.
Open a linked pull request there, or dismiss the notice that a snoozed chat woke up. On a connection
that can only read, the sheet offers filtering, copying and the pull request.
**Filter** above the list offers the same for every chat, on Android and on an iPad's sidebar from
the filter button in the header. Each filter that is on shows as a chip above the list. Tap a chip to
remove that filter, or **Clear** to remove them all. The line below says how many chats are left and
whether a hidden one needs you. You can choose several labels, providers and arcs, and one project
and one computer.

After going back to Chats, tap the top-right forward arrow to return to the last
chat you opened. Touch and hold either arrow to open Recent chats. Inside a
chat, tap **Thread actions and details** to open Terminal, Git controls, Files,
or Waiting and history.

On mobile, open **View** in Chats to group active chats by folder, project, computer, provider,
model, or label. Choose **Ungrouped** to see one list. **Recency** orders them by the latest
message you sent. **Fixed** keeps their saved order and lets you move chats from their actions. In
**Folders**, choose **New folder** to create one. Touch and hold a chat to move it to a folder, or
touch and hold a folder heading to manage it. Tap a heading to collapse the group.
A collapsed heading shows how many of its chats need you. Folders are the same ones that web and
desktop show, which [arrange the list](#arrange-the-thread-list) differently.

When two servers have the same name, mobile puts what tells them apart in front, such as
**test copy · Workstation**. If you filter the list to one server and it can't be reached, a line above
the chats says so.

To label a thread, open its [menu](#the-thread-menu) and choose **Labels**. On web and desktop it is
the tag at the top: choose a label to set it or take it off, as many as you like while the menu is
open, or **New label…** to write one. On mobile, touch and hold the thread and tap **Labels**, which
works the same way. Its row there shows the first label's color and how many more there are. On web and desktop, turn
on **Labels** under Fields: Detailed shows them in their colors on a line of their own, with a number for those that
do not fit, and Compact shows small colored tags beside the title while the list is wide enough. A new label gets a color that your
other labels do not have, as long as there are enough colors, and keeps it on this device. In the thread sidebar, a thin colored bar on a row's edge marks its environment when you
have given that environment a [color](./appearance.md#environment-colors). Open the thread filter
and choose a label to see threads with that label. Under
**Group → More → Label** (**Group by → Label** on mobile), an active thread appears once, under the
first heading that is one of its labels. Its other labels stay on the row, even with **Labels** off; point
at the thread's title to read them all. Every label is a heading, from A to Z, until you choose some under **Headings**.
Drag the chosen ones, or use their arrows, to set the order. Threads with none of them are under
**Other**. On mobile, choose, move and remove them in **Headings** in the same menu as **Group by**, or
touch and hold a heading in the list. A saved view remembers its headings.

Ask an agent to label threads, and it uses your labels before it makes a new one. In **Labels** a small
robot marks a label an agent added; point at it to see which thread did, and choose the label to take it
off. An agent cannot remove a label you set.
To make an agent's label yours, choose **New label…**, type its name and choose **Add**.

Labels do not travel along when a thread moves to another computer.

## Arrange the thread list

On web and desktop, the eye button above the list opens its options, and your choices are
kept on this device. A click outside the options closes them. Pin them with the pin beside the close
button to keep them open while you use the list. This device remembers the pin. Escape, the close
button and the eye button close them either way.

- **Group** lists threads under their arcs, in one list with **None**, or under **More** by
  project, computer, provider, model, or label.
- **Folders** shows or hides your folders. A folder is a named heading that holds threads and
  arcs, whatever the list is grouped by. It can also hold other folders, one level deep. It does not
  change where files are on disk. Choose the button beside Show and Hide to make one.
- **Density** switches between **Compact**, with one line for most threads, and **Detailed**.
- **Order** is **Recency**, **Fixed folders** or **Fixed**. Recency raises a thread when you write to
  it, when its work ends, or when it asks you something, and its folder or arc with it. **Fixed
  folders** keeps folders, arcs and other headings where you put them, while the threads in and
  outside them follow recency. You can still drag a thread into a folder, but not to a place in it.
  Fixed keeps the order you drag things into, and lets
  you choose whether new threads go to the top or the bottom.
- **Sort by recency** is there while the order is Fixed. It sorts the list once, and Fixed then keeps
  the result. **Threads** sorts the threads inside each heading, and those outside among their own
  places, so folders, arcs and other headings stay where they are. **All** moves the headings too,
  to where Recency would put them. Threads a filter hides are sorted along; pinned, snoozed and
  settled ones stay as they are. Choose **Undo**, or press `mod+z`, right after it to get the old
  order back. The command palette has both, as **Sort threads by recency** and **Sort everything by
  recency**.
- **Fields** turns each detail on a row on or off. Compact and Detailed each remember their own.
  A dot marks a field you changed, and **Reset** puts them all back. **Titles** sets their size:
  **Normal**, **Small** or **Extra small**, which also draws the rows closer together.

In Detailed, a thread's own symbol stands beside its title and the line under it. That line starts with the computer, then names the project and the branch. Its
symbols and the time are at the right end; point at a symbol to read what it means. An arc's name stands
on the line below, behind the ring that closes as its goals get done, with the labels beside it.

In the desktop app, a list with threads from this computer and from others marks each with an arrow: a green
one pointing in for this computer, a cyan one pointing out for another. Turn it off with **Computer arrow**
under **Fields**. **Machine** shows the computer's symbol before it.

Signs at the end of the title say what a thread waits for, how it is going and whether it has a new reply.
Point at a sign to read the questions, the approval, the error or the start of the reply. To read that in the
list itself, turn on **What it needs** or **Unread reply** under **Fields**. While you point at the list or
scroll it, those lines stay as they are, so no row moves under the pointer.

Point at a row to settle its thread: the button appears over the time, which the row's card still shows. To
snooze a thread, right-click it. To discard an unsent draft, click the pen before the title.

**Save view** keeps the group, folders, density, order, and fields under a name. Choose a
saved view to go back to it; what the list is filtered to stays as it is. If you change something afterwards, **Update** saves the change to
that view and **Save as new** makes another. All views share the order you dragged.

A thread in several arcs has one full row, under its main arc. The others show it as a symbol and say
where the row is. To choose the main arc, right-click the thread and open **Arc or folder**, or choose **Also in** or the number
that appears when you point at the row. **Go to** there opens another of its arcs. A thread shows in
its own folder, or else in the folder of its arc.

An arc is always one line: its name in color, with only an arrow before it, so a symbol there always
means a thread. Choose the name to open the arc beside your thread, and the arrow to fold or unfold its
threads. With the keyboard, Enter on the name opens the arc, and the left and right arrow keys fold and
unfold it. At the end of the line, a ring closes as the arc's goals get done, and is dotted while it
has none. Before the ring, a mark shows when something in the arc needs you or is blocked, with a
number when it is more than one question or goal. A closed arc also shows its threads' symbols where its name
leaves room. Point at the arc to read its progress, what is asked and why something is blocked.

Drag a thread, an arc or a folder into a folder to move it there, and out of the folder to remove it.
A thread that is in a folder only because its arc is there stays with its arc. Selected threads move
together, or not at all.
A thick edge runs beside everything in a folder, and a thinner colored line beside what an arc lists.
A folder that already holds another cannot go into one.
**Move to folder…** in an arc's or folder's menu does the same, and **No folder** there takes it
out. With **Recency**, the folder you are over is highlighted, because recent activity decides the
place inside it. With **Fixed folders** that is so for threads. With **Fixed**, a line shows where it will land. Arcs, folders and the threads
outside arcs share one order there, so any of them can sit above or below another. Press Escape to
cancel a drag. A folder's menu also renames and deletes it. Deleting a folder keeps its threads and
arcs.

One mark shows how a thread or a goal stands, and it looks the same in the sidebar, the goals panel,
the arc page, Workmap and the phone app:

| Mark                            | Meaning                                                            |
| ------------------------------- | ------------------------------------------------------------------ |
| Amber disc with a question mark | It needs you.                                                      |
| Red octagon                     | Its goal is blocked.                                               |
| Turning blue ring               | An agent is running.                                               |
| Dashed gray ring with a dot     | A turn is open, but waits for another thread or its place in line. |
| Dashed gray ring                | It is open, and nobody is working on it.                           |
| Gray pause sign                 | Its goal is paused.                                                |
| Green check                     | The goal is done.                                                  |
| Small green dot                 | New reply: the thread finished a turn you have not opened.         |
| Gray ring with a slash          | The goal was dropped.                                              |

In the thread list, a thread that needs you says so with thin signs instead of the amber disc: a shield for
an approval, a question mark for questions and a red cross for an error, with a number when several
questions wait. The green dot shows beside them, at the end of the row. A red cross also marks a thread that a restart cut
off, and a blue clock one that is back from a snooze; click the clock to clear it.

Point at a mark to read it in words. A thread counts as running while it or any helper under it runs.
While its computer is offline, the app cannot say, and the thread's mark reads **State unknown**. A
thread stays marked as blocked while it runs, unless it also
has a goal it can get on with.

Once a saved server has left this device's tries unanswered for six hours, its threads fade and say
since when, such as **No answer for 3d**. Time this device sleeps or is offline does not count toward
the six hours. If you no longer use that server, right-click one of its threads and choose **Remove …
from this device…**, or use **Remove…** in **Settings → Environments**. This also deletes your unsent
drafts for it, which the confirmation counts. The threads on that server stay. Weavewing never removes
one by itself.

A closed folder shows the threads in it as symbols, each with its mark, and says how many
things in it need you. Turn on **A folder's question** under Fields to read the question there too, and
choose it to open the thread.

An arc counts every question it waits on, so a goal with three questions counts three. An approval, a
task for you and a thread that failed each count one, and so does a goal that is marked as needing you
without a question. A question counts in the arc it is about. The goals panel, the arc page and Workmap
show the same number. When threads that need you are scrolled out of view, a strip at
the edge of the list counts them; choose it to go to the nearest one.

### Filter the list

The filter button, beside the eye, opens a panel that decides which threads the list holds,
and says how many of your open threads are shown. It closes and pins as the options do, with a pin of
its own.

- Click a project, computer, provider, arc or label to show only its threads. Several of one kind
  add up, and different kinds narrow each other: **Claude**, **shop** and **team** show Claude's
  threads with either label. A provider stands for all your accounts with it. With only one project,
  computer or provider, its row is left out.
- `mod`-click one to hide its threads instead. What you hide stays hidden, whatever else is on. Arcs
  cannot be hidden. Click it the same way again to take it off.
- A thread's menu has the same under **Filter by**, for that thread's own project, computer, provider,
  labels and arcs.
- In the desktop app, **This computer** and **Other computers** filter by where a thread runs.
- The symbols in a thread's row filter too: its computer, the arrow, project, provider, labels and arc.
  Click one to show only the threads that share it, and again to show all. `mod`-click hides them. A
  symbol whose filter is on is highlighted. The row you clicked stays where it is for a second, so a
  second click takes the filter back, and then the list closes up.
- Each row shows what is on and the five used last. Choose the number after them, such as **+12**,
  to search the rest. In the project list you can also pin a project, with its pin or `mod+shift+p`,
  and open its settings.
- **Automations** and **Remote agents** are each **Show**, **Hide** or **Only**. Remote agents are
  threads that an agent in another environment started, and are hidden until you show them.

The filters that are on also sit in one line under the search field. One that hides threads starts
with **Not**, such as **Not Claude**. Choose one to take it off, or the number at the end to see the
rest. **Clear** in the panel takes them all off. The filter button
is green while any filter is on, and threads a filter hides keep their places. When a hidden thread
needs you, a line there says so; choose it to take the filters off and go to that thread.

Opening a thread from outside the list, such as from a search or a link, takes off the project filters
that would hide it. Reloading keeps your filters. A chosen project that you archived, or an arc that is done, no longer
filters anything and is marked as unavailable until you take it off.

**Save filter** keeps the filters that are on under a name. Choose a saved filter to go back to it,
whatever view the list is in. Renaming, deleting, **Update** and **Save as new** work as they do for
views.

## Start a thread

On web and desktop, **New thread** or `mod+n` opens a new thread at your default place,
ready to type: the default project if you set one on this device, otherwise the default
folder on your preferred machine. **Shift-click** or `mod+shift+n` starts in
the current thread's project instead, or use a project's own new-thread action. A new thread carries
your model and mode selections, unless the destination project has its own model default.
Its branch and workspace mode come from your configured defaults. To continue in
an existing worktree, use **New thread in this worktree** from the branch toolbar.

On mobile, **New thread** starts in the current thread's project, or else in the
project the thread list is filtered to, or else in the last project you opened
or chose on that device. If none is available, the project picker opens. Turn
off **Settings → General → Use last project** to choose a project every time.
When you pick a project that is on more than one machine, the thread starts on
a connected one if any is connected.

On a phone, tap the project below the message to see the full working folder, machine
and branch. In a new draft, tap **Project** or **Machine** in that sheet to change where
the thread will start. Swipe the toolbar between the attachment and send buttons to
reach more controls.

On desktop, after the first message, select the project name below the composer to open **Location**.
Outside a project, select the folder name instead. The paper-airplane menu has the same
**Location** submenu. Both show the full path and offer **Change folder**, worktree and
Xwing actions, and **Add to another machine** when available.

To move the conversation to a linked machine, wait for the turn to finish, then choose
[Continue on another machine](remote-access.md#continue-a-thread-on-another-machine)
directly from the paper-airplane menu or from the picker below the composer.
**Hand off** prepares a summary.

Before the first message, click the folder, press `mod+shift+o`, or choose
**Change project or folder…** in the command palette. After the first message,
the shortcut opens **Change folder** directly. Search by project name or path.
The same picker opens from **New thread in…** in the command palette. It lists
recent projects on the current machine with pinned projects first. Type to find
other projects and press Enter to accept the highlighted row.

For a new draft, choose the machine with the machine button beside the folder.
In the picker, **All machines** searches every connected machine. Choosing a project
on another machine moves the draft to it. **Open folder** and **Clone repo** add a project on the
selected machine. Adding needs permission to add projects there, and cloning also needs
source-control write access. With All machines on, they consider every connected machine
that allows the action and ask which one when more than one does. When none does, the button is unavailable and its tooltip says why.
The **?** button lists the picker's keys, including `ctrl+alt+m` to cycle
machines and `ctrl+alt+shift+m` to toggle All machines. The gear button opens the default
folder setting. In the picker under the composer, it can also make the current place this
device's default for new threads.

Type a path such as `~/code/` to browse folders on the selected machine. In All
machines, each machine resolves `~` to its own home. Tab completes a highlighted
folder, Backspace after a path separator goes up, and Enter starts there. A folder
that is not yet a project is added automatically. Your unsent text stays with the
draft when you change its project.

### Start in the default folder

A thread does not need a project. **New thread** and `mod+n` start in the default folder
(`~/code` unless you change it). While the preferred machine is offline, the thread starts
on another connected machine and the line under the composer says why. **Use default place** under the
composer moves a draft back there. On mobile, pick **No project** from the
project list. Before sending, click the folder under the composer to pick a project, **Open
folder** for any folder on that machine, or **Clone repo**; the draft moves there
with what you typed. Pick another machine from the machine menu to move it there.

A new thread shows in the sidebar as soon as you open it. If you leave it without typing
or attaching anything, its row goes away; once you type, it stays as a draft. The empty thread that
Weavewing opens by itself after a start is listed only once you type, attach something or use its terminal.

While you have no threads, the sidebar shows **Start new thread**. If the default folder does not exist or
cannot be used, Weavewing asks once where new threads should work and suggests `~/code`, at the latest when
you send the first message. **Start here** creates the folder and makes it the default on that computer, for
every device you use. Without permission to change that computer's settings, or with a folder it refuses, only
this device keeps the choice. **Choose another folder** lets you pick one. **Open a folder or repository**
starts in one of your own instead.

Set the folder in **Settings → Threads → Default folder for new threads**. Each machine
has its own, and the path is on that machine.
If the folder does not exist, Weavewing uses the `scratch` folder in its data directory.
The start folder must sit outside a Git repository and cannot be your home, `~/.xwing`, or a parent of Weavewing's data folder. Threads share it without
creating a separate visible folder per thread. Sandboxed agents run from a private
thread folder and can read the shared folder. Full-access agents run there directly.
Older threads keep their existing folders. Deleting a thread keeps its files.

File search in the shared start folder lists only its immediate files and folders.
Choose a repository folder to search inside it. Ask the agent to create its own
Xwing environment for code changes and keep throwaway files in `/tmp`.
Sandboxed agents can edit linked worktrees but need approval to commit.

Choose **Change working folder…** from a thread's menu, or **Change folder** in its details, to work somewhere else.
Pick a recent folder, a project, or a linked Xwing environment, or enter a path.
The thread moves to the matching project when the folder belongs to one. Other
folders appear under **No project**, with the current folder name in the sidebar.
The thread keeps its history. Its next turn starts a new agent session in that
folder with the conversation carried over. Finish or stop any work before moving.

When the thread gets another project, its side chats and subagents move along. One with
a folder or worktree of its own keeps working there, and only its project changes. Forks
stay where they are, and so does a subagent that you moved to another project.
If one that moves along is still working, nothing moves until it is finished or stopped.

The thread's views open in the side panel on the right:

- **Marks** holds your bookmark to-dos, personal to-dos and saved bookmarks.
- **Collaboration**: questions, answers, tasks and passages agents flagged for you
  across threads. A snoozed thread's items leave the badge
  and the every-thread lists until it wakes; turn on **Show snoozed threads** in
  the filter to list them. You can then pick a snoozed thread in that filter.
- **Library** holds all that agents made or pointed to in one list, for this thread or for every
  thread: documents with the questions attached to them, files, links, tickets and more.
- **Context** has five tabs. **Thread** holds history and
  handoff controls, usage and the context window. **Brief** edits the thread brief;
  your draft stays in memory when you switch tabs or follow a source. Save it before
  reloading the app. If someone else saves first, compare their revision with your
  draft before saving. Expand **Sources** in Brief to find
  linked goals and tickets, saved artifact versions and questions for that thread.
  Choose a source to inspect it in the workspace where available. **Overrides** lists the rare,
  temporary exceptions that apply to the thread, each with its scope and end
  date. **Add override** makes one with an end; **End now** stops one early.
  Choose what it covers, where it applies and when it ends. For a project or
  the whole environment, confirm the number of threads it reaches. Each agent
  receives the override on its next turn. Select **Send to affected threads
  immediately** to also notify agents during their current turn without
  interrupting them. The form reports the outcome for each running thread.
  An older server may save the override for this thread only and skip immediate
  delivery. The form tells you if that happens.
  An agent can apply, change or end a temporary override without asking you
  first, in its own thread or another thread it can manage. To reach a whole
  project or all projects in the environment, the agent needs permission to
  change environment settings. That requires a running thread in Full access
  and default interaction mode. Work sent through a link paired below Full
  access cannot make those broader changes.
  Only the thread whose agent made the change shows the **Overrides** block
  above the composer. Choose **Acknowledge** there or in **Channels → Alerts** to
  clear the pending notice everywhere. The change stays in **History**, where
  you can still undo it if the revision and end time allow it.
  Most threads have none. Below them, **Permanent guidance** keeps any standing
  instructions and decisions recorded before overrides, with Edit and Withdraw,
  so you can move what still matters to its real home, such as project
  instructions or a ticket, and then withdraw it. The tab also holds their
  history, the thread record and what a new thread receives. What an agent
  proposes waits quietly under **Proposed** there until you confirm it, without
  a count in Collaboration, the thread list or above the composer. **Usage**
  shows context and token use with file reads. **Tools** holds the thread's
  built-in tools, MCP servers and skills, as in the composer's Tools quick look.

The thread's workspace, branch, changes, servers and Xwing environments are in Work's
**Environments** tab, and its related threads in Work's **Activity** tab. Both show the
thread on screen, or the thread Work is locked to, even when a side chat beside it has
focus. A connection that cannot read the work map still opens both tabs for the thread's
own workspace and related threads. **Automations** beside a thread lists the rules that
reach it and offers it an idle work check-in at the top of **Rules**.

Channels, Automations, Calendar, Throughput and Work span threads and open in
the same panel. The left sidebar holds only your threads. A view with several parts shows
each under its own heading; click a heading to collapse that part, and it stays
collapsed on this device. A part loads when you scroll to it. Open the
panel by clicking a view on the right edge of the window. Click that icon again to
close the panel, or click another icon to switch views. The strip takes a small
amount of space beside the tiles. **Toggle side panel** in the title bar or command
palette hides the strip and closes any open view. Press `Cmd+Shift+B` on macOS
or `Ctrl+Alt+Shift+B` on Windows and Linux to do the same. Toggle it again to show
the strip. On narrow screens the toggle opens the panel directly, with a view
picker in its header.

`Cmd+Alt+I` on macOS or `Ctrl+Alt+I` on Windows and Linux opens the last thread
view you used, or closes the panel when a thread view is showing. The panel
floats over the chat above the composer and shows the
selected thread. Choose **Dock panel** in its header to give the panel its own space.
Choose **Overlay panel** to float it over the chat again. The panel remembers your choice. It closes when you press Escape, click outside it or switch
threads. **Pin** keeps it open while you move between threads, and its views
follow the thread you select. **Lock to thread** keeps showing one thread while
you select others; the panel names the locked thread, and unlocking returns it to
following. **Marks** in a conversation's title menu shows that conversation;
when the panel follows another thread, such as a focused side chat, it locks to the
conversation and names it. **Automations** opened from a thread lists that thread's
automations; remove the **This thread** chip to list them all. Drag the panel's left edge to resize it; double-click the edge to
reset it. On narrow screens the panel opens over the conversation.

The default strip sorts its tools into three groups, set apart by dividers: **Attention** holds Channels, Collaboration and Marks; **Workspace** holds Work, Library and Context; **Utilities** holds Calendar, Automations, Throughput and Usage. Choose **Show view names** to see the group names; with icons only, hover a divider for its name. Groups you have renamed, reordered or added stay as you left them, and **Reset** in Tool settings returns to these groups.

Choose **Show view names** at the bottom of the strip to label each icon; the
strip widens and remembers it. **Hide view names** returns to icons.
Open **Side panel settings** at the bottom of the strip to open any view.
Choose **Hide a view** to remove an icon, or **Show** under **Hidden views**
to put it back. Shortcuts and links still open hidden views. At least one
thread view stays on the strip. The strip shows counts and attention marks
for views with updates, and settings shows a dot when a hidden view needs
attention. The browser remembers which views you hide and whether the strip
is visible.

The docked panel covers the right edge of the chat, but the composer and the
cards you act on, such as questions, decisions and approvals, stay clear of it
and wrap to fit. Message text keeps its width and runs under the panel.

To keep a view open without the panel covering the chat, make it a tile: choose
**Open as tile** in the panel's header, or drag its icon from the strip
onto a tile. Dropping on a tile's edge splits it; dropping on its tab strip adds
a tab. A thread view in a tile keeps showing that thread. When you move a view
from a panel locked to another thread, its tab names that thread, as in
"Links · Release notes". To send a view back, choose **Move to side panel** from
the tile's actions menu. A narrow tile shows a view's compact layout with
**Open full size**, which maximizes the tile. The **Workspace settings** button
at the foot of the side panel's view strip, and the command palette, save,
apply, replace or manage tile layouts and choose where links and previews open.
Links open in Tile 2 by default; when the thread has no second tile, one opens
to the right of the chat. **Settings > Browser > Open in tile** changes that.

A link to another thread goes to that thread, as choosing it in the sidebar does, and Back
returns you. That holds wherever the link is: in a message, Marks, the Workmap, a feed or an
alert. The subagents, delegated tasks and side chats of the thread on screen open in a tile
beside it instead. To put any other thread beside the chat, hold Alt (Option on a Mac) and click
its link, or choose **Open next to this chat** in the link's right-click menu.

Saved tile layouts keep views of the thread itself and global views; a view
locked to another thread is left out.

Tools open only beside the conversation, in the side panel or a tile, never as a page in its
place. For more room, **Maximize side panel** expands any view below the title bar, and **Open as
tile** moves it into the workspace. In the command palette, **Work** opens the side panel, and
**Workmap**, **Activity**, **Pull requests** and, where it is on, **Bitwing** open their tabs there. A pull request link opened
outside any thread opens in Work's **Pull requests** tab. Older links to a tool's page, such as
`/view/calendar`, `/view/bitwing`, `/pull-requests` or an arc's page, open that tool in the
side panel and keep the thread you were on; Arc and Bitwing links open their Work tab, and
saved tiles and layouts of either reopen as that Work tab.

While the left sidebar is hidden, its toggle shows when something needs you, such as
an unanswered question or an unread alert.

### Channels

**Channels** brings the reports of your scripts, automations and agents together with alerts, from
all connected computers you can access. It opens with **All**, one conversation of every channel in
the order things happened. Choose a channel above the messages, or at the side when the page is wide,
to see only that one. Channels with news come first. When two computers have a channel of the same
name, the computer's name stands behind it.

A channel with news opens at the line **New**, above the first message you have not read. **Jump to
newest** goes to the end and marks nothing as read. A line there says how many unread messages are
above, and a click on it leads back to **New**. **Mark all as read** stands beside it, at **New** and in the
**…** menu. A blue dot marks a message you have not read. It fades once you have had that message on
screen for a moment, in the window you work in; **Settings → Mark as read** can leave that to you.
Your other devices show the same.

**Mark as unread** brings a message's dot back for later. It stays while you go on reading, and also
when you leave and come back within a few seconds. Once you have closed Channels or had its window out
of sight for longer than that, the message counts like any other: it is read when you see it again.
Marked on another device while Channels is open here, it waits the same way. **Mark all as read**
clears it too. The mobile app does not show it yet, but leaves it alone.

**Everything**, **Unread**, **To do** and **Saved** choose what shows, and with Alerts open also
**Waiting for you** and **Snoozed**. Where older messages of a channel are not loaded, a line in **All** says so and
loads them. A message you began to write stays with its channel, and an answer with its message.

Point at a message, or tap it, for its buttons: mark it as read or unread, save it, take it as a to-do,
answer, and **…** for the rest, such as snoozing an alert or opening the sender's thread. Each
message says how long ago it came; point at that for the exact time. A to-do's button becomes
**Done**. Saved messages and to-dos are [Marks](#marks) too, so **All** in Marks lists them under their
channel, and they stay when the channel deletes old messages. A to-do that is done goes with the
others. Only the app shows what you read, saved or took as a to-do: no agent sees it, and neither does the `weavewing` command. A computer with an older version has neither **Mark as unread** nor to-dos.

Type in the search field to find messages. **Show only these** and **Hide these** keep a word, and
you can add more. Enter keeps the word too, and a **-** before it hides what it finds.

**Catch up** goes through the channels with news, one card each. In a narrow panel its button shows only a symbol,
and some of a message's buttons are in its **…** menu. Swipe right or press → to mark a
channel as read, also the messages the card has no room for, and swipe left or press ← to keep it
unread. **Undo** or Z takes a step back, and
nothing is saved before you go **Back**.

An alert stays in the list when you have dealt with it, with a small label. **Acknowledge** and
snoozing apply only to that alert on its computer. Reading an alert does not acknowledge it.

While a computer is offline, the phone app's Channels button keeps the color of its last known
alerts, and **Channels** says how many were waiting when the connection was lost. To read them,
reconnect.

On the phone, a channel opens at its first unread post, and a post counts as read once it was on
screen. Posts you scroll past quickly count too. **Mark all read** stands over the posts while more
unread ones wait, and goes to the newest. It never acknowledges a post and stops before a snoozed
alert. A post or answer you wrote that was not sent stays on the phone. Its channel says
**Not sent**, and while the computer is offline the text has its own row in **Channels**. It is never
sent by itself.

The gear opens the settings: every channel at the left, and what the chosen one can do at the right.
Choose **New channel** there or in the **…** menu to add one where you have permission.

A channel's settings say what counts at the Channels button:

- **All messages**: every new message.
- **Only what is for me**: answers to you, failures and warnings. Other messages show in the list.

**Desktop notifications** adds a pop-up for whatever counts. In a channel with **Must acknowledge**,
messages that wait for you always count too, unless you mute it. Alerts has its own two settings:
**Raise the bell** for the button, and which alerts pop up.

In a channel you set up before this choice, everything that counted still counts. One that showed
messages only in the list now counts failures and warnings too, or all messages if it notified for
every one. One that notified for failures and warnings now also notifies you of answers to you.
Messages that must be acknowledged count even where **Raise the bell** was off.

To silence a channel, open **Mute** in its settings, right-click the channel, or search the command
palette for "mute". On the phone, touch and hold the channel, or open its **…** menu. A muted channel
shows no number at the Channels button, for new answers either. An urgent alert that is still open
stays in the banner on the desktop; the channel's own banner setting turns that off. Afterwards the
channel shows what it showed before, and posts from the muted time are unread without notifying you.

Write in the field below a channel to post in it. **Answer** writes to one message. An answer stands
in the conversation at its own time, with a line of what it answers. A message can hold up to 100, and
alerts take none. An answer reaches an agent only through a thread that listens to the channel.

When someone else answers a message you wrote or answered, the channel's number and the Channels
button show it as new, whatever counts there otherwise. A muted channel stays
silent. The answer stops being new, on all your devices, once it was on your screen or you chose
**Mark all as read**. On desktop you also get a notification if the channel's **Desktop notifications** are
on and the answered message is among its ten newest.

To have a thread listen, open the channel's settings and choose one under **Who listens here?**. A channel
has at most one, on the same machine. Then choose what it hears:

- **Only @name**: posts and answers that contain your name with an @, such as `@sam`. Set the name
  there or under **Settings → Threads → Your name in channels**. Only the whole name counts, and not
  inside code, a quote or a link. Other posts don't start the thread, so they cost nothing.
  Without a name the thread hears nothing, and both settings say so.
- **Every message**: all new posts, and any answer with your name.

Either way it also hears what the same sender answers later under a post it heard. The thread answers
under the post or passes it to another thread, and a line under the post says who took it. Nothing
else the thread writes reaches the channel.

After 10 messages without you, the thread pauses and the channel says so. A thread that listens to
several channels also pauses in all of them after 20 messages without you in any. New messages wait:
choose **Let it go on**, or write in the channel, and the thread gets them, up to 20 in one run. The
phone app shows the pause too, with the same choice if the phone may make changes.

Not every message may wake the thread:

- **From outside**: posts through other people's sign-ins or from linked machines, and any answer under
  such a post, wake it only if you switch on **Let messages from outside wake it** in the channel's
  settings. Only someone who may manage this machine's access can. Whoever posts can then start work in that
  thread, which can do whatever its permissions allow. Choosing another thread switches it off again.
- **From your own agents**: an agent wakes the thread only if it could also message it directly. When
  the thread's permissions are wider than the agent's, the post says that it didn't wake it.

These messages stay in the channel like any other.

While the thread is working, messages wait in the channel and reach it when its turn ends. When its
folder could not be set up, they wait until it has one, and the channel says so with a link to the
thread. Switching messages from outside off, or deleting the channel, also drops the ones that wait.

A post or answer shows **Outside** when it came through a sign-in or from work that a sign-in or a
linked machine started, whatever name it goes by. Posts from before Weavewing kept this show no mark.

The listener is a [task](./project-settings.md) named after the channel in **Automations**, where you can
change its prompt and its hourly limit. Agents can't change, run or delete it, or
delete the project of its thread.

Your own agents can post a [page](./html-renders.md) instead of text, such as a chart or a table.
**Show all** opens a tall one. The post keeps a text version, which search, notifications and the
Android app show. A page in a post runs no script and loads nothing from the internet. Its links ask before
they open, and parts that unfold still do. An interactive page belongs in a thread.

Automations alert after two consecutive failed runs. Each failure episode
raises one alert.

An urgent alert comes up as a large banner that floats over the app and moves nothing. The banner
says what happened, for how long, who wrote it, which agent is on it and what you have to do. A
repeat from the same sender updates the banner instead of adding another. When several alerts are
open, the one that needs you stands in front, and **1 more** opens the list.

Once you have seen the banner, it shrinks to a small label in the title bar, such as **A deploy
failed · 6 min**. That happens when you close or open it, acknowledge the alert, or click or type
elsewhere after the banner has been in view for two seconds. It never shrinks by itself. The label
stays until the problem is over; click it to see the banner again. In a narrow window it shows only
a siren, and several open alerts share one label with their number. A new alert comes up large,
and so does an old one when you are newly needed or the agent on it stops. A desktop
notification comes only when the alert opens, when somebody says that you have to do something, or
when the agent on it fails, and only within the channel's hourly limit. An alert that has a banner
shows no pop-up in the app beside it.

The banner and its label show above Settings, dialogs, the command palette and the drop-down terminal.
What you type there goes on undisturbed. Press `F6` to go from an open window to the alert (`mod+F6`
in a terminal), and `Escape` to go back. **Open** closes Settings, Usage or the command palette to show the channel. Another dialog stays
open, so nothing you typed is lost, and the channel is there once you close it.

Once you have acknowledged an alert, no agent works on it and nobody has reported on it for 12
hours, the next report counts as a new failure: it gets its own post and calls you again. The same
goes for a failure that comes back after the last one was over. After a week without news such an
alert ends by itself, without a green banner.

A green banner says that it is over; it goes once you have seen it, in the same way, or an hour
after you were first there.

Only the alert's sender and the agent that took it on can say that it is over. You can too: choose
**Mark as over** on the alert. Whether an agent is still on it comes from its thread, not
from what it says. One sender can have ten alerts open that you have not acknowledged; its
further alerts still arrive in the channel. All scripts on one computer count as one sender. A channel
keeps the post of an alert until it is over.

Each channel's settings choose its banner: off, compact or large, red or neutral, and whether it goes
before other channels. Alerts starts with a large red one and every other channel with none. In another
channel with a banner, a post with the outcome `fail` opens an alert, and the next `ok` post from the
same sender about the same link, or with the same title, ends it.

On narrow screens, open **Waiting on you** in the thread list to see threads
that need a reply, the ones that have stopped for you first. Snoozed threads stay out of the count until they wake.
Choose **Show snoozed threads** to see them sooner.

On mobile, a thread with open questions opens at the first one. When you send your answers or
close the questions, you're back at the list. If an answer is in your message but not sent, you stay in
the thread so you can send it. After you approve or decline a request, you're back at the list too, unless
the agent waits for something else in that thread. With only one thread waiting, **Waiting on you** opens its questions directly.

### Throughput

**Throughput** shows whether the machine running this server is overloaded and by
what, using data that already exists. It reads the server of the thread it sits
beside, or your primary server. With more than one server connected, it names that
server by its label in the environment switcher. It loads when you open it, when you
press **Refresh** (at most every few seconds), and once a minute while it is on
screen. A hidden tab or a closed view holds no request, and hiding one cancels a
request in flight. Each section and each number from another source names its
source and how old it is, and a number that was already old when the server answered
is marked stale. A section whose source is missing, unreadable or too slow says
**Not measured** and why, and never shows a zero in its place.

- **Headline**: the one-minute load against the machine's cores, and Sparkwing's own
  estimate of the share of CPU outside the scheduler when it has one. A load below
  the core count says nothing about whether jobs wait for admission.
- **Machine**: the one-minute load and busy cores, both from the operating system;
  busy cores are this server's own one-second sample.
- **Scheduler**: from Sparkwing's queue (`sparkwing queue list`). **Outside the
  scheduler** is Sparkwing's estimate: the CPU it measured outside admitted jobs,
  divided by that plus the CPU admitted jobs used, dated when Sparkwing measured it.
  It reads not measured until Sparkwing has sampled every admitted job and
  attributed external CPU cleanly. **Used by
  admitted jobs** is their CPU when last sampled, **Reserved by leases** the cores
  their leases hold, and **Waiting** the jobs that asked for cores and wait for
  admission. The controller's status is checked right before the queue is read,
  because asking a stopped controller's queue would start it.
- **Admitted jobs**: from Sparkwing's admission journal (`sparkwing daemon events`)
  for the last 24 hours, read at most once a minute: how many jobs it admitted, the
  median and 90th-percentile wait of those that reported one, how many waited over 5
  minutes and what share of jobs reporting a wait that is (marked when over 10%), and the run
  time from admission to the lease's release. These are jobs, not runs or changes.
  A cut-off or malformed journal reads as not measured, and when the journal holds
  more records than one read takes the section says how many hours it covers.
- **Landings**: every time this checkout's Git recorded a new position for the
  project's default branch as it stands on the remote (the remote-tracking branch,
  such as `origin/main`), per hour for 24 hours and per day for 14 days. Git records
  a push from this checkout when it happens and a landing pushed elsewhere only when
  this checkout fetches; one fetch can hold several landings, so the count can be
  low. Other records, such as a manual move, are counted as other. Weavewing does not
  fetch to fill it in. Periods before the checkout's record begins read as not
  measured, and the hour holding its first entry is partial.
- **Scheduler's controller**: Sparkwing's controller process's CPU over one second
  (Linux only); **Dispatch**, how many jobs it admitted per minute over the last 15
  minutes from the same journal read, beside the jobs waiting for admission; and its
  API latency, mean and 90th percentile, over the last 15 minutes of its request log,
  read at most every 30 seconds and at most 8 MiB from the end of the log. When
  those 8 MiB cover less than 15 minutes, the tile says which span it covers. The
  24-hour latency is not measured, because a day of the log is far more than one
  read may take. Latency reads not measured when the log holds no request records in
  the window, when its format is not recognized, or when the local clock changed its
  UTC offset within the window.

Load history and other machines are not in this version. The view needs the
**diagnostics:read** permission. The desktop app and browsers or phones paired with
standard access have it; a pairing link limited to reading threads or to an agent
access level does not. On such a connection Throughput is left out of the strip, the
view menu and the command palette, a restored panel opens Context instead, and a
restored tile says the view is not available.

### Work

**Work** brings together **Workmap**, **Arc**, **Environments**, **Activity**, **Pull requests**
and **Bitwing**. The side panel and
each Work tile remember their own tab, and a Work tile is named for its tab. **Open as
tile** opens the side panel's tab as its own tile beside any other Work tiles, or selects
the tile already showing it. A tab this connection may not read is disabled. **Arc**
shows only while arcs are turned on, and **Bitwing** only where this connection may
read Bitwing and it is turned on under **Settings > Tools**. In a narrow panel the tabs use
short names and wrap onto a second row.

In **Work → Workmap**, expand an arc and a goal to see its checks and
agent activity. Choose **Open in Workmap** from a thread to locate it on the
canvas. Switch to **List** to follow threads and what they are waiting for.

Choose **Add check** for a single item, or start an empty checklist with code
or security checks. Work in any order. For example, add a second landing for
another repository and leave verification open until someone tests both
changes together. A check records a report. Passing a check or landing a
change leaves the goal open. On an empty list, **Customize starters** lets
you reorder, rename, add or remove steps and turn either starter off.
Preferences apply to this project and environment in this app or browser.
Changing the defaults leaves existing goals alone.

Select a review and choose **Edit details** to record its outcome, findings,
revision, evidence link and related decisions. Waiving a check requires a
reason. The arc lead or a member of the goal can report a pass or
failure on a pending step you added. Agents cannot waive your checks.

If a reviewer could not reach a verdict, select the pending code or security
review and choose **Record inconclusive attempt**. Add the revision in
**Edit details** first if it is missing. Explain what prevented a verdict.
The check stays pending. A later verdict replaces the current attempt
summary and keeps the earlier attempt in history.

Use **Attach test report** to record what ran, which revision it tested and
how the assertions relate to the requirement. A test that formats dates can
pass without checking whether an export hides restricted columns. Mark that
result **Unrelated** and leave verification open. Workmap labels these
reports as reported evidence and flags a different tested commit as stale.
**Replace test report** keeps the previous report in history.

**History and token usage** shows how a check changed. When an agent recorded
a version, **Recording turn** opens the exchange where it recorded the result.
Token counts cover that run, which might be only part of the review.
**Withdraw check** removes a step from the active list. Expand **Withdrawn
checks** to inspect its history or restore it.

An arc is an outcome with any number of threads. One agent can carry several arcs, and a thread
needs no arc.

**Work → Arc** lists every arc under the same heading as in the sidebar. Choose one to unfold its
unfinished goals and read how it is going. Choose it again to fold it. Goals keep their recorded order
when their status changes, and the finished ones wait behind a line that counts them. A goal that needs
you shows its question under its name, with a count of any others, or what its agent says it needs. A
blocked or paused goal shows why, and one with a failed check names the check in red.

A question stays in the list until it is answered, also on a finished goal and in a closed arc. A plus
sign after an arc's number means that there may be more, because a thread there cannot be read.
Closing an arc that has unfinished goals or open questions says how many and asks first.

Beside the list, an arc shows its aim, how many goals are done and the last five changes. What is asked
for the arc itself or by one of its threads, and belongs to no goal, shows there too. **More** holds its
threads, decisions, documents, tracker links, related arcs and history, and you add goals beside it.
In the lists and on a lane's card, choose the amber line under a goal to go straight to what it waits for:
its question, approval or task. When several things wait, it opens the first and counts the rest.
Choose a goal to open it instead. **Answer** opens the question in its thread's chat, with the arc still
beside it where both fit. If the chat does not hold the question, it opens in the side panel. Your browser's
Back button returns to the goal.

In a narrow panel, a small window or a phone's browser, the list and what you choose are separate
screens. There, an open arc sums itself up in a few lines above its goals. Choose those lines for the
full summary, which then starts with what needs you and what is blocked. **All arcs** and Back return to the list. In a wide view, Back returns to what you last
opened. A tile keeps its own place, so Back changes only the side panel. Weavewing remembers the open
arc and goal when you reload.

Search looks through all arcs and goals. It also finds goals by the words for their status, such as "needs
you", "blocked" or "done". The menu beside it lists only the goals that need you, are being worked on or are
finished. Press Enter or the down arrow to go to the first result, and
Escape to clear the search. In the list, use the up and down arrow keys to move, right and left to
unfold and fold, Enter to open and Escape to return to the list.

When you are connected to several computers, each arc names its own. Arcs on a computer that is
offline are not listed, and an open one says that it shows once the computer is back.

In the phone app, open **Goals** in a thread to read its arcs' goals. It has no arc page.

**Goals** above the composer lists goals beside the conversation. **By arc**
shows goal counts and current activity before you expand a row. **Recent goals**
lists goals across arcs with the most recently updated first. Choose
**This thread** to limit the list to arcs this thread leads, belongs to
or watches. **Needs you** leaves the goals that wait for you, **Working** shows current activity and
**Finished** shows closed work.

A helper given a goal joins that goal, and its arc shows it there. The helper's title bar names that arc. A helper without a goal joins
its parent's arc when the parent is in only one open arc, and otherwise none. A fork does the same,
except that forking on web or desktop uses the thread's main arc. You can add a thread to an arc
yourself at any time.

Open a goal to see its page. Under its name is what the goal is for: something wanted, which may not
exist yet. **Now** says how it stands, with the age of that status, and which thread works on it, or why
it is paused or blocked. Helpers its threads started count too. When a thread is on a computer that is
offline, it says that the thread's state is unknown. **You** shows only while something waits for you.
Approvals come first, and **Review** opens the approval itself. Questions follow, newest first, with
any that stop their thread ahead of the rest. A failed check is named under **Now**, and **Evidence** counts
the failed ones in red. Each question shows the answer its agent suggests. Choose **Edit**
in the goal's menu to change what it is for or its status.

**Start work** opens a new message in the arc's project with the goal attached. Change the request as you
like and press Send. Nothing starts before that, and the new thread then joins the goal. If you leave the
message unsent, **Start work** brings you back to it. While an agent works on the goal, the button reads
**Start another thread**. A finished or dropped goal has no such button until you **Reopen** it.

**Phases** lists what happened, newest first: designing, building, reviews, tests, landings, releases,
installs, and what you answered or decided. Weavewing works the phases out from the turns of the goal's
threads, so nobody sets a current phase, and several can run at once. A review and a test at the same
time are one phase. The symbols beside a phase are the threads that worked on it. Choose one to open its
thread. Open a phase to see each thread that worked on it, with its model, how its own part ended, how
long it took and what it said. Below are the phase's pictures, changes and documents. When an agent reported no result, the phase shows its thread's title and the start of its
last message, and claims nothing more. A thread counts for the time it was linked to the goal, and one that helps
with several goals counts only by the turns that recorded something on this one. **You** marks your own
answers and decisions. What an agent wrote down about you says **Reported by an agent**. When it named the
message you wrote or the question you answered, the goal shows your message or answer beside its record, as the
chat shows it, with a link to it. Compare the two to spot a wrong record. Otherwise the decision says that no
message is named, or that the source isn't from you or can't be checked. The page starts
with the 20 newest phases, and a button under them reads earlier ones.

Agents can plan a goal's phases once you turn on **Settings → Labs → Planned phases**. It is off by
default and set for each computer. Ask for a plan, or have a skill's text ask for one, such as "Plan these
phases on the goal: research, prototype, build, skeptical review". The plan stands in one dashed row above
the phases, as **Planned: Research, then Prototype**, and as a dashed label on the goal's card in the lanes.
It has no symbols or times, because nothing in it has happened, and it never moves the goal to another lane.
A phase leaves the plan only when a result with its kind and name is recorded after the plan was made. A review that finds
problems counts, because it took place. A build or landing that failed or is partly done stays planned. A
phase an agent skips shows among the phases with the reason. If a goal is done and part of its plan has no
result, its page says **Planned, but no result was recorded**. The goal keeps its own copy of the plan, so
changing or removing the skill changes nothing on it. Turning the setting off hides plans and keeps them.
A plan has at most eight phases. **Clear plan** in the goal's menu removes it. Agents then cannot plan the
goal again unless you ask for it, which they report themselves. **Every change** shows who set or cleared a
plan, what it was before, and when an agent says that you asked for it. A plan stays behind when its goal is handed off to another
computer, but that you cleared one goes along, and a server from before plans existed drops one when it changes the goal.

A review or a test lists its findings. A finding is **Not fixed yet**, **Fixed** or **Left out on
purpose**. You don't mark them yourself. The agent that fixes a finding names it in its own result, and
the finding then links to the phase that fixed it. A later review can say that it is not fixed after
all. The phase's own words stay as they were written. A failed review turns green when nothing it found
is left to fix, but a failed test only when it passes. When several agents checked together, one
agent's pass never hides another's failure. If the goal is done and nobody named a finding, it says **Not recorded as fixed**.

A review lists its new findings first, then what earlier reviews had found. A fix is **checked again**
only when a reviewer whose turn began after the fix said so. Until then it has a grey tick, because only the agent that made it says that
it works. A review from before reviewers were asked about this shows only its own findings.

An agent can offer you a **review** when only your eye can judge something, such as how a page reads. A
purple eye marks the goal, and its arc in the sidebar, with a number for more than one; press it to open them.
A review never waits for you: the work goes on,
and the goal does not count as needing you. Under **You**, choose **Review** to open it, or **No need** to
dismiss it. An opened review shows its question, the pictures, and what the agent says is proven and what
is not. Press a picture to see it large. Answer **Looks good**, or choose **Something is off**, press the
picture to set numbered pins, and write what is wrong. The agent gets your words exactly as you wrote them.
It is not told about **No need**. The rest of the arc's reviews follow one another, and the arrows go back
and forward between them. If the agent's thread is closed before it hears your answer, the answer goes to whoever
works on the goal, or waits until somebody does or the thread is opened again. If a document changed or was removed
between the offer and your answer, the agent is told that too.

You can close a review and come back: what you wrote stays until you answer or reload the page. If the review
ends elsewhere while you have it open, it says so, and **Copy my notes** keeps what you wrote.

The same review does not come back after you answered it, not from another agent or under another file name.
It takes something new to look at, such as a changed picture or document, or a result with another outcome.
Only you can answer a review. Answered and withdrawn ones stay under **Decisions**, also when the goal is done.

**Evidence** is a timeline of the results and pictures from the phases, newest first, above the goal's
checks. Nothing leaves it. An agent can name what a piece of evidence shows, such as "Phone screens".
Newer evidence with that name moves the older piece from **Latest** to **Earlier**, which says when it was
replaced. Evidence without a name stays under **Latest** until a later turn reports a build that did not fail. Then it moves
to **Earlier** and says that it is from before the latest build. Choose a picture to see it large. Weavewing keeps a copy of a picture when an agent in Full access mode reports
it, so it stays after the agent's folder is gone. Other pictures are read from the agent's computer and
say so when they are no longer there. In Workmap, an opened goal shows **Now** and **You** above its
checks, because you record and edit the checks there.

An agent can say which other goal a blocked goal waits for. When that goal is done, the blocked goal
becomes active again and the threads working on it start with one message. If the other goal is
dropped or deleted, they are told and the goal stays blocked. When a goal waits for something outside
Weavewing, ask an agent to report that it happened, and the goal's threads start the same way.

A thread can watch a goal or a whole arc. It then starts with one message when a goal there needs
you, is blocked, unblocked, paused, resumed, done or dropped, when a landing, release or install is
reported, including one that failed, and when a decision is recorded. Edited notes, finished turns
and passing checks never start it. Each message starts a turn, which uses the thread's model, so ask
for fewer events when fewer matter: "wake me once when this is installed" starts it for the install
and for any failed attempt before it. A busy thread gets everything that changed in one message after
its turn, and a snoozed one when its snooze ends.

At most five threads run at once because of updates, not counting any that wait for you. Updates start
at most 30 turns an hour and 200 in 24 hours. The
rest wait and go out together, and an alert names the limit and when updates go out again. When updates keep
starting a thread and nobody writes to it, each start also waits longer, up to an hour. Your next
message there brings the short wait back.

A watch ends when its goal is dropped, or seven days after it is done. An agent can make only itself
watch. Watching links from before this change stay in place and start nothing until an agent watches
again.

**Decisions**, **Threads** and **Documents** hold the rest. Documents also lists the files and
artifacts that phases named, and the goal's tickets. **Flagged** joins the tabs when an agent has flagged
a passage for you. When the goal was last confirmed shows under its phases. On a phone, a goal shows its
answers and checks, and **More** holds its note, decisions, history and threads.

Ask an agent to reorganize this for you. It can rename or close an arc, move a
goal and its subgoals to another arc, and create a folder to put arcs under.
Checks, decisions, documents and helpers move with a goal. Its earlier history, including
evidence for past completions, stays with the arc it left. The history shows which
thread moved it, and you can ask an agent to move it back. Only you can delete a folder.

Search also checks current goal notes, status reasons, ticket links, linked
thread titles and current decisions. It skips withdrawn choices and earlier
versions. Open the goal to inspect its history.

To share a design with the agents working on it, open a goal's **Documents**, or an
arc's **More → Documents**. Choose **Add document** and enter the Markdown
file’s path relative to the home project, such as `docs/design.md`, or enter an
absolute or `~/` path on the machine hosting the environment. The form shows
which scope applies. External attachments require filesystem read and orchestration
operate access and display the filename while keeping the host path private.

A new link starts as a reference. Choose **Manage → Pin full text** to give the
document priority when context is restored. It still has to fit. Pausing the
work suspends automatic loading through that link. Detaching it keeps the file.
External links can be added to open arcs and goals, including paused work.
Use a local Markdown file on a supported Linux filesystem or on macOS.
Only Codex can attach external files through agent tools or load them
automatically. With the standard settings, both require **Full access**.
On Linux, an explicit sandbox policy can also allow reads from specific
folders. On macOS, full filesystem read access is required. Other providers
skip external links when restoring context.

On a supported Linux server, choose **New design document**, enter a new Markdown
filename such as `Design.md`, and choose **Create**. Your connection needs both
`filesystem:write` and `terminal:operate` on the hosting environment. The default folder is
`~/.weave/documents` on that server, or `documents` under a custom Weavewing home.
To change it, use **Settings → Threads → Design documents**.

On a Mac running its own Weavewing server, **New design document** opens
the Save dialog. Choose a new filename ending in `.md`. Set the starting folder
in **Settings → Threads → Design documents**.

On either platform, attach the saved file separately. Choose **Add document**
and enter the path shown after saving.

Choose **Every change** under a goal's phases for its status changes with their reasons, its finished
checks and its finished parts, and for who changed the goal and when.
Open **Change details** to compare notes, assignments or ticket links. Choose
a thread name to inspect the conversation beside your chat.

For changes recorded by an agent, **Recording turn** opens the message
that started that turn. The decision or result may come later in the
conversation. This link also appears on completion reports and evidence
entries when the server recorded the turn and you can access the thread.
**Decision source** opens the question or message the recorder cited for
a choice. It can be in a different conversation from the recording turn.
Use the thread name when a direct link is unavailable.

Open a goal's **Decisions** to record a choice and the reason for it. You can also
note an alternative and when to reconsider. The person or agent credited
with a choice can differ from the one who recorded it. Choosing **Edit**,
**Withdraw** or **Restore** keeps previous versions in **Every change**.
If someone else changes the same decision, review the latest version before
saving your draft. On a phone you can read current decisions.

When an agent marks a goal done while a linked Bitwing ticket is still open, Weavewing reminds the
agent to close the ticket or ask you. A ticket that several goals link comes up when the last of them is
done. Weavewing never closes a ticket itself.

**Completion report**, under **Evidence**, preserves the goal's note from the moment the goal was
marked done. **Recorded facts** shows who marked it done, when, and which
tickets were linked then. **Decisions at completion** shows the choices in
force at that point. A later edit to the goal leaves that report intact.
If a reopened goal finishes again, use **Earlier** and **Newer** to compare
reports. Earlier reports show the completion time above the text.
**Search older history** looks farther back when the next result is outside
the loaded history. **Copy report** copies the report you are viewing.

Open **Evidence** under the report you want to update. Choose **Add evidence**
and enter a summary. Under **Details (optional)** you can specify the kind of
work, result, revision, destination and a source link. For example, record
a release and an installation separately so readers can tell which build
reached which machine.

Open **Running builds** to see what each connected server reports now.
Choose a reported revision to compare it with the running builds. A full
40-character commit can match exactly. A shorter hash (at least seven
characters) can only match a prefix. A different commit might still include
the change. Offline servers show no cached build. This live comparison
doesn’t change the evidence or confirm which app is installed on your device.

Each entry shows who reported it and when. **Correct entry** adds a dated
correction and keeps the original. Reopening a goal and finishing it again
starts a separate list. Evidence is optional. A reported result or link
alone does not independently verify delivery.

The **Bitwing** tab shows the Bitwing tickets on the environment's computer: the tickets the
thread links or mentions, the group tree, search across every ticket, and each ticket's
description and comments. It is read-only; change tickets with the `bitwing` CLI.

The **Environments** tab shows the current thread’s environment and
folder, editor and project scripts, branch, pull requests, changes, running servers and
Xwing environments. Below that it tracks every piece of work in flight across connected environments by its
Xwing environment, repository, and branch (with a fallback to native Git worktrees and
feature branches when Xwing is not installed). Stages (**Briefed**, **Implementing**,
**In review**, **Fixing**, **Ready to land**, **Batch and verify**, and **Landed**) are
derived deterministically on each server from Xwing state and events, Git status, command
executions, and active or finished delegates, and refresh every 30 seconds while visible.
Pull requests and tickets attached to touched Xwing environments also appear on each
piece and in the thread's **Library**.

The **Activity** tab follows the thread beside the panel and starts with the threads it
delegated to, forked from or opened as side chats. While Arc, Environments, Activity or
Bitwing is selected, **Lock to thread** keeps them on one thread, as in the thread views.
On the other tabs the panel says **Arc, Environments and Activity are locked to** that
thread, naming Bitwing too where it is on, and **Unlock from thread** still works. When the
thread has a piece on the map, the tab also shows its stage, gate status and pull
requests. Select **Runs** on a map
card to open Activity on its lead thread. Activity shows when the thread, its delegates and
side chats ran on a shared clock. Search by thread name, role or model to see where a long
task spent its time and what ran in parallel. Hover a bar for its duration and how long it
waited to start, or click it to open that thread. Use **Time window** on a long timeline to
zoom in. Activity covers child threads in the same environment.

The **Pull requests** tab lists open pull requests across your projects with their checks
and reviews.

### Keep checking a finished goal

Weavewing can check that a finished goal still holds. Open the goal, choose **Keep checking…** and say
in one sentence what must stay true. An agent then looks at once, and after that once a day until the
end date, three months by default. **More options** sets that date, where the agent looks and one extra
folder it may read, such as nightly test results. Only you can start, change or stop this, and it needs
the Codex provider. Each look uses your Codex allowance.

The agent can read the project, its Git history, Weavewing's own log and that folder. It cannot change
anything, and nobody can message it. The goal page says when it last held, and **Details** shows what the
agent read and how the last days went. **Check now** looks again without waiting for the next day.

A goal turns red only when a second agent, about an hour later, tries to disprove the first and cannot.
The goal then shows as **No longer holds**, counts as open instead of done, and no longer waits behind the
finished ones. The channels that hear of finished goals get a post. **Start a thread to fix it** prepares a message in a new
thread of that goal. What the agent found goes along on the goal's chip, marked as that agent's words and not
yours. If you continue that thread on another computer, the finding stays behind with the goal. Nothing
is sent until you send it.

If the agent is mistaken, choose **False alarm…** and say why; the next looks read your reason. After two
false alarms the check stops until you start it again. While the goal is open again, the check waits.
**Stop checking…** also ends an agent that is looking.

An agent that cannot tell never turns a goal red. The page says so from the first day, with the reason,
such as Codex being turned off or the project's folder having moved. After three such days in a row the
channels hear of it too, without an alarm.

The phone app shows a goal that no longer holds with the reason, and offers **Check now** and **False
alarm…**. Start, change and stop the check on web or desktop.

### Library

On web and desktop, open **Library** from the toolbar or the command palette.
It is one list, newest first: documents, pictures, files, links, pull requests,
tickets and related threads. It opens on **This thread**. **All threads** searches every thread on every
connected computer, and **Find something an agent made** in the command palette opens it that way. When
nothing in this thread matches your words, the list offers what the other threads have. When something does, a
line at the end says how many more there are in all threads, or offers to search them when it can't tell yet.
A click shows them.

The menu beside the switch picks kinds and counts them. To see only Slack, Notion, Linear or GitHub links,
type the name. Documents are also found by their text and their thread's name; the rest by name, path or
address. A line at the top says how many questions in documents wait for you. Choose it to see only those
documents. **Library options** changes the order, limits the list to a time range,
copies the title and address of all results shown, looks for new things and switches times to UTC. A line above the list says when a
time range hides something.

A row says where a thing is by its site, repository or folder, and its tooltip has the whole address or path.
With **All threads**, a narrow panel shows the thread instead; widen it to see both.
It also says how a pull request or ticket stands, which lines of a file are meant, and what the agent wrote
about a link. Choose **2 mentions** to see who mentioned it, where and when, and choose a line number there
to open the file at that line. A row's menu also copies a document's text, a branch, or a file's full path
and lines, and opens a file on its Git host.

To keep something at the top, press its pin and choose **In this thread** or **Everywhere**. The same button
moves it between the two or unpins it. A globe marks what is pinned everywhere, and **All threads** shows
only those. Four pins show at first, and **Show all** opens the rest. A pin stays when its file is gone, its
thread was deleted or its computer is offline, and says so. Pins are kept on the computer the thing is on, so
your other devices show them too. Agents cannot see or change them.

**Open as tile** gives the Library a tile of its own, and a second one while the panel shows only
**Documents**. The tile takes the panel's search along, and **Move to side panel** brings it back. Each
keeps its own search. Tiles saved from the earlier **Links** and **Artifacts** tabs still
open, the latter on documents.

A document opens on its latest version, and its version menu shows the others, which are read only. Answer
the questions in a Markdown document's latest version, choose **Queue answers**, send them to the composer
and then send your message.

On mobile, the Library still has separate lists for links and artifacts. **Tickets** in the service menu there
shows only checklist tickets. Use **Older**, **Newer** and **Latest** to go through an artifact's versions,
and **Save answers**, then **Add to composer**, to answer its questions.

A result opens over the list, which keeps your search and your place in it. A file opens as a tile: the
Library closes for it, and Back brings it up again. A pinned Library stays beside the file instead, where the
window is wide enough. A file from another thread opens the conversation that mentioned it. A row's menu shows a thing where it was mentioned, or opens the
thread a document belongs to, and copies its link, path, ticket ID or name. With **All threads**, files and
links that only a subagent or side chat mentioned are left out.

A computer that is offline or needs an update is named above the results. With **All threads**, a computer
that needs an update is still searched for documents, pictures, files and links. What an offline computer had
already sent stays listed. The list looks again when an agent finishes a turn. Results that arrive after you
start using the list do not move it: a line below it counts them, and **Show** puts them in their places. The phone app does not have this list yet.

### Marks

Use **Marks** for your own to-dos. Select an item to edit it or its note.
Indent and outdent from its menu, or press Tab and Shift+Tab while editing.
Use **Goals** to see what agents are working on. Tracked replies are in
**Collaboration** under **Answers**.

On mobile, open **Personal to-dos** from a saved thread's actions menu.
Tap an item's circle to mark it done or reopen it, or use its menu to edit
it or add a sub-item. Reordering and indenting are available on web and desktop.

To come back to something later, bookmark it. Hover a message, yours or the
agent's, and open its bookmark menu, or select text in a message to mark just that
passage. **Bookmark** marks it to find again. **Bookmark as to-do** also makes it
a to-do you can tick off; a bookmark's menu can make it a to-do later or stop it
being one. A bookmarked message keeps a gold mark beside it, bookmarked text
stays tinted, and gold bars on the right edge of the thread show where each
bookmark sits. Click a bar to jump to its bookmark, or hover it to mark it done
or remove it. Bookmarks too close together share one bar with a count; click it
to choose one. **Next bookmark** and **Previous bookmark** in the command palette
step through them, and you can bind keys to them, and to **Chat: Bookmark
Selection**, in Settings > Keybindings. To remove a bookmark, use its mark beside
the message, hover its bar, or select its text again.

A question card has the same two buttons, whether the question is open or answered. Its bookmark
leads back to the card, and bookmarking a question doesn't answer or reopen it.

In Marks, **Your to-dos** at the top lists this thread's open bookmark
to-dos, and **Saved** below the to-dos lists its plain bookmarks. Click one to jump to it, or tick it once you're
finished. Its menu snoozes it until a time you choose, like a thread snooze; a snoozed
to-do shows when it comes back, and **Unsnooze** or another time changes it. The snooze
is the bookmark's reminder, so it holds across devices. Open to-dos that are not
snoozed also show under **Marks** above the composer (see
[Waiting on you](reviews.md#waiting-on-you)). **All** at the top of Marks lists
bookmark to-dos across the environment. Its filter shows both open and finished to-dos under **All**, open
ones under **To-do**, and finished ones under **Done**. **Saved** below it holds the plain
bookmarks of every thread; they also show on the bookmark rail beside the timeline. Bookmarks are yours only: agents never see them.
In the mobile app, the clock beside a bookmark in **Bookmarks** sets a reminder, and the same
clock changes or removes it. Your server keeps the reminder, so it holds across devices and
restarts. When it is due, the inbox on every connected app shows it without the message's text, and
opening it in the mobile app returns to the message. Removing the bookmark removes its reminder. This is unrelated to
**Follow-up behavior** in Settings, which decides what a message sent while an
agent is busy does.

Work's **Environments** tab shows Xwing environments used by the thread
and its delegated children. Open an environment to see its repositories and apps,
open a terminal, or review an archive or deletion. **Unlink** removes a link to a
folder the thread is not using. Select it again with **Change folder** to restore
the link. Changing folder keeps earlier links as history and releases their
cleanup protection.

### Start in the background

In a desktop browser or the desktop app, press `Cmd+Enter` on macOS or `Ctrl+Enter`
on Windows and Linux to start a new thread and immediately open another draft. The
next draft keeps the workspace mode and base branch you selected. With **New
worktree**, each background submission creates its own worktree.

To send the same prompt to several models on web or desktop, **Shift-click** models
in a new thread's model picker to add or remove them. A regular click returns to a
single model. Choose a base branch and send. Each selection starts a separate thread
and worktree while you stay in the new thread composer. This requires a Git project.

## The thread menu

On web and desktop, right-click a thread in the list, or its header, to open its menu. With the
keyboard, use the Menu key or `Shift+F10` on a row.

The symbols at the top are **Labels**, **Settle**, **Snooze**, **Mark unread**, **Rename** and, apart
from the others, **Delete**. Point at one to read its name and shortcut. A symbol turns around when it
applies, such as **Un-settle** on a settled thread. **Delete** always asks first here, also when **Settings**
says not to ask.

Below them is every other action, in groups, with **Pin** right above **Archive**. **Filter by** shows only the threads with the same
project, computer, provider, label or arc. `mod`-click one to hide those threads instead; an arc can't
be hidden. A check or a crossed circle marks what is on. **Arc or folder** checks the ones the thread
is in: choose one to add the thread to it or take it out.

The left and right arrow keys go along the symbols, and up and down go through the lines.

## Pin and reorder threads

Pin a thread from its menu to keep it above your active work.

On web and desktop, unpinning, settling, snoozing, and archiving a thread each show
a notification with **Undo** for five seconds. Undo restores the thread's previous
state, including its pinned position, and reopens an archived thread you were
viewing. Discarding an unsent draft from the sidebar works the same way: Undo brings
back its text and attachments. `mod+z` triggers the most recent Undo, even from the composer; see
[Keybindings](./keybindings.md#commands-with-special-behavior).

On web and desktop, you can also drag files from your computer onto any thread row:
the thread opens and the files are attached in its composer, ready for
your next message. The same per-message file limits apply as when attaching
files directly; see [Attach files](./composer.md#attach-files).

On web and desktop, pinning or unpinning a thread keeps the sidebar at your current
scroll position instead of following the thread to its new place in the list.

Pinning does not prevent automatic settlement. Settling a thread removes its pin.

On web and desktop, drag a thread between sections to change its state. Drag a thread up into
the pinned section to pin it at the spot you drop it; drag a pinned thread down into the active
list to unpin it. Dragging a thread onto the **Settled** header settles it, and dragging a settled
thread into the active list un-settles it. A snoozed thread can be dragged out of the snoozed
shelf, which wakes it, but threads cannot be dragged into the shelf because snoozing needs a wake
time. Dragging a pinned thread out of the pinned section does not ask for unpin confirmation.
Pinned and active boundary labels appear only while dragging, without moving the rows. The
other rows slide aside to show where the thread will land. When you cross into another section,
the dragged thread shows the action the drop performs, with its icon: **Pin**, **Unpin**,
**Settle**, **Un-settle**, or **Wake**. Its status and hover actions hide during the drag. A pinned
thread keeps its pin only while it stays in the pinned section; once it leaves, the badge takes
over. Reordering within the same section shows no badge. When there are no pins, drag to the top
edge to pin a thread. Section labels stay readable for the whole drag, and the section the
thread is over takes the accent color. Section labels also
identify empty sections and a collapsed settled shelf.

On web and desktop, drag within the pinned section to change its order. Active threads
use recent-message order. On mobile, touch and hold a thread and choose **Arrange → Arrange threads**. Drag a handle within or between
**Pinned** and **Active** to reorder, pin, or unpin. Drop onto the **Settled** divider to
settle a thread. The dragged card shows the action before you release it. Expand **Snoozed**
or **Settled** to drag a parked thread back into either live section. Each drop saves; close the sheet to return to the thread list.
**Move up** and **Move down** are also available in the thread menu, on mobile under **Arrange**. The server
saves the order, so it survives a refresh and appears on your other connected devices.

To move several threads at once, Ctrl-click (Cmd-click on Mac) or Shift-click to select them,
then drag one of them. The first Ctrl-click also selects the open thread, unless one of the two is pinned or
otherwise listed apart; Ctrl-click it to take it out. Selected threads are filled, and all but the open one
have a dotted outline. In folders, the selected active threads land together where you drop.

While threads are selected, a bar at the end of the list says how many. Its symbols set **Labels**, **Settle**
and **Snooze** them, open the rest of the menu that a right-click on one of them opens, and clear the selection, as
Escape does. A label marked **Some** is on part of them: choose it once to give it to all, and again to take it
off. **Snooze (3 of 4)** leaves out a thread that cannot be snoozed, such as one waiting for your approval.
Until you clear the selection, Ctrl-click also selects on a row's symbols, which otherwise filter the list.

When the list is grouped by project and its order is **Fixed**, project
folders stay where you put them instead of following recent activity. Drag a folder header to
move it, or select several headers with Ctrl-click (Cmd-click on Mac) or Shift-click and drag
them together. Folder order is saved on this device.

On web and desktop, the list also animates section changes made with thread actions such as
**Pin**, **Settle**, and **Snooze**. These transitions respect your system's reduced-motion
preference. While dragging, rows follow the insertion gap without replaying a second transition
after the drop.

New threads appear above the active threads you have arranged. Settling clears a thread's active
position, so using **Un-settle** returns it to the top. Pinning and snoozing preserve its active
position until you move it again. Thread activity does not change the order. The settled shelf
continues to use settlement time.

If dragging is unavailable for one environment, update the Weavewing server running in that
environment. Pinned and active reordering require server support. Threads from older servers keep
their default order until the server is updated.

To generate a fresh title from the conversation, open a thread's menu and choose
**New title**. The action is unavailable while title generation is in progress
or when the connected environment needs a server update.

To ask several threads the same thing, open the thread that should get the replies. Select the
others with Ctrl-click (Cmd-click on Mac) or Shift-click, right-click one, and choose **Message**.
The dialog shows which threads will wake up, because each of those uses a turn. You can also choose
**Message several threads** in the command palette. With nothing selected, it lists the threads
that are working or waiting for you. This message holds text only. If you paste or drop an image, the
dialog says that it was not attached.

The thread shows at once what you sent, to which threads, and who still owes a reply. A thread that
needs your approval or an answer, failed, was stopped, or is gone says so beside its name. If a
thread was missed, you can send again. With the same text it joins the first message; with changed
text it is a new one. The replies arrive there together. After five minutes, Weavewing passes on the ones it has and names the
threads it still waits for. A few short replies are open right away. Otherwise you see the first line
of each, and a click on the row opens them. A message can go to up to 20
threads on the same computer. The phone app cannot start one, but it shows the message and the
replies.

To change how titles are written, add **Thread title instructions** in **Settings → Threads →
Text generation**, such as a length limit or an identifier to put first. On web and desktop, open
**Advanced**. On mobile, tap **Save** after editing. The instructions apply to new and regenerated
titles. Select a project to give it its own instructions.

Agents connected through Weavewing can use the same server-owned metadata workflow to
rename a thread, regenerate its title, or link and unlink a pull request. These changes
appear on web, desktop, and mobile without requiring the originating browser to remain
open.

### Recent threads and forks

On web and desktop, pinned threads stay first. Other active conversations sort by
when you last sent a message, with new conversations using their creation time.
Running threads keep their status icon in the list. Streaming and completion do
not move them into a separate section.

Open the paper airplane menu under the composer and choose **Fork conversation** to
branch from the latest completed response when the provider supports it. The same
menu holds **Hand off** and **Open a side chat**. Opening the menu never sends your
draft. Forks appear below their visible source
conversation, including nested forks. A family's most recent message determines
its place in the active list. Pinning, snoozing, or settling a fork gives it its
own placement in that section.

### Choose what thread rows show

On web and desktop, open **Settings → General → Thread row items** to choose which details
appear and where they go. Turn on **Details line** to show items such as the branch and worktree
below the title. On mobile, use **Thread rows** in the project grouping settings, with a switch for each item. Each device keeps its own choices.

### Group threads by project (beta)

Turn on **Settings → Labs → Boring sidebar (group by project)** on web and desktop to put active
threads in a folder for each project. Pinned projects come first. A project with no active
threads has no folder unless it is pinned or you pick it in the project filter. An archived
project's folder comes last and shows only while it has active threads. Click a folder to open or
close it. A closed folder shows how many threads it holds, and the mark of the
most urgent one. Use the pen button on a folder, or right-click it, to start a thread in that project.
Pinned threads stay above the folders, and Snoozed and Settled stay below them. In this mode you
can drag a thread onto the composer to mention it, but not within the sidebar, and the Working
section is off. Each device keeps its own choice.

## Settle finished work

Choose **Settle** in its menu to move finished work out of the active list
without deleting the conversation. **Un-settle** restores it to active work
and prevents automatic settlement until new activity resumes the usual rules.
On web and desktop, settling or snoozing the open thread opens the one below it in the list, or else
the one above. With no other thread to go to, it stays open.
Manually settling an idle thread dismisses unanswered async questions without
sending an answer or restarting the agent. Settling, by hand or automatically, also stops
what the thread's terminals are running, such as a dev server, and keeps each terminal with
its output so you can read it or restart it. A terminal waiting at a prompt is left alone.

Turn off **Keep terminals when a thread settles** in **Settings → Threads** for the older
behavior: terminals that wait at an idle prompt close, and their output is kept. A terminal
that runs a command then stays open unless its action has **Stop this action
when the thread settles** enabled in Settings > Projects > Actions. You can also set
`"stopOnSettle": true` on a `weave.json` action and import it there. Start the command through
that action so Weave can stop its terminal and child processes. Commands started through an
agent's own shell tools are managed by the provider.

To reclaim disk space from settled work, turn on **Run in the thread's worktree when the
thread settles** for one of the project's actions, or set `"runOnSettle": true` on a
`weave.json` script, for example `cargo clean`. It runs each time a thread in its own
worktree settles, manually or automatically, even if a terminal there still runs a
command such as a dev server. Threads in the project's main checkout skip it. Its terminal
closes when the command succeeds and stays open when it fails.

On web and desktop, press a thread's **Settle** button and drag up or down to
settle every thread in that section between it and the one you release on.
The **Un-settle** and **Wake** buttons work the same way in their sections.
Press `Escape` while dragging to cancel.

Threads stay in your list until you settle them. In **Settings → Threads** you can let environments
settle threads by themselves: **Auto-settle inactive threads** after a number of days, seven to
start with, and **Auto-settle merged threads** once their pull request merged. With either on, a closed
pull request can also settle an idle thread. An empty thread's inactivity counts from when it was created.
Work in progress, pending questions or approvals, and background work the agent
is waiting on prevent automatic settlement. An unread tracked answer also prevents automatic
settlement while **Waiting-on-you cards** are on.
An open pull request does not prevent inactivity
settlement unless you turn on **Keep threads with a PR** in **Settings → Threads**,
but an old closed or merged pull request does not settle work you
resumed after it closed. Only your own messages count as resuming. A turn that
finished background work or a pull request watch starts on its own does not.

To keep one thread out of the settled shelf no matter how long it sits idle, open its menu,
open **Auto-settle**, and pick **Never**. The current option is checked. Pick
**Follow settings** to return to the rules in **Settings → Threads**. While those rules are off,
a thread on **Follow settings** does not settle automatically either. Manual settle, snooze, and
archive still work while it is set to **Never**.

Change these rules in **Settings → Threads**.
They continue to run when your apps are closed. On web and desktop, choose an environment at the
top to change only its rules, or **All environments** to update connected environments together.
Mixed values show where the selected environments disagree. Mobile applies these
rules to connected environments that support shared settings. Offline environments
and older servers keep their previous values. Changing a rule does not reopen
already settled threads.

## Link a pull request

The server finds the PR for each unsettled thread's saved branch, even when your
apps are closed. Settled threads keep their saved links. Update the server if
automatic branch links do not appear.

On web and desktop, right-click a pull request link in a thread and choose
**Link to thread** to select a different PR. Use **Unlink from thread** on the
same link to return to the branch PR, if one exists.
The linked pull request participates in automatic settlement.

## Find and reference work

On web and desktop, open the command palette with `Cmd/Ctrl+K` to search threads
across connected environments by title, branch, pull request, or project.
Threads you open often or recently rank higher, and for three weeks the thread
you last picked for a query ranks higher when you type that query again.
Threads whose messages contain all your words appear below, under **In
messages**, and open at the matching message. Message search needs at least
one word of three or more letters, or two for Chinese, Japanese, and Korean.
When a computer's messages can't be searched, the results say so and offer
**Retry**.
On mobile, the thread list search also lists message matches and opens them at
the matching message; on an iPad with a keyboard, `Cmd+K` opens the same
palette.

Use **Settings → Keybindings** to find or customize shortcuts for searching files
and copying a thread reference. A copied reference uses the thread's pull request
link when available, otherwise a link to the thread, which opens it from anywhere
you paste it and pastes into a composer as a thread chip (see
[sharing a thread](./prompt-links.md#share-a-thread)). To copy the thread even
when it has a PR, choose **Copy → Thread** from its context menu, or from
its actions on mobile.
**Thread ID** copies the bare ID for scripts and the `weavewing` CLI. See
[keybindings](./keybindings.md) for custom configuration.

## Keep a tracked answer

Some agents cannot give tracked answers.

Enable **Waiting-on-you cards** in **Settings → Labs**. Turn on **Track answer**
before you send a question, including when you send a follow-up from a card.
For a message you already sent, choose **Track the answer** from its actions.

When the agent answers, select a reference such as **↩ A3** beside the answer
to preview your question. Choose **Go to question** to see it in context. If
the saved answer cannot be placed reliably, it appears as a separate reply.
Following the reference leaves the answer open. Choose **Got it** to close it
or **Reopen** to bring it back.

Open **Collaboration** and choose **Answers** to find earlier replies.
**Show tracked answers** in the command palette opens the same section.

## Inspect agent work

**Limited** means the provider stopped on a usage or rate limit. The conversation
keeps the provider's explanation. Retry after the limit resets, or switch to
another provider instance.
Press **Resume** in an empty composer to continue a limited or interrupted turn
manually when the provider supports native continuation, or send a message to continue.
Do this when the provider reports no reset time, because nothing continues the turn on its own.
Queued messages stay saved while the limit blocks the thread. They run after
the continuation finishes. If the queue was held by a restart, resume it then.

When the provider reports a reset time, choose **Resume at reset** to schedule a
continuation. You can cancel it from the thread. Enable **Resume after
usage limits** in **Settings → Threads** to schedule limit stops by default.
The environment must be running when the reset arrives; it resumes overdue
continuations after a restart. Stopping the thread, sending a new message,
archiving, or settling it prevents a pending continuation from starting.

Choose **Snooze until reset** to hide the thread until its allowance returns.
Snooze and auto-resume are independent: snooze alone wakes the thread without
sending a message; enabling both wakes and continues it. **Wake now** cancels
the snooze. Enable **Snooze until limits reset** in thread behavior settings to
snooze limit stops by default. Providers without a reset time offer manual
retry and the normal snooze choices.

On web and desktop, use **Agents** to follow work delegated to subagents. Its quick look
shows **Running** agents and a searchable **History**. Filter history by outcome to find
failed, stopped or completed agents. The search and filter stay set for that thread until
you reload the app. Hover over an agent or focus its row to see its status and any
reported progress. Select a local or remote agent to open its thread beside the chat.
Connect to a remote machine before opening its agents. If an agent has no separate
thread, select it to expand its notes.

**Related** lists the parent, forks and side chats. Each opens in a
tile beside the chat. Only agents count toward the badge.
A subagent started with a role, such as `review` or `implementation`, shows it as
a small label in its parent's rows, in **Library** under **Related threads**, and in its own header.
On mobile, open a subagent from its conversation card or tap **Agents** beside the composer. On iOS
layouts with an inspector, its thread opens beside the parent. Maximize it to
fill the screen; close the full-screen view to return to the parent and inspector.
Stop on a thread also stops the subagents it delegated to.
Before archiving the parent, wait for its delegated tasks to finish or cancel them.

Subagent threads started by the agent can't take messages; message the parent
thread instead. When such a subagent needs an approval or an answer, the parent
thread asks for it.

Expand a tool call in the conversation to see its full command and output.
Summaries shorten shell wrappers and can still describe the latest call after it
finishes; the call's own result shows its status.

On web and desktop, open **Workspace actions** in the thread header to see the
local servers that the thread's terminals or its Claude agent started, with their ports. Not every one
serves a web page. A server the agent started stays listed after the agent's
turn ends.
Select a server to open it in the browser panel. **Stop** ends the server's job
and keeps the agent, the terminal, and Weavewing running. Stop needs terminal
access to the environment and is not available on Windows.

Use **Workspace actions** to open the working folder in an editor, run project
scripts, manage Git, or work with thread automations. Open **Changes** from the
thread title menu, or select the line counts beside the branch when there are
changes.

The context meter opens a quick look above the draft even before the thread reports usage.
On Windows and Linux, `Ctrl+Shift+B` also opens **Context** in the side panel. On macOS,
`Cmd+Shift+B` toggles the right sidebar.

Above the draft, use the arrows to move to the previous or next prompt, or the
double arrow to jump to the end. Choose **PRs** below the draft to search pull
requests and Xwing environments associated with the conversation. If only part
of the history is available, the list can be incomplete.

**PRs**, **Agents**, **Collaboration**, **Goals**, **Tools** and **Automations** open quick looks
in the same place, one at a time. **Tools** opens Context on its Tools tab. You can search
built-in tools, MCP servers and skills separately. **Open in panel** opens them in Context's
**Tools** tab beside the chat, keeping the open kind, the search and any unapplied switches. Switches take effect when you select
**Restart agent session**. Restarting keeps the chat, but the next message may cost more
if the provider cannot reuse cached input. Open **How tools load** for details.

In **Automations**, **On this thread** shows triggers, the latest result and the next run
when available. **Browse** lets you switch matching event rules on or off for this thread.
A globally paused rule stays paused.

Switching tabs keeps the quick look at a steady height. Drag the top edge or focus it
and use the arrow keys to resize. Expand it over the draft for more room. Escape restores
the draft, then closes the quick look.

**Open in panel** opens the matching tool and leaves the quick look on its current tab.
Clicking or typing in the composer keeps it open. Clicking in the conversation or the
panel closes it unless you pin it. A pinned quick look also stays open when you return
to the thread.

When the row is too narrow, wakes, the pull request
and branch move into the thread menu (**⋯**) first, then Automations, then Tools; the
computer stays in the row and shortens its name instead. **⋯** appears only when something
has moved into it. Before a new thread's first message, the shortcut shows its details as a card
in the chat instead.
To choose what the details show, right-click them or open
**Settings → Appearance → Thread details**. Hidden rows keep their keyboard
shortcuts, such as Open in editor and project scripts. **Reset to default** brings
back the standard rows.

Turn on **Machine load** to see CPU use, available memory, and free disk space
for the environment running the thread. The disk reading covers the volume
under the most pressure that holds Weavewing's data or worktrees. Severe
resource pressure also appears in the web and desktop sidebar and on mobile
Home while the affected environment is connected. On Windows, Machine load
still shows CPU usage, and warnings cover memory and disk.

## Comments

Select text in a completed message and choose **Comment**, or press <kbd>Cmd</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd>
(<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>M</kbd> on Windows and Linux), to ask about exactly that
passage. A fast model answers in a few sentences within a second or two. A hidden side chat then
checks the answer against the code with the thread's model and updates the comment when it
learns more. Open **Updates** above the composer to read the question and the
checked answer together. **Go to original** opens the message or diff. If
the original is unavailable, the saved answer stays in **Updates**. Choose
**Mark read** to clear just that revision.

Commented text is underlined, with a marker beside the line; click either to open the comment.
Reply to continue, **Go deeper** for a full answer, **Resolve** when you're done, or **Pop out**
to open the check's conversation as a side chat tab.

Checks run in the thread's worktree with the thread's permissions, including **Full access**, so a
check can run commands and change files just as the thread can. Each check is told to experiment
only in scratch copies, but nothing enforces that. When a check needs your approval, the comment
says so and **Open** takes you to the request. After 40 checks in a day, a thread checks only when
you choose **Check**, **Retry** or **Pop out**. Choose how often checks run, and how many quick-answer sessions
stay ready, under **Settings → Threads**. Quick answers need a Claude provider.

## Side chats

A side chat lets you ask a question about a thread without adding to it. It starts
with what the thread knows, and the thread keeps working while you ask.

On web and desktop, start a message with `/side` or `/btw`, then your question.
You can also choose **Side chat** from a tile’s **+** menu. The side
chat opens as a tab there, with its own composer. Side chats do not show in the
sidebar. Open **Lineage** in the thread header to find its side chats and subagents.
Click **How conversation context is shared** in Lineage to see how the branch
started. The colored rail in the main chat opens the side chat inline.

Side chats started with **Drill in** on a passage of a reply sit under that reply; on
servers that answer comments, selecting text offers **Comment** instead (see
[Comments](#comments)). Click a side chat's colored rail to expand or collapse it. A collapsed chat
keeps its nested branches visible, and you can open them independently. Blue marks
on the timeline rail show where the branches start. **Open as side chat tab** puts
the branch in a tab on the chat you’re viewing. You can also reopen nested branches under **Side chats** in
**Lineage**. **Open full chat** gives the branch its own page. **Jump to source**
takes you back to the passage, or to the fork turn for a side chat opened without a
selection.

A branch starts with context through its fork point. Choose **Get newest context**
in a branch to include recent discussion from elsewhere in the tree with your
next message. Choose it again before sending to cancel the refresh. The main chat
adds a short update from its branches when you send a regular message and there
is new discussion to include.

A side chat works in the same folder as the thread and starts with the permissions,
model, and reasoning level shown in the thread's composer, including for its first
reply. Change them for an individual side chat in its composer. Later changes to the
parent do not change existing side chats.

To use what you learned, choose **Bring back**. This adds a removable reference to
the parent chat’s draft and keeps any text you already typed. The parent receives
the reference when you send the draft.

Closing a side chat you never sent a message in deletes it. To delete one you used,
choose **Delete** at the top of the side chat. Deleting a thread also deletes its
side chats.

### What deleting erases

Deleting erases a thread, its side chats and all messages for good, and you can't bring them back. Weavewing always
asks first, even if you turned off **Delete confirmation**. Deleting a project does the same with all
its threads, archived ones too. If threads or side chats are added or removed while a question is
open, nothing is deleted and Weavewing asks again. Subagents go along with a project, also ones left from threads that you
deleted before. The project's files stay as they are.

Weavewing erases the messages within seconds once the thread's work has ended. Its search finds them
no more, but the search index can hold fragments of three letters for up to a day, because Weavewing
rewrites it at most once a day. If the database is larger than 10 GB, these fragments stay in the
index for now, because rewriting it would hold up the app. Only somebody with special tools and
access to the computer could find them. Your other devices remove their copies when they next connect.

Weavewing starts threads of its own, for example for a quick answer to a comment. It erases them
without asking once they are done.

Some words stay in other places:

- **Forks**, and subagents that started with the conversation, keep the part of the thread that they
  show or know. It is erased after you delete the last of them.
  A fork that you deleted with an older version keeps its part, too.
- **Channels** keep posts, **goals** their history, and **automations** their past runs.
- **Decisions** stay in force.
- **Other threads** keep what they received, such as a helper's task or a message that an agent sent.
- **Backups** of the database keep their copies until you delete them.
- **Claude, Codex and other agents** keep their own files about the conversation.
- **Your project** keeps its files, branches and commits.
- **Unused space in the database file** can hold copies and older versions of a message until
  Weavewing uses the space again. Someone with access to the file and special tools could find them.

Weavewing also keeps the thread's dates, folder and branch name, so it can clean up after it. What the
thread used stays too: the time, model, tokens and cost of each turn, and for an automation which runs
and subagents it started. Your spending and your automations' limits stay right that way.

If erasing fails several times in a row, a notice says so and offers **Try again**. You also find it
in **Settings → Maintenance**. Weavewing tries again by itself after its next start, too.

On a computer with an older Weavewing, the messages stay in its database, and the question before
deleting says so. Threads that you deleted with an older version aren't erased later either.

### Forks and subagent tabs

Choose **Fork from this response** to start a separate thread with the conversation
through that reply. It opens beside **Main chat** and also appears in the sidebar
and in **Lineage**. Opening a subagent from the chat or **Lineage** also opens a
tab beside **Main chat**.

After sending a message in a fork, choose **Bring back** in its header to add a
removable reference to the source thread’s draft.

On a phone, tap the chat bubbles below the composer to open a side chat. If there
are several, choose one by name. On a tablet, look above the composer. Choose **Lineage** from a thread's actions menu to see the thread
it came from, its side chats and forks, and its parent's other branches; tap one to
open it. Subagents stay under **Agents**.

## Rewind conversation context

On mobile, choose **Rewind conversation context** from **Git controls** in the
thread header while the thread is idle. On web and desktop, send `/clear` for a
fresh session instead, or use **Rewind to here** below.
Messages through the latest finished turn move into **Earlier conversation**. Codex and Claude archives reuse a native copy of that conversation when the archived
range shares one provider session. A range spanning provider sessions uses saved
conversation context instead.
Your next message starts with fresh context. The thread keeps its files and
draft. Earlier checkpoints remain in the thread’s history. Checkpoint restore
works only within the current provider session.

On web and desktop, expand **Earlier conversation** to read the archived
messages inline. Open it as a side chat tab or full chat to continue it. On
a phone, tap the archive box below the composer. On a tablet, choose **Earlier conversation** above it.
**Bring back** adds a removable reference to your original thread’s draft, even
before you send a message in the archive.

On web and desktop, **Rewind to here** under a completed Codex or Claude reply keeps the
conversation through that reply and moves later turns into **Earlier
conversation**. The thread keeps its files and draft. Finish queued work first,
then choose a reply with a native turn boundary in the active conversation.

On mobile, choose **Rewind to here and keep a summary** under an eligible
reply. On web and desktop, it sits beside **Rewind to here**. The agent first
summarizes what it learned, the files it changed, the commands it ran, its
decisions and what remains. The thread rewinds after the agent finishes writing.
The summary shows beside the reply and goes to the agent with your next message.
If the agent does not finish its summary, nothing is rewound.
**Bring back** on **Earlier conversation** adds the archive as a reference the agent
can read; the summary still goes with your next message.

## Snooze until later

To change the choices in the snooze menu, open **Settings → Threads → Snooze options**.
Each option is a duration, such as 3 hours, or a time on a day, such as 9:00 PM
tomorrow. A weekday means the next one after today. Menus list the options soonest
first and hide a today option after its time passes. Saved with **All environments**
selected, the options apply to every connected environment, and the mobile app uses them too.

Choose **Snooze → Custom…** from a thread's menu to pick a date and time in your
local time zone, or a duration in minutes, hours, or days. Durations start when
you confirm; one day means 24 hours. On web and desktop, you can also snooze
several selected threads together. Choose **Wake** to bring a thread back early.

Choose **Snooze → Until I unsnooze** to skip the wake timer. Find the thread in **Snoozed**
with the label **until you wake it** and choose **Wake** to bring it back.

Snoozed threads can keep working in the background. An approval, a new question,
a failed run, or a message or answer you send can bring a thread back early.
You can snooze an existing question and answer it when the thread wakes.
While a thread sleeps, its questions and tasks stay out of the Collaboration
badge.
