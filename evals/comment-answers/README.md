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
