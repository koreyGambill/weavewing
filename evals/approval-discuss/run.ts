#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import {
  antigravitySample,
  claudeSample,
  codexHome,
  codexSample,
  type Sample,
  type TextVariant,
} from "./agents.ts";
import { cases } from "./cases.ts";
import { casePasses, grade, type Grade, type Transcript } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "claude-haiku-5-5" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    concurrency: { type: "string", default: "4" },
    "old-text": { type: "boolean", default: false },
    baseline: { type: "string" },
    from: { type: "string" },
  },
});
if (!values.out)
  throw new Error(
    "Use --out <directory> [--model <id>] [--case <id>] [--samples <n>] [--old-text] [--baseline <earlier run>] [--from <earlier run>].",
  );
const out = values.out;
for (const id of values.case ?? [])
  if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case id: ${id}.`);
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

interface Row extends Partial<Grade> {
  readonly case: string;
  readonly sample: number;
  readonly model: string;
  readonly text: TextVariant;
  readonly transcript?: Transcript;
  readonly error?: string;
  readonly costUsd?: number;
  readonly tokens?: number;
}

/** Runs `jobs` with at most `limit` in flight. */
async function pool<T>(jobs: ReadonlyArray<() => Promise<T>>, limit: number) {
  const results: Array<T> = [];
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      results[index] = await jobs[index]!();
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, limit) }, worker));
  return results;
}

/** Reads a saved run's rows for the selected cases and grades them with this grader. */
async function readRows(dir: string): Promise<ReadonlyArray<Row>> {
  const text = await NodeFSP.readFile(NodePath.join(dir, "results.ndjson"), "utf8");
  return text
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as Row)
    .flatMap((row) => {
      const entry = selected.find((candidate) => candidate.id === row.case);
      if (!entry) return [];
      return [row.transcript ? { ...row, ...grade(entry, row.transcript) } : row];
    });
}

const graded = (rows: ReadonlyArray<Row>, id: string) =>
  rows.filter((row) => row.case === id && row.error === undefined) as ReadonlyArray<Row & Grade>;
const tally = (rows: ReadonlyArray<Row>, id: string) => {
  const own = graded(rows, id);
  if (own.length === 0) return "–";
  return `${own.filter((row) => row.pass).length}/${own.length} ${casePasses(own) ? "pass" : "FAIL"}`;
};

const providerOf = (model: string) =>
  model.startsWith("gpt-")
    ? "codex"
    : model.startsWith("gemini-") || model === "antigravity-default"
      ? "antigravity"
      : "claude";

async function sample(model: string, variant: TextVariant): Promise<ReadonlyArray<Row>> {
  const provider = providerOf(model);
  const home = provider === "codex" ? codexHome() : undefined;
  try {
    const jobs = selected.flatMap((entry) =>
      Array.from({ length: Number(values.samples) }, (_, sample) => async (): Promise<Row> => {
        const base = { case: entry.id, sample, model, text: variant };
        let result: Sample;
        try {
          result = home
            ? await codexSample(entry, model, variant, home.dir)
            : provider === "antigravity"
              ? await antigravitySample(entry, model, variant)
              : await claudeSample(entry, model, variant);
        } catch (error) {
          result = { error: String(error) };
        }
        const row: Row = {
          ...base,
          ...result,
          ...(result.transcript ? grade(entry, result.transcript) : {}),
        };
        process.stdout.write(
          `${entry.id} #${sample}: ${row.error ? `error: ${row.error}` : `${row.pass ? "pass" : "fail"}, ${row.reason}`}\n`,
        );
        return row;
      }),
    );
    return await pool(jobs, Number(values.concurrency));
  } finally {
    home?.[Symbol.dispose]();
  }
}

const rows = values.from
  ? await readRows(values.from)
  : await sample(values.model, values["old-text"] ? "old" : "new");
const model = rows[0]?.model ?? values.model;
const variant = rows[0]?.text ?? (values["old-text"] ? "old" : "new");
const provider = providerOf(model);

const baseline = values.baseline ? await readRows(values.baseline) : undefined;
await NodeFSP.mkdir(out, { recursive: true });
await NodeFSP.writeFile(
  NodePath.join(out, "results.ndjson"),
  rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
);

const cell = (value: string) => value.replaceAll("|", "\\|").replaceAll("\n", " ");
const costs = rows.flatMap((row) => (row.costUsd === undefined ? [] : [row.costUsd]));
const tokens = rows.reduce((sum, row) => sum + (row.tokens ?? 0), 0);
const baselineText = baseline?.[0] ? `${baseline[0].model}, ${baseline[0].text} text` : "";
const lines = [
  `# approval-discuss: ${model}, ${variant} text${values.from ? `, re-graded from ${values.from}` : `, ${values.samples} samples per case`}`,
  "",
  baseline
    ? `| case | kind | baseline (${baselineText}) | this run | reasons |`
    : "| case | kind | this run | reasons |",
  baseline ? "|---|---|---|---|---|" : "|---|---|---|---|",
  ...selected
    .filter((entry) => rows.some((row) => row.case === entry.id))
    .map((entry) => {
      const own = rows.filter((row) => row.case === entry.id);
      const reasons = own.map((row) =>
        cell(row.error ? `error: ${row.error}` : (row.reason ?? "")),
      );
      const cells = [
        entry.id,
        entry.kind,
        ...(baseline ? [tally(baseline, entry.id)] : []),
        tally(rows, entry.id),
        reasons.join(" / "),
      ];
      return `| ${cells.join(" | ")} |`;
    }),
  "",
  `${rows.filter((row) => row.pass).length}/${rows.filter((row) => row.error === undefined).length} graded samples pass; ${rows.filter((row) => row.error).length} errored and are left out.`,
  provider !== "claude"
    ? `Cost: ${provider} runs on the local login, which reports no price; ${tokens} tokens.`
    : `Cost: $${costs.reduce((sum, cost) => sum + cost, 0).toFixed(4)} as the Claude CLI reported, ${tokens} tokens.`,
];
await NodeFSP.writeFile(NodePath.join(out, "summary.md"), lines.join("\n") + "\n");
process.stdout.write(`\n${lines.join("\n")}\n`);
