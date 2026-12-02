# Context handoffs

Portable provider and fork handoffs replay saved conversation items as text. They do not claim
native provider context parity.

A handoff record names what it covers, not its text. `ContextHandoffServiceV2` stores
`history.sources`: the IDs of the covered items that `historicalMessage` can render (user and
assistant messages, plans, command executions, file changes, errors, interrupt results, and rewind
summaries), in order and grouped by the thread that stores them, since a fork's inherited items live
on its ancestors. At turn start, `deliverContextHandoffs` reads those items through
`readHandoffSources`, which takes each item's current run status from its thread. An item deleted
since the record was written counts as omitted. Records from older servers store a selected
`history.messages` instead; delivery uses those as they are and never reads the store for them.

Delivery selects from the combined items of every pending handoff against the turn's budget from
`handoffBudget`: the model window less native usage, the new request and attachments, and a work
reserve of a quarter of the window, at least 16,000 tokens and at most half of it. There is no fixed
cap. When everything fits, every item goes in order. Otherwise `selectHistory` keeps the latest
request, the latest answer and the first request, then conversation newest first, then tool output
newest first, and the context text counts and lists what it omitted. `estimateTextTokens` charges one
token per three UTF-8 bytes, for both history and the native-context estimate. An adapter whose
protocol limits one prompt's length sets `maxPromptChars`, which bounds the budget further; Codex sets
it to the 1,048,576 characters that `turn/start` accepts.

A provider handoff's `summaryText`, and the `summary` of its handoff turn item, is the coverage text
only. A merge-back's is a digest with one line per eligible delta item, each whitespace-collapsed and
cut at 240 characters; file changes carry their paths and checkpoints only a file count. Neither path
reconstructs provider-native session state, tool state, or approvals.

Provider handoffs cover either the full eligible app history or the delta since that provider last
participated. Fork merge-back handoffs cover eligible delta items from the child.

Legacy v1 continuation uses a separate algorithm. It considers only user and assistant messages,
walks backward from the newest message, and builds a transcript suffix within a 32,000-character
budget. Do not describe that migration budget as the limit for portable handoffs, and do not describe
the 240-character prefix as a migration rule.

A rewind with a summary stores the agent's summary as a `checkpoint_summary` handoff in the same
event batch as the split, so the conversation never rewinds without one. Turn start prepends it
inline, like side-chat context, only to a prompt the user wrote, and only into the conversation the
split continued: that provider thread, or its native conversation resumed under another account.
Scheduled, merge-back and fresh-context turns leave it pending. A provider switch's history carries
the summary as one historical message, so the other provider sees it while the continued
conversation still waits for it. Recovery after a failed native resume rebuilds history without
rolled-back runs, which include a rewind's archived turns.
Nothing returns the summarized turns to that conversation: Bring back adds the archive as a reference,
and a merge back from the archive sends only work done there after its fork point, which is the
summary turn. A crash between the provider accepting a prompt and the delivery record can send the
summary twice, and a fork made before delivery starts without it.
