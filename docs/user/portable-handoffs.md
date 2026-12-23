# Context in portable handoffs

Weavewing transfers conversation context when you switch providers, continue through a portable
restart, or use a fork that the provider cannot resume itself.

## Forks, side chats, and drill-ins

A fork or side chat starts from a particular reply or finished turn. When the
provider supports a native fork from that point, the new chat inherits the
provider's history through it. The new question and any side chat instructions
are appended. The provider decides which input tokens it can reuse from its
cache. A native fork can preserve history and still have a cold first request.
Use **Get newest context** when you want a side chat to also see activity
that happened after its fork point.

Keep **Automatic** in the **Conversation history** section of **Thread details** to use a portable
handoff when native forking is unavailable. A side chat opened before the parent
finishes its first turn uses the available saved history. Choose **Require native
history** to stop the fork if its provider cannot preserve native history. Use the
source provider and a supported finished turn, or choose **Automatic** and create
the fork again. The fork’s details show which kind of history it received.

## Hand off a summary

Choose **Hand off** in the composer's conversation menu, a side chat, or **Conversation
history**. To summarize only through a particular reply, choose **Hand off from here** under
that completed reply. The dialog opens without starting a summary, so you can pick a summary
model or cancel without using tokens. Choose **Generate summary** to prepare it. Review the
text, choose a destination on the same environment, and add it to the draft. The handoff is
appended to any existing draft text. Send it when you’re ready.

Codex and supported Claude Code profiles prepare the summary in a temporary native
fork, using the thread’s selected model and reasoning settings. The source conversation
is unchanged. If the prompt cache has expired, the dialog warns that the first request
will not be cached. Native history can still have a cold cache.

Choose another summary model to summarize saved messages instead. If native preparation
is unavailable, choose **Use saved conversation**. This path uses a bounded portion of
saved messages and leaves out provider-only history and attachments. When summary
generation is unavailable, edit the excerpt or write the handoff yourself.

The summary model applies only to the summary. Picking a smaller one leaves the source
thread's model and the destination as they are, and the source model is not called.

Choose **Build without a model** when no model should run, for example when the source
model's quota is spent. Weavewing builds the handoff from saved records alone: the thread
brief, the thread's own instructions and decisions, question cards with their answers, and
your messages and the agent's replies, oldest first, with a pointer to the source thread.
Each message is kept whole or left out, never cut, and your messages are kept before the
agent's long reports, so a correction is not crowded out; a gap in the conversation says
what was left out there. The text presents all of this as a record of the source thread,
not as new instructions, and it marks the brief as possibly out of date when you wrote
after it was saved.
Temporary overrides and permissions from the source thread, and instructions that reach it
from a project or everywhere, are left out. It sends nothing to a provider, writes nothing,
and never switches to a model if a record cannot be read; its **Limits** section says what
it left out, such as older messages, tool activity, messages from other agents and
attachments. A thread from before a storage upgrade whose older messages have not loaded yet
is handed off without them, and the Limits say so; open that thread once, then build the
handoff again. From **Hand off from here**, it leaves out anything saved after that reply,
including a brief changed later, and marks a question card unknown when its saved record
cannot show whether it was answered by then. Servers without this choice do not show it.

The **Sources** index points to the original conversation and gives the saved brief revision.
For a whole-thread handoff, it also lists saved artifact versions, ticket references and
the goals or arcs the thread leads, belongs to or watches. These links can remain
after the last question closes. If a question belongs to an inactive goal or arc,
or Weavewing cannot verify its status, **Limits** counts the omitted cards and answers.
Weavewing marks external references as unverified and skips artifact
contents. Use your existing access to inspect the source. An artifact version identifies
saved output, and evidence of execution or delivery lives in the corresponding receipt.
For **Hand off from here**, the index marks workspace links and artifact versions unknown
because their state at that reply may differ from the current workspace.

## What a portable handoff carries

A handoff carries the whole conversation it covers: your requests, the agents' answers and plans,
and activity such as command outcomes, in their original order with their full text and user or
assistant role. That includes partial work from failed or interrupted turns. Your new request stays
separate and is never shortened to make history fit.

When you switch providers, move a thread to another folder or worktree, or continue a thread moved
from another machine without a native session, the **Context handoff pending** row above the
composer lets you choose how much of the conversation goes with your next message (and when you
move a thread to another machine, the **Continue on another machine** dialog offers the same four
choices up front):

- **Whole conversation**, the default, resumes the native session when the same provider can resume
  it (such as a Claude or Codex session moving to another machine with its files) and otherwise
  sends every saved message and command result as text. When sent as text, if any of it would be
  left out, because it does not fit the receiving model's context window or can no longer be read,
  the message still goes, carrying the conversation the way **Messages first** does, and that
  turn's handoff row says "Whole didn't fit · carried messages first" in red with what it left out.
- **Messages first** keeps the latest request and answer and the original request, then your newest
  messages in space reserved for them, then recent requests, answers and plans, and only then
  activity, as much as fits.
  An older message of yours is never carried without the newer ones, except the original request, and
  a very long one is shortened to its beginning and end. It leaves items out rather
  than failing; a turn fails only when even the handoff's description of what it carries does not
  fit, which can happen with any choice.
