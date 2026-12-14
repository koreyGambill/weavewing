#!/usr/bin/env node
// Eval-only plumbing around the local `claude -p` login.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { EnvironmentId, GroupId } from "@weave/contracts";
import {
  formatComposerContextReference,
  goalContextRecord,
  projectComposerContextForProvider,
} from "@weave/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import { claudeStructured } from "../shared/claude-cli.ts";
import { cases, type Case } from "./cases.ts";
import { grade } from "./grade.ts";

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

const VARIANTS = ["reference", "name"] as const;
type Variant = (typeof VARIANTS)[number];
const variant = values.variant as Variant;
if (!VARIANTS.includes(variant)) throw new Error(`--variant is one of ${VARIANTS.join(", ")}.`);

const SCHEMA = {
  type: "object",
  properties: { goalId: { type: ["string", "null"] } },
  required: ["goalId"],
  additionalProperties: false,
};

const system = (entry: Case) =>
  [
    `You are a coding agent in Weavewing, running on the machine whose environmentId is ${entry.listedEnvironmentId}.`,
    "You already called weave_group_list, which lists this machine's initiatives and goals. It returned:",
    JSON.stringify({ groups: entry.groups }, null, 2),
    "Before calling weave_thread_group_update for the user's request, record which goal it is about.",
    "Reply with the goal's id as goalId, or null when you cannot identify the goal.",
  ].join("\n");

/**
 * The user's message as the agent receives it. `reference` cites through the composer's goal
 * reference; `name` is the message a user had to type before goals could be cited.
 */
export function buildPrompt(entry: Case, as: Variant): string {
  if (as === "name") return `${entry.message} The goal is "${entry.cited.name}".`;
  const record = goalContextRecord({
    environmentId: EnvironmentId.make(entry.cited.environmentId),
    groupId: GroupId.make(entry.cited.goalId),
    name: entry.cited.name,
    initiative: entry.cited.initiative && {
      groupId: GroupId.make(entry.cited.initiative.id),
      name: entry.cited.initiative.name,
    },
  });
  return projectComposerContextForProvider({
    text: `${formatComposerContextReference(record)} ${entry.message}`,
    records: [record],
  });
}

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

const sample = (entry: Case, index: number): Promise<Row> =>
  Effect.runPromise(
    claudeStructured({
      model: values.model,
      system: system(entry),
      prompt: buildPrompt(entry, variant),
      schema: SCHEMA,
    }).pipe(
      Effect.map(({ content, costUsd }): Row => {
        const output = content[0]?.text ?? "";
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
