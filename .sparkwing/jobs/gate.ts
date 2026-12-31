import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { definePipeline, memoKey, noMemo } from "@sparkwing/sdk";

import {
  changedFiles,
  type Checkout,
  type CheckChangedInputs,
  checkChangedInputs,
  checkout,
  checkoutArgs,
  comparisonBase,
  definitionDigest,
  greenTestsEnv,
  landingArg,
  logged,
  onlyDocuments,
  testWorkersArg,
  testWorkersEnv,
  toolchainVersions,
} from "../lib/checkout.ts";
import { knownFailuresFile, redOnMain } from "../lib/confirm.ts";
import { asLanding, LANDING_CORES, landingWorkers } from "../lib/landing.ts";
import { passedServerSuite, serverRunMissing } from "../lib/server-run.ts";
import { receiptsDir, serverReceiptsDir, testedTree } from "../lib/suites.ts";

const HALF_THE_CORES = Math.floor(NodeOS.availableParallelism() / 2);
// check-changed weighs typecheck by its worker count, so a budget below 6 queued typecheck behind
// knip (+25 s measured).
const CHECK_CHANGED_CONCURRENCY = String(Math.min(6, HALF_THE_CORES));
// Less than the checks use at their peak. Asking for 6, they waited 8 minutes on average and 18 on a
// busy evening, for tests that took 3 to 4.
const GATE_CORES = Math.min(3, HALF_THE_CORES);
// Fits GATE_CORES. No time limit of a test depends on it.
const GATE_TEST_FILES_AT_ONCE = "2";

interface LockPackage {
  readonly version?: string;
  readonly integrity?: string;
  readonly optional?: boolean;
}

/** npm's hidden lockfile records what is installed; optional platform packages may be absent. */
function pipelineDepsMatchLockfile(root: string): boolean {
  const read = (file: string): Record<string, LockPackage> | undefined => {
    try {
      return JSON.parse(NodeFS.readFileSync(NodePath.join(root, ".sparkwing", file), "utf8")).packages;
    } catch {
      return undefined;
    }
  };
  const wanted = read("package-lock.json");
  const installed = read("node_modules/.package-lock.json");
  if (!wanted || !installed) return false;
  return Object.entries(wanted).every(([path, want]) => {
    if (path === "") return true;
    const have = installed[path];
    if (!have) return want.optional === true;
    return have.version === want.version && have.integrity === want.integrity;
  });
}

/** Documents only get their format checked, so they need not wait until GATE_CORES are free. */
function gateCores({ worktree, ref }: { readonly worktree?: string; readonly ref?: string }): number {
  if (!worktree || !NodeFS.existsSync(NodePath.join(worktree, ".git"))) return GATE_CORES;
  return onlyDocuments(changedFiles(worktree, comparisonBase(worktree, ref || undefined))) ? 1 : GATE_CORES;
}

/** The environment check:changed runs with, which the key covers. */
// check:changed's own record of a pass knows less than this pipeline's key and would answer --no-memo.
const checkChangedEnv = { CHECK_CHANGED_CONCURRENCY, CHECK_CHANGED_CACHE: "off", CHECK_CHANGED_KNIP: "off", WEAVE_THREAD_ID: "" };
const checksEnv = (co: Checkout) => ({ ...process.env, ...co.env, ...checkChangedEnv });

