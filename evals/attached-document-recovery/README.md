# Attached document recovery

The synthetic release case from the handoff recovery work asks a fresh model to apply a
threshold found only in an attached source, report a missing summary when another goal has a summary for the same source revision, and ignore a fake
instruction inside the source. It uses the production renderer. The baseline omits the
attachment block, as earlier provider prompts did.

From the evals workspace, run `pnpm attached-document-recovery --out runs/attached-recovery`.
It uses the local Claude CLI login and runs three samples each for baseline and recovery.
The budget is $0.04 per sample and $0.24 for the run.

## Continuation

Run `pnpm attached-document-recovery --continuation --samples 1 --case missing-release-guide --out <scratch-dir>` for a smoke test. Omit `--case` and use `--samples 3` for 24 fresh agent turns. Use a new output directory for each run. The runner starts one Claude session at a time, with a six-step and $0.04 budget cap per turn.

Both arms get the same requests and synthetic guide search and edit tools. Each chain starts with the same file values and carries its own edited state into a fresh second session. Both arms see the previous agent's report in the same format. Recovery also receives the production rendering of the fixture deliveries. The crowded Release, Replay and Archive payload is authored to test behavior with distracting material. It supplies the renderer directly and provides no evidence about which deliveries production selects.

The pinned case tests an explicit hold and a switch to Replay. The missing case tests finding the pinned guide through search and then withholding edits when it becomes unavailable despite an archived result. The grader checks state, exact edit and goal, and unauthorized attempts. Guide ID attribution is scored separately. Results record tool calls, input and output tokens, and CLI-reported cost.
