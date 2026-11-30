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
by default and also covers QA cards and your tasks; see
[Waiting on you](#waiting-on-you). Each question appears in the
chat where the agent asked it, with its options and a note field. Choosing an
option or typing a note saves a draft; choosing the chosen option again clears
it. Nothing reaches the agent by itself: **Answer**, or `mod+Enter` in the card,
puts the answer in your message box, and it goes out with your next message,
together with anything you type. **Cancel** on the card, or removing the chip, takes it back out and keeps
your choice on the card as a draft.

**Discuss** puts a reference to the question in your message box and moves the
cursor there, for when you want to talk it over first: write what you want to
ask around the reference. Press **Discuss** again, or remove the chip, to take
it back out. The question stays open, and your choice and note stay on the card
as a draft. Once you send the message, the question reads **Discussing** and
leaves the count until you change it again. The agent replies in chat and, when
the decision is still open, asks it again as a newer question that reflects the
discussion. An answer whose note asks the agent something back goes the same
way: the agent replies in chat and reopens the question, which reads
**Discussing** with your choice and note kept as a draft.

Paste or drop an image into a question's note to show the agent what you mean.
The note gets a marker such as `[Q1 image 1]` and the card shows the image. The
image waits on the card and joins your message only together with the answer:
**Cancel**, removing the chip, dismissing or deferring the question
takes it back out, and the card keeps it. Deleting the marker from the note, the
image's remove button on the card, or removing the image from the message box
drops the image and its marker. Images follow the message box's limits on type,
size and count; an answer whose images would not fit is not added.

Each question shows where its answer is: drafted, in the composer, sent (your
message is waiting for the agent's next turn), or received once that turn
starts; or, for a discussion or a reopened answer, in the composer or discussing. A sent answer stops counting as waiting on you. Editing or cancelling
the queued message returns it with its draft. A closed question shrinks to one
line; click it to see the whole card again, with your choice and note, read-only.
A replaced question links to its replacement with **Replaced by Qn**, and the
newer question links back with **Replaces Qn**.

Questions also show in the **Waiting on you** strip above the composer, where
**Answer all drafted** queues every draft. **Open panel** shows every question beside the chat in one scrolling column,
where J and K move, 1 to 9 choose an option, and N defers. Its filters show
waiting, deferred, answered, or dismissed questions, and this device remembers
your choice. **Refresh questions** adds a request to your message box asking the
agent to withdraw questions that no longer matter and replace outdated ones;
it is sent only when you send your message.

An idle thread with questions waiting reads **Needs Decision** in the thread
list.

- **Not yet** defers a question. It leaves the count and no longer holds the
  thread open. The agent reopens it when its work comes to need that decision.
- **Dismiss** closes a question without starting a run, and leaves a line in the
  chat with **Undo**. The agent learns that you dismissed, deferred, or reopened
  questions with your next message.
- When the agent records an answer it read from one of your messages, the card
  says so, so you can reopen it if the agent misread you.

Turning the setting off hides all of this, including questions already asked.
Agents already running follow a change after they restart.

## Waiting on you

Three kinds of item wait on you: an agent's questions, landed changes with
something only you can check (QA cards, see [Thread sidebar](thread-sidebar.md)),
and Checklist tasks you own. An agent's request for work only you can do is a
task question, so it is listed and answered with the questions.

The **Waiting on you** strip above the composer counts each kind that has items
waiting, and how many you are discussing with the agent. Click it to list them
by kind. Each row's title shows its card in the chat, or Checklist for a task, and
its button is the one-click answer: **Answer** puts a question's drafted answer
in your message box, **Looks good** confirms a change, and **Done** finishes a
Checklist task. Looks good and Done start no turn. Escape closes the list. On a narrow
window each row keeps only its title and button. The strip hides when nothing
waits on you.

Deferred questions, items you are discussing, and changes the agent is fixing
leave the count. A QA card or task card has **Discuss** too, which works as it
does on a question.

A card that your messages refer to shows a counter such as **1/2** beside its
status. Press it to scroll the chat to each of your messages about the item in
turn. It counts the messages that cite the card, such as a Discuss or an answer,
and for a question or task the message the agent recorded your answer or outcome
from. A QA card counts only Discuss messages and messages that cite it, not the
message the agent recorded its outcome from, because that message cannot always
be told apart from a later, unrelated one.

### Your tasks

When an agent needs something only you can do, such as granting access,
rotating a secret or approving an account, it asks it as a task question instead
of asking in its reply. The card is a question card labeled **Task** beside its
number, such as **Q4 · Task**, with the answers **Done**, **Done, but…** and
**Won't do**, plus any the agent adds. Use the note for what is different or
why. Answer, defer, discuss or dismiss it as you would any question; your answer
goes into the chat like a question's. When what you need to do changes, the
agent replaces the card with a new one.

Tasks from before task questions, numbered T1, T2 and so on, stay as Checklist
cards with **Dismiss**, **Discuss** and **Done** until you close them. Done and
Dismiss start no turn; the agent hears with your next message. A task you add
yourself in Checklist joins the strip without a card. A closed task shrinks to one
line with **Reopen**.

When you tell the agent in chat that a task is done or no longer needed, it
records that on the card as **Recorded by the agent**, with your words on hover,
so you can reopen it if the agent misread you. An agent can close your task
only from your own message in its current turn; it cannot mark one done on its
own, and it must say why when it cancels one.

With each message you type, the agent sees what still waits on you and what you
changed since your last message, so a short reply such as "done, rotated it" is
enough. Questions are listed only where the agent has the question tools; tasks
and changes to check are listed in every thread. Changes with a problem the
agent owes a fix for are also listed on turns you did not start, such as a
scheduled run. Compaction, goal commands and a resumed turn carry none of
this; the next ordinary turn does. A thread with items waiting shows one count in the thread
list; hover it to see them by kind. **Waiting on you** at the top of the thread
list gathers every such thread in one place (see
[Working with threads](thread-sidebar.md)). Such a thread stays out of automatic
settling until you answer or close them; you can still settle it yourself.

**Waiting-on-you cards** in **Settings → Threads** turns all of this on or off,
and with it the agents' question tools. A machine where **Agent questions** was
turned off in Labs keeps it off.

## Agent work

**Agent work** keeps the work an agent takes on, what changed, and how to try it.
Choose **All threads and machines** to review work across connected environments,
including archived and settled conversations. Each entry links back to its thread.
Disconnected machines show that their work could not be loaded.

QA of landed work lives in the **Evidence** view of the side panel (see
[Thread sidebar](thread-sidebar.md)). Pending QA does not stop routine work or
authorized landing.

A QA card leads with one check: where to start, what to do, and what to expect.
Open **Evidence** on the card to see the landing, review, checks, captures, and
gaps. A card can still need your attention when it says “No QA check was
recorded.” You can open its evidence, discuss it, dismiss it, or choose **Looks
good** if you already checked the change.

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

## Marks and related threads

Marks collects links from chat, keeping each URL's first appearance. Search,
filter, sort, and choose columns before copying. **Copy all** produces plain-text
rows using your visible columns and current results. The agent can add a link
description when useful.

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
add it to the composer, then send it. You can include the T3 thread ID in the file. The note includes a
terminal resume command when the provider has a resumable session.

Paste or drop PNG, JPEG, GIF, or WebP images (up to 10 MB each) into a note. T3 saves
them in a folder beside the note file and links them relatively, so the note still shows
them in other Markdown viewers. Images stay on disk when you delete their link.

Workspace is available in web and desktop builds with workspace support. An
older connected environment needs a build with support before it can serve the
panel.

## Context and usage: loads and tokens

Open **Details** in the side panel; its **Context and usage** part has Loads, Context and Tokens.

Loads shows file reads, skill loads, and related tool activity observed in the
conversation. Use Refresh to update these views while an agent is working. Reported events and events inferred from command text are labeled
separately. A command mentioning a file does not prove every byte reached the
model, and an unavailable tool result has no invented token count.

Tokens shows the usage the provider reported for each turn, including cache
accounting when available. Instruction sizes are a separate estimate from the
actual application payload prepared for a turn. They break down T3 instructions
by section, application context, and custom prompt additions. Estimates use
UTF-8 bytes divided by four. They are not billed token counts, and they should
not be added to the provider's totals.

Hidden provider harness instructions remain unknown. Earlier turns without an
instruction snapshot stay unavailable rather than inheriting today's prompt.

## Agent context

**Settings › Agent context** shows everything that shapes what a new session
receives for one provider and project: instruction files with their `@` imports,
skills grouped by where they come from, and the compiled order under **View
compiled**. **Edit in Settings** in Context and usage opens the same view for a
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