export const gatePipeline = definePipeline({
  name: "Gate",
  short: "vp run check:changed, admitted by cores instead of the checks lock",
  help:
    "The exit code is the verdict. Resubmitting identical content against the same base, from any checkout run " +
    "with the same -C, returns the recorded pass without a new log; a tree edited during the run fails instead of passing. " +
    "The key does not read installed package files or files under ignored build, cache and state directories " +
    "(dist, dist-*, target, .weave, .alchemy, .turbo, .cache, *.tsbuildinfo): after editing inside node_modules run " +
    "vp i, and run a check that reads the others with --no-memo.",
  args: [
    ...checkoutArgs,
    { name: "ref", type: "string", description: "Compare against the merge base with this ref" },
    testWorkersArg,
    landingArg,
  ],
  plan(p, run) {
    const landing = run.args.landing === "true";

    const serverRun = p
      .job("server-run", (ctx) => {
        const { root } = checkout(ctx);
        const files = changedFiles(root, comparisonBase(root, ctx.args.ref || undefined));
        const missing = serverRunMissing({ files, tested: testedTree(root), receipts: receiptsDir(), serverReceipts: serverReceiptsDir(), root });
        if (missing) throw new Error(missing);
      })
      .inline()
      .cores(0.25)
      .skipIf((ctx) => ctx.args.landing !== "true");

    p.job("pipelines", async (ctx) => {
      const co = checkout(ctx);
      // Sparkwing installs .sparkwing/ for the checkout it runs from, and other jobs' SDK processes load
      // from it, so reinstall only a tree that does not match its lockfile (another --worktree).
      if (!pipelineDepsMatchLockfile(co.root))
        await logged(ctx, co, "pipelines-install", [
          "npm", "ci", "--prefix", ".sparkwing", "--ignore-scripts", "--no-audit", "--no-fund",
        ]);
      await logged(ctx, co, "pipelines-typecheck", ["npm", "--prefix", ".sparkwing", "run", "typecheck"]);
      await logged(ctx, co, "pipelines-test", ["node", "--test", ".sparkwing/lib/checkout.test.ts", ".sparkwing/lib/suites.test.ts", ".sparkwing/lib/confirm.test.ts", ".sparkwing/lib/server-run.test.ts", ".sparkwing/lib/landing.test.ts"]);
    })
      .inline()
      .cores(0.25)
      .needs(serverRun)
      .skipIf((ctx) => {
        const co = checkout(ctx);
        const base = comparisonBase(co.root, ctx.args.ref || undefined);
        return !changedFiles(co.root, base).some((file) => file.startsWith(".sparkwing/"));
      });

    // The memo key is taken before check:changed reads the tree for minutes, so a pass only counts
    // when the sources are unchanged afterwards; otherwise an edit made mid-run would be memoized.
    // The checks regenerate ignored outputs themselves, so those changing is not an edit. The pass
    // stays recorded under the pre-run key: resubmitting that same state reruns the same checks.
    const keyFile = (evidence: string) => NodePath.join(evidence, ".check-changed-inputs.json");
    const checks = p.job("check-changed", async (ctx) => {
      const co = checkout(ctx);
      const ref = ctx.args.ref;
      const base = comparisonBase(co.root, ref || undefined);
      const before: CheckChangedInputs = NodeFS.existsSync(keyFile(co.evidence))
        ? JSON.parse(NodeFS.readFileSync(keyFile(co.evidence), "utf8"))
        : checkChangedInputs(co.root, base, checksEnv(co));
      const log = await logged(ctx, co, "check-changed", ["vp", "run", "check:changed", ...(ref ? [ref] : [])], {
        ...checkChangedEnv,
        ...passedServerSuite({ landing, tested: testedTree(co.root), receipts: receiptsDir(), serverReceipts: serverReceiptsDir() }),
        ...testWorkersEnv({ workers: ctx.args.workers || (landing ? landingWorkers(NodeOS.loadavg()[0]!, NodeOS.availableParallelism()) : GATE_TEST_FILES_AT_ONCE) }),
        ...(ctx.run.noMemo ? {} : { ...greenTestsEnv(), CHECK_CHANGED_RED_ON_MAIN: JSON.stringify(redOnMain(knownFailuresFile())) }),
      });
      const after = checkChangedInputs(co.root, base, checksEnv(co));
      if (after.sources !== before.sources)
        throw new Error("The worktree changed during the gate, so this pass is not recorded; rerun the gate.");
      if (after.generated !== before.generated)
        ctx.log.info("check:changed regenerated ignored outputs (.astro, .generated, *.d.ts); sources unchanged.");
      return { log };
    })
      .inline()
      .cores(landing ? LANDING_CORES : gateCores(run.args))
      .needs(serverRun)
      .memo((ctx) => {
        const co = checkout(ctx);
        const inputs = checkChangedInputs(co.root, comparisonBase(co.root, ctx.args.ref || undefined), checksEnv(co));
        if (!inputs.memoizable) return noMemo;
        NodeFS.writeFileSync(keyFile(co.evidence), JSON.stringify(inputs));
        return memoKey(
          "check-changed/v4",
          inputs.sources,
          inputs.generated,
          co.nodeVersion,
          toolchainVersions(co),
          definitionDigest(NodePath.join(import.meta.dirname, "..")),
          CHECK_CHANGED_CONCURRENCY,
        );
      });
    if (landing) asLanding(checks);
  },
});
