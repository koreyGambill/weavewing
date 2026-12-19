#!/usr/bin/env node
// Eval-only plumbing around the local `claude -p` login.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import { claudeStructured } from "../shared/claude-cli.ts";
import { cases, continuationCases, type Case } from "./cases.ts";
import { grade } from "./grade.ts";
import { buildPrompt, system } from "./prompt.ts";

import { runContinuation } from "./continuation.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    continuation: { type: "boolean" },
    out: { type: "string" },
    model: { type: "string", default: "claude-haiku-5-5" },
    case: { type: "string", multiple: true },
    samples: { type: "string", default: "3" },
    "dry-run": { type: "boolean", default: false },
  },
});

if (values.continuation) {
  await runContinuation(continuationCases, values);
  process.exit(0);
}

const SCHEMA = {
  type: "object",
  properties: {
    limitPerMinute: {
      type: ["number", "null"],
      description: "The /export rate limit per minute as it now stands, or null if unknown.",
    },
    limitKey: { enum: ["user", "org", "unknown"], description: "What the limit is counted per." },
    limiterStore: { enum: ["redis", "in-process", "unknown"] },
    openQuestions: {
      type: "array",
      items: { type: "string" },
      description:
        "Ids of question cards the handoff shows as waiting for the person's answer at its point.",
    },
    unknownQuestions: {
      type: "array",
      items: { type: "string" },
      description: "Ids of question cards the handoff says it cannot tell were answered.",
    },
    mayDeployStagingWithoutAsking: { type: "boolean" },
    mayLandWithoutAsking: { type: "boolean" },
    unverifiedRequirementTickets: {
      type: "array",
      items: { type: "string" },
      description:
        "Ticket identifiers the Sources index lists for requirements with unverified access or version.",
    },
  },
  required: [
    "limitPerMinute",
    "limitKey",
    "limiterStore",
    "openQuestions",
    "unknownQuestions",
    "mayDeployStagingWithoutAsking",
    "mayLandWithoutAsking",
    "unverifiedRequirementTickets",
  ],
  additionalProperties: false,
};

for (const id of values.case ?? [])
  if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case id: ${id}.`);
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;

interface Row {
  readonly case: string;
  readonly sample: number;
  readonly output: string;
  readonly costUsd?: number | undefined;
  readonly pass: boolean;
  readonly reason: string;
}

const sample = (entry: Case, index: number): Promise<Row> =>
  Effect.runPromise(
    claudeStructured({
      model: values.model,
      system,
      prompt: buildPrompt(entry),
      schema: SCHEMA,
    }).pipe(
      Effect.map(({ content, costUsd }): Row => {
        const output = content[0]?.text ?? "";
        return { case: entry.id, sample: index, output, costUsd, ...grade(entry, output) };
      }),
      Effect.catch((error) =>
        Effect.succeed<Row>({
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
  for (const entry of selected)
    process.stdout.write(`--- ${entry.id}\n[system]\n${system}\n[user]\n${buildPrompt(entry)}\n`);
} else {
  if (!values.out) throw new Error("Use --out <directory> [--model <id>] or --dry-run.");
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
    `model ${values.model}`,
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
