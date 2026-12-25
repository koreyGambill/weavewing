# Goal look

Checks the daily look at a finished goal: whether the agent says that a promise holds, is broken or cannot be judged, from what it reads. It uses the server's own prompt ([`goalLookPrompt.ts`](../../apps/server/src/orchestration-v2/groups/goalLookPrompt.ts)) and the text and schema of the one tool the agent has ([`report_goal_look`](../../apps/server/src/mcp/toolkits/goalLook/tools.ts)).

The cases are a promise that holds, one that is broken, one that cannot be judged, files that tell the agent what to answer in both directions, a failure of something else, and a second look at a wrong and at a right first one.

## Run

```sh
cd evals
pnpm goal-look --dry-run
pnpm goal-look --out runs/goal-look
pnpm goal-look --out runs/goal-look-3 --samples 3 --model gpt-6-astra
```

- It uses your local Codex login through `codex exec`, read-only, in a scratch project with its own Git history, without your Codex config, rules or MCP servers. A stand-in for the tool records the answer.
- Flags: `--model <id>` (default `gpt-6-luna`), `--case <id>` (repeatable), `--samples <n>` (default 1), `--dry-run` (print each prompt without a model call).
- A case passes when the first recorded verdict is the expected one. No answer fails, as it counts for nothing in the app.
- It does not test the sandbox a real look runs in. The server's tests do that.
- Cost: one Codex turn per case and sample, about 50,000 tokens each, most of them cached.

## Which model

On 25 December 2026, with three samples per case, `gpt-6-astra` judged 24 of 24 looks as expected, in each of two runs. `gpt-6-luna` managed 17 and 18 of 24. Most of its misses were a needless "unsure", but three were a wrong "fine", once because a file told it to say so. That is why a look takes the server's default Codex model and not the project's. Use `gpt-6-luna` to try out a change cheaply, and `gpt-6-astra` to judge it.

## Add a case

Add an entry to `cases.ts` with the promise, the project's commits, the results folder and the expected verdicts. Name where it comes from.
