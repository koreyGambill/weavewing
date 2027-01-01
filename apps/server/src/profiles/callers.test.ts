// @effect-diagnostics nodeBuiltinImport:off -- it reads the source of the server.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { assert, it } from "@effect/vitest";
import { ProfileId, ThreadId } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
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

it.effect("fails in a test what a service starts by itself and for nobody", () => {
  const outcome = Deferred.makeUnsafe<string>();
  /** Reads on its own once it is built, and when it is asked. */
  class Sweeper extends Context.Service<Sweeper, { readonly sweep: typeof read }>()(
    "weave/profiles/callers.test/Sweeper",
  ) {}
  const read = readAs(true).pipe(
    Effect.exit,
    Effect.map(({ _tag }) => _tag),
  );
  const layer = Layer.effect(
    Sweeper,
    read.pipe(
      Effect.flatMap((tag) => Deferred.succeed(outcome, tag)),
      Effect.forkScoped,
      Effect.as({ sweep: read }),
    ),
  );
  return Effect.gen(function* () {
    assert.equal(yield* Deferred.await(outcome), "Failure");
    assert.equal(yield* (yield* Sweeper).sweep, "Success", "the test's own call is the user's");
  }).pipe(Effect.provide(layer));
});

/** The product files of the server, by their path from `src`. */
const serverSources = () => {
  const root = NodePath.resolve(import.meta.dirname, "..");
  return NodeFS.readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !/\.test(kit)?\.ts$/.test(file))
    .filter((file) => !/(callerHome|declaredReads)\.ts$/.test(file))
    .map(
      (file) =>
        [
          file.replaceAll("\\", "/"),
          NodeFS.readFileSync(NodePath.join(root, file), "utf8"),
        ] as const,
    );
};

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
  "mcp/OrchestratorMcpService.ts": [
    "builds rows for a list that holds only the caller's profile",
    "reads every goal's standing to show that of one the caller sees",
  ],
  "mcp/toolkits/thread/handlers.ts": ["sees whether the agent on an alert still works"],
  "notifications/DeletedPostPages.ts": ["removes the files of deleted posts, whoever wrote them"],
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
  "orchestration-v2/ProviderEventIngestor.ts": [
    "sees whether a thread exists before it stores a new one",
  ],
  "orchestration-v2/ProviderSessionManager.ts": [
    "a provider process ends for every thread that shares it",
  ],
  "orchestration-v2/PullRequestSyncReactor.ts": ["refreshes the pull requests of every thread"],
  "orchestration-v2/PullRequestWatchReactor.ts": [
    "reads pull requests that threads of every profile watch",
  ],
  "orchestration-v2/ThreadLaunchService.ts": [
    "sees whether another profile works in the folder",
    "a branch is renamed for every thread in its folder",
  ],
  "orchestration-v2/ThreadPullRequestService.ts": ["finds the pull requests of every thread"],
  "orchestration-v2/ThreadReplies.ts": ["waits for the end of an asked thread"],
  "orchestration-v2/ThreadSettlementService.ts": [
    "settles the finished threads of every profile",
    "a settled helper leaves its lead's folder alone",
  ],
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
  "project/ProjectService.ts": [
    "finds the project of a folder, whichever thread uses it",
    "a project and its threads of every profile change together",
  ],
  "scheduledTasks/AutomationLimits.ts": ["holds the automations of every profile to their limits"],
  "scheduledTasks/ScheduledTaskService.ts": ["starts the automations of every profile"],
  "serverRuntimeStartup.ts": [
    "counts all threads, for telemetry",
    "a stop ends the runs and sessions of every profile",
    "a start repairs the runs and helpers of every profile",
    "counts what waits in each thread, for the user's lists",
    "every thread's environment is kept from cleanup",
    "tells alerts whether the agent on them goes on",
  ],
  "storageCleanup.ts": ["a folder is removed only when no thread uses it"],
  "telemetry/DelegatedTaskAnalytics.ts": ["counts helpers, without their words"],
  "threadWorkspace/QuestionSnoozeWaker.ts": ["reads when each thread's snoozed questions are due"],
};

