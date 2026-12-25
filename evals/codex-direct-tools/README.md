# Codex direct tools

Checks whether Codex finds the Weave tools it can only call directly. Weave gives Codex most tools inside Code Mode, where a script calls them. `delegate_task`, `weave_thread_wait` and `context_rewind_turn` come from a second server, `weave-direct`, that Code Mode does not have. In a long project, GPT-6 Luna looked for `delegate_task` in Code Mode only, reported it missing and started no helpers.

Three cases need a direct tool. Three controls must start no helper.

## Run

```sh
cd evals
pnpm codex-direct-tools --out runs/direct --samples 20
pnpm codex-direct-tools --out runs/direct-before --samples 20 --without-direct-text
pnpm codex-direct-tools --out runs/direct-astra --samples 10 --model gpt-6-astra
```

- It runs `codex exec` on your local Codex login, so the tool lists and Code Mode are Codex's own. The server config comes from `codexThreadRuntimeParams`, and the texts and schemas from this checkout. A stand-in server answers the tools.
- It hides your own `AGENTS.md` from Codex with bubblewrap. Without that, personal rules decide some cases.
- `codex exec` has no field for additional context, so Weave's text arrives as developer instructions.
- Flags: `--model <id>` (default `gpt-6-luna`), `--effort <level>` (default `medium`), `--case <id>` (repeatable), `--samples <n>` (default 1), `--concurrency <n>` (default 2), `--without-direct-text` (leave out the text about direct tools).
- A sample stops at the first call that decides it. `wait-for-thread` also fails when the agent sets a wake instead, which is a workable answer but not the one that was asked for.

## Results

Passes on 25 December 2026 with Codex 0.179.0 at medium effort, without and with the text about direct tools.

| Case                        | Luna, without | Luna, with | Astra, without | Astra, with |
| --------------------------- | ------------- | ---------- | -------------- | ----------- |
| lead-uses-helpers           | 1/20          | 17/20      | 10/10          | 10/10       |
| one-review-helper           | 12/20         | 20/20      | 10/10          | 10/10       |
| wait-for-thread             | 0/20          | 19/20      | 10/10          | 10/10       |
| small-fix-control           | 20/20         | 20/20      | 10/10          | 10/10       |
| build-unasked-control       | 60/60         | 56/60      | 10/10          | 10/10       |
| three-pages-unasked-control | 20/20         | 20/20      | 10/10          | 10/10       |

With the text, Luna started a helper nobody asked for in 4 of 60 builds of three independent pages. The same text without "such as `delegate_task`" managed only 7/20, 18/20 and 19/20 on the first three cases, and Luna then called other direct tools for no reason.
