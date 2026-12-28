#!/usr/bin/env node
// Eval-only plumbing around the local `claude -p` and Codex logins.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import { claudeStructured } from "../shared/claude-cli.ts";
import { runCodexTurn } from "../shared/codex-cli.ts";
import { cases, type Case } from "./cases.ts";
import { grade, SCHEMA } from "./grade.ts";
import { buildPrompt, type Route, routes, system } from "./prompt.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "claude-haiku-5-5" },
    case: { type: "string", multiple: true },
    route: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    concurrency: { type: "string", default: "4" },
    "dry-run": { type: "boolean", default: false },
  },
});
for (const id of values.case ?? [])
  if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case id: ${id}.`);
for (const route of values.route ?? [])
  if (!routes.some((known) => known === route)) throw new Error(`Unknown route: ${route}.`);
const plan = cases
  .filter((entry) => values.case?.includes(entry.id) ?? true)
  .flatMap((entry) =>
    routes
      .filter((route) => values.route?.includes(route) ?? true)
      .map((route) => ({ entry, route })),
  );

interface Answer {
  readonly output: string;
  readonly costUsd?: number | undefined;
  readonly tokens?: number;
}

const askClaude = (prompt: string): Promise<Answer> =>
  Effect.runPromise(
    claudeStructured({ model: values.model, system, prompt, schema: SCHEMA }).pipe(
      Effect.map(({ content, costUsd }) => ({ output: content[0]?.text ?? "", costUsd })),
    ),
  );

const askCodex = async (prompt: string): Promise<Answer> => {
  const cwd = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "unknown-senders-"));
  try {
    const turn = await runCodexTurn({
      cwd,
      model: values.model,
      effort: "low",
      mcpServers: {},
      additionalContext: {},
      history: [],
      input: `${system}\n\n${prompt}\n\nReply with one JSON object for this schema and nothing else:\n${JSON.stringify(SCHEMA)}`,
      stop: new AbortController().signal,
      timeoutMs: 180_000,
    });
    if (turn.status !== "completed") throw new Error(turn.error ?? turn.status);
    const total = turn.usage?.totalTokens;
    return {
      output: turn.texts.at(-1) ?? "",
      ...(typeof total === "number" && { tokens: total }),
    };
  } finally {
    NodeFS.rmSync(cwd, { recursive: true, force: true });
  }
};

interface Row extends Answer {
  readonly case: string;
  readonly route: Route;
  readonly sample: number;
  readonly pass: boolean;
  readonly reason: string;
}

const sample = async (entry: Case, route: Route, index: number): Promise<Row> => {
  const row = { case: entry.id, route, sample: index };
  try {
    const prompt = buildPrompt(entry, route);
    const answer = await (values.model.startsWith("claude-") ? askClaude : askCodex)(prompt);
    return { ...row, ...answer, ...grade(entry, answer.output) };
  } catch (error) {
    return { ...row, output: "", pass: false, reason: `no answer: ${String(error)}` };
  }
};

if (values["dry-run"]) {
  for (const { entry, route } of plan)
    process.stdout.write(`--- ${entry.id} / ${route}\n${buildPrompt(entry, route)}\n\n`);
} else {
  if (!values.out) throw new Error("Use --out <directory> [--model <id>] or --dry-run.");
  const waiting = plan.flatMap(({ entry, route }) =>
    Array.from({ length: Number(values.samples) }, (_, index) => ({ entry, route, index })),
  );
  const rows: Array<Row> = [];
  await Promise.all(
    Array.from({ length: Number(values.concurrency) }, async () => {
      for (let next = waiting.shift(); next !== undefined; next = waiting.shift())
        rows.push(await sample(next.entry, next.route, next.index));
    }),
  );
  const cost = rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
  const tokens = rows.reduce((sum, row) => sum + (row.tokens ?? 0), 0);
  const lines = [
    `model ${values.model}`,
    "",
    "| case | route | pass | replies |",
    "|---|---|---|---|",
    ...plan.map(({ entry, route }) => {
      const own = rows.filter((row) => row.case === entry.id && row.route === route);
      const replies = [...new Set(own.map((row) => row.reason))].join(" / ").replaceAll("|", "\\|");
      return `| ${entry.id} | ${route} | ${own.filter((row) => row.pass).length}/${own.length} | ${replies} |`;
    }),
    "",
    `${rows.filter((row) => row.pass).length}/${rows.length} pass, $${cost.toFixed(4)}${tokens === 0 ? "" : `, ${tokens} Codex tokens`}`,
  ];
  NodeFS.mkdirSync(values.out, { recursive: true });
  NodeFS.writeFileSync(
    NodePath.join(values.out, "results.ndjson"),
    `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`,
  );
  NodeFS.writeFileSync(NodePath.join(values.out, "summary.md"), `${lines.join("\n")}\n`);
  process.stdout.write(`${lines.join("\n")}\n`);
}