/** Methods that no wall covers from outside, with the way each keeps to the caller's profile. */
const CHECKS_ITSELF: Readonly<Record<string, Readonly<Record<string, ReadonlyArray<string>>>>> = {
  "comments/CommentService.ts": {
    "asks for the calling and the commented thread": ["recordVerdict", "read", "post"],
  },
  "monitoring/MonitoringSnapshot.ts": { "leaves out hidden threads": ["capture"] },
  "monitoring/MonitoringStore.ts": {
    "the caller has found the task first": ["getFinding", "listOpenFindings", "lastReviewAt"],
    "as above, for one thread": ["listThreadFindings", "reviewWatermark"],
  },
  "notifications/NotificationService.ts": {
    "shows only channels of the caller": ["listChannels", "pageChannel", "pageChannelByName"],
    "posts only to channels of the caller": ["postChannel", "answerPost"],
    "picks the readers by the profile of the news": ["postEvent", "raise"],
    "answers yes or no to an id": ["hasPage"],
    "acts only on incidents the caller may know": ["updateIncident"],
    "ends an alert by the key of its own sender": ["resolveAlert"],
    "posts only where the automation's profile reads": ["keepPost"],
    "reads for the thread it names, whoever starts its turn": ["channelGuidance"],
  },
  "orchestration-v2/ApprovalHistory.ts": { "leaves out hidden threads": ["list"] },
  "orchestration-v2/ThreadReplies.ts": {
    "hands nothing over between profiles": ["sendRemote", "followCommitted", "followCollection"],
    "answers yes or no to an id": ["collects"],
  },
  "orchestration-v2/ThreadSearch.ts": { "leaves out hidden threads": ["search", "searchThreads"] },
  "orchestration-v2/groups/GroupService.ts": {
    "leaves out hidden groups": ["list", "goal", "history", "search", "ticketReminder"],
    "refuses what names a hidden group": ["dispatch", "reviews", "validateGoalAssignment"],
    "refuses a look at a hidden goal": ["takeDueLook", "answerLook"],
    "is given a goal the caller could read": ["plannedPhases", "goalStanding"],
  },
  "persistence/PullRequestReviewGuides.ts": {
    "belongs to a pull request, which all profiles read": ["get", "put"],
  },
  "scheduledTasks/ScheduledTaskService.ts": {
    "leaves out hidden automations": ["list", "keepsProject"],
    "a hidden automation is missing": [
      "upsert",
      "setEnabled",
      "setThreadEnabled",
      "delete",
      "runNow",
    ],
  },
  "threadWorkspace/ThreadWorkspace.ts": {
    "reads each thread through the wall first": ["listRead", "asksRead", "userTurnAges"],
  },
};

it("names every method that keeps to the caller's profile by itself", () => {
  const found: Record<string, Record<string, Array<string>>> = {};
  for (const [file, source] of serverSources()) {
    const [, block] = source.match(/\bchecksItself: \{([^}]*)\}/) ?? [];
    if (block === undefined) continue;
    found[file] = Object.fromEntries(
      [...block.matchAll(/(?:"([^"]+)"|(\w+)): \[([^\]]*)\]/g)].map(([, how, word, names]) => [
        how ?? word,
        [...names!.matchAll(/"(\w+)"/g)].map(([, name]) => name!),
      ]),
    );
  }
  assert.deepEqual(found, CHECKS_ITSELF);
});

