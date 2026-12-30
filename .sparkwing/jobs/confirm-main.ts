import * as NodePath from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { definePipeline, workDir } from "@sparkwing/sdk";

import { evidenceDir, git } from "../lib/checkout.ts";
import { confirmNight, knownFailuresFile, landingsSince, likelyCommit, nightlyContacts, postToFeed, wakeThread } from "../lib/confirm.ts";
import { receiptFor, receiptsDir } from "../lib/suites.ts";

const BRANCH = "main";
// Sparkwing caps a job's own retry backoff at five minutes, which a network outage outlasts.
const SECOND_TRY_AFTER_MS = 60 * 60_000;

definePipeline({
  name: "ConfirmMain",
  short: "Run every suite on origin/main, unless its last full run already passed them",
  help:
    "Confirms main while the machine is otherwise idle and gates nothing. It fetches origin/main and stops when " +
    "a `suite --full` receipt records every suite passing on that commit or tree. Otherwise it starts " +
    "`suite --full` as a child run on origin/main, which Sparkwing checks out fresh, and fails unless every suite " +
    "passed. It adds the failing files to --known-failures and posts the ones that did not fail the night before " +
    "to the weavewing-nightly channel of the Feed. A run that stops on an error tries once more an hour later. A red night, or one that broke off twice, also goes to the thread that nightly.json beside the failures file names.",
  args: [
    { name: "force", type: "bool", description: "Run even when the head's last full run passed" },
    {
      name: "known-failures",
      type: "string",
      description: "Absolute file that collects failing files (default ~/.xwing/evidence/projects/weavewing/main-green/known-main-failures.md)",
    },
    { name: "evidence", type: "string", description: "Absolute directory for logs" },
  ],
  plan(p, request) {
    p.admissionClass("batch");
    const force = request.args.force === "true";
    p.job("confirm", async (ctx) => {
      const report =
        ctx.args["known-failures"] ||
        knownFailuresFile();
      if (!NodePath.isAbsolute(report)) throw new Error(`--known-failures must be absolute, got "${report}"`);
      await confirmNight({
        branch: `origin/${BRANCH}`,
        runId: ctx.run.id,
        report,
        logs: NodePath.join(evidenceDir(ctx), "suites"),
        head: async () => {
          // The remote's own configuration and credential helper reach it; no URL passes through here.
          await ctx.exec(["git", "-C", workDir(), "fetch", "--quiet", "--no-tags", "origin", BRANCH]).run();
          const commit = git(workDir(), "rev-parse", "--verify", `refs/remotes/origin/${BRANCH}^{commit}`);
          const tree = git(workDir(), "rev-parse", "--verify", `${commit}^{tree}`);
          const receipt = force ? undefined : receiptFor(receiptsDir(), { commit, tree });
          const passed = receipt !== undefined && Object.values(receipt.results).every((result) => result === "passed");
          return { commit, passed };
        },
        // An awaited child holds no runner slot, so only the child's own cores are admitted.
        runSuites: (logs) =>
          ctx.runPipeline("suite", "suite", {
            branch: `origin/${BRANCH}`,
            args: { full: "true", install: "true", evidence: logs },
          }),
        landings: (since) => landingsSince(workDir(), since),
        post: postToFeed,
        wake: (text) => wakeThread(nightlyContacts(report), text),
        likely: (since, until, row) => likelyCommit(workDir(), since, until, row),
        pause: () => sleep(SECOND_TRY_AFTER_MS, undefined, { signal: ctx.signal }),
        cancelled: () => ctx.signal.aborted,
        info: (text) => ctx.log.info(text),
        warn: (text) => ctx.log.warn(text),
      });
    })
      .inline()
      .cores(0.25)
      .startsChildren("suite");
  },
});
