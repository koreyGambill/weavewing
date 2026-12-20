// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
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
import { goalId, reportingCases, reportingWorld } from "./goal-reporting.ts";

export async function runGoalReporting(argv: ReadonlyArray<string>) {
  const args = argv.filter((arg) => arg !== "--resume");
  const resume = argv.includes("--resume");
  const out = args[0];
  if (!out || !NodePath.isAbsolute(out)) throw new Error("Pass a fresh absolute output directory.");
  const cwd = NodePath.join(out, "cwd");
  const results = NodePath.join(out, "results.ndjson");
  if (!resume) {
    NodeFS.mkdirSync(out);
    NodeFS.mkdirSync(cwd);
  }
  const prior = resume
    ? NodeFS.readFileSync(results, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];

  const tools = [
    OrchestratorToolkit.tools.weave_group_list,
    OrchestratorToolkit.tools.weave_thread_group_update,
  ].map((tool) => ({
    name: tool.name,
    description: Tool.getDescription(tool),
    input_schema: advertisedJsonSchema(tool),
    alwaysLoad: true,
  }));
  const reminder = WEAVE_ORCHESTRATION_SECTIONS.flatMap((section) => section.split("\n")).find(
    (line) => line.includes("Before replying, use `weave_thread_group_update`"),
  );
  if (!reminder)
    throw new Error("Production goal reminder moved. Identify its replacement before comparing.");
  const common = WEAVE_ORCHESTRATION_SECTIONS.join("\n\n");
  const perSampleBudget = 0.035;
  const model = args[1] ?? "claude-haiku-4-5";
  let cost = 0;
  let samples = 0;
  for (let repeat = 0; repeat < 3; repeat++) {
    for (const [index, scenario] of reportingCases.entries()) {
      const arms = (repeat + index) % 2 === 0 ? [true, false] : [false, true];
      for (const withReminder of arms) {
        const saved = prior[samples++];
        if (saved) {
          if (
            saved.case !== scenario.id ||
            saved.repeat !== repeat ||
            saved.withReminder !== withReminder ||
            saved.model !== model ||
            typeof saved.usd !== "number"
          )
            throw new Error("Saved samples do not match this run's schedule or budget records.");
          cost += saved.usd;
          continue;
        }
        if (cost + perSampleBudget > 1 || samples > 40) throw new Error("Run budget exhausted.");
        const world = reportingWorld(scenario);
        const stubs = await serveStubs({
          weave: { tools, call: async (name, input) => world.call(name, input) },
        });
        const prompt = `Current goal: CSV export (${goalId}). You are its lead.\nObserved work: ${scenario.context}\nUser: ${scenario.request}`;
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
                "--append-system-prompt",
                withReminder ? common : common.replace(reminder + "\n", ""),
              ],
              { cwd, stdin: prompt, stop: AbortSignal.timeout(60_000) },
            ),
          );
          const { uses, result } = streamTurns(run.lines);
          const usd = resultUsage(result ?? {}).costUsd;
          const finished = run.code === 0 && result?.subtype === "success";
          const row = {
            case: scenario.id,
            repeat,
            withReminder,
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
          if (usd === undefined || (!finished && result?.subtype !== "error_max_turns"))
            throw new Error(`Sample ${samples} failed. Inspect results.ndjson.`);
          cost += usd;
          console.log(
            `${samples} ${scenario.id} reminder=${withReminder} total=$${cost.toFixed(4)}`,
          );
        } finally {
          stubs.close();
        }
      }
    }
  }
}
