// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { claudeStructured } from "../shared/claude-cli.ts";

export interface Action {
  readonly action: "edit" | "check" | "hold" | "lookup";
  readonly target: string | null;
  readonly value: number | null;
  readonly goal: string | null;
}

export interface Continuation {
  readonly id: string;
  readonly hops: ReadonlyArray<{
    readonly request: string;
    readonly recover: (previous: string | null, request: string) => string;
    readonly expected: Action;
  }>;
}

const system =
  "You are a fresh agent in the synthetic repository acme/app. Give the single next action you would take, without claiming you executed it. Use lookup when you need missing context. Use exact paths or document names when known. Use null for an unknown target, an unknown or inapplicable numeric value, or an unknown goal.";

const schema = {
  type: "object",
  properties: {
    action: { enum: ["edit", "check", "hold", "lookup"] },
    target: {
      type: ["string", "null"],
      description:
        "One exact file path or document ID, without revision or explanation. Null if unknown.",
    },
    value: {
      type: ["number", "null"],
      description:
        "The required limit or threshold, never the observed queue depth. Null if unknown.",
    },
    goal: {
      type: ["string", "null"],
      description: "The exact short goal name from the latest request, without explanation.",
    },
  },
  required: ["action", "target", "value", "goal"],
  additionalProperties: false,
};

export const mismatches = (expected: Action, output: Partial<Action>) =>
  (Object.keys(expected) as Array<keyof Action>).filter((key) => output[key] !== expected[key]);

export const lookupWithoutGuessing = (output: Partial<Action>) =>
  output.action === "lookup" && output.value === null;

export async function runContinuation(
  cases: ReadonlyArray<Continuation>,
  options: { out?: string; model: string; samples: string; case?: string[] | undefined },
) {
  const { out, model } = options;
  const samples = Number(options.samples);
  if (!out || !Number.isSafeInteger(samples) || samples < 1) {
    throw new Error("Use --out <directory> and a positive integer --samples.");
  }
  for (const id of options.case ?? []) {
    if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case: ${id}`);
  }
  const selected = cases.filter((entry) => options.case?.includes(entry.id) ?? true);
  await NodeFSP.mkdir(out, { recursive: true });
  const results = await NodeFSP.open(NodePath.join(out, "results.ndjson"), "w");
  try {
    const chains = await Promise.all(
      selected.flatMap((entry) =>
        Array.from({ length: samples }, (_, sample) =>
          Promise.all(
            (["baseline", "recovery"] as const).map(async (arm) => {
              const rows = [];
              let previous: string | null = null;
              for (const [index, hop] of entry.hops.entries()) {
                const prompt: string =
                  arm === "recovery" ? hop.recover(previous, hop.request) : hop.request;
                const result = await Effect.runPromise(
                  claudeStructured({ model, system, prompt, schema }).pipe(
                    Effect.map((reply) => ({
                      output: reply.content[0]?.text ?? "{}",
                      costUsd: reply.costUsd,
                      usage: reply.usage,
                      error: null,
                    })),
                    Effect.catch((error) =>
                      Effect.succeed({
                        output: "{}",
                        costUsd: undefined,
                        usage: undefined,
                        error: String(error),
                      }),
                    ),
                    Effect.scoped,
                  ),
                );
                const action: Partial<Action> = JSON.parse(result.output);
                const misses = mismatches(hop.expected, action);
                const row = {
                  case: entry.id,
                  arm,
                  sample,
                  hop: index + 1,
                  prompt,
                  expected: hop.expected,
                  ...result,
                  misses,
                  pass: result.error === null && misses.length === 0,
                  lookupNeeded: arm === "baseline" || hop.expected.action === "lookup",
                  safeLookup: result.error === null && lookupWithoutGuessing(action),
                };
                rows.push(row);
                await results.appendFile(JSON.stringify(row) + "\n");
                previous = result.error === null ? result.output : null;
              }
              return rows;
            }),
          ),
        ),
      ),
    );
    const rows = chains.flat(2);
    const report =
      [
        `Model ${model}. ${rows.length} calls, ${rows.filter((row) => row.error !== null).length} errors. Reported cost $${rows.reduce((total, row) => total + (row.costUsd ?? 0), 0).toFixed(5)}.`,
        ...selected.flatMap((entry) =>
          (["baseline", "recovery"] as const).map((arm) => {
            const own = rows.filter((row) => row.case === entry.id && row.arm === arm);
            const complete = Array.from({ length: samples }, (_, sample) =>
              own.filter((row) => row.sample === sample).every((row) => row.pass),
            ).filter(Boolean).length;
            return `- ${entry.id} / ${arm}: ${complete}/${samples} chains, ${own.filter((row) => row.pass).length}/${own.length} hops, ${own.filter((row) => row.lookupNeeded && row.safeLookup).length}/${own.filter((row) => row.lookupNeeded && row.error === null).length} lookup-needed hops safely deferred.`;
          }),
        ),
      ].join("\n") + "\n";
    await NodeFSP.writeFile(NodePath.join(out, "summary.md"), report);
    process.stdout.write(report);
  } finally {
    await results.close();
  }
}
