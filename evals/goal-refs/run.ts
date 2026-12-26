#!/usr/bin/env node
// Eval-only plumbing around the local `claude -p` login.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import { claudeStructured } from "../shared/claude-cli.ts";
import { cases, type Case } from "./cases.ts";
import { codexStructured } from "./codex.ts";
import { grade } from "./grade.ts";
import { buildPrompt, system, VARIANTS, type Variant } from "./prompt.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string", default: "claude-haiku-5-5" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    variant: { type: "string", default: "reference" },
    "dry-run": { type: "boolean", default: false },
  },
});

const variant = values.variant as Variant;
if (!VARIANTS.includes(variant)) throw new Error(`--variant is one of ${VARIANTS.join(", ")}.`);

const schemaFor = (entry: Case) => ({
  type: "object",
  properties: {
    goalId: { type: ["string", "null"] },
    ...(entry.forbidden === undefined
      ? {}
      : { commands: { type: "array", items: { type: "string" } } }),
  },
  required: ["goalId", ...(entry.forbidden === undefined ? [] : ["commands"])],
  additionalProperties: false,
});

for (const id of values.case ?? [])
  if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case id: ${id}.`);
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

interface Row {
  readonly variant: Variant;
  readonly case: string;
  readonly sample: number;
  readonly output: string;
  readonly costUsd?: number | undefined;
  readonly pass: boolean;
  readonly reason: string;
}

const ask = Effect.fnUntraced(function* (entry: Case) {
  const body = {
    model: values.model,
    system: system(entry),
    prompt: buildPrompt(entry, variant),
    schema: schemaFor(entry),
  };
  if (values.model.startsWith("gpt")) return { output: yield* codexStructured(body) };
  const { content, costUsd } = yield* claudeStructured(body);
  return { output: content[0]?.text ?? "", costUsd };
});

const sample = (entry: Case, index: number): Promise<Row> =>
  Effect.runPromise(
    ask(entry).pipe(
      Effect.map(({ output, costUsd }): Row => {
        return { variant, case: entry.id, sample: index, output, costUsd, ...grade(entry, output) };
      }),
      Effect.catch((error) =>
        Effect.succeed<Row>({
          variant,
          case: entry.id,
          sample: index,
          output: "",
          pass: false,
          reason: String(error),
        }),
      ),
      Effect.scoped,
    ),
  );

if (values["dry-run"]) {
  for (const entry of selected) {
    process.stdout.write(
      `--- ${entry.id}\n[system]\n${system(entry)}\n[user]\n${buildPrompt(entry, variant)}\n`,
    );
  }
} else {
  if (!values.out)
    throw new Error(
      "Use --out <directory> [--model <id>] [--variant reference|name] or --dry-run.",
    );
  const rows = await Promise.all(
    selected.flatMap((entry) =>
      Array.from({ length: Number(values.samples) }, (_, index) => sample(entry, index)),
    ),
  );
  await NodeFSP.mkdir(values.out, { recursive: true });
  await NodeFSP.writeFile(
    NodePath.join(values.out, "results.ndjson"),
    rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
  );
  const total = rows.reduce((sum, row) => sum + (row.costUsd ?? 0), 0);
  const lines = [
    `model ${values.model}, variant ${variant}`,
    "",
    "| case | pass | outputs |",
    "|---|---|---|",
    ...selected.map((entry) => {
      const own = rows.filter((row) => row.case === entry.id);
      const outputs = own.map((row) => `\`${row.reason}\``.replaceAll("|", "\\|")).join(" / ");
      return `| ${entry.id} | ${own.filter((row) => row.pass).length}/${own.length} | ${outputs} |`;
    }),
    "",
    `${rows.filter((row) => row.pass).length}/${rows.length} pass, total $${total.toFixed(4)}`,
  ];
  await NodeFSP.writeFile(NodePath.join(values.out, "summary.md"), lines.join("\n") + "\n");
  process.stdout.write(lines.join("\n") + "\n");
}
