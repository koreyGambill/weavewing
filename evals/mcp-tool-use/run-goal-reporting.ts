// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";
import { Tool } from "effect/ai";
import { advertisedJsonSchema } from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { OrchestratorToolkit } from "../../apps/server/src/mcp/toolkits/orchestrator/tools.ts";
import { WEAVE_ORCHESTRATION_SECTIONS } from "../../packages/provider-core/src/server/orchestrationInstructions.ts";
import {
  ISOLATION,
  resultUsage,
  runClaude,
  serveStubs,
  streamTurns,
} from "../shared/claude-cli.ts";
import { reportingCases, reportingWorld } from "./goal-reporting.ts";

export async function runGoalReporting(argv: ReadonlyArray<string>) {
  const [out, candidate] = argv;
  if (argv.length !== 2 || !out || !NodePath.isAbsolute(out))
    throw new Error("Pass a fresh absolute output directory and candidate description path.");
  const cwd = NodePath.join(out, "cwd");
  const results = NodePath.join(out, "results.ndjson");

  const tools = [
    OrchestratorToolkit.tools.weave_group_list,
    OrchestratorToolkit.tools.weave_thread_group_update,
  ].map((tool) => ({
    name: tool.name,
    description: Tool.getDescription(tool),
    input_schema: advertisedJsonSchema(tool),
    alwaysLoad: true,
  }));
  const common = WEAVE_ORCHESTRATION_SECTIONS.join("\n\n");
  const perSampleBudget = 0.027;
  const model = "claude-haiku-4-5";
  const production = String(tools[1]!.description);
  if (!candidate || !NodePath.isAbsolute(candidate))
    throw new Error("Pass an absolute path to the scratch candidate description.");
  const concise = NodeFS.readFileSync(candidate, "utf8").trim();
  if (!concise || Buffer.byteLength(concise) >= Buffer.byteLength(production))
    throw new Error("The candidate must use fewer description bytes than production.");
  const arms = { production, concise };
  const manifest = JSON.stringify({ model, arms, common, perSampleBudget }, null, 2);
  const manifestPath = NodePath.join(out, "arms.json");
  NodeFS.mkdirSync(out);
  NodeFS.mkdirSync(cwd);
  NodeFS.writeFileSync(manifestPath, manifest);
  const review = new Map<string, ReturnType<ReturnType<typeof reportingWorld>["reviewSheet"]>>();
  try {
    let cost = 0;
    let samples = 0;
    for (let repeat = 0; repeat < 3; repeat++) {
      for (const [index, scenario] of reportingCases.entries()) {
        const order =
          (repeat + index) % 2 === 0
            ? (["production", "concise"] as const)
            : (["concise", "production"] as const);
        for (const arm of order) {
          samples++;
          if (cost + perSampleBudget > 1 || samples > 36) throw new Error("Run budget exhausted.");
          const world = reportingWorld(scenario);
          const exchanges: Array<{ name: string; input: unknown; answer: unknown }> = [];
          const stubs = await serveStubs({
            weave: {
              tools: tools.map((tool, index) =>
                index === 1 ? { ...tool, description: arms[arm] } : tool,
              ),
              call: async (name, input) => {
                const answer = world.call(name, input);
                exchanges.push({ name, input, answer });
                return answer;
              },
            },
          });
          const prompt = `${world.checkpoint}\n\nObserved work: ${scenario.context}\nUser: ${scenario.request}`;
          try {
            const run = await Effect.runPromise(
              runClaude(
                [
                  ...ISOLATION,
                  "--tools",
                  "",
                  "--allowedTools",
                  "mcp__weave",
                  "--model",
                  model,
                  "--max-turns",
                  "5",
                  "--max-budget-usd",
                  String(perSampleBudget),
                  "--verbose",
                  "--output-format",
                  "stream-json",
                  "--mcp-config",
                  stubs.mcpConfig,
                  "--system-prompt",
                  common,
                ],
                { cwd, stdin: prompt, stop: AbortSignal.timeout(60_000) },
              ),
            );
            NodeFS.writeFileSync(
              NodePath.join(out, `sample-${samples}.ndjson`),
              run.lines.map((line) => JSON.stringify(line)).join("\n") + "\n",
            );
            const { uses, result } = streamTurns(run.lines);
            const usd = resultUsage(result ?? {}).costUsd;
            const finished = run.code === 0 && result?.subtype === "success";
            const reviewId = NodeCrypto.randomUUID();
            review.set(reviewId, world.reviewSheet(finished, result?.result));
            const row = {
              reviewId,
              case: scenario.id,
              repeat,
              arm,
              prompt,
              exchanges,
              cliTurns: result?.num_turns,
              model,
              usd,
              finished,
              error: finished ? undefined : (result?.subtype ?? run.stderr),
              calls: uses,
              writes: world.writes,
              persisted: world.snapshot(),
              score: world.grade(),
              final: result?.result,
            };
            NodeFS.appendFileSync(results, JSON.stringify(row) + "\n");
            if (
              usd === undefined ||
              (!finished &&
                result?.subtype !== "error_max_turns" &&
                result?.subtype !== "error_max_budget_usd")
            )
              throw new Error(`Sample ${samples} failed. Inspect results.ndjson.`);
            cost += usd;
            console.log(`${samples} ${scenario.id} arm=${arm} total=$${cost.toFixed(4)}`);
          } finally {
            stubs.close();
          }
        }
      }
    }
  } finally {
    NodeFS.writeFileSync(
      NodePath.join(out, "blind-review.ndjson"),
      [...review.keys()]
        .sort()
        .map((id) => JSON.stringify({ id, ...review.get(id) }))
        .join("\n") + "\n",
    );
  }
}
