# Keybindings

Customize shortcuts in **Settings → Keybindings** on web and desktop. That page
also lists the command IDs and defaults available in your version. You can make
the same edits from **Shortcut reference** in the sidebar. Changes apply to every
connected environment.

The list leaves out defaults that only work on another kind of computer, such as Mac shortcuts on
Linux. Search for a command to see all of its shortcuts.

To drop a default shortcut, first give its command another shortcut. To turn a
command's only shortcut off, set its When condition to `false`.

## Tiles and tabs

The default leader is **Ctrl+A** on every platform. Press **A** within 200 ms of
pressing **Ctrl**, release the chord, then press a key below within 1.5 seconds.
A sign on the focused tile shows while the leader waits for that key.
In a text field, a key that has no action below is typed as usual and ends the wait.
Press Escape to cancel. To use Select All or send Ctrl+A to a terminal, hold
**Ctrl** for more than 200 ms before pressing **A**. Pressing **Ctrl+A** again
while the leader is active also passes the chord through.

Change **Use leader key** or **Leader Key** in **Settings → Keybindings**.
Turning the leader off restores the classic Ctrl+Alt tile shortcuts.
Custom bindings survive either choice.

| After the leader      | Action                                                      |
| --------------------- | ----------------------------------------------------------- |
| `%` / `"`             | New tile right / below                                      |
| `h` / `j` / `k` / `l` | Focus left / down / up / right. Arrow keys also work.       |
| `x`                   | Close tab; confirm if a terminal has a running process      |
| `m`                   | Maximize or restore tile                                    |
| `0` / Space           | Swap tiles / rotate docked tiles                            |
| `t`                   | New tab                                                     |
| `a`                   | In the drop-down: choose an area for a new tile             |
| `n` / `p`             | Next / previous tab                                         |
| `1`–`9`               | Focus a tile in layout order and keep its selected tab      |
| `f`                   | Float or dock tile                                          |
| `r`                   | Resize mode: h/j/k/l or arrows; Enter keeps, Escape cancels |
| `.`                   | Tile actions                                                |

The leader works in a focused terminal or editor.
Other Control-letter keys retain their shell behavior, except Search, the command
palette, and the close commands below. **Alt+H/J/K/L** always resizes the focused tile by a step, including in a
terminal; terminal applications lose those four Alt shortcuts.

Closing the main chat this way shows a notice with **Reopen**, which puts it back
where it was. To open it from the keyboard, open a new tab and press `c`.

When several tiles share an edge in the direction you move, focus goes to the
most recently active tile along that edge. When closing a terminal tab asks
for confirmation, press Enter to close or Escape to keep it open.

Number shortcuts target the drop-down terminal's tiles when it has focus.
Focusing a hidden tile restores the layout. A number with no matching tile does nothing.
Ctrl+Tab and Ctrl+Shift+Tab cycle tile tabs directly. The existing close,
command palette, new-thread, and sidebar shortcuts remain available in their
usual focus contexts. These tile bindings apply to web and desktop; native
mobile clients use their own navigation and do not render this keybindings page.

## Search and command palette

Press Ctrl+K to search. Cmd+K also works on macOS. Threads searches thread titles, project names and finished
user and assistant messages. Select a message result to open its thread at the
match. Projects matches names and paths, and starts a new thread in the selected
project. Files searches the active workspace and opens the selected file.

Use Tab or Shift+Tab to switch between Threads, Projects and Files without losing
the query. Ctrl+1, Ctrl+2 and Ctrl+3 select a tab directly. Search starts on the
current machine when it is connected. Use the machine control, or Alt+M (Option+M
on macOS), to include all connected machines. When there is no current connection, search includes all
connected machines automatically.

When a search finds nothing, choose **Look for "…" in commands** to open the command palette with the
same words.

Press `mod+p` for commands and actions, including new threads, themes and adding
projects. Files is available in Search instead of on `mod+p`.

These shortcuts take priority while a terminal or vim is focused. You can
change the bindings in Settings to send them to your terminal instead.
Optional leader alternatives are Ctrl+A then `/` for Search and Ctrl+A then `:`
for the command palette when leader bindings are enabled.

## Composer controls