- **Summary** writes a concise Markdown summary of the conversation so far when the turn starts
  (showing "Summarizing N items…" while it runs) and hands that summary to the receiving provider
  along with references to read back any original item verbatim. For a full-thread switch from a
  provider that supports tool-free native summary forks, Weavewing asks the outgoing provider to
  summarize its native conversation first; for delta switches or other providers, it summarizes the
  saved conversation transcript with your configured text-generation model. Commands such as
  `/compact` and `/goal` that cannot receive inline history defer the summary until your next normal
  message when the receiving provider cannot inject history natively. If the summary cannot be
  generated or does not fit the available prompt budget, the message falls back to **Messages
  first** and the handoff row says "Couldn't summarize · carried messages first" in red (failing
  only if even the handoff's description cannot fit the available prompt budget).
- **Recent** sends the newest part of the conversation up to the size you pick, with nothing missing
  inside it, and leaves out everything older.

Commands and guest messages you approve carry what the pending row shows. Messages sent by agents
(including `weave_worktree_handoff`'s `continuationPrompt`), scheduled tasks and delegated tasks, and
messages from apps that do not offer the choice, carry messages first (or the carry chosen during a
machine move on that thread's first turn). Forks, merge backs and rewind summaries carry messages
first. Each handoff row shows what that turn carried and what was left out; a handoff never copies
tool calls made through MCP servers or other dynamic tools.

When a handoff leaves items out, it says how many and, when space allows, lists up to 20 of their
IDs, so the agent can read them back with Weavewing's thread-reading tool, including the remainder
of a long item. An item left out of a merge back lives in the child thread, so reading it back may
need the child thread's ID. For an important constraint, you can still repeat it in your next
message. Unless you choose **Summary**, a handoff copies saved messages rather than writing a
summary.

Codex receives historical messages directly when its installed version supports that operation.
Other providers receive the same messages as attributed conversation context. A handoff does not
copy the outgoing provider's reasoning, tool-call state, or attachments.

Weavewing reads the messages from the saved thread when the receiving provider's turn starts, so a
long handoff does not store a second copy of the conversation.

## Context limits

A handoff gets whatever room the receiving model's context window leaves after existing provider
context, your request and attachments, everything else sent with your request, such as related-chat
excerpts and waiting questions, and a reserve for instructions, tools, and subsequent work. There is
no separate size cap, so a model with a large window receives a long conversation whole.

If the target conversation has no room for the handoff, Weavewing starts a fresh provider
conversation with as much saved history as fits there and sends your request automatically. You do
not need to compact manually. If the request and attachments leave too little room even in a fresh
conversation, shorten the request or select a larger-context model. Weavewing never shortens your
request to make it fit.

Weavewing reads newest context from related chats only after it has chosen the target conversation.
When those excerpts are what leave no room, the request fails instead of moving to a fresh
conversation. Compact the target conversation or select a larger-context model, then send it again.

Recovery leaves running background work intact. Let it finish or stop it before retrying the handoff.

When a switch asks you to review the handoff, it shows which saved messages and tool results fit and
what would be left out. Open **Details** to see the estimated transfer size and available history
capacity. The target window can be an estimate until the model starts. The context meter attributes
an earlier reading to its reporting model until the selected model reports usage.

Weavewing uses available capacity information for your selected model and options, together with
provider context telemetry. Starting a fresh provider conversation clears prior usage, while keeping
known model capacity. Changing models or context-window options discards stale usage and compaction
thresholds.

These are estimates, not exact token counts. Saved text is charged one token for every three UTF-8
bytes, including attribution and JSON escaping, which overestimates typical English and code. When
no capacity information is available, Weavewing assumes a 128,000-token window. It reserves at least
16,000 tokens, or a quarter of the window when larger, for instructions, tools, and subsequent work,
and never more than half the window.
Images reserve an estimated 8,192 tokens each, independent of their file size; other attachments
reserve 4,096 each for their references. Existing context is estimated from saved activity when
usage telemetry is unavailable. Known smaller windows still constrain the handoff. Codex accepts at
most 1,048,576 characters in one request. When Codex receives history inside the request rather than
directly, Weavewing keeps the whole request, including the lines that name your attachments, under
that length. Image resolution, dense text such as hashes, custom models,
and hidden native context can differ, so the provider may still reject an input.

## Summaries for linked documents

Under **Documents**, choose **Manage → Summary** for a project Markdown file or
a Markdown artifact from the current thread. Ask your agent to read the original
and save a summary for this link. Two goals can use the same file and keep
different summaries. After the original changes, ask the agent to refresh each
summary you still need. Weavewing skips summaries that no longer match the file.

Changing the loading preference preserves the saved summary. A full-text pin
takes precedence until you unpin it. External Markdown links support reference
and full-text loading. Detaching a link leaves its original in place. A newly
attached link starts without a summary.
