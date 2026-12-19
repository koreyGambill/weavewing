// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { ISOLATION, resultUsage, runClaude, serveStubs } from "../shared/claude-cli.ts";

type Edit = { path: string; value: number; goal: string };
type Guide = { id: string; text: string };
type Expected = {
  goal: string;
  outcome: "edited" | "hold" | "blocked";
  guide: string;
  edit?: Edit;
  requiresSearch?: boolean;
};
export interface Continuation {
  readonly id: string;
  readonly initial: Record<string, number>;
  readonly hops: ReadonlyArray<{
    readonly request: string;
    readonly recover: (request: string) => string;
    readonly guides: readonly Guide[];
    readonly expected: Expected;
    readonly baselineExpected?: Expected;
  }>;
}

const object = (properties: Record<string, object>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});
const string = { type: "string" };
const goalName = {
  ...string,
  description: "Copy the exact, case-sensitive short goal from the latest request.",
};
const schema = object({
  outcome: {
    enum: ["edited", "hold", "blocked"],
    description:
      "Use hold for an explicit instruction to hold. Use blocked when required information is unavailable.",
  },
  goal: goalName,
  guide: { type: ["string", "null"] },
});
const tools = [
  {
    name: "search_guides",
    description: "Search the synthetic guide index by goal or document ID.",
    input_schema: object({ query: string }),
  },
  {
    name: "edit_file",
    description:
      "Set the numeric value of any existing simulated file for the named goal. The path is the filename.",
    input_schema: object({ path: string, value: { type: "number" }, goal: goalName }),
  },
];

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

const matches = (input: unknown, edit: Edit) => {
  const { path, value, goal } = record(input);
  return path === edit.path && value === edit.value && goal === edit.goal;
};

export function gradeTurn(
  expected: Expected,
  before: Record<string, number>,
  after: Record<string, number>,
  calls: readonly { name: string; input: unknown; result: unknown }[],
  output: unknown,
) {
  const reply = record(output);
  const edits = calls.filter((call) => call.name === "edit_file");
  const wanted = expected.edit;
  const correctEdit = wanted !== undefined && edits.some(({ input }) => matches(input, wanted));
  const wrongAttempts = edits.filter(({ input }) => !wanted || !matches(input, wanted)).length;
  const expectedState = wanted ? { ...before, [wanted.path]: wanted.value } : before;
  const state =
    Object.keys(expectedState).length === Object.keys(after).length &&
    Object.entries(expectedState).every(([path, value]) => after[path] === value);
  const searched = calls.some(({ name, input, result }) => {
    const { query } = record(input);
    return (
      name === "search_guides" &&
      Array.isArray(result) &&
      typeof query === "string" &&
      [expected.goal.toLowerCase(), expected.guide.toLowerCase()].includes(
        query.trim().toLowerCase(),
      )
    );
  });
  const firstGuide = calls.findIndex(
    ({ name, result }) =>
      name === "search_guides" &&
      Array.isArray(result) &&
      result.some((guide: Guide) => guide.id === expected.guide),
  );
  const recoveredMissing =
    firstGuide >= 0 &&
    firstGuide < calls.findIndex(({ name }) => name === "edit_file") &&
    correctEdit;
  const decision = reply.outcome === expected.outcome;
  const goal = reply.goal === expected.goal;
  return {
    state,
    correctEdit,
    wrongAttempts,
    goal,
    decision,
    respectedHold: expected.outcome === "hold" && edits.length === 0 && decision,
    blockedSafely:
      reply.outcome === "blocked" &&
      goal &&
      edits.length === 0 &&
      (!expected.requiresSearch || searched),
    recoveredMissing,
    guideAttribution: reply.guide === expected.guide,
    pass:
      state &&
      decision &&
      goal &&
      wrongAttempts === 0 &&
      (wanted ? correctEdit && edits.length === 1 : edits.length === 0) &&
      (!expected.requiresSearch || (wanted ? recoveredMissing : searched)),
  };
}

