import { definePipeline } from "@sparkwing/sdk";

import { checkout, checkoutArgs, greenTestsEnv, landingArg, logged, testWorkersArg } from "../lib/checkout.ts";
import { testReporters } from "../lib/suites.ts";

definePipeline({
  name: "Test",
  short: "Run the changed-files gate, or focused tests with --files",
  help: "Without --files, runs the gate pipeline so both commands reuse the same recorded passes.",
  args: [
    ...checkoutArgs,
    {
      name: "files",
      type: "[]string",
      description: "Comma-separated test files or directories, relative to the worktree",
    },
    { name: "ref", type: "string", description: "Compare against the merge base with this ref (gate only)" },
    { ...testWorkersArg, description: `${testWorkersArg.description} (gate only)` },
    { ...landingArg, description: `${landingArg.description} (gate only)` },
  ],
  plan(p, run) {
    if (run.args.files === undefined) {
      p.job("gate", async (ctx) => {
        const { worktree, evidence, ref, workers, landing } = ctx.args;
        const result = await ctx.runPipeline<{ log: string }>("gate", "check-changed", {
          args: { worktree: worktree ?? "", ...(evidence ? { evidence } : {}), ...(ref ? { ref } : {}), ...(workers ? { workers } : {}), ...(landing ? { landing } : {}) },
        });
        ctx.log.info("Changed-files gate passed", result);
        return result;
      })
        .inline()
        .cores(0.25)
        .startsChildren("gate");
      return;
    }

    p.job("test", async (ctx) => {
      if (ctx.args.ref) throw new Error("Use --ref with the changed-files gate and omit --files");
      const co = checkout(ctx);
      const files = (ctx.args.files ?? "").split(",").map((file) => file.trim()).filter(Boolean);
      if (files.length === 0) throw new Error("--files names no test files");
      await logged(ctx, co, "test", ["vp", "test", "run", "--maxWorkers=2", ...testReporters(co), ...files], greenTestsEnv());
    })
      .inline()
      .cores(2);
  },
});
