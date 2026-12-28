# Context handoffs

Portable provider and fork handoffs replay saved conversation items as text. They do not claim
native provider context parity.

A handoff record names what it covers, not its text. `ContextHandoffServiceV2` stores
`history.sources`: the IDs of the covered items that `historicalMessage` can render (user and
assistant messages, plans, command executions, file changes, errors, interrupt results, rewind
summaries, and approval requests the user declined), in order and grouped by the thread that stores them, since a fork's inherited items live
on its ancestors. At turn start, `deliverContextHandoffs` reads those items through
`readHandoffSources`, which takes each item's current run status from its thread. An item deleted
since the record was written counts as omitted. Records from older servers store a selected
`history.messages` instead; delivery uses those as they are and never reads the store for them.

An approval request goes along only when its item has `declinedByUser`. The answer from the user's own
client sets it on Decline or Cancel. Discuss, an agent's answer, and a request that a restart, Stop or
the provider closed do not. A request without a command or other text is left out with its note, since
nobody could tell what was refused. When the user later approves exactly the same action in that thread,
the mark is cleared, and nothing says that they approved it, so the new agent asks again. The same
action means an equal `exactAction`: folder and arguments. Only the Codex adapter fills it. Claude's
permission requests name no folder, so a refusal there stays, as it does with every other adapter and
after an approval for a broader pattern.
A note sent with the refusal is `declineNote` on the request; its own message is left out of histories,
so neither is delivered without the other. Selection treats a refusal as something the user said, and
the chat replay after a compaction includes it too.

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

A provider handoff's `summaryText` starts as the coverage text only, and the `summary` of its
handoff turn item stays coverage text only. When a `summary` carry succeeds, the canonical switch
record's `summaryText` is replaced with the delivered summary envelope (which is stripped on the
wire), and any folded companion switch records clear `summaryText` so native occupancy counts the
summary once. A merge-back's is a digest with one line per eligible delta item, each
whitespace-collapsed and cut at 240 characters; file changes carry their paths and checkpoints only
a file count. Neither path reconstructs provider-native session state, tool state, or approvals.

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