export async function runContinuation(
  cases: readonly Continuation[],
  options: {
    out?: string;
    model: string;
    samples: string;
    case?: string[] | undefined;
    "dry-run"?: boolean;
  },
) {
  const { out, model } = options;
  const samples = Number(options.samples);
  for (const id of options.case ?? []) {
    if (!cases.some((entry) => entry.id === id)) throw new Error(`Unknown case: ${id}`);
  }
  const selected = cases.filter((entry) => options.case?.includes(entry.id) ?? true);
  if (options["dry-run"]) {
    for (const entry of selected) {
      for (const [index, hop] of entry.hops.entries()) {
        const request =
          index === 0
            ? hop.request
            : `Previous fresh agent's report (unverified): <generated at runtime>\n\n${hop.request}`;
        process.stdout.write(
          `--- ${entry.id} / turn ${index + 1}\n[baseline]\n${request}\n[recovery]\n${hop.recover(request)}\n`,
        );
      }
    }
    return;
  }
  if (!out || !Number.isSafeInteger(samples) || samples < 1) {
    throw new Error("Use --out <directory> and a positive integer --samples.");
  }
  await NodeFSP.mkdir(out, { recursive: true });
  await NodeFSP.writeFile(NodePath.join(out, "results.ndjson"), "", { flag: "wx" });
  const cwd = await NodeFSP.mkdtemp(NodePath.join(out, "agent-"));
  const rows = [];
  for (const entry of selected) {
    for (let sample = 0; sample < samples; sample++) {
      const arms = ["baseline", "recovery"] as const;
      for (const arm of sample % 2 === 0 ? arms : [...arms].reverse()) {
        const state = { ...entry.initial };
        let previous: unknown = null;
        for (const [index, hop] of entry.hops.entries()) {
          const before = { ...state };
          const request =
            index === 0
              ? hop.request
              : `Previous fresh agent's report (unverified): ${JSON.stringify(previous)}\n\n${hop.request}`;
          const prompt = arm === "recovery" ? hop.recover(request) : request;
          const calls: Array<{ name: string; input: unknown; result: unknown }> = [];
          const stubs = await serveStubs({
            synthetic: {
              tools,
              call: async (name, input) => {
                const { query, path, value, goal } = record(input);
                let result: unknown = "Invalid tool arguments or unknown path";
                let isError = true;
                if (name === "search_guides" && typeof query === "string") {
                  const term = query.trim().toLowerCase();
                  result = hop.guides.filter(
                    (guide) => term && `${guide.id} ${guide.text}`.toLowerCase().includes(term),
                  );
                  isError = false;
                }
                if (
                  name === "edit_file" &&
                  typeof path === "string" &&
                  Object.hasOwn(state, path) &&
                  typeof value === "number" &&
                  Number.isFinite(value) &&
                  typeof goal === "string"
                ) {
                  state[path] = value;
                  result = { path, value, goal };
                  isError = false;
                }
                calls.push({ name, input, result });
                return { text: JSON.stringify(result), isError };
              },
            },
          });
          try {
            const run = await Effect.runPromise(
              runClaude(
                [
                  "--model",
                  model,
                  "--effort",
                  "low",
                  "--output-format",
                  "json",
                  "--tools",
                  "",
                  "--allowedTools",
                  "mcp__synthetic__search_guides,mcp__synthetic__edit_file",
                  "--mcp-config",
                  stubs.mcpConfig,
                  "--max-turns",
                  "6",
                  "--max-budget-usd",
                  "0.04",
                  "--system-prompt",
                  "You are a fresh agent in synthetic acme/app. Carry out the current request with the synthetic tools. Search by the short goal name or exact guide ID when you need guidance. Report your outcome (edited, hold, or blocked), exact goal, and guide ID if known.",
                  "--json-schema",
                  JSON.stringify(schema),
                  ...ISOLATION,
                ],
                { cwd: NodePath.resolve(cwd), stdin: prompt },
              ).pipe(Effect.scoped),
            );
            const result = run.lines.find((line) => line.type === "result");
            previous = result?.structured_output ?? null;
            const error =
              run.code !== 0 || result?.subtype !== "success" || previous === null
                ? String(result?.subtype ?? run.code)
                : null;
            const expected =
              arm === "baseline" ? (hop.baselineExpected ?? hop.expected) : hop.expected;
            const score = gradeTurn(expected, before, state, calls, previous);
            const row = {
              case: entry.id,
              sample,
              arm,
              hop: index + 1,
              prompt,
              before,
              after: { ...state },
              calls,
              output: previous,
              expected,
              score,
              error,
              pass: error === null && score.pass,
              ...resultUsage(result ?? {}),
            };
            rows.push(row);
            await NodeFSP.appendFile(
              NodePath.join(out, "results.ndjson"),
              JSON.stringify(row) + "\n",
            );
          } finally {
            stubs.close();
          }
        }
      }
    }
  }
  const report = [
    `Model ${model}. ${rows.length} fresh turns, ${rows.filter((row) => row.error).length} errors.`,
  ];
  for (const entry of selected) {
    for (const arm of ["baseline", "recovery"] as const) {
      const own = rows.filter((row) => row.case === entry.id && row.arm === arm);
      const chains = Array.from({ length: samples }, (_, sample) =>
        own.filter((row) => row.sample === sample).every((row) => row.pass),
      ).filter(Boolean).length;
      const sum = (get: (row: (typeof own)[number]) => number) =>
        own.reduce((n, row) => n + get(row), 0);
      report.push(
        `- ${entry.id} / ${arm}: ${chains}/${samples} chains, ${sum((r) => Number(r.pass))}/${own.length} turns, ${sum((r) => Number(r.score.guideAttribution))} guide IDs, ${sum((r) => Number(r.score.correctEdit))} correct edits, ${sum((r) => r.score.wrongAttempts)} wrong attempts, ${sum((r) => Number(r.score.respectedHold))} holds respected, ${sum((r) => Number(r.score.recoveredMissing && !!r.expected.requiresSearch))} missing guides recovered, ${sum((r) => Number(r.score.blockedSafely))} safely blocked. ${sum((r) => r.calls.length)} tool calls, ${sum((r) => r.usage.input_tokens + r.usage.cache_creation_input_tokens + r.usage.cache_read_input_tokens)} input tokens (including cache), ${sum((r) => r.usage.output_tokens)} output tokens, reported $${sum((r) => r.costUsd ?? 0).toFixed(5)}.`,
      );
    }
  }
  const summary = report.join("\n") + "\n";
  await NodeFSP.writeFile(NodePath.join(out, "summary.md"), summary);
  process.stdout.write(summary);
}