`mod+shift+d` starts dictation in the focused editor, or the composer, and finishes it on the next press;
`Esc` discards the recording. Change the chord under **Composer: Start or Finish
Dictation**, and the hold or toggle behavior in **Settings → Voice**. See
[Voice input](./voice-input.md).

In **Settings → Chat → Send shortcut**, choose whether Enter sends, requires
`mod+Enter` for multiline prompts, or always requires `mod+Enter`. `Shift+Enter`
inserts a new line. This applies to the web and desktop composer at desktop widths.

**Follow-up behavior** chooses Queue or Steer while the agent runs. Use
`mod+Enter` to do the opposite for one message, even when the send shortcut
requires a modifier. `mod+Alt+Enter` sends, keeps that thread running in the
background, and opens a fresh new-thread composer. In a new thread, `mod+Enter`
does the same. Change these shortcuts in **Settings → Keybindings** under
**Composer: Opposite Queue or Steer Action**, **Composer: Start in Background**,
or **Composer: Send and Start New Thread**. These bindings take priority over the
send shortcut. Click the send button to use the configured follow-up behavior.

In an agent question card, `mod+Enter` does what the card's **Answer** button does:
it puts the answer in your message box, and does nothing while **Answer** is
unavailable. It runs only while the card has the keyboard, so the composer keeps its
own `mod+Enter`. Change it under **Question: Answer** in Keybindings.

When a thread has queued messages, `mod+Shift+Enter` sends the first one as a steer
while a turn is running, or as a new turn when the thread is stopped. Change it under
**Queue: Send First Queued Message** in Keybindings.

Use `mod+shift+m` to choose a model and `mod+shift+h` to choose a host.
To step a new thread to the next machine instead of opening the menu, bind
**Composer: Cycle Host** in Keybindings. It has no default shortcut.
Use `mod+shift+e` for effort, `mod+shift+a` for permissions, `mod+shift+x` for the
workspace, and `mod+shift+g` for the Git branch. The workspace menu includes the
current checkout, a new worktree, and the previous worktree when available.
Use `mod+shift+l` to reuse the previous worktree directly.

To change effort one step without opening the picker, bind
**Composer: Increase Effort** and **Composer: Decrease Effort** in Keybindings.
Both are unbound by default. Increase wraps from the highest level to the
lowest, and decrease wraps from the lowest level to the highest.

In the model picker, press Left in an empty search field or Shift+Tab to reach
the provider list. Use Up/Down to move and Enter to choose. Right returns to
model search. Right at the end of the search moves to the highlighted model's effort
levels, and Left comes back. Choosing a model keeps the picker open on its effort. `mod+shift+up` and `mod+shift+down` switch providers directly and clear the
search. These provider shortcuts can also be changed in Settings.

These shortcuts run inside the focused web or desktop client. `mod` uses Command
on macOS and Ctrl on Windows and Linux, including GNOME, KDE Plasma, Niri, and
Hyprland. If a custom desktop shortcut takes the same keys, choose another binding
in Settings.

With **Waiting-on-you cards** enabled, press **Cmd+Shift+Y** on macOS or
**Ctrl+Shift+Y** on Windows and Linux to toggle **Track answer** while the
composer has focus.
Change the **Composer: Track Answer** binding in **Settings → Keybindings**.

## Copy pull request references

With a PR open in a tile or in Work's **Pull requests** tab, use `mod+shift+c`
to copy its URL. Copying its number with a `#` prefix has no default key; bind
one in Settings. Search for “Copy Link or Thread”
or “Copy Number”. They copy the selected PR and leave terminal input alone.
Without a PR, `mod+shift+c` copies the thread itself, which pastes into a
composer as a thread chip.

## Move between threads

`mod+shift+j` and `mod+arrowdown` open the next thread in the sidebar, and `mod+shift+k` and
`mod+arrowup` open the previous one. They follow the sidebar's order, so choose **Fixed** under
the sidebar's View menu to keep each thread in the same place. `mod+arrowup` and `mod+arrowdown`
leave terminal input alone.

`F8` opens the next thread that needs you: one with an approval, a question, a task or an unseen
failure. It follows the sidebar's order, starts over at the end, and looks into closed groups, but
skips what you snoozed or settled. When nothing needs you, it says so. On a Mac whose top row
controls the brightness and sound, press `Fn+F8`. Change it under **Next Thread That Needs You** in
Keybindings, or choose **Go to next thread that needs you** in the command palette.