A provider switch's or folder move's record (`create_with_handoff`) and an imported thread's first
record (`prepareLegacyImport`) store the resolved carry as `history.carry`. The orchestrator reads
`command.contextCarry` and `command.contextCarryExplicit` from `message.dispatch` (or `run.contextCarry`
and `run.contextCarryExplicit` when a queued run starts, validating queued provider-thread and
checkpoint-scope reservations against the current folder independently of the active conversation).
While `thread.pendingContextCarry` (or an earlier undelivered `manual_context` record's carry) is
pending, an older client's implicit `{ mode: "whole" }` without `contextCarryExplicit: true` yields
to that pending choice; only an explicit choice (`contextCarryExplicit: true`, emitted by move-aware
clients when a handoff is pending, or any non-`whole` mode) overrides it. Otherwise, a send with no
carry — such as one from an older client without `contextCarry`, `weave_thread_send`,
`weave_worktree_handoff`'s `continuationPrompt`, a scheduled task or a delegated task — stores
`messages`, because nobody is there to choose again. `thread.pendingContextCarry` is kept across
dispatch (including deferred `/compact` and `/goal` turns, pre-acceptance failures, and subsequent
folder changes) and is cleared only on `/clear` (`freshContext`), on non-deferred provider acceptance
in `ProviderTurnStartService`, or when native session restore binds `activeProviderThreadId`. Web and
mobile name a carry on every send (`startThreadTurn` and guest approval send the chosen one, else
`thread.pendingContextCarry`, else `whole`, adding `contextCarryExplicit: true` only when the server
advertises `contextCarryMoves` and a pending handoff has a resolved carry), so provider switches,
folder moves and machine moves without a native session share the same 4 carry choices.
`message.dispatch` and `thread.transfer` reject `recent` below 4,000 tokens, where the record's
coverage text could outgrow the stretch. The `contextCarry` capability covers `whole`, `messages` and
`recent` on provider switches; `contextCarrySummary` advertises `summary` so older servers never
receive a mode they reject; `contextCarryMoves` advertises unified context carry on folder and
machine moves.

On a machine move (`thread.transfer` / `weave_thread_transfer`), `contextCarry` `{ mode: "whole" }`
(or omitted, when `nativeSession !== "skip"`) carries the native Claude or Codex session when
supported and files travel, and falls back to `pendingContextCarry: { mode: "whole" }` on the
destination thread when the native session stays behind or fails to restore (clearing
`pendingContextCarry` once native restore succeeds and binds `activeProviderThreadId` with
`nativeMetadata.restoredCwd`, which preserves folder-change detection before the first local run).
Non-whole modes (`messages`, `summary`, `recent`) skip native session transfer and store
`pendingContextCarry` on the destination thread when the peer advertises `contextCarryMoves`
(degrading `summary` to `whole` if the peer lacks `contextCarrySummary`, or omitting `contextCarry`
for older peers while still skipping the native session).

Delivery applies the delivering run's own record's resolved `history.carry` when that run created a
pending carry record; on follow-up runs that deliver an earlier deferred record (such as after
`/compact` or `/goal`, including retries after `delivery.status === "pending"`), it honors an
explicit override (`contextCarryExplicit: true` or non-`whole`) and otherwise preserves the newest
pending record's stored `history.carry`. Without any carry record, delivery keeps messages first so
fork, merge-back, rewind-summary and side-chat records deliver as they did before carries existed:

Every delivered item is a heading that names its sender, then its text as one `quotedText` line,
the format the chat replay after a compaction uses, so no item can pass for a message from the user. When the user did not write an item, a line after
its quote says so again. After a message whose writer nobody confirmed, that line says that it
approves nothing, but that a stop in it may be the user's. A summary names its writer and is quoted the
same way. A thread that another computer moved here over a link below full access also tells its agent
once, and again after a compaction or a switch, that nothing from before the move is confirmed
(`unconfirmedThreadNote`). `weave_thread_read` says the same and names each message's sender.

- `messages` uses `selectHistory`: the user's newest messages in a share reserved for them, the
  latest request and answer and the first request, then conversation newest first, then tool output
  newest first. A message from the user is never kept when a newer one is missing, since that one
  may have corrected it. The user's answer to a review counts as such a message. When it cannot go whole, only the words the user wrote are kept or shortened, without the agent's question and file names around them. The chat replay after a compaction does the same. Only the first request may be, followed by a note of how many are missing.
  A user message too long for its space keeps its beginning and end around a count of the missing
  characters. Selection omits items rather than failing, but like every carry it fails with
  `ContextHandoffBudgetError`, and a generic error row,
  when the coverage envelope alone exceeds the budget.
- `recent` uses `selectRecentHistory` within the smaller of the budget and its `tokens`: the newest
  unbroken stretch of items, so nothing inside it is missing, and every older item is omitted.
- `summary` writes a Markdown summary at turn start and delivers it with the coverage header so the
  receiving model can still recover verbatim items with `weave_thread_read`. When the switch is a
  single `full_thread_summary` from one outgoing provider thread that has a strong native session
  and completed turn at `coveredRunOrdinals.to`, turn start tries
  `TextGeneration.generateNativeHandoffSummary` first (a tool-free native fork on the outgoing
  run's model, resolved in the outgoing conversation's original cwd from its `checkpointScopes` /
  `providerSessions` so folder moves find the session in its original folder). Otherwise (delta switches, multi-provider switches, unsupported outgoing providers,
  or a failed/empty native summary), it builds a bounded transcript with `selectHistory` (up to
  55,000 tokens, below the 180,000-character handoff prompt limit) and calls
  `TextGeneration.generateMessageSummary({ purpose: "handoff" })` on the thread's
  `textGenerationModelSelection` (falling back to the run's model selection). While summarizing,
  the run's `handoff` turn item stays in `status: "running"`; interrupting or failing the run
  before delivery settles it to `status: "failed"`, a deferred `/compact` or `/goal` settles the
  command's row to `status: "completed"` without a `carry` result so the handoff stays pending for
  the next normal turn, and a late summary checks the attempt is still running before injecting or
  updating state. If summary generation fails, returns empty text, or the generated summary does not
  fit the turn's budget, delivery falls back to `selectHistory` (Messages first) and reports
  `fellBack: true` with its omission counts. On every delivery batch, the canonical owner record
  stores the delivered envelope (`selected.context`) in `delivery.envelopeText` (stripped on the
  wire with `delivery`), companion records settled in the same batch store `delivery.envelopeText: ""`,
  and zero-item deliveries (summaries and coverage-only fallbacks) mark all source items omitted
  from verbatim replay so native occupancy counts each batch's delivered envelope once across
  summaries, fallbacks, and overlapping or disjoint mixed batches. On a delivered summary, the
  canonical switch record also stores the summary envelope in `summaryText` (stripped on the wire)
  and folded companion switch records clear `summaryText`.
- `whole` uses `selectHistory`, so when the switch's records would not deliver everything they
  cover, it delivers what Messages first would and the run's row records `fellBack: true`.
  Anything the switch covers counts: items left out for size, items no longer readable, omissions a
  record already holds, and any pending record's legacy summary text (a record with no `history`)
  that the budget leaves out. Records delivered beside the switch, such as a merge-back, do not
  count otherwise. Delivery never stops for a carry, so nothing is kept out of later history
  because of one. Dynamic tool items are never in a handoff's sources, so no carry sends them.

The carry and its outcome belong to the run that delivered. That run reports once, totalled over
its switch records, on its own `handoff` turn item: the item the orchestrator committed when the
run created the record, or for a later run a copy of the creating run's item (or one built from
the record when a merge-back took the only row), keyed by
`runSignalTurnItem({ runId, signal: "context-handoff:<id>" })`. Earlier runs' items are never
rewritten. A later run delivers a record only when the creating run deferred it, as a `/compact` or
goal command does.

Resume of an unsent run sends that run's whole input, every message it batched in order
(`unsentManualContinuationSource` and its `inputMessageIds`), once as its request, and turn start
leaves that run out of retry and recovery history.

`resolvePendingHandoff` in `packages/client-runtime/src/handoff.ts` shows the pending row for a
provider switch, and when `contextCarryMoves` is advertised, for a folder move (comparing the
active provider thread's latest root-run checkpoint scope or session cwd against the thread's
target folder) and an imported thread whose first turn will replay saved history without a native
session. It derives the queued source from actual delivery order (`queuedRunsInDeliveryOrder`) and
the server's inheritance predicate (`followsCurrentConversation`) because queued runs execute in
`queuePosition` order before the next send.

The `handoff` turn item is what clients read, because the wire drops a record's `history` and
`delivery`. At creation its `carry` holds `mode`, `recentTokens` and `coveredItems` (with
`status: "running"` for a non-deferred `summary` carry). When the run delivers, the item settles to
`status: "completed"` and gains `estimatedTokens`, plus `omittedItems`, `omittedToolItems` (the
omitted items that are not requests, answers, plans or handoff summaries; unreadable items are not
classified) and `fellBack` when `whole` or `summary` carried messages first; the record's
`history.carry` becomes the carry that applied.
