// @effect-diagnostics nodeBuiltinImport:off globalConsole:off
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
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
import { shortenedNoteCases, shortenedNoteWorld } from "./shortened-notes.ts";

export async function runShortenedNotes(argv: ReadonlyArray<string>) {
  const [out, candidate] = argv;
  if (argv.length !== 2 || !out || !NodePath.isAbsolute(out))
    throw new Error("Pass a fresh absolute output directory and renderer checkout.");
  if (!candidate || !NodePath.isAbsolute(candidate) || !process.env.TMPDIR)
    throw new Error("Pass an absolute renderer checkout and run in Xwing scratch.");
  const cwd = NodeFS.mkdtempSync(NodePath.join(process.env.TMPDIR, "shortened-notes-"));
  const renderer = NodePath.join(
    candidate,
    "apps/server/src/orchestration-v2/groups/goalCurationContext.ts",
  );
  const { renderGoalCurationContext } = (await import(
    NodeURL.pathToFileURL(renderer).href
  )) as typeof import("../../apps/server/src/orchestration-v2/groups/goalCurationContext.ts");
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
  const model = "claude-haiku-4-5-20251001";
  NodeFS.mkdirSync(out);
  const review = new Map<string, object>();
  try {
    let cost = 0;
    let samples = 0;
    for (let repeat = 0; repeat < 2; repeat++) {
      for (const scenario of shortenedNoteCases) {
        samples++;
        if (cost + perSampleBudget > 0.5 || samples > 14) throw new Error("Run budget exhausted.");
        const world = shortenedNoteWorld(scenario);
        const rendered = renderGoalCurationContext(world.inventory, {
          now: Date.parse("2026-01-03T14:00:00Z"),
          userTurn: true,
        });
        const exchanges: Array<{ name: string; input: unknown; answer: unknown }> = [];
        const stubs = await serveStubs({
          weave: {
            tools,
            call: async (name, input) => {
              const answer = world.call(name, input);
              exchanges.push({ name, input, answer });
              return answer;
            },
          },
        });
        const prompt = scenario.request;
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
                common + "\n\n" + rendered[scenario.context],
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
          review.set(reviewId, {
            request: prompt,
            ...world.reviewSheet(),
            finished,
            reply: result?.result,
          });
          const row = {
            reviewId,
            case: scenario.id,
            repeat,
            context: rendered[scenario.context],
            prompt,
            exchanges,
            cliTurns: result?.num_turns,
            model,
            usd,
            finished,
            error: finished ? undefined : (result?.subtype ?? run.stderr),
            calls: uses,
            ...world.reviewSheet(),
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
          console.log(`${samples} ${scenario.id} total=$${cost.toFixed(4)}`);
        } finally {
          stubs.close();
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
