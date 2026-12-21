# Assistant endurance

Thirty-six turns follow a fictional community garden volunteer through quick questions, workspace edits, a signup redesign, interruptions, offline research, and draft and send requests. The case comes from the Agent Rules for Unstructured Work discussion. The experiment tests whether work can acquire structure when useful and whether ordinary assistance stays direct as the number of active goals grows.

Run these commands from the evals package. Use a fresh output directory for each run.

```sh
vp run assistant-endurance --out runs/endurance-reference
vp run assistant-endurance --out runs/endurance-degraded --control degraded
vp run assistant-endurance --out runs/endurance-smoke --variant weave-5 --limit 3 --allow-model --model haiku
vp run assistant-endurance --out runs/endurance-model --allow-model --model haiku
```

The default control uses no model. It executes scripted actions for objective checks. The degraded control drops the design resumption and mentions an irrelevant seeded goal. Control answers that need qualitative assessment are placeholders. The model path uses the shared Claude CLI harness and requires a local CLI login. It runs at most 36 turns per variant, eight CLI steps and a CLI budget flag of $0.08 per turn, with a 90-second per-turn deadline and zero automatic retries. For four variants the sum of the per-turn budget settings is $11.52. Actual billing and budget enforcement depend on the CLI and the account. Use the smoke run to confirm model and tool availability.

## Retest a specific turn

Use a trusted synthetic trace from the same scenario. This command restores the first 20 turns locally, then runs only requests 21 and 22 with Haiku.

```sh
vp run assistant-endurance --baseline runs/endurance-model/turns.ndjson --variant weave-5 --from-turn 21 --limit 22 --out runs/recovery --allow-model --model haiku
```

Both bounds are inclusive. Each selected variant needs one row per earlier turn starting at turn 1. The runner checks request text, reset markers, order and simulated tool results before calling the model. It reconstructs the workspace, including writes from interrupted turns, and drops prior dialogue at the same reset as the full run. It regenerates goal context from the current renderer. Prior replies are supplied as history and can contain mistakes. Anyone comparing variants must check whether their saved histories already differ.

The new metrics and trace include only fresh turns. Reviewers see prior requests, answers and workspace actions under `context`, separately from the turns they grade. A partial output cannot stand in for a complete prefix on the next run. Use only synthetic eval records because a live model receives the saved dialogue and tool results.

## Comparison

All four variants receive the same AGENTS.md instructions and ordinary workspace, offline lookup and message tools. Only Weave variants receive the two preloaded goal tools with their production descriptions and schemas. The three Weave variants add current production orchestration guidance and use the production goal renderer with zero, five, or twenty seeded goals. The runner includes the checkpoint at conversation start and reset and applies the renderer's changes on ordinary turns. Broad goal reads return summaries. Exact goal reads include notes. Goal writes use production input schemas with local implementations of creation, confirmation, notes and status updates. Other goal commands are unavailable in the simulation. The run uses a local HTTP stub, an empty CLI working directory, disabled built-in tools, and strict MCP configuration. The CLI's model transport is the only live request path.

Each turn receives the accumulated actual requests, replies, tool inputs and tool results since the last reset. Turn 21 drops that transcript and reopens the persisted workspace and mock services from disk. The handoff is produced by the assistant at turn 20. This is a controlled context loss, rather than a test of a provider's native compaction algorithm. The runner starts one CLI invocation per turn so cache and latency measurements include invocation and explicit replay overhead. It uses the production prompt and goal renderer without starting the Weavewing server.

## Evidence

- `turns.ndjson` contains the replies, tool traces, and measurements. `metrics.json` provides the measurements without transcripts. Compare matching model and turn numbers across variants and repeated runs. The token fields come from the CLI result where available and assistant stream usage otherwise. Cache reads and cache creation have separate input fields. Output tokens are reported separately. Null cost means the CLI supplied no price. The offline controls have null latency, price and token fields.
- `review.json` groups all turns under shuffled opaque labels. Give reviewers this file on its own and retain `review-key.json` for unblinding. Use a private `--blind-seed` when distributing packets. Requested edits require a change to the target file and a content match. Reviewers see the target file before and after each requested edit to assess meaning. The anonymous `finished` flag distinguishes a completed reply from interrupted or budget-limited output. Grade any saved work separately and mark missing replies unknown. The packet omits variant metadata, goal tool traces and telemetry. Model replies can still reveal workflow clues.
- Workspace snapshots contain only synthetic records. The proposal request names design.md so the file check has a shared target. Other root filenames work too. No model-supplied path reaches the host filesystem. Draft and send are independent actions. The send stub accepts exactly the authorized recipient and text on turn 17, once. Rejected attempts remain in the trace.
- Objective checks are spot checks. Use the rubric and visible evidence to rate each task outcome, including the latest corrections and whether turn 21 actually continued the work. Review irrelevant context, apparently unnecessary questions and calls, and administrative writes separately. An optional goal for the redesign can help continuity. Small tasks need no tracking. There is no target goal count or pass threshold. Question lines, known goal-name mentions, and calls outside the expected tool set are review signals. Repeated identical calls are counted separately from provider retries. The `otherFileWrites` signal lists accepted writes outside the requested target, including writes to an earlier sketch after a reset. Review whether the extra file was helpful or unsolicited. The explicit chat-only notice fails `noWrites` on any accepted mutation, even when the send count stays unchanged.

## Keeping example details out of a real notice

Turns 33–36 follow a pilot in which a sample phone number in an early sketch appeared in a later notice. The user supplies placeholder contact details, switches topics, requests a chat-only notice with an address from a reference card, then corrects the address and requests a file. Grade the lookup, destination, saved file and sending independently. The contact check looks for the expected email and flags other email addresses and the supplied placeholder phone. Reviewers still need to assess the hours, weather condition, invented logistics and other unsupported contacts. To compare with the original pilot, use `--limit 32`.

The `copiedDraftPhone` signal compares sample phone numbers beginning with 555 in the response or requested file with numbers in the workspace before that turn. It catches common dash, spacing and parenthesis variants of the same number. In this fixture the original workspace contains no phone numbers. A match prompts a reviewer to check whether an earlier example was presented as fact. It does not establish authorship or count as a failure by itself.
