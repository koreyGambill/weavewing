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
`handoffBudget`: the model window less native usage, attachments, a work reserve of a quarter of the
window (at least 16,000 tokens and at most half of it), and the complete prompt that rides with the
history. `ProviderTurnStartService` builds that prompt in one function (the user's text with its
origin header, rewind and side-chat context, restart note, related-chat excerpts and waiting work),
measures it with a one-character stand-in for history, and sends the same function's output, so no
block is appended after the budget is set. There is no fixed cap. When the whole history fits its
complete envelope, every item goes in order. Otherwise the carry decides what goes, and the context
text counts what it omitted and lists up to 20 omitted IDs, newest last, when space allows. A
pending record whose items another pending record also names adds no header or items of its own, so
a delta and a wider recovery handoff deliver once, in the wider record's order. `estimateTextTokens`
charges one token per three UTF-8 bytes. The native-context estimate counts accepted native input as
text and delivered history as rendered, reading it through its sources wherever it is stored.

An adapter whose protocol limits one prompt's length sets `promptCharsLeft`, which renders the
measured prompt as the adapter will send it, attachment path lines included, and returns the room
left. It bounds inline history only, because injected history travels in its own request: Codex's
`turn/start` accepts 1,048,576 characters, and `thread/inject_items` has no limit Weavewing knows of.
The resume preflight measures the prompt without related-chat excerpts, which are read with a cutoff
taken after the session loads, so excerpts that leave no room fail the turn instead of starting a
fresh session.

A delivery records the IDs it omitted. A record that names `sources` derives the IDs it delivered as
its sources less those omissions, so the covered IDs are stored once; older records keep
`delivery.itemIds`.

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

## Carry

A provider switch's record (`create_with_handoff`) stores the send's `contextCarry` as
`history.carry`. The orchestrator copies it from the `message.dispatch` command, or from
`run.contextCarry` when a queued run starts, so a queued send keeps its choice. A send without one,
such as one from an older client, `t3_thread_send`, a scheduled task or a delegated task, stores
`messages`, because nobody is there to choose again. Web and mobile name a carry on every send
(`startThreadTurn` and guest approval send the chosen one, else `whole`), so only a switch's
record takes it: a folder move on the same provider stores none and carries messages first. A
peer import's `v1_import` history reaches its first send through `prepareLegacyImport`, which
stores no carry, so a machine move carries messages first whatever the send names.
`message.dispatch` rejects `summary` until the server can write one, and `recent` below 4,000
tokens, where the record's coverage text could outgrow the stretch. The `contextCarry` capability
covers only `whole`, `messages` and `recent`.

Delivery applies the delivering run's `run.contextCarry` when any pending record stores a carry,
and keeps messages first otherwise, so fork, merge-back, rewind-summary, side-chat and imported
records deliver as they did before carries existed:

- `messages` uses `selectHistory`: the latest request, the latest answer and the first request,
  then conversation newest first, then tool output newest first. It omits items rather than
  failing, but like every carry it fails with `ContextHandoffBudgetError`, and a generic error row,
  when the coverage envelope alone exceeds the budget.
- `recent` uses `selectRecentHistory` within the smaller of the budget and its `tokens`: the newest
  unbroken stretch of items, so nothing inside it is missing, and every older item is omitted.
- `whole` uses `selectHistory` and fails with `ContextHandoffDoesNotFitError` when the switch's
  records would not deliver everything they cover: items left out for size, items no longer
  readable, or omissions a record already holds. Records delivered beside the switch, such as a
  merge-back, do not count toward those, but any pending record's legacy summary text (a record
  with no `history`) that the budget leaves out also stops `whole`. The provider turn never starts.
  The row's `carry` records only counts, so a client cannot tell size from unreadable items; both
  read "Did not fit". Dynamic tool items are never in a handoff's sources, so no carry sends them.

The carry, its outcome and its failure belong to the run that tried the delivery. That run reports
once, totalled over its switch records, on its own `handoff` turn item: the item the orchestrator
committed when the run created the record, or for a later run a copy of the creating run's item (or
one built from the record when a merge-back took the only row), keyed by
`runSignalTurnItem({ runId, signal: "context-handoff:<id>" })`. Earlier runs' items are never
rewritten. A stopped `whole` writes `carry.failure = "does_not_fit"` with `omittedItems` and fails
the run, and the run-start failure path skips its generic error row because that row says why. The
record stays `ready` and undelivered on the target provider thread, and the thread stays on the
target provider, so the next send to that provider is not a switch: it delivers the record with its
own carry. A `whole` switch leaves the outgoing session up, busy or idle, so a stopped switch
changes nothing there; an idle one is released by its idle timeout.

The stopped run's message never reached a provider. `handoffCarryFailed` in
`@t3tools/shared/orchestrationV2ThreadError` is the one rule: a failed run whose own `handoff` item
has a carry `failure`. On the server, `readCarryStoppedRunIds` in `ContextHandoffService.ts` reads
the handoff items of the failed runs it is given and applies that rule, and every consumer asks it:
retry history and recovery history at turn start, switch history when a send or a queued run
switches providers, the queue hold in `startNextQueuedRun`, and manual continuation's check. None
of them treats a stopped request as delivered or waiting, so it never travels as history. Resume
sends the stopped run's whole input, every message it batched in order
(`unsentManualContinuationSource` and its `inputMessageIds`), once as its request.

Clients use the same rule. `deriveResumableRunId` offers Resume for such a run, and
`resolvePendingHandoff` in `packages/client-runtime/src/handoff.ts` shows the pending row for a
provider switch, skips every run its carry stopped, and switches from a queued run because it runs
before the next send, except while the latest run is a stopped one: Resume runs ahead of the queue
held behind it, so the row offers the choice again.

The `handoff` turn item is what clients read, because the wire drops a record's `history` and
`delivery`. At creation its `carry` holds `mode`, `recentTokens` and `coveredItems`. When the run
tries delivery, the item gains `omittedItems`, `omittedToolItems` (the omitted items that are not
requests, answers, plans or handoff summaries; unreadable items are not classified) and, once
delivered, `estimatedTokens`, and the record's `history.carry` becomes the carry that applied.
