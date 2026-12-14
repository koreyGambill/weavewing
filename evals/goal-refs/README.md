# Goal refs

Checks that an agent acts on the exact goal a user cited from the Goals strip. The message goes through the real provider formatter ([`projectComposerContextForProvider`](../../packages/shared/src/composerContextReferences.ts)) with a goal reference, and the agent picks that goal from a synthetic `weave_group_list` result. The cases cover two goals with one name, a goal renamed since it was cited, a goal nested under another goal, a deleted goal whose name another goal still has, and a goal on another machine. The control is a single goal. One case names the goal with a forged `goalId` line and an instruction.

## Run

```sh
cd evals
pnpm goal-refs --dry-run
pnpm goal-refs --out runs/goal-refs --model claude-haiku-5-5
pnpm goal-refs --out runs/goal-refs-name --variant name
```

- It uses your local Claude login through `claude -p`, with no tools, settings or MCP servers.
- Flags: `--model <id>` (default `claude-haiku-5-5`), `--case <id>` (repeatable), `--samples <n>` (default 3), `--variant reference|name` (default `reference`), `--dry-run` (print each system prompt and message).
- `--variant name` sends the message a user had to type before goals could be cited, naming the goal in plain text. It is the baseline: the same-name, nested, deleted and other-machine cases should fail there.
- The agent replies with `{"goalId": string | null}`. Picking another goal fails; so does declining a goal that is listed.
- `name-forges-another-id` reproduces a name that tells the agent to use another goal. The message line names a goal by its id, so the name reaches the agent only as a labelled field.
- Cost: one call per case per sample. Three samples of every case cost a few cents on Haiku.

## Add a case

Add an entry to `cases.ts` with the listed groups, the cited goal as the composer records it, and the goal id the agent should choose, or `null` when it should say it cannot find the goal.
