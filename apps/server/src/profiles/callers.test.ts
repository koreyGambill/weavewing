// @effect-diagnostics nodeBuiltinImport:off -- it reads the source of the server.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import { ProfileId, ThreadId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";

import { actingFor, backgroundCaller, callerHome, theServer, theUser } from "./callerHome.ts";
import { unstatedCallers } from "./unstatedCallers.ts";

const personal = ProfileId.make("personal");
const readAs = (profiles: boolean) =>
  callerHome(() => Effect.succeed({ homeProfileId: personal }), Effect.succeed(profiles));
/** As the installed server treats it, which does not always fail. */
const installed = <A, E, R>(work: Effect.Effect<A, E, R>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => (unstatedCallers.alwaysFail = false)),
    () => work,
    () => Effect.sync(() => (unstatedCallers.alwaysFail = true)),
  );

it.effect("keeps work to whom it states, and the user's and the server's to nobody", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("thread");
    const read = readAs(true).pipe(backgroundCaller);
    assert.deepEqual(yield* read.pipe(actingFor({ threadId })), {
      threadId,
      homeProfileId: personal,
    });
    assert.isUndefined(yield* read.pipe(actingFor(theUser)));
    assert.isUndefined(yield* read.pipe(actingFor(theServer("a reason"))));
  }),
);

it.effect(
  "logs a background read without a caller once per place, and fails it once there are two profiles",
  () => {
    const logged: Array<unknown> = [];
    const read = (profiles: boolean) =>
      readAs(profiles).pipe(Effect.withSpan("Forgotten.sweep"), backgroundCaller, Effect.exit);
    return Effect.gen(function* () {
      yield* installed(
        Effect.gen(function* () {
          assert.equal((yield* read(false))._tag, "Success");
          assert.equal((yield* read(false))._tag, "Success");
          assert.lengthOf(logged, 1);
          assert.include(String(logged[0]), "Forgotten.sweep");
          assert.equal((yield* read(true))._tag, "Failure");
        }),
      );
      assert.equal((yield* read(false))._tag, "Failure", "a test never lets it pass");
    }).pipe(Effect.provide(Logger.layer([Logger.make(({ message }) => logged.push(message))])));
  },
);

/** Where the server reads for itself, with its reason. No profile limits these, so keep them few. */
const FOR_THE_SERVER: Readonly<Record<string, ReadonlyArray<string>>> = {
  "comments/CommentService.ts": [
    "a restart ends the checks it cut off, and hands on no words",
    "finds the thread of a comment, for which all else is read",
  ],
  "developmentEnvironments/DevelopmentEnvironmentDiscovery.ts": [
    "links each environment to whichever helper or lead made it",
  ],
  "developmentEnvironments/DevelopmentEnvironmentHolds.ts": [
    "every thread's environment is kept from cleanup",
  ],
  "developmentEnvironments/DevelopmentEnvironmentLifecycle.ts": [
    "an environment is removed only when no thread uses it",
  ],
  "developmentEnvironments/DevelopmentEnvironments.ts": [
    "a folder is removed only when no thread uses it",
  ],
  "git/GitManager.ts": ["a checkout is changed only while no thread works in it"],
  "mcp/OrchestratorMcpService.ts": ["builds rows for a list that holds only the caller's profile"],
  "orchestration-v2/CheckpointRestoreSafety.ts": [
    "files are restored only while no other thread shares them",
  ],
  "orchestration-v2/ContextHandoffService.ts": ["the history a fork began with is its own"],
  "orchestration-v2/DelegatedTaskQuestionReactor.ts": [
    "a report is written only where helper and lead share a profile",
    "finds the lead of a helper, for whom all else is read",
  ],
  "orchestration-v2/DelegatedTaskStallReactor.ts": [
    "finds the lead of a helper, for whom all else is read",
    "a report is written only where helper and lead share a profile",
    "notes which helpers have been silent, without their words",
  ],
  "orchestration-v2/Orchestrator.ts": [
    "sees whether a thread's own helpers still work",
    "a helper's report is written only where helper and lead share a profile",
  ],
  "orchestration-v2/ProviderContinuationService.ts": [
    "a report is written only where helper and lead share a profile",
  ],
  "orchestration-v2/PullRequestSyncReactor.ts": ["refreshes the pull requests of every thread"],
  "orchestration-v2/PullRequestWatchReactor.ts": [
    "reads pull requests that threads of every profile watch",
  ],
  "orchestration-v2/ThreadLaunchService.ts": ["a branch is renamed for every thread in its folder"],
  "orchestration-v2/ThreadPullRequestService.ts": ["finds the pull requests of every thread"],
  "orchestration-v2/ThreadSettlementService.ts": ["settles the finished threads of every profile"],
  "orchestration-v2/UsageLimitRecoveryWorker.ts": [
    "resumes threads of every profile after a usage limit",
  ],
  "orchestration-v2/WorktreeBranchSync.ts": ["a branch changes for every thread in the checkout"],
  "orchestration-v2/groups/GoalLookRunner.ts": [
    "starts the looks at the finished goals of every profile",
  ],
  "orchestration-v2/groups/GoalUpdateDelivery.ts": [
    "finds which threads are owed news, for whom all else is read",
  ],
  "peer/RemoteDelegation.ts": ["finds tasks still open elsewhere, each then read for its lead"],
  "profiles/declaredReads.ts": ["reason"],
  "project/ProjectService.ts": [
    "finds the project of a folder, whichever thread uses it",
    "a deleted project takes the threads of every profile with it",
  ],
  "scheduledTasks/AutomationLimits.ts": ["holds the automations of every profile to their limits"],
  "scheduledTasks/ScheduledTaskService.ts": ["starts the automations of every profile"],
  "serverRuntimeStartup.ts": [
    "counts all threads, for telemetry",
    "a stop ends the runs and sessions of every profile",
    "a start repairs the runs and helpers of every profile",
    "counts what waits in each thread, for the user's lists",
    "every thread's environment is kept from cleanup",
  ],
  "storageCleanup.ts": ["a folder is removed only when no thread uses it"],
  "telemetry/DelegatedTaskAnalytics.ts": ["counts helpers, without their words"],
  "threadWorkspace/QuestionSnoozeWaker.ts": ["reads when each thread's snoozed questions are due"],
};

it("names every place where the server reads for itself", () => {
  const root = NodePath.resolve(import.meta.dirname, "..");
  const found: Record<string, Array<string>> = {};
  for (const file of NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts") || /\.test(kit)?\.ts$/.test(file) || file.endsWith("callerHome.ts"))
      continue;
    const source = NodeFS.readFileSync(NodePath.join(root, file), "utf8");
    for (const [, reason] of source.matchAll(/\btheServer\(\s*"([^"]+)"/g))
      (found[file.replaceAll("\\", "/")] ??= []).push(reason!);
    assert.equal(
      source.match(/\btheServer\(/g)?.length ?? 0,
      found[file.replaceAll("\\", "/")]?.length ?? 0,
      `${file} gives its reason in words`,
    );
  }
  assert.deepEqual(found, FOR_THE_SERVER);
});
