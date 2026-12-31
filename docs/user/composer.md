# Messages and context

Give the agent a task in the composer. Add files, quote a previous response, or
include a skill when the task needs more context.

Messages can contain up to 120,000 characters. Longer drafts stay in the composer
so you can shorten them or split them into several messages.

Pasting 32 KiB or more of text adds that fragment as a text-file attachment so
the agent can inspect it without filling the model context. A smaller paste also
becomes an attachment when inserting it would exceed the message limit. On a
hardware keyboard, use `Cmd+Shift+V` on Apple devices or `Ctrl+Shift+V` elsewhere
to keep a large paste editable in the composer instead. In the phone app, the
file goes after any text you have selected, and that text stays.

## Formatting

The composer writes Markdown and shows it styled as you type. When your cursor
is on styled text, its Markdown shows instead, such as `**bold**`, and the
markers edit like any other text: delete them to remove the style, or change
`**` to `*` for italic. The style updates when your cursor leaves. To write
plain Markdown with no styling, turn off **Settings → Chat → Rich text
composer**. Lines starting with `- `, `1. `, `- [ ] `, `> `, `# ` or `---`
become lists, task lists, quotes, headings and rules; ` ``` ` followed by Enter
opens a code block. What you typed is what the agent receives, markers and
numbering included, and `#1234` without a space still looks up a pull request.

Some styled text containing or touching literal Markdown characters, such as a
bold `path\` or `2*3`, keeps its styling without showing markers. Use formatting
shortcuts or turn off rich text to edit the formatting of those ranges.

Enter sends. In a list or quote, **Shift+Enter** continues it, and Shift+Enter
on an empty line moves out one level, then leaves it; **Tab** nests a list item
under the one above and **Shift+Tab** moves it back out. In a code block, Enter
starts a new line at the current indentation, **Tab** and **Shift+Tab** indent
the selected lines, and a closing ` ``` ` followed by Enter, or two blank lines
at the end, leave the block. **Backspace** at the start of a code block turns it
back into plain lines. Choose the language in a code block's corner to change
it. Very large code blocks are shown without syntax highlighting.

## Attach files

