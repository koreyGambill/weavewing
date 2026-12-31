# Thread workspace

Open **Workspace** in a started conversation or search for **Open workspace** in
the command palette. It keeps questions, action items, design explanations, and
catch-up notes beside the conversation. Groups can nest, and an item's short
reference stays the same when it moves.

Ask the agent to **workspace this for later** when you want something saved.
The agent can organize and update the board without stopping its other work.
Ordinary chat does not populate the board automatically. The Workspace badge counts
unanswered questions and unfinished action items. Section tabs show their item counts.

## Questions and action items

Questions can offer one choice, several choices, or a written answer. A recommended
choice shows the agent's advice. It is never selected on your behalf.

Your answers and action notes save as you work and stay private from the agent
until you send them. **Add to chat** places one response or all ready responses in
the composer, with readable answers and references back to the workspace items.
Review or edit the draft, then send it. Completed action items are ready to add
even without notes. If saving fails, your draft remains available to retry. A
conflicting edit from another device needs resolving before you add responses.

Action items hold outstanding needs and future work. Mark one done or reopen it
without starting an agent run. Add it to chat when you want the agent to act on
its status or your notes.

## Agent questions

Agents ask for the decisions they need as questions without stopping their
work, while **Waiting-on-you cards** is on in **Settings → Threads**. It is on
by default and also covers your tasks; see
[Waiting on you](#waiting-on-you). Each question appears in the
chat where the agent asked it, with its options and a note field. Pick an
option, write a note, or both; either saves a draft, and choosing the chosen
option again clears it. Nothing reaches the agent by itself: **Add to message**,
or `mod+Enter` in the card, puts your response in your message box, and it goes
out with your next message, together with anything you type. While it is there
the button reads **Remove from message**, and picks or note edits on the card
update the chip. Removing it, from the card or the chip, keeps your choice and
note on the card as a draft. In the phone's **Questions** sheet, **Take out**
and **Send 1 answer** take the place of the other buttons then: Take out removes
the answer again, and Send sends your message with every answer in it.

A pick, with or without a note, answers the question and closes it when you
send. A note with nothing picked is a discussion instead: the question stays
open, reads **Discussing** once you send, and leaves the count until you change
it again. The agent replies in chat and, when the decision is still open, asks
it again as a newer question that reflects the discussion. On a question with
no options the note is the answer; tick **Keep open** to send it as a
discussion instead.

When the options look different, such as layouts or styles, the agent can show
them as pictures. Click a picture to open it large; step through the other
options with the arrow keys, pick one with **Select this**, and press `Escape`
to go back. Click the part under a picture, with its title, to pick that option.
When the options are many small symbols, one click on a symbol picks it, and
hovering over it shows it larger. Each option's cost and the agent's reasoning are under **Cost and
reasoning**. Design choice cards an agent asked before this (numbered G) still
show as they did.

Paste or drop an image into a question's note to show the agent what you mean.
The note gets a marker such as `[Q1 image 1]` and the card shows the image. The
image waits on the card and joins your message only together with the answer:
**Remove from message**, removing the chip or snoozing the question
takes it back out, and the card keeps it. Deleting the marker from the note, the
image's remove button on the card, or removing the image from the message box
drops the image and its marker. Images follow the message box's limits on type,
size and count; an answer whose images would not fit is not added.

Each question shows where its answer is: drafted, in the composer, sent (your
message is waiting for the agent's next turn), or received once that turn
starts; or, for a discussion or a reopened answer, in the composer or discussing. A sent answer stops counting as waiting on you. Editing or cancelling
the queued message returns it with its draft. An answered question keeps its
whole card in the chat, read-only, with your choice marked and your note. A
withdrawn or replaced question shrinks to one line; click it to see the whole
card again.
A replaced question links to its replacement with **Replaced by Qn**, and the
newer question links back with **Replaces Qn**.

If you correct an answer in chat and the agent records it, the original card
shows the latest interpretation under **Recorded by the agent**. Use **Show
your correction** to read your exact message, or open **Answer history** to
see who recorded each earlier answer.

Questions also show under **Questions** above the composer, where
**Add 3 to message** puts every draft in your message box. The button also stands above
the composer while you have answers that are not in your message yet. The hourglass under the composer opens
a quick look above your draft, with the same tabs as the panel. Open flags add a
small dot to the hourglass rather than to its number, and a thread with nothing
else waiting opens on **Flagged**. **Open in panel** opens the selected tab in
**Collaboration** beside the chat. You can also open Collaboration with the
hourglass on the right. The panel has **Questions**, **Answers**, **Tasks**
and **Flagged** tabs. In the quick look, select **History** beside the tabs to
include earlier items without changing the counts. On **Flagged**, expand
**Received and dismissed** instead.
Rows with a timestamp show how many messages you sent in that thread
since the item appeared. **This turn** means you have not sent
another message since then. The count stops at **99+ turns ago**. Questions whose thread has
stopped come first and read **Blocks thread**, and questions you set aside fold
under **Set aside**. The thread filter shows **This thread** when Collaboration opens,
and switches to **All threads** or to another thread. An empty list says how many other threads have something for you. Expand a question to read and answer it in place. Choose **Show Q4 in chat**
for a question numbered Q4 to find the original exchange. A link to a question opens its
card in Collaboration at once when that part of the chat isn't loaded. When the question no longer waits, it
says so and shows your answer or what became of it. Answering in
Collaboration puts the answer in the originating thread’s composer and opens
that thread if needed.
J and K open the next or previous row and take the keyboard into it, 1 to 9 choose an option, and N
snoozes until you reopen, with **Undo** where the question stood. In a text field these keys are
letters; press Escape to leave it. Any other letter goes into the open question's note. With no
question open, a number or N first opens one and answers nothing. A word typed at once that begins
with one of these letters stays whole, such as "just the first". **Answer N**
queues every drafted answer of the chosen thread, or of the thread on screen.
**Refresh questions** adds a request to your message box asking the agent to
withdraw questions that no longer matter and replace outdated ones; it is sent
only when you send your message. The Collaboration badge counts questions and tasks
in every thread, not answers; hover it to see each kind. Overrides, older
permanent guidance and what an agent proposes live in the thread's
**Context → Overrides** and add nothing to the badge. It turns amber while a question blocks its thread.

In **Flagged**, an agent can point out a passage worth keeping, such as a reply
ready to forward. Open the flag to read or copy the passage. **Got it** records
that you received it without sending a message or starting a turn. **Dismiss**
sets it aside. Both actions keep the passage in **Received and dismissed** on
the web or in **History** on mobile. Only **Save to Marks** adds a personal
bookmark. Flags stay out of the task count. When a passage the agent wrote
never reached the thread, for example because its turn was stopped, the flag
shows the copy saved when it was flagged. You can copy it and choose **Got it**,
but it has no place in the thread to open or save to Marks.

An idle thread with questions waiting reads **Needs Decision** in the thread
list.

- **Snooze** sets a question aside. It leaves the count and no longer holds the
  thread open. Choose when it comes back: when you reopen it, after a number of
  the thread's turns, at a time, or when the agent needs it. The optional line
  below the choices tells the agent when to bring it back. A question snoozed
  for turns or until a time returns to the count by itself, also after a
  restart; the agent reopens one snoozed until it needs it only when its work
  cannot go on without the answer.
- **Dismiss** closes a question without answering or starting a turn. Use
  **Undo** in chat or **Reopen** on the card to bring it back. The agent learns
  which questions you dismissed, snoozed or reopened when you next send a message.
- When the agent records an answer it read from one of your messages, the card
  says so, so you can reopen it if the agent misread you.

Turning the setting off hides all of this, including questions already asked.
Agents already running follow a change after they restart.

## Waiting on you

Above the composer, **Questions**, **Answers**, **Tasks** and
**Marks** show only what needs your attention in this thread. The row disappears
when you’re caught up. Choose a button to see its list without losing your draft.
On a narrow phone you may see just the icons and counts.

**Questions** includes requests for work only you can do. **Add to message** puts
your draft answer or discussion in the composer. **Answers** lists replies ready to
read. **Tasks** lists checklist items assigned to you. Marking one **Done** starts
no turn. Proposed instructions and decisions wait under **Proposed** in the
thread's **Context → Overrides** instead. On mobile, open the thread's menu,
choose **Thread details**, then **Overrides**. **Add override** there works as
on desktop, including **Send to affected threads immediately**, with a week, a month or
three months as its end. It lists
the thread's **Overrides**, each with **End now**, then any **Permanent guidance** from before
overrides with **Edit** and **Withdraw**, then **Proposed** items to confirm,
edit, discard or reject, and **Show history** for ones replaced, withdrawn,
discarded or expired; an override ended early shows there as withdrawn.
Neither the composer row nor **Waiting on you** counts them.

When an agent applies, changes or ends an override, the bell shows one pending
alert for that change. Only the issuing thread shows the **Overrides** block
above the composer. If a lead changes a worker’s override, look in the lead’s
thread to compare the old and new values and see the reason, scope and end time.

Choose **Acknowledge** in that thread or in **Channels → Alerts**. Acknowledging
once clears both notices across your devices. Opening the alert or marking
everything read leaves it pending. Acknowledgment does not change whether
the override is in effect. Each later change has its own alert.

**History** keeps the changes, including those you acknowledged. **Undo**
reverses a change in the thread that holds the override. It can restore an
override that an agent ended early. If someone has since changed the override
or its end date has passed, the block explains why Undo is unavailable.

**Marks** lists personal to-dos you flagged in the conversation. Select one to jump
to its passage, mark it **Done**, or choose **Snooze** to hide it until a time you
pick. To change or cancel a reminder, open **Marks** beside the chat or choose
**Show snoozed and done** in the mobile Marks sheet.

Below the composer, **Collaboration** stays beside **Agents**. Open it for snoozed
questions, discussions, answers still owed, history and other threads waiting on
you. **Goals** appears here when the thread has goals. On mobile, **Waiting on you**
at the top of the thread list also gives you access to other threads.

A thread whose agent has stopped until you approve or answer something comes first
in every list of threads waiting on you. It adds one to the count, beside any open
questions and tasks, and a helper's or side chat's request counts on the thread it
works for. In Collaboration these threads sit above **Questions**.

To look back at approvals, open the thread filter in Collaboration and turn on
**Answered approvals**. The list covers this thread with its helpers, or every thread, newest
first by day. Each row says what was asked, how it ended, when and how long it waited, which
helper asked for which lead, and why. Without a **Why** line, no reason was given.
**Cancelled** means the request was withdrawn, for example because you stopped the turn;
**Expired** means nobody answered before the agent's session ended.
**Allowed by your earlier choice** means you were not asked, because you had already allowed it.
Behind the thread's name,
newer requests show the permission mode it was set to when it asked. Select a row to see the
whole request in its chat.

A row shows only the first 80 characters of a command, and ends sooner where something that
looks like a password, token or key begins. Not every kind is recognized. **and more** says that
the command goes on after it. The search covers thread names and kinds of action, not commands.
Agents can read the same short rows for threads they may read, but they cannot approve anything
there. Programs outside this computer get nothing.

Snoozed threads leave both the count and the other-threads list until they wake; choose
**Show snoozed threads** to list them, and the entry stays, without a number,
while only snoozed threads hold something.

Snoozed questions and items you are discussing leave the count. A task card has **Discuss**, which puts a reference to the task in your message
box so you can talk it over.

A card that your messages refer to shows a counter such as **1/2** beside its
status. Press it to scroll the chat to each of your messages about the item in
turn. It counts the messages that cite the card, such as a Discuss or an answer,
and for a question or task the message the agent recorded your answer or outcome
from.

### Your tasks

When an agent needs something only you can do, such as granting access,
rotating a secret or approving an account, it asks it as a task question instead
of asking in its reply. The card is a question card labeled **Task** beside its
number, such as **Q4 · Task**, with the answers **Done**, **Done, but…** and
**Won't do**, plus any the agent adds. Use the note for what is different or
why. Answer, snooze or discuss it as you would any question; your answer
goes into the chat like a question's. When what you need to do changes, the
agent replaces the card with a new one.

Tasks from before task questions, numbered T1, T2 and so on, stay as task
cards with **Dismiss**, **Discuss** and **Done** until you close them. Done and
Dismiss start no turn; the agent hears with your next message. A task you add
yourself in Marks joins the row without a card. A closed task shrinks to one
line with **Reopen**.

When you tell the agent in chat that a task is done or no longer needed, it
records that on the card as **Recorded by the agent**, with your words on hover,
so you can reopen it if the agent misread you. An agent can close your task
only from your own message in its current turn; it cannot mark one done on its
own, and it must say why when it cancels one.

With each message you type, the agent sees what still waits on you and what you
changed since your last message, so a short reply such as "done, rotated it" is
enough. Questions are listed only where the agent has the question tools; tasks
are listed wherever the agent has the list tools. Compaction, goal commands and a resumed turn carry none of
this; the next ordinary turn does. A thread with items waiting shows one count in the thread
list; hover it to see them by kind. The Inbox's **Waiting on you** tab
gathers every such thread in one place (see
[Working with threads](thread-sidebar.md)). Such a thread stays out of automatic
settling until you answer or close them; you can still settle it yourself.

**Waiting-on-you cards** in **Settings → Threads** turns all of this on or off,
and with it the agents' question tools. A machine where **Agent questions** was
turned off in Labs keeps it off. Threads that have stopped for you still show under
**Waiting on you**.

## Agent work

**Agent work** keeps the work an agent takes on, what changed, and how to try it.
Choose **All threads and machines** to review work across connected environments,
including archived and settled conversations. Each entry links back to its thread.
Disconnected machines show that their work could not be loaded.

Verification entries distinguish a run by another thread from the implementing
thread's own report. Source review stays labeled as source review, with the tested
revision, evidence, and remaining gaps when supplied.

## Design and summary

Design holds the agent's explanations, context, diagrams, and documents. Ask for
changes in chat. Summary covers the whole conversation so you can catch up on
what happened, what changed, and the current state. Future work belongs in Action
items.

## Child preamble

The **Record** tab has a **Child preamble**: standing instructions added to the
task of every delegate this thread starts, such as which checkout to use or which
checks to run. The child sees it marked as coming from this Workspace, and the
delegate's own task wins where they differ. Native subagents and new threads do
not receive it, and no conversation history is copied. You can also ask the agent
to set it.

## Links and related threads

**Library** collects links from chat beside everything else agents made or pointed to. The agent can name
a link and describe it when useful. See [Library](thread-sidebar.md#library).

Threads shows related conversations and why they matter. The clock in the chat
header opens **Recent Threads**. Back and Forward follow your navigation path.

## Context marks

Ask your agent to save a finished turn as a named context mark in Workspace,
then start workers from that mark. Each mark keeps its original conversation
point when the source thread continues. Workers can share that point and still
use separate checkouts. Reviews start with fresh conversation context unless
you ask them to inherit a point.

The worker's Lineage shows its context source and whether it received a native
fork or portable conversation context. A busy source or a different provider
uses portable context, which can omit older history to fit the context budget.
Files stay at the worker's checkout state. The worker receives a summary of
file changes since the marked point when its snapshot is available.

## Personal notes

Personal notes are yours. Choose a notes directory for each environment to save
thread notes as Markdown files. Preview the current Markdown draft without sharing it.
Notes remain private until you select text and
add it to the composer, then send it. You can include the Weave thread ID in the file. The note includes a
terminal resume command when the provider has a resumable session.

Paste or drop PNG, JPEG, GIF, or WebP images (up to 10 MB each) into a note. Weave saves
them in a folder beside the note file and links them relatively, so the note still shows
them in other Markdown viewers. Images stay on disk when you delete their link.

Workspace is available in web and desktop builds with workspace support. An
older connected environment needs a build with support before it can serve the
panel.

## Context usage: loads and tokens

Open **Context** in the side panel; its **Usage** tab has Loads, Context and Tokens.

Loads shows file reads, skill loads, and related tool activity observed in the
conversation. Use Refresh to update these views while an agent is working. Reported events and events inferred from command text are labeled
separately. A command mentioning a file does not prove every byte reached the
model, and an unavailable tool result has no invented token count.

Tokens shows the usage the provider reported for each turn, including cache
accounting when available. Instruction sizes are a separate estimate from the
actual application payload prepared for a turn. They break down Weave instructions
by section, application context, and custom prompt additions. Estimates use
UTF-8 bytes divided by four. They are not billed token counts, and they should
not be added to the provider's totals.

Hidden provider harness instructions remain unknown. Earlier turns without an
instruction snapshot stay unavailable rather than inheriting today's prompt.

## Agent context

**Settings › Agent context** shows everything that shapes what a new session
receives for one provider and project: instruction files with their `@` imports,
skills grouped by where they come from, and the compiled order under **View
compiled**. **Edit in Settings** on Context's Usage tab opens the same view for a
thread.

Each row names the real file behind any link, its Git repository and whether it
has uncommitted changes, and its estimated size. Skills show what their listing
costs on every turn and flag the same skill offered from more than one place,
such as a user copy and a plugin copy.

**Edit** saves to the real file, so links keep pointing at it. If the file
changed since you opened it, the save stops and asks you to reload. Text between
`<!-- overwing standards` markers is generated and read-only here. Plugin and
`npx skills` copies, and project skills that link outside the project, open
read-only with **View**.

**Weavewing prompt** shows the text Weavewing adds for every agent. You can replace
two parts of it, **Questions** and **Tracked answers**, on each computer, or save
one empty to leave it out. Your version applies to new sessions, and a thread that
is already open takes it when its session next opens; in Cursor, only once its
conversation has been compacted. When Weavewing's suggestion changes after your
edit, the part says so and shows what changed. **Keep mine** hides that until the
next change, and **Back to the suggestion** removes your version.

**Uncommitted edits** lists each repository with changes, its branch, and any
untracked files that look like secrets, such as `.env`. **Ask an agent to
commit** starts a new thread in that repository with the selected provider and
its default model. The agent commits every change, moves, deletes or ignores
files that should not be committed, and tells you which ones and why. It does
not push. A repository that is not yet a project is added as one.

**Load watchers** decide which tool calls the Loads tab labels as
knowledge loads. A shell command watcher matches its words in order, such as
`overwing search`. A tool watcher matches the tool name, where `*` matches any
run of characters, such as `mcp__vault__*`.
