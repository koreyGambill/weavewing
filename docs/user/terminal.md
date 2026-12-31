# Terminal history

Each terminal keeps up to 5,000 lines and 8 MiB of scrollback on its environment
server. Weavewing removes the oldest output when either limit is reached. A long
line can be shortened at the start. New terminal output is not truncated.

These limits apply when you reconnect and when Weavewing restores saved terminal
history. A client can show less scrollback than the server keeps.

On web and desktop, use Shift+PageUp and Shift+PageDown to read scrollback
without leaving terminal input. Ctrl+Shift+Home and Ctrl+Shift+End jump to the
start and latest output; use Cmd instead of Ctrl on macOS. Full-screen terminal
programs keep these navigation keys.

To copy all retained output, choose Select all in the terminal's context menu,
then copy. Cmd+A on macOS and Ctrl+Shift+A elsewhere select the same output.
Ctrl+A still moves to the beginning of shell input on Windows and Linux.
Jump to latest in the context menu returns to the current output.

On iPhone and iPad, long-press the terminal to paste or to choose Select Text.
Select Text shows the visible output, where you can copy text or tap a link.

## Choosing a machine

Open the drop-down terminal with Ctrl+J or Cmd+J. Click outside it to hide it
while its shells keep running. With the side panel open, the drop-down stops at
the panel's edge and returns a maximized panel to its width; on narrow screens
the panel's sheet hides the drop-down until the sheet closes. Use **Run on** to choose a
connected machine or switch to the current thread's machine. Your choice stays
selected as you switch threads. Return to a machine to resume its terminals.
If it disconnects, the drop-down waits for it to reconnect or for you to pick
another machine.

On macOS and Linux, fresh drop-down shells load the destination machine’s login
profile. Open a new terminal tab to pick up profile changes.

New tabs and tiles start in the source terminal's recorded launch directory,
or the machine's default folder when there is no recorded directory. Changes
made with `cd` inside the shell don't change that starting directory.

## Areas in the drop-down

A split or a new tab in the drop-down opens a terminal at once. To open something else, press the
leader key (Ctrl+A) and then `a`: a new tile lists the areas, and one more letter picks one. The
**Areas** button at the top has the same list. Click an area to open it beside the tile in use, or
drag it to where you want it.

Calendar, Library, Channels, Collaboration, Workmap, Automations, Scripts, Usage, Throughput and Notes
belong to no thread, so the Library searches every thread. Library of a thread, Context and Marks show one, so
they ask which one, among the threads of the session's computer. An area opens once in a tab;
choosing it again leads to it.

Files starts in the folder you last chose on that computer. Click the folder's name to choose
another, or type a path, such as `~/notes` or `C:\Work` on a Windows computer.

In Files, a file that belongs to no project opens read-only and says so. Select its **Read-only** badge,
then **Allow editing…**, to edit that one file; the badge also turns editing off again. The
[rules for files outside the workspace](composer.md#files-outside-the-workspace) apply, and this computer
needs at least one project.

Browser needs the desktop app. It keeps its own sign-ins, apart from the browser in your threads, and
agents can neither see nor use its page.

Devices shows a simulator or emulator. Closing its tile lets go of the device and leaves it running;
to stop it, choose **Power off device** in its menu first.

The tiles stay as you left them when you hide the drop-down or reload the app. Once a tile shows an
area, every tile keeps a width it can be read at, and the row scrolls sideways when it runs out of
room. Closing the last tile ends the session.

When Weavewing or the computer it runs on restarts, browser tabs return to their places, here and in
your threads. Each page loads when you first look at it. Private tabs do not return, and a page reached
through a sign-in may return at the address before it.

Notes is one page for the computer the session runs on, the same from every session, window and connected
computer, so you can use it to carry text between two of them. It saves as you type, and a change made
elsewhere shows within about two seconds. The page is `Notes.md` in the notes directory, and a file you
already have there shows as it is. The gear on the page sets that directory, for the notes of threads too.
Weavewing sends the page to no agent. An agent that may run commands on that computer can still read the
files in the notes directory, like any other file there.

If the page changes elsewhere while you have unsaved text, Weavewing keeps yours. One button then copies
your text and loads the saved page, so you can paste it where it belongs. While the computer is disconnected, an open page stays readable, and text it had not saved yet is
saved once the computer is back. Closing or reloading the window before that loses the unsaved text.

Throughput and the Workmap's Bitwing tab read the computer the session runs on. An area that this
computer or your connection to it does not offer is grayed out in the list. A tile that already
shows it stays and says so, and works again once the computer offers it. While the computer is
disconnected, the drop-down hides the session's tiles, except for Notes, and brings them back when it returns.

## Moving terminals

To hand a running drop-down terminal to a thread, choose **Move to thread** in the
terminal's context menu or its tile actions menu. The thread you are viewing is
listed first, then recent threads on the same machine. The shell keeps running
with its scrollback. **Move to drop-down** opens the thread's terminal in the
drop-down for its machine.

## fish

Weavewing starts fish with `no-query-term`, avoiding startup waits for terminal
replies. This disables optional fish features that depend on those replies.
Weavewing's exported `fish_features` also hides any universal flags you set with
`set -U fish_features`.

To preserve those flags or enable queries with `query-term`, include them in
`fish_features` in the environment that launches Weavewing. A shell export applies
when you launch Weavewing from that shell; it does not configure a desktop app
launched from the Dock or Finder. Enabling queries can restore the startup wait.