Attach up to 100 files per message. Each image can be up to 10 MiB, with at most
80 MiB of images in one message. Other files, including videos, can be up to
50 MiB each, subject to the environment's upload support and limit. The agent
receives them on the environment's machine. Provider and model limits still
apply, including images already in the conversation. A video attachment gives
the agent a file path; only [Antigravity](./providers-antigravity.md#skills-and-attachments)
sends supported videos to Gemini models as video.

Uploads begin when you add an attachment. All uploads must finish before the
message can send. Retry or remove a failed upload. On web and desktop, reloading
before an upload finishes requires you to attach that file again.

You can drag or paste images into the web or desktop composer. HEIC and HEIF
photos are converted to JPEG there and when selected from the mobile photo
library; photos over the image limit are also resized to fit. On mobile, you can
also send files to Weavewing through another app's system share sheet.
On Android, you can also drag images from another app into the message input
in split screen.

See [images and videos](#images-and-videos-in-messages) for previewing and saving media.

## Send while the agent is working

On web and desktop, choose **Settings → Chat → Follow-up behavior** to choose how
new messages behave while a turn is running: **Auto** (default) steers providers that
support mid-turn steering without interrupting and queues providers where steering
would interrupt and restart the turn; **Queue** waits for a later turn; **Steer**
sends immediately. You can also override the behavior per provider in the same section.
The setting applies to this client; already queued messages keep their place. Queued messages
are saved on the server and can be edited or removed before they send.
A message sent with another provider selected is queued even when your default is Steer,
and starts on that provider after the current turn ends. Sending it answers no pending
approval, and **Send now** is unavailable for it. Stopping the turn holds the queue, as
described in [Queued messages](#queued-messages).
When Enter sends, `Cmd+Enter` on macOS or `Ctrl+Enter` on Windows and Linux uses
the opposite action: it steers when your default is Queue and queues when your
default is Steer.
If your **Send shortcut** requires `Cmd+Enter` or `Ctrl+Enter`, that shortcut uses
your default follow-up behavior; add **Shift** to use the opposite action. This
applies only to multiline messages when you choose the multiline send option.

Use `Cmd+Shift+Enter` on macOS or `Ctrl+Shift+Enter` on Windows and Linux to send
the oldest queued message as a steer. This leaves the current draft intact and
requires an active turn that supports steering. If that shortcut sends the opposite
action for your draft, move focus outside the composer to steer the queued message. Change
`thread.steerQueuedMessage` in **Settings → Keybindings** to use another shortcut.

Press `Option+Up` on macOS or `Alt+Up` on Windows and Linux with the cursor at the
start of the composer to edit the most recently queued message. Change
`thread.editQueuedMessage` to use another shortcut.

Mobile has the same choice under **Settings → Chat**. While a turn is
running the send button shows which action it will take. Long-press it to use the
other action for a single message. From a hardware keyboard, `Cmd+Return`
(`Ctrl+Return` on Android) uses the other action, or `Cmd+Shift+Return`
(`Ctrl+Shift+Return`) when Return inserts a new line. The button only offers
Steer when the running agent supports it.

## Queue messages offline on mobile

Mobile keeps local copies of draft attachments, so you can preview them and queue
messages while disconnected. Uploads resume when you reconnect. Drafts and queued
messages survive app restarts.

## Custom models

On web and desktop, use Settings → Providers → **Models** to add an unlisted model with a custom
name and options. Only options supported by the provider integration affect turns. Antigravity
uses its account catalog and does not support custom models.

To rename a built-in model on every client, edit the server's `settings.json` in its `userdata`
directory. Add a custom model entry with the built-in model ID and a new name under that provider
instance:

```json
{
  "providerInstances": {
    "codex": {
      "driver": "codex",
      "config": { "customModels": [{ "slug": "gpt-5.5", "name": "Team GPT" }] }
    }
  }
}
```

## Model defaults

Weavewing remembers your provider, model, and model options for new threads. A
project's configured model takes precedence; resetting that project setting
returns to the remembered selection.

Until you choose a model, a new thread starts with the first agent that is signed in and
ready: Codex, then Claude, then any other. Once you have begun to write, the draft keeps
the agent it shows, even when another one becomes ready.

If no agent is ready, the message box says what is missing, and so does a line below it while
you write. Select **Sign in** or
**Set up an agent** there to open the Welcome page for that computer. On the phone, do this in
Weavewing on the web or desktop.

Leaving reasoning level or service tier unset uses the provider's own configuration.
On mobile, tap the provider icon beside Send to change the model or reasoning level.

## Quote an assistant response

On web and desktop, select text within one assistant response and choose
**Cite in composer**. You can add a comment about the quote and write instructions
around it. On mobile, select text in a response and choose **Cite** in the text menu.

Select the quote in a draft or sent message to return to its source. If the source
is unavailable or has changed, the saved quote remains readable.

The chip shows your comment when it has one, or a short quote preview otherwise. Use the pencil
button to add or change the comment. To remove the citation, place the caret beside its chip and
delete it like other inline context. Copying, reloading, and restoring a
[stashed prompt](#prompt-stash) keep each comment
with its quote, and sending tells the agent which words were quoted and which comment you wrote.
The quoted text and comment count toward the message limit.

You can quote a question card the same way: its question, details and options, or the answer you
gave. The chip names the question, such as **Q3**. A quote alone doesn't answer the question, but a
comment that clearly decides it can. From **Collaboration**, the quote goes to the message box of the
question's own thread, and a notice offers to take you there.

In an HTML page an agent shows in the chat, or in an HTML artifact, select text and choose **Cite**
on the button beside it. The button shows the text it would quote, and only your click adds it. The
agent is told that the text is from that page and not your words. Pages shown before this version,
HTML files and channel posts can't be quoted this way.

On mobile, tap a quote's chip in a draft to read its source, text and comment, or to remove it.
Mobile can't quote code blocks, question cards or HTML pages, add a comment to a quote, or go to its source.

## Recall a sent prompt

Press `ArrowUp` in an empty composer to bring back the last prompt you sent in this thread. Press
`ArrowUp` again to go further back, and `ArrowDown` to come forward. Moving forward past the newest
prompt clears the composer. Recall walks the prompts loaded in the thread. Attachments, terminal
context, and other extras from the original message are not restored, only the text you typed. A
composer that holds an attachment or a picked element does not count as empty.

When the composer has text, the arrow keys move the caret as usual. Recall takes over only while
the text is an unedited recalled prompt, with the caret on the first visual line for `ArrowUp` or
the last visual line for `ArrowDown`, counting wrapped lines. Editing a recalled prompt turns it
into a normal draft.

## Suggested next prompt

Turn on **Suggest next prompt** in Settings > Labs. After a Claude or Codex turn completes, the
empty composer shows a predicted next message. Press `Tab` to fill it in, then edit or send it, or
press `Escape` to dismiss it. Each suggestion is one extra request that reuses the turn's prompt
cache, so it uses a little of your plan's usage. Claude skips suggestions on the first turn of a
thread and near usage limits. Codex needs version 0.165 or later; if Weavewing manages
Codex, update it in Settings > Providers. Codex follows a change to the setting at once; open Claude
threads follow it after they restart. Suggestions show on web and desktop.

## Edit an earlier prompt

On web and desktop, choose **Edit from here** beneath a sent message to rewind
the conversation to before that message. Choose **Revert and keep changes** to
leave workspace files as they are, or **Revert files too** to put the workspace back
to its checkpoint from before that message. That also undoes edits you made yourself.
File restore is only offered for threads running in a worktree, and it is
refused when another thread or agent session also uses that directory, a folder
inside it, or a folder that contains it, since
restoring would erase their changes. A thread that works in the project directory
rewinds the conversation only. The selected prompt and its attachments return to the composer for editing and
resending. Images and files stand where they stood in the text. Any unsent draft stays above the
restored prompt.

This removes the selected message and later conversation from the active thread
and provider history. It does not undo external actions or separate provider
memory. The action is available only when the provider supports rewind.

## Prompt stash

On web and desktop, press `Cmd+S` on macOS or `Ctrl+S` on Windows and Linux to save
the current prompt and its attachments for later. Wait for uploads to finish first.
Choose **Stashes** above the composer, alongside **Questions** and **Marks**,
to restore or delete a saved prompt. With an empty composer, the same shortcut
restores a single stash or opens the menu when there are several.

A stashed prompt with answers belongs to its thread: restoring it anywhere else opens that thread
and restores it there. If that thread is archived or was deleted, **Copy text** beside
the prompt under **Stashes** copies its text and answers, and the prompt stays there.

Stashes containing uploaded files must be restored in their original environment.
Those files are retained for 24 hours. After an upload expires, restore the prompt
and use **Attach again** or remove the missing file before sending.

## Voice input on web and desktop

Use the composer's microphone or `mod+shift+d` to dictate into your draft. Audio
is transcribed on an environment you choose in **Settings → Voice**; nothing is
sent until you choose one. See [Voice input](./voice-input.md).

## Voice input on mobile

Use your phone keyboard's dictation to speak into a chat draft. The scheduled
task prompt editor also has a microphone with its own transcription settings.

By default, audio stays on the phone. Local transcription needs a supported iPhone
with iOS 26 or later, or Android 12 or later with compatible Google speech services.
To use a paired environment instead, open **Settings → Voice → Transcribe on**,
choose the environment, and confirm. Finished recordings go only to that environment,
even when a draft belongs to another one. This also works on phones without local
speech recognition. If the chosen environment disconnects, dictation stops; it never
switches hosts. Choose **This device** to revoke access and discard pending audio.
For [cloud dictation](./voice-input.md#choose-where-audio-goes), open **Cloud providers**
under the environment in **Settings → Voice** and confirm which provider may receive recordings.
On Android, keep Weavewing open while recording and transcribing.

On-device dictation may need a network connection to download a speech model the
first time. After that it works offline for that language. iPhone dictates in the
first of your preferred languages (**Settings → General → Language & Region**)
that Apple’s speech model supports. If none is supported, it tries the app’s
language. Android transcribes on the device while you
record and finishes after you stop. Recordings can be up to five
minutes long. Canceling or an audio interruption discards the recording and
preserves your existing draft. Navigating to another screen keeps dictation active;
use the floating controls to finish or cancel. While recording, the screen stays
awake; it can sleep normally once recording stops.

Choose a preferred order in **Settings → Voice**. Voice input requests the first
connected microphone in the list. The list mixes kinds (built-in, other wired, other
Bluetooth, and CarPlay on iOS) with wired and Bluetooth devices you have dictated
with, listed by name. Drag to rank them together:
for example, put **Other Bluetooth** above your AirPods so a new headset is preferred
while the AirPods microphone stays low. By default, CarPlay comes after the built-in
microphone on iOS. Swipe a device left to forget it. Android may use another input
when the preferred microphone cannot be routed. Devices with the same name may share
a saved preference, but simultaneous same-name inputs remain separately selectable.

Weavewing deletes the temporary recording from your phone after transcription or
cancellation. The transcript stays in your draft until you send the message to the agent.

## Queued messages

On web and desktop, the composer shows **Interrupt** while the agent is working and the draft is
empty. Adding text or attachments replaces it with a send button that shows your
[Follow-up behavior](#send-while-the-agent-is-working): a queue icon for Queue or a steer arrow for
Steer. Click it or press your send shortcut to use that action. Hold `Cmd` on macOS or `Ctrl` on
Windows and Linux to switch the button to the opposite action, then click, or use the opposite-action
shortcut described above.

On web and desktop, queued messages appear at the end of the thread as dashed messages that have
not been sent yet. On mobile they appear above the composer. Each shows its text and any attached
images. **Send now** sends a message right away, into the running turn if there is one. You can
also edit or remove it.

When the current turn ends, waiting text messages for the same provider and model are sent
together in the next turn, with your messages first. Each message keeps its sender and reply
expectation. Attachments, provider commands, fresh sessions, restart continuations, an
automation's prompt, and a comment's check take separate turns. Native background continuations that collect buffered provider output also run
separately. Messages sent to an idle thread still start immediately.

If Weavewing restarts right after you sent a message, before the agent got it, the message goes out
again by itself. That needs **Continue threads after restarts** switched on and nothing else waiting
in the thread's queue. A message that may have reached the agent is held instead, and so are
`/compact` and `/logout`.

If you stop the agent or the server restarts, queued messages keep their order and are held.
So is a message that you or another agent sent into a running turn, if the agent may not have read
it; the turn goes on first, and the message waits for you. Another agent's message that was certainly
not sent goes out by itself once a later turn completes.
A message says why a restart holds it, and that the agent may have received it if that is not certain.
Until you send or remove it, the thread list marks the thread as needing you.
**Send now** sends that message only. **Take back** returns it to the composer, which must be empty;
a message with files can only be sent, edited or removed. A message that you held by stopping the
agent is marked **Paused, not sent**. Press **Resume** in an empty composer to continue. For
stopped runs and usage limits, this uses the provider's native continuation without sending a new
prompt. If the provider
does not support it, send a message to continue instead. If the original request never reached
the provider, Resume sends that request again.

Messages that were about to reach the agent together wait as one. You see all of them with their files
and the names of other senders, and they are sent or removed together. They can't be edited, and you
can take them back only if they are all yours and have no files.
A single message from another agent can be sent or removed, but not edited or taken back.

**Resume** also sends the messages that a restart held before they were sent. One that the agent may
have received waits for its own **Send now**, and Resume isn't offered for it.

Sending a new message also resumes a queue that you paused by stopping the agent, unless it steers a
turn that is already running. A message that a restart holds stays held: your new message goes out, and
the held one waits for its own button, so that the agent never gets it twice unasked. You can edit
or remove held messages without starting them. If a message was edited on another device since you
last saw it, sending, removing or taking it back does nothing and says so; check the new text and try
again. A thread can't be settled while one of your messages still waits in it.

The pencil on a queued message opens it in the composer for editing. The original message
stays in the queue until you save, and it is highlighted while you edit. The message's
attachments appear above the text with a remove control, and new images can be added the usual way.
The checkmark saves the queued message in place; **Cancel** next to it leaves it unchanged. Whatever
you had typed in the composer before starting the edit is restored afterwards. Reloading the page
keeps the edit open. If the queued message starts or is removed while you are editing, the edit
ends: changed content moves into the composer when it is empty, and into the [stash](#prompt-stash)
otherwise, so your other draft stays as it is. This waits until you pause typing and your files have
uploaded, and Enter sends nothing until then. A file whose upload stands still for 30 seconds is left
out and named. A notice says where your changes are. Answers are left out only when the agent has
confirmed the message that carried them. Opening another queued message puts an unsaved edit into
the stash as well, after the same wait.

On mobile there is no stash. A changed edit that is interrupted waits in a row above the message box
instead, also when the app closed before you saved it. **Take back** adds it below the text in the
message box, and **Delete** removes it, with **Undo** for a few seconds. When several edits wait, the
row shows the newest and how many there are. Finish editing another queued message before you take one
back. **Take back** also waits until the app is connected and the thread is up to date, because your
changes may have been sent in the meantime.

## Send later

On web and desktop, Shift-click the send button, press `Alt+Shift+Enter`, or choose **Send later**
in the command palette. Type a delay such as `45m` or `1h30m`, or a time such as `3:30pm` or
`tomorrow 3pm`. Check the preview and press Enter. You can also choose a preset or use **Pick date
and time**. The composer clears. Open **Scheduled** above the composer to see the message and its send time.

The server sends it at that time, even with every window closed. If the agent is working then, the
message queues like any other. **Send now** sends it right away, the pencil puts it back in the
composer, and the cross cancels it. Messages with files can be sent now or cancelled, but not edited.
Scheduled messages are also listed, and can be cancelled, under **Automations**. Mobile shows them
as wakes on the thread, which you can cancel there.

## Commands and skills

Type `/` for commands or `$` to add a skill from the selected environment and
provider. On mobile, both are also available before starting a thread on
**New task**.

The slash menu also includes skills unless you turn off **Settings → Chat →
Show skills in slash menu**, under Advanced. Only skills enabled for the provider are listed.

After you add or change skills, plugins, or MCP servers, use **Restart agent
session** in the command palette on web and desktop. The conversation continues,
and your next message starts the agent again with the new setup.

Provider commands must start the message to run. Weavewing commands such as
`/model` and skill mentions work on any line.

Send `/compact` in an existing conversation to reduce context usage when the
provider supports it.

Send `/clear` on its own, or pick it from the slash menu, to start a fresh session
in the same thread. Your next message goes to a new provider session that doesn't see the
earlier messages, and the thread marks where it began with **New session**.
Earlier messages and diffs stay in the thread. Dismiss the notice above the
composer to keep the current session instead.

On web and desktop, select the context meter in the composer to see token usage
and what fills the context. It appears once the provider reports usage. You
can also add **Context window** to the optional card in **Settings → Appearance
→ Thread details**.

For Claude, the popup shows what Claude itself measured after the latest turn, marked
**Measured by Claude**: a bar of MCP tools, built-in tools, instruction files, the system
prompt, skills, agents and the conversation, and what each MCP server costs, claude.ai
connectors included. Tool definitions waiting behind tool search are listed apart, because
they count only once Claude loads them. When Claude reports tool search is off for the
session, the popup says so along with Claude's reason when reported, because every MCP
tool's full definition then loads at the start. Threads from before this, and other
providers, show Weavewing's estimate instead, labelled as an estimate.

Open **Compaction** in the meter popup to see the provider’s latest report,
change the connection’s automatic compaction setting, or compact the current
thread. Choose **This thread** to save an override for the thread’s current
provider connection, or **Connection default** to change its default.
Each thread remembers its overrides when switching connections. An existing
override takes precedence until you reset it. Active work can defer a change
until the provider can safely resume the conversation.

For Codex, the popup shows the configured limit and whether it counts the full
active context or growth after the carried prefix. Codex can adjust the final
trigger for the model, so the configured limit alone cannot tell you how many
tokens are left before compaction. **Reset default** restores the
provider’s own configuration. For Claude, see
[compact long conversations](./providers-claude.md#compact-long-conversations).

## Goals

With Codex, Claude, and OpenCode 2.2.5 or later, send `/goal` followed by what "done" means, for example
`/goal all tests in packages/api pass`. The agent keeps working across turns
until it judges the goal met. The thread shows **Goal** while it works, and a
line at the end of the thread (above the composer on mobile) shows the goal and
its progress.

- `/goal` alone shows the current goal. `/goal clear` removes it.
- Codex and OpenCode also support `/goal pause` and `/goal resume`. Stopping
  their goal pauses it. Codex also pauses when its work ends without meeting the goal.
- Stopping Claude ends the current turn, but the goal stays set. Claude checks it
  again at the end of your next message.
- Sending a new goal, or `/goal resume`, while the agent works stops the current
  turn and starts the goal, unless you queue it. `/goal clear` and `/goal pause`
  stop the turn only when it is working on the goal. Other goal commands wait for
  the turn to end.

## Context in your message

Context you attach lands where your cursor is, as a chip inside your text: a terminal excerpt,
a review comment from a diff or file, a preview annotation, or a file. You can type before and
after a chip, move it by cutting and pasting, and delete it like a character. Hover a chip for
its brief details. Select a terminal excerpt to open its captured output, or select a review
comment, picked element, or preview annotation to open its full details. Chips read as "Terminal
excerpt, Terminal 1 lines 3-4" and similar to screen readers.

A pull request appears as its icon and number. Its color reflects whether it was open, draft,
merged, or closed when it was attached. Select it to inspect the captured title and branches,
then choose **Open pull request** to visit the pull request. On web and desktop, type `#` to browse the newest
pull requests in the current project's repository. Pull requests linked to the thread are included
from any repository and listed first, after any exact number match. Continue typing digits to filter the recent list
by any part of its pull request numbers. A complete number is also resolved directly, even when that
pull request is older than the recent list. Type a single word after `#` to search pull requests in
the repository by text. Choose a result to insert it as a chip.

Another thread can be context too. Type `@` followed by part of its title to pick one from
the same server, or from a machine it links to while the Linked environments beta is on; those
show the machine's name. On web and desktop you can also drag a thread out of the sidebar and
drop it on the composer; a multi-selection drops together. On any client, **Copy thread** copies a
link to the thread that pastes into a composer as its chip. The chip shows the thread's
current title and opens it when selected. Your prompt only carries a reference: the agent reads the thread's
history on demand, so attaching a long thread costs nothing until the agent looks. Attaching a
thread does not change it, and the agent cannot send messages to it unless you ask.

A thread from a linked machine, picked, pasted or dropped, stays a reference that the agent reads
on that machine. A pasted link to a thread on any other machine stays a link. Dropping a thread
from any other environment attaches a saved transcript file. The source
environment must be connected and up to date. The transcript includes the visible history and
saved text context at the time of the drop; later messages and the contents of attached files
are not copied. The agent can read the saved transcript after the source disconnects. Normal
file attachment limits apply.

Type `@` and part of a model or provider name, such as `@opus`, to name that model for the
agent, for example when delegating. It does not change the thread's model. Join words with
`:`, `/` or `-`, as in `@opus:opencode`.

An image you attach while there is text gets a chip at your cursor, so it sits beside the words it
belongs to. On web and desktop, point at the chip to see the image larger; click or tap it to open it.
An image without a chip shows as a thumbnail above the text. Deleting the last chip of an image or file
removes it from the message, and undo brings both back. Cut and paste a chip to move it.
The mobile app shows every image as a thumbnail as well, whether or not it has a chip; there,
deleting the chip leaves the image in the message.

Copy text that holds chips and paste it into another draft, in the same thread or another one,
and the chips come along with what they point to. Images and files are fetched again from the
environment they came from; while that happens the chip shows a dashed outline, and if it cannot
complete Weavewing tells you and leaves the chip for you to remove or replace. A chip whose
context is no longer available shows the same dashed outline; hover it for what to do.

Copying a message with the copy button, or copying text out of it, gives other apps readable
Markdown with a link in place of each chip. Older messages that were sent before chips still
show their context. Stashing a prompt keeps its chips and what they point to; restoring brings
them back.

On mobile, tap a chip to inspect its content. File references open the current file; attached
files show the copy that was attached to the message.

## Attached files

Select a file chip in your draft or a sent message to preview it. Code and JSON use syntax
highlighting; Markdown, HTML, CSV, and TSV offer rendered and raw views. Audio files have
playback controls. Large text files show a limited preview; save the file to read it in full.

On web and desktop, files open beside the conversation with the same controls as a workspace
file: a header row with the view toggle, **Copy contents** and **Save file**. On mobile, documents
open in the same file screen as workspace files; its menu holds **Copy contents**, **Save or
share** and **Open in file viewer**. Pictures, videos and PDFs keep their native viewers, and
other document formats such as Word or Pages open in the device's own viewer when it has one.
If nothing on the device can show a format, save or share it to open it elsewhere. A ZIP up to
50 MB opens as a folder list on every surface; on mobile, select a file inside it to preview,
save, or add it to chat.

## Images and videos in messages

Select an image or video attachment or link to preview it. Playback support depends
on your browser or device; save an unsupported video to open it in another app.

On web and desktop, right-click media to save it or copy its path or URL. On mobile,
touch and hold an image or video thumbnail and choose **Save or share**. On iOS,
return to the thumbnail to open this menu after watching a full-screen video.

File links refer to the environment's machine, including when you connect remotely.
Previews use the original file, even outside the workspace. Moving or deleting it
can break the preview, so save a copy if you need to keep it.

## Files outside the workspace

On web and desktop, each Files tab can start at its own folder. The bar under the tab
goes up one folder, returns to the workspace root, or takes a typed path. Right-click
a folder and choose **Use as Files root** to start the tab there, or **Open in new
Files tab** to keep this tab as it is. **New Files tab from here** opens a tab at the
selected folder. Each tab keeps its folder; a new Files tab starts at the workspace root.

Follow an agent's file link, or move a Files tab above the workspace, to read files
outside it.

A relative file link opens at that path in the thread's folder and nowhere else. On web
and desktop, when no file is there, the file view offers **Find**, which opens **Go to
file** with the link's path filled in. The file you pick opens at the linked lines.
On web and desktop, instruction files that agents load from a provider's config folder
or `~/.config` open ready to edit. Other files open read-only.

To edit a read-only file, select its **Read-only** badge, then **Allow editing…**, and
choose one of these options:

- **Allow this file** lets you edit that one file from any workspace. When the file
  is a link, the grant covers the file it points to.
- **Allow any file on this machine** lets you edit every file on the machine
  outside the workspace, from this workspace while it is open. Each worktree is a
  separate workspace.

Grants are saved on the environment. Every connected client allowed to write
files and run terminals can use them. Agents edit files through their own tools,
which these grants don't control. To turn editing off, select the
**Editable outside workspace** badge. The badge lists every grant on the
environment, and you can remove each one there. Weavewing never edits files in
credential folders, git metadata, hard-linked files, or its own state.

An HTML file outside the workspace cannot load scripts, styles, or images from
neighboring files.

## Finding and editing text in the file viewer

With a text file focused on web or desktop, press **Ctrl+F** or **Cmd+F** to find
text. Editable files also offer Find and Replace with **Ctrl+Alt+F** or
**Cmd+Option+F**. A formatted Markdown file is searched as you see it. To search
its Markdown source, choose **Show markdown source** first. For other rendered
text files, the viewer switches to the source and searches that.

Choose **Open in Vim** from the editor menu to open the file in a new terminal
tab on its environment. The terminal uses your shell's `vim` command, including
aliases such as `vim=nvim`. The menu offers Vim when the environment's terminal
shell is a Bourne-compatible shell or fish on macOS and Linux, or PowerShell or
cmd on Windows; with any other shell it explains why Vim is unavailable.

## HTML and PDF files in the file viewer

On web and desktop, HTML and PDF files open as rendered pages. Switch an HTML
file to source view to read its markup; a link to a specific line opens source
automatically. HTML previews cannot access your Weavewing session.

The file viewer recognizes images, HTML, and PDF files by their filename extension,
including filenames or folders containing `#` or `?`.

On mobile, select a PDF attachment or link to open it. iOS uses the native viewer;
Android opens a compatible installed file viewer.