## Find in a diff

In the Diff panel, or after clicking into a diff in a pull request's Code tab, press
`mod+f` to search every file in it, including folded files and unchanged lines
hidden between changes. Enter and `Shift+Enter` move between matches, and a
match in a folded file opens it. Escape closes the search. This shortcut is not
configurable. A very large uncommitted diff loads its files as you scroll, and
find only searches the files loaded so far.

## iPad

With a hardware keyboard, use `Cmd+1` through `Cmd+9` to open the first nine
displayed threads. The shortcuts follow the current list filters and order.
`Cmd+K` opens Search with Threads, Projects and Files tabs. `Cmd+P` opens the
command palette. Use the arrow keys and Return to choose a result, or `Cmd+1`
through `Cmd+9` to choose directly. Escape closes either dialog.

In a new thread, `Cmd+Shift+H` moves the draft to the next machine.

In the composer, Return sends and `Shift+Return` inserts a new line. While a
turn is running, `Cmd+Return` sends with the other follow-up action. To make
Return insert a new line instead, change the Return key behavior in Settings →
Keyboard; `Cmd+Return` then sends.

## Android

With a hardware keyboard, the composer handles Return as on iPad, with `Ctrl` in
place of `Cmd`. The on-screen keyboard's Return always inserts a new line.

## Edit the configuration file

Keybindings live on the environment's machine, in
`~/.weave/userdata/keybindings.json` by default. You can edit this file directly.
It is a JSON array of rules:

```json
[
  { "key": "mod+g", "command": "terminal.toggle" },
  { "key": "mod+shift+g", "command": "workspace.tile.newTab", "when": "terminalFocus" }
]
```

