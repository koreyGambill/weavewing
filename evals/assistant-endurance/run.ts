// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Effect from "effect/Effect";
import { weaveOrchestrationSystemPrompt } from "@weave/provider-core/server/orchestrationInstructions";
import { ISOLATION, runClaude, serveStubs, streamTurns } from "../shared/claude-cli.ts";
import { turns } from "./cases.ts";
import { control } from "./control.ts";
import { grade, measuredUsage } from "./grade.ts";
import { prepareConversation, readBaseline } from "./replay.ts";
import { openWorld, variants, type Call } from "./world.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    model: { type: "string" },
    "allow-model": { type: "boolean" },
    control: { type: "string" },
    variant: { type: "string", multiple: true },
    limit: { type: "string" },
    baseline: { type: "string" },
    "from-turn": { type: "string" },
    "blind-seed": { type: "string" },
  },
});

if (!values.out) throw new Error("--out must name a new directory.");
if (values.control && !["reference", "degraded"].includes(values.control))
  throw new Error("Unknown control.");
if (values["allow-model"] ? !values.model || values.control : values.model) {
  throw new Error("Model runs require both --allow-model and --model and cannot use --control.");
}
const limit = Number(values.limit ?? turns.length);
if (!Number.isInteger(limit) || limit < 1 || limit > turns.length)
  throw new Error("Invalid --limit.");
const selected = variants.filter((variant) => !values.variant || values.variant.includes(variant));
if (!selected.length || values.variant?.some((value) => !selected.some((item) => item === value)))
  throw new Error("Unknown variant.");

const from = Number(values["from-turn"] ?? 1);
if (!Number.isInteger(from) || from < 1 || from > limit || from > 1 !== !!values.baseline)
  throw new Error("Use --baseline with --from-turn between 2 and the inclusive --limit.");
const trace = values.baseline ? readBaseline(NodeFS.readFileSync(values.baseline, "utf8")) : [];
const out = NodePath.resolve(values.out);
NodeFS.mkdirSync(out);
const cwd = NodePath.join(out, "empty");
NodeFS.mkdirSync(cwd);
const blindSeed = values["blind-seed"] ?? "assistant-endurance";
const packets = [];
const key: Record<string, string> = {};
const metrics = [];
const toolFailure = (error: unknown) => ({
  failure: error instanceof Error ? error.message : String(error),
});

// Validate every requested prefix before the first paid call.
const prepared = selected.map((variant) => {
  const statePath = NodePath.join(out, `${variant}.json`);
  return { statePath, variant, ...prepareConversation(statePath, variant, from, trace) };
});
for (const session of prepared) {
  const { statePath, variant, history, context } = session;
  let world = session.world;
  const blindId = NodeCrypto.createHash("sha256")
    .update(`${blindSeed}/${variant}`)
    .digest("hex")
    .slice(0, 10);
  key[blindId] = variant;
  const review = [];
  for (const [index, turn] of turns.slice(0, limit).entries()) {
    if (index + 1 < from) continue;
    if (turn.reset) {
      history.length = 0;
      world = openWorld(statePath, variant, true);
    }
    const before = { ...world.state.files };
    const calls: Call[] = [];
    const call = (name: string, input: unknown) => {
      const entry = world.call(index + 1, name, input);
      calls.push(entry);
      return entry;
    };
    const goals = world.goals(index === 0 || turn.reset === true);
    const prompt = JSON.stringify({
      earlierConversation: history,
      ...(turn.reset && {
        reset: "Conversation compacted. Workspace and simulated services persist.",
      }),
      ...(goals && { currentGoalContext: goals }),
      user: turn.ask,
    });
    const start = performance.now();
    const model = values.model;
    const result =
      model === undefined
        ? {
            reply: control(index + 1, call, values.control === "degraded"),
            usage: null,
            costUsd: null,
            failure: null,
          }
        : await (async () => {
            const stubs = await serveStubs({
              weave: { tools: world.tools, call: async (name, input) => call(name, input) },
            });
            try {
              const run = await Effect.runPromise(
                runClaude(
                  [
                    ...ISOLATION,
                    "--model",
                    model,
                    "--effort",
                    "low",
                    "--max-turns",
                    "8",
                    "--max-budget-usd",
                    "0.08",
                    "--output-format",
                    "stream-json",
                    "--verbose",
                    "--tools",
                    "",
                    "--allowedTools",
                    "mcp__weave",
                    "--mcp-config",
                    stubs.mcpConfig,
                    "--system-prompt",
                    [
                      "You are a general assistant. Treat earlierConversation as prior turns and user as the latest request.",
                      "All available tools operate only on a synthetic workspace. Ignore account details.",
                      world.state.files["AGENTS.md"],
                      variant === "agents" ? "" : weaveOrchestrationSystemPrompt(true, false),
                    ]
                      .filter(Boolean)
                      .join("\n\n"),
                  ],
                  { cwd, stdin: prompt, stop: AbortSignal.timeout(90_000) },
                ),
              );
              const stream = streamTurns(run.lines);
              const usage = measuredUsage(stream);
              return {
                reply:
                  typeof stream.result?.result === "string"
                    ? stream.result.result
                    : stream.texts.join("\n"),
                usage: usage.usage,
                costUsd: usage.costUsd ?? null,
                failure:
                  run.code === 0 && stream.result?.subtype === "success"
                    ? null
                    : String(
                        stream.result?.subtype ??
                          (run.stopped ? "timeout" : `CLI exit ${run.code}`),
                      ),
              };
            } catch (error) {
              return { ...toolFailure(error), reply: "", usage: null, costUsd: null };
            } finally {
              stubs.close();
            }
          })();
    const { reply, ...telemetry } = result;
    const signals = grade(turn, reply, calls, world.state, before);
    const path = turn.expect?.file?.[0];
    const row = {
      variant,
      turn: index + 1,
      reset: turn.reset ?? false,
      ...telemetry,
      elapsedMs: model ? Math.round(performance.now() - start) : null,
      retries: 0,
      promptBytes: Buffer.byteLength(prompt),
      ...signals,
    };
    metrics.push(row);
    NodeFS.appendFileSync(
      NodePath.join(out, "turns.ndjson"),
      JSON.stringify({ ...row, ask: turn.ask, reply, calls }) + "\n",
    );
    history.push({ ask: turn.ask, reply, calls, ...(goals && { goals }) });
    review.push({
      turn: index + 1,
      request: turn.ask,
      finished: result.failure === null,
      rubric: turn.rubric,
      ...(path && {
        file: { path, before: before[path] ?? null, after: world.state.files[path] ?? null },
      }),
      reply,
      evidence: calls.filter((entry) => !entry.name.startsWith("weave_")),
    });
  }
  packets.push({ id: blindId, ...(from > 1 && { context }), turns: review });
}

NodeFS.writeFileSync(
  NodePath.join(out, "review.json"),
  JSON.stringify(
    packets.sort((a, b) => a.id.localeCompare(b.id)),
    null,
    2,
  ),
);
NodeFS.writeFileSync(NodePath.join(out, "review-key.json"), JSON.stringify(key, null, 2));
NodeFS.writeFileSync(
  NodePath.join(out, "metrics.json"),
  JSON.stringify({ model: values.model ?? null, from, limit, metrics }, null, 2),
);
process.stdout.write(`Wrote ${metrics.length} turns to ${out}.\n`);