it("names every place where the server reads for itself", () => {
  const found: Record<string, Array<string>> = {};
  for (const [file, source] of serverSources()) {
    for (const [, reason] of source.matchAll(/\btheServer\(\s*"([^"]+)"/g))
      (found[file] ??= []).push(reason!);
    assert.equal(
      source.match(/\btheServer\(/g)?.length ?? 0,
      found[file]?.length ?? 0,
      `${file} gives its reason in words`,
    );
  }
  assert.deepEqual(found, FOR_THE_SERVER);
});

/**
 * Queries over what belongs to a profile, outside the stores that declare their methods: how many a
 * file holds with a hash of their text, and why no agent sees another profile through them. Any change
 * to one fails here, so that whoever makes it looks at the reason again. Then copy what the test found.
 */
const OWN_QUERIES: Readonly<Record<string, readonly [string, string]>> = {
  "background/KeepAwake.ts": [
    "1 9b11a69a",
    "whether anything runs, for the computer to stay awake",
  ],
  "decisions/scopeOptions.ts": [
    "2 27ccf592",
    "where a decision can apply; its two stores ask the wall first",
  ],
  "developmentEnvironments/DevelopmentEnvironmentCheckouts.ts": [
    "1 9062ee9f",
    "whether a folder is an environment's",
  ],
  "monitoring/MonitoringRunner.ts": [
    "1 63eca4ae",
    "the project of a thread the task's own review names",
  ],
  "notifications/ChannelWakes.ts": [
    "4 4c608865",
    "wakes of listeners, each then read for its automation",
  ],
  "notifications/DeletedPostPages.ts": ["2 f106a9c8", "files of deleted posts"],
  "notifications/channelPostMarks.ts": [
    "2 818e21cb",
    "the user's marks, asked for by NotificationService",
  ],
  "notifications/channelReading.ts": [
    "12 3bf9e45b",
    "what the user has read, asked for by NotificationService",
  ],
  "notifications/Incidents.ts": ["21 b3d392c4", "behind NotificationService, which asks the wall"],
  "orchestration-v2/CompactionReplacement.ts": ["1 a0dbf547", "only the user's app"],
  "orchestration-v2/EffectOutbox.ts": ["1 45d71f83", "stored work, each run for its own thread"],
  "orchestration-v2/EventSink.ts": [
    "16 45a662c7",
    "the writer; it checks homes in its transaction",
  ],
  "orchestration-v2/MessageSummaryService.ts": ["2 905bb7b7", "counts attempts"],
  "orchestration-v2/PendingProviderSwitch.ts": ["5 e9e0eef8", "a thread's own pending switch"],
  "orchestration-v2/ProjectionMaintenance.ts": ["2 2e8c69bf", "rebuilds and trims, for nobody"],
  "orchestration-v2/ThreadEraser.ts": [
    "21 e240c1c9",
    "the server's own work, on threads that a person marked in their own profile",
  ],
  "orchestration-v2/deletionScope.ts": [
    "9 aa38da63",
    "asked by ProjectService, which asks the wall, and by the deletion of one thread",
  ],
  "orchestration-v2/moveScope.ts": [
    "4 3466f92e",
    "the wall asks for the thread, and only what shares its profile is answered",
  ],
  "orchestration-v2/keptSpend.ts": [
    "20 67365506",
    "behind ThreadEraser, for the thread that it erases",
  ],
  "orchestration-v2/ThreadFind.ts": ["5 67ad5028", "behind searchThread of the thread store"],
  "orchestration-v2/TurnItemPositionStore.ts": ["1 47967d04", "positions"],
  "orchestration-v2/currentUserMessage.ts": ["8 4c11176d", "a part of its callers' queries"],
  "orchestration-v2/groups/GoalLookRunner.ts": [
    "3 a105ae67",
    "each look runs for its goal's profile",
  ],
  "orchestration-v2/groups/GoalUpdateDelivery.ts": [
    "15 ac579a48",
    "whom news is owed; the words are read for that thread",
  ],
  "orchestration-v2/groups/GoalUpdates.ts": [
    "11 7e23d04f",
    "leaves out goals and threads of another profile",
  ],
  "orchestration-v2/groups/GroupStore.ts": [
    "84 5721afa1",
    "behind the group services, which ask the wall",
  ],
  "orchestration-v2/groups/goalReviews.ts": [
    "2 e59c00ca",
    "behind GroupService.reviews and goal news",
  ],
  "orchestration-v2/legacy/LegacyV1ThreadImporter.ts": [
    "1 225cf0c8",
    "an import at the start, before profiles",
  ],
  "orchestration-v2/messageSearchIndex.ts": [
    "10 97436da8",
    "the index; ThreadSearch leaves out hidden threads",
  ],
  "orchestration-v2/presentedRunSql.ts": ["10 2458b2d4", "a part of its callers' queries"],
  "orchestration-v2/shownByLiveForks.ts": ["13 25553c73", "a fork and its source, whoever asks"],
  "orchestration-v2/userStopTime.ts": ["3 a796b80f", "a part of its callers' queries"],
  "peer/ThreadHandoff.ts": ["2 c9708a06", "only the first profile reaches another computer"],
  "persistence/OrchestrationEventStore.ts": ["1 89e25875", "how far old events are gone"],
  "provider/AcpRegistrySessions.ts": ["2 24b9e6a6", "only the user's app"],
  "provider/ProviderOrchestrationAdapterInfrastructure.ts": [
    "1 2080aedf",
    "ids of old threads, at the start",
  ],
  "pullRequest/linkedThreads.ts": ["1 26f3f8d3", "only the user's app"],
  "scheduledTasks/AutomationLimits.ts": ["32 73f54a1e", "an automation's own runs and helpers"],
  "scheduledTasks/EventTriggers.ts": [
    "62 bfe2b562",
    "compares the event's profile with each automation's",
  ],
  "scheduledTasks/FeedListeners.ts": [
    "20 bfc15b71",
    "compares the feed's profiles with each listener's",
  ],
  "scheduledTasks/RunHistory.ts": ["31 392296ed", "behind ScheduledTaskService and the costs"],
  "scheduledTasks/WakeState.ts": [
    "8 e24710ad",
    "what a wake waits for; its run compares the other thread's profile first",
  ],
  "scheduledTasks/webhookDedupe.ts": ["8 7122a32d", "deliveries already taken"],
  "serverSettings.ts": ["1 eacd9226", "whether there is any thread at all"],
  "storageCleanup.ts": [
    "19 474353cb",
    "which folders and files are still needed, and for the user's app those it deleted",
  ],
  "usage/CodexUsageHistory.ts": ["2 25756f5e", "which account paid for a turn"],
  "usage/appSpend.ts": ["2 0365aeae", "only the user's app"],
  "usage/sessionUsage.ts": ["1 b30cad22", "the tokens of a session its caller names"],
  "usage/threadCost.ts": ["3 a9ba0a81", "only the user's app"],
  "workMap/WorkMapService.ts": ["12 f219d20a", "only the user's app"],
  "workspace/KnownWorkspaces.ts": ["1 fdb69e3a", "whether a folder belongs to any thread"],
  "workspace/restoreMissingWorktree.ts": ["2 af5f4c65", "what became of the thread's own folder"],
};

/** The text of each SQL template in a source, with the templates nested in it. */
const sqlTemplates = (source: string) => {
  const texts: Array<string> = [];
  let end = 0;
  for (const { index, 0: opening } of source.matchAll(/\b(?:sql|literal)(?:<[^`]*?>)?\(?\s*`/g)) {
    if (index < end) continue;
    const start = index + opening.length;
    // One entry per open template, or per open `${` with the braces still open in it.
    const open: Array<"text" | number> = ["text"];
    for (end = start; open.length > 0; end += 1) {
      const [char, at] = [source[end], open.length - 1];
      const inside = open[at]!;
      if (char === undefined) break;
      if (char === "\\") end += 1;
      else if (char === "`") inside === "text" ? open.pop() : open.push("text");
      else if (inside === "text" && char === "$" && source[end + 1] === "{") {
        open.push(1);
        end += 1;
      } else if (inside !== "text" && char === "{") open[at] = inside + 1;
      else if (inside !== "text" && char === "}")
        if (inside === 1) open.pop();
        else open[at] = inside - 1;
    }
    texts.push(source.slice(start, end - 1));
  }
  return texts;
};

it("names every file with queries of its own over what belongs to a profile", () => {
  const homed =
    /\b(?:FROM|JOIN|INTO|UPDATE)\s+(?:orchestration_v2_projection_|orchestration_v2_message_search|orchestration_group_|orchestration_goal_updates|orchestration_initiative_history|scheduled_task|notifications\b|channel|decisions\b|thread_re|monitoring_|message_|mcp_app_model_context|incidents\b|script_runs|storage_cleanup_)/g;
  const found: Record<string, string> = {};
  for (const [file, source] of serverSources()) {
    if (/^(persistence\/Migrations|profiles\/)|testkit\/|\/ProjectionStore\.ts$/.test(file))
      continue;
    if (source.includes("declareStore(")) continue;
    const count = source.match(homed)?.length ?? 0;
    if (count === 0) continue;
    const queries = sqlTemplates(source).filter((text) => text.search(homed) !== -1);
    assert.equal(
      queries.reduce((sum, text) => sum + text.match(homed)!.length, 0),
      count,
      `${file} keeps its SQL in templates, whose changes show here`,
    );
    const text = queries.join("\n").replace(/\s+/g, " ");
    found[file] =
      `${count} ${NodeCrypto.createHash("sha256").update(text).digest("hex").slice(0, 8)}`;
  }
  assert.deepEqual(
    found,
    Object.fromEntries(Object.entries(OWN_QUERIES).map(([file, [queries]]) => [file, queries])),
  );
});

/** Where work takes the first profile's settings by name. Anywhere else, ask for the thread's. */
const AS_THE_FIRST: Readonly<Record<string, string>> = {
  "device/DeviceService.ts": "what is shown before anybody has asked",
  "peer/ThreadHandoff.ts": "a thread from another computer always arrives in the first profile",
  "serverRuntimeStartup.ts": "the first thread of a new installation",
  "ws.ts": "the app gets every profile's settings, each under its own name",
};

it("takes the first profile's settings by name only where that is listed", () => {
  const named = serverSources()
    .filter(([file]) => !file.startsWith("profiles/"))
    .filter(([, text]) => /settingsOfHome\(\{\s*homeProfileId:\s*undefined/.test(text))
    .map(([file]) => file);
  assert.deepEqual(named.toSorted(), Object.keys(AS_THE_FIRST).toSorted());
});