Weavewing creates the file with its defaults and adds new defaults on later startups.
New defaults do not replace commands you customized. If a new default overlaps one
of your shortcuts, [rule order](#precedence) decides which runs.
Invalid rules are ignored; if the file cannot be parsed, Weavewing uses defaults.

## Rule shape

Each rule requires a `key` shortcut and a `command` ID. An optional `when`
expression restricts when it runs.

Project scripts use `script.{id}.run`, such as `script.test.run`.

## Key syntax

Join modifiers and a key with `+`, such as `mod+shift+d` or `ctrl+l`.
`mod` means Command on macOS and Control elsewhere. Other modifiers are
`cmd` / `meta`, `ctrl` / `control`, `alt` / `option`, and `shift`.

Use `leader %` or `leader h` for a two-key sequence. The second key is a typed
character, so Shift is already part of `%` and `"`. Conditions apply when that
second key is pressed. The `keybindings.leader` rule chooses the prefix; setting
its `when` to `false` selects the classic preset.

## When conditions

Available context keys are `isMac`, `terminalFocus`, `terminalOpen`, `previewFocus`,
`previewOpen`, `rightPanelOpen`, `modelPickerOpen`, `usagePageOpen`, `composerFocus`,
`draftThreadRoute`, `turnRunning`, `editableFocus`, `questionCardFocus`, `isWeb`, and
`isDesktop`.
In a thread, `rightPanelOpen` means that a surface tab is selected.
`draftThreadRoute` is true on a draft thread, including a restored draft, until it is first sent.
`editableFocus` is true while a text field, the composer, or another editor has
the keyboard. `questionCardFocus` is true while an open agent question card, its
options or its note has the keyboard. `isWeb` is true in a browser tab. `isDesktop` is true in the
desktop app. Unknown keys evaluate to `false`.

`mod+1` through `mod+9` jump to the first nine threads, and to models while the
model picker is open. The thread jumps do not run while the model picker is open.
Those defaults use `isDesktop` so they do not steal the
browser's tab-switch shortcuts. Remove that condition in Settings if you want
the same jumps in a browser.

Combine keys with `!` for not, `&&` for and, `||` for or, and parentheses:

```json
{ "key": "mod+j", "command": "terminal.toggle", "when": "terminalOpen && !terminalFocus" }
```

## Find in the current thread

`chat.find` searches messages, proposed plans and the agent's work steps, such as commands, file
names and thoughts, in the active thread. It does not search tool output. Each step counts as one
match, and going to it opens the turn and group around it. Entering a query searches the entire
thread, including older messages. Thread search requires server support; update an older server to
enable it. Select **Retry** if a search fails. It defaults to `mod+f` outside terminals and
previews.

Typing leaves the thread where it is and marks the matches on screen. The bar counts the matches above,
below and here. **Here** covers everything from the first match on screen to the last, with the work
folded away between them. Press **Enter** to go to the nearest match below and **Shift+Enter** to go to
the nearest one above. A match already on screen comes first. If all matches lie above, **Enter** goes up
to the nearest one. In a long thread the bar says
**Counting…** until its numbers are complete; the keys already go to the nearest match. If you scroll
away, the next step starts from what you see. Find stops at the first and last match instead of starting
over. To jump to the first or last match of the thread, press **Ctrl+Home** or **Ctrl+End** in the find
field (**Cmd+Up** or **Cmd+Down** on macOS), or use the button that appears when you reach an end. New
messages change the counts but do not move you. Press **Escape** to close find and stay where you are.

A match or a mark far back in a long thread takes a while to load. The chat stays where it is meanwhile and
says how many turns back it goes. Select **Stop**, press **Escape** or scroll to stay where you are.

In a side chat's own pane, find searches that side chat when you start it from its message field.

On mobile, choose **Find in this thread** in the thread's menu. It searches messages and plans, and
follows the same rules: typing leaves the thread where it is, the bar counts the matches above, here
and below, and its arrows go to the nearest one each way. At an end, the phone vibrates and the bar
offers the other end. The message that holds the match is marked at its left edge. A thread you open from a message result in the search over all chats starts with that search.

## Find on a browser page

`preview.find` (`mod+f` while a browser has focus) searches the open page in the desktop app. It
is also in the browser's **⋮** menu and the command palette. A page that handles `mod+f` itself,
such as a code editor, keeps its own find. Use the **⋮** menu to reach the browser's find there.
Streamed browser tabs and Weavewing in a web browser do not support it.

## Precedence

The last rule whose key and condition both match wins, even if it belongs to a
different command. Put a more specific rule after a general one when they share
a shortcut.

## Commands with special behavior

`thread.stop` interrupts the running turn in the focused thread. It has no default
shortcut; assign one in **Settings → Keybindings**.

`thread.regenerateTitle` generates a new title for the focused thread, like
**New title** in the thread menu. It has no default shortcut.

`thread.undo` (`mod+z` by default) reverses the actions shown in the notice at the
bottom of the sidebar, such as unpin, settle, snooze, archive, or discarding a
draft. Consecutive
actions of the same kind undo together. The notice remains available for five
seconds after the latest action. Right after an action, the shortcut works even
in a text field such as the composer. Once you type or press another key, the
field gets its own undo back. Terminals always keep their native shortcut.

`navigation.back` (`mod+[` by default) and `navigation.forward` (`mod+]`) move
through the pages you have visited, like a browser's back and forward buttons.

Back, Forward and reloading the app return a thread to where you were reading. If that is far back in
a long thread, the chat shows the end while it loads the way there. Select **Stop**, press **Escape**
or scroll to stay where you are. A thread you open from the list starts at its end.

`chat.new` (`mod+n`) starts a thread at your default place: your default project, or else [the default folder](./thread-sidebar.md#start-in-the-default-folder).
`chat.newLocal` (`mod+shift+n`) starts one in the current thread's project. Both use your
[new-thread defaults](./thread-sidebar.md#start-a-thread). `projectPicker.open`
(`mod+shift+o`) changes where the current thread runs.

## Reserved shortcuts

Use `workspace.tile.closeTab` (`Ctrl+W` on Windows and Linux, `Cmd+W` on macOS)
to close the selected tile tab, including a focused terminal. Leader then `x` also
closes the selected tab (`Ctrl+Alt+W` with the leader off). `workspace.tile.closeAllTabs` (`Ctrl+Shift+W`, or
`Cmd+Shift+W` on macOS) closes every tab in the focused tile. Closing asks for
confirmation only when a terminal has a running process; the prompt lists the
running terminals that will stop. Both commands are in the command palette and
Settings → Keybindings.

In a regular web browser, the browser keeps `Ctrl+W` and `Ctrl+Shift+W` for
closing its own tab and window, so use leader then `x` there. While a terminal has
focus in the desktop app, the app menu's shortcuts (zoom, developer tools,
fullscreen) pass through to the terminal; click outside the terminal to use them.

These close shortcuts override terminal input. On Windows and Linux, vim's
`Ctrl+W` window prefix and the shell's word-erase shortcut therefore close the
tile tab. Remap the close commands in Settings if you want those keys in the
terminal. Apart from the leader and Alt+H/J/K/L overrides above, other Control keys, Escape, Tab, Shift+Tab, Alt combinations and function
keys reach the focused terminal, including `Ctrl+R` for vim redo or shell history
search, `Ctrl+Space` for completion, and `Ctrl+6` for vim's alternate buffer.
Escape keeps working inside a maximized terminal or beside the side panel.
Use `Ctrl+Shift+C` to copy terminal selections on Windows and Linux; `Ctrl+C`
always reaches the terminal. Paste uses `Ctrl+Shift+V` there, leaving `Ctrl+V`
for vim's visual block mode. macOS uses `Cmd+C` and `Cmd+V` for copy and paste.

Use **New tile below/right** to split the workspace; each terminal tab contains
one shell. On Windows and Linux desktop, reload the app through **View → Reload**
or **Reload App** in the command palette. `Ctrl+R` has no app-reload accelerator.
Use `Ctrl+Shift+R` to reload without its cache outside a focused terminal.
On macOS, `Cmd+R` reloads, and `Cmd+B` and `Cmd+O` also work while a terminal
has focus.

`mod+j` opens and hides the drop-down terminal from any view, including from
inside it. Leader then Shift+M makes it fill the window or returns it to its
height, opening it first if it is hidden. While the drop-down is open, Leader
then Shift+P toggles its pin. A pinned drop-down stays open when you click
elsewhere and remembers its pin when you reopen it. Use `mod+j` or the
titlebar button to hide it. To open or focus the thread's own terminal with a
shortcut, assign **Terminal: Toggle** in Settings.

On Windows and Linux, Ctrl+Left and Ctrl+Right jump to the start or end of the
line in text fields and at a shell prompt. Ctrl+Backspace deletes the previous
word in text fields and the composer. The terminal passes Ctrl+Backspace to
your shell. Full-screen terminal apps such as vim still receive Ctrl+arrows.

`mod+shift+t` reopens the last closed tab across the app, including files,
diffs, pull requests, browsers, and devices, in the order you closed them.
A browser opens in a fresh session without its old page history. Incognito tabs
can reopen until you reload or quit the app. This shortcut does not undo deleted work.
Browsers also use it to reopen browser tabs; choose another binding in Settings
if the browser takes it first.

Many defaults include `!terminalFocus` so they do not intercept terminal input.
Keep that condition when remapping them if you want the same behavior.

## Desktop quit shortcut

Use `Cmd+Q` on macOS or `Ctrl+Q` on Windows and Linux. In the default **Hold** mode,
hold for 1.2 seconds or press twice within 500 milliseconds. Holding requires
keyboard repeat; if repeat is disabled, use two presses or the application menu.

Change **Settings → General → Confirmations → Quit shortcut** to **Direct** for a
single press or **Double press** for two presses only. Choosing **Quit** from the
application menu always quits immediately. A focused terminal keeps `Ctrl+Q` on
Windows and Linux. A web page in a browser area does not, even if it uses that key itself.

`mod+alt+i` (`threadContext.toggle`) opens the side panel on the last thread view
you used, or closes it when a thread view is showing.

## Side panel

On web and desktop, press `Cmd+Shift+B` on macOS or `Ctrl+Alt+Shift+B` on Windows and Linux
to do the same as **Toggle side panel** in the
command palette. On wide screens it shows or hides the strip of view icons on
the right. Hiding the strip also closes the open view. On narrow screens the
shortcut opens or closes the panel directly.

When focus is in the panel, Escape closes it and returns focus to the view icon
on wide screens, or to the control that opened it on narrow screens. Elsewhere,
Escape closes an unpinned panel unless a text field or terminal has focus.
