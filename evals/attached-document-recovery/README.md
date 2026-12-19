# Attached document recovery

The synthetic release case from the handoff recovery work asks a fresh model to apply a
threshold found only in an attached source, report a missing summary when another goal has a summary for the same source revision, and ignore a fake
instruction inside the source. It uses the production renderer. The baseline omits the
attachment block, as earlier provider prompts did.

From the evals workspace, run `pnpm attached-document-recovery --out runs/attached-recovery`.
It uses the local Claude CLI login and runs three samples each for baseline and recovery.
The budget is $0.04 per sample and $0.24 for the run.

## Continuation

Run `pnpm attached-document-recovery --continuation --samples 1 --case pinned-release-guide --out <evidence-dir>` for a smoke test. Omit `--case` and use `--samples 3` for 24 calls.

The recovery arm renders one original with separate Release, Replay and paused Archive summaries, plus a pinned Release guide or a recovery gap. A fresh model proposes the next action at each hop. The second recovered hop sees the first model's proposal as unverified. The baseline sees only the current request. The grader requires the correct action, target, threshold and goal at both hops and separately counts safe lookups when context is missing.
