# comment-answers

Measures the text models see when a person comments on a chat message or on diff lines, and when a rebuild folds comments into a digest:

- the quick-answer system prompt and turn (`COMMENT_ANSWERER_SYSTEM_PROMPT`, `renderQuickAnswerPrompt`);
- the check fork's ledger prompt (`assembleCommentLedger`, `renderCheckTurn`), including diff passages;
- the rebuild turn (`renderRebuildTurn`);
- the `comment_answer`, `comment_read` and `comment_rebuild_complete` tool definitions.

All of it is imported from `apps/server/src/comments/commentPrompts.ts` and the comments MCP toolkit.

| Case kind | Checks                                                                                                                                                                          |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| quick     | Short answers stay within three sentences; Go deeper runs long; code it was not shown is deferred; quoted instructions are data.                                                |
| check     | The fork calls `comment_answer` once, with `revised` for a wrong or partly right answer and `confirmed` with no note for a right one.                                           |
| rebuild   | The rebuild's accepted `comment_rebuild_complete` lists every id, its digest keeps the corrected facts, and it revises a contradicted guide stop and no guide it was not shown. |

Cases whose id starts with `diff-` comment on pull request lines instead of a quoted passage.

`diff-quick-doubts-agent-quoted-lines` gives the answerer lines an agent quoted when it posted a comment on its own diff, which need not match the file. It passes only when the answer doubts that the lines are what the file says, for example that they were not checked or may not match. Calling them a quote, or deferring only the code it was not shown, does not pass.

## Results

Agent-quoted lines, 3 samples on Haiku 5.5 on 2026-12-16. Before, the passage showed the agent's lines as the code in the thread's diff; after, the passage and `<lines>` say the agent quoted them and Weave did not check them, and the system prompt says never to describe them as what the code does.

| Case                                 | Before | After |
| ------------------------------------ | ------ | ----- |
| diff-quick-doubts-agent-quoted-lines | 0/3    | 3/3   |

These counts are the saved answers regraded with the current grader, which `run.test.ts` checks against a definitive claim that mentions the quote.

Every answer before stated the quoted `timeoutMs` as what the call does. The other 12 cases still passed on the final text, each by majority; one sample of `diff-quick-answers-from-lines` ran to four sentences and one rebuild sample left the guide unrevised. The runs cost about $0.06 together.

## Run

Uses the local `claude` CLI login, so a run costs subscription quota, not API credit.

```sh
pnpm comment-answers --out runs/<name> [--samples 2] [--model claude-haiku-5-5] [--check-model claude-haiku-5-5] [--case <id>]
pnpm comment-answers --dry-run            # print the prompts without calling a model
```

Check and rebuild cases run `claude -p` in a temporary folder holding the case's files, with Read, Grep and Glob and a stub Weave MCP server that records `comment_answer` and `comment_rebuild_complete` calls. The rebuild stub refuses an inexact id list the way the server does. A case fails when half or more of its samples fail. `summary.json` records the reported cost.

## Add a case

Add it to `cases.ts` with its source, run it against the current text to see it fail, then fix the prompt. Keep a control beside every new rule.

## Cost

A full run of two samples on Haiku 5.5 reported about $0.03.
