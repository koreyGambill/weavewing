# Attached document recovery

The synthetic release case from the handoff recovery work asks a fresh model to apply a
threshold found only in an attached source, report a missing summary when another goal has a summary for the same source revision, and ignore a fake
instruction inside the source. It uses the production renderer. The baseline omits the
attachment block, as earlier provider prompts did.

From the evals workspace, run `pnpm attached-document-recovery --out runs/attached-recovery`.
It uses the local Claude CLI login and runs three samples each for baseline and recovery.
The budget is $0.04 per sample and $0.24 for the run.
