import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import {
  CommandId,
  DEFAULT_MODEL,
  EnvironmentId,
  EventId,
  GroupId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type GroupMembershipActor,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import { TestClock } from "effect/testing";

import * as ServerConfig from "../../config.ts";
import { ServerEnvironmentIdentity } from "../../environment/ServerEnvironment.ts";
import * as Notifications from "../../notifications/NotificationService.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { ProviderInstanceRegistry } from "../../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { TicketTracker } from "../../ticketTracker/TicketTracker.ts";
import { CodexProviderCapabilitiesV2 } from "../Adapters/CodexAdapterV2.ts";
import * as CommandReceiptStore from "../CommandReceiptStore.ts";
import * as EffectWorker from "../EffectWorker.ts";
import { EventSinkV2 } from "../EventSink.ts";
import * as ProjectStore from "../ProjectStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import { makeTestAdapter, type CapturedTurn } from "../testkit/ScriptedSwitchAdapter.ts";
import * as ThreadManagement from "../ThreadManagementService.ts";
import * as GoalLookRunner from "./GoalLookRunner.ts";
import { goalLookThreadId } from "./goalLookThread.ts";
import * as Groups from "./GroupService.ts";
import { claimCheckingNews, readOwedCheckingNews } from "./GroupStore.ts";
import { groupsAsUser, type TestGroupCommand } from "./GroupService.testkit.ts";

const MINUTE = 60_000;
const instanceId = ProviderInstanceId.make("codex");
const environmentId = EnvironmentId.make("environment:goal-looks");
const projectId = ProjectId.make("project:goal-looks");
const arcId = GroupId.make("00000000-0000-4000-8000-000000000001");
const goalId = GroupId.make("00000000-0000-4000-8000-000000000002");
/** No look needs an agent in these tests, but one that is not awaited must not even open it. */
let sessionsOpened = 0;
let codexEnabled = true;
let accounts = [instanceId];
/** The models Codex lists for the account. */
let catalog: { readonly slug: string; readonly isDefault?: boolean }[] = [];
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () =>
    Effect.suspend(() => {
      sessionsOpened += 1;
      return Effect.never;
    }),
} as ProviderAdapter.ProviderAdapterV2["Service"];

/** The server's data is in `<root>/home/.weave`, the project in `<root>/home/project`. */
let whileStarting: Effect.Effect<void> = Effect.void;
const makeLayer = (root: string, agent?: ProviderAdapter.ProviderAdapterV2["Service"]) => {
  const database = SqlitePersistence.layerMemory;
  const settings = ServerSettings.layerTest();
  const base = Layer.mergeAll(
    database,
    settings,
    NodeServices.layer,
    NodeCrypto.layer,
    ServerConfig.layerTest(root, `${root}/home/.weave`).pipe(Layer.provide(NodeServices.layer)),
    Layer.succeed(ServerEnvironmentIdentity, { getEnvironmentId: Effect.succeed(environmentId) }),
    Layer.succeed(HostProcess.HomeDirectory, `${root}/home`),
    Layer.mock(TicketTracker)({}),
    Layer.mock(ProviderInstanceRegistry)({
      listInstances: Effect.suspend(() => whileStarting).pipe(
        Effect.map(
          () =>
            accounts.map((instanceId) => ({
              instanceId,
              driverKind: ProviderDriverKind.make("codex"),
              enabled: codexEnabled,
              snapshot: { getSnapshot: Effect.sync(() => ({ models: catalog })) },
            })) as unknown as Effect.Success<ProviderInstanceRegistry["Service"]["listInstances"]>,
        ),
      ),
    }),
  );
  const orchestrator = ProviderReplayHarness.layerWithRegistry(
    {
      name: "goal-looks",
      ...(agent ? { runtimePolicyOverride: { cwd: `${root}/home/project` } } : {}),
    },
    ProviderAdapterRegistry.layerFromAdapters([agent ?? adapter]),
    { databaseLayer: database, runEffectWorker: false },
  );
  const threads = ThreadManagement.layer.pipe(
    Layer.provide(CommandReceiptStore.layer.pipe(Layer.provide(database))),
    Layer.provideMerge(Layer.mergeAll(orchestrator, settings)),
  );
  const services = Layer.mergeAll(threads, Notifications.layer, ProjectStore.layer).pipe(
    Layer.provideMerge(base),
  );
  return Groups.layer.pipe(Layer.provideMerge(services));
};

/** Local, because the daily look follows the server's own time zone. */
const at = (day: number, hour: number, minute = 0) =>
  TestClock.setTime(
    DateTime.toEpochMillis(
      DateTime.makeZonedUnsafe(
        { year: 2026, month: 12, day, hour, minute },
        { timeZone: DateTime.zoneMakeLocal(), adjustForTimeZone: true },
      ),
    ),
  );

/** One sweep by a server that has just started, so nothing it knew before a crash is left. */
const sweep = Effect.flatMap(GoalLookRunner.GoalLookRunner, (runner) => runner.sweep).pipe(
  Effect.provide(GoalLookRunner.layer, { local: true }),
);

let count = 0;
const run = Effect.fnUntraced(function* (command: TestGroupCommand, actor?: GroupMembershipActor) {
  yield* (yield* groupsAsUser).dispatch(
    { commandId: CommandId.make(`goal-looks-${++count}`), commands: [command] },
    actor,
  );
});
const watching = {
  type: "group.keep-checking",
  groupId: goalId,
  promise: "It stays fast.",
  look: "The trace",
  until: "2027-03-01",
} as const;

const looks = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  return yield* sql<{ readonly id: ThreadId; readonly runs: number; readonly archived: number }>`
    SELECT thread_id AS id, json_extract(payload_json, '$.archivedAt') IS NOT NULL AS archived,
      (SELECT count(*) FROM orchestration_v2_projection_runs AS run
        WHERE run.thread_id = thread.thread_id) AS runs
    FROM orchestration_v2_projection_threads AS thread WHERE deleted_at IS NULL
    ORDER BY json_extract(payload_json, '$.createdAt')
  `;
});
const say = Effect.fnUntraced(function* (verdict: "fine" | "wrong") {
  const groups = yield* Groups.GroupService;
  const lookId = (yield* groups.goal(goalId))!.keepChecking!.pending!.id;
  const { kind } = yield* groups.answerLook(goalId, {
    lookId,
    verdict,
    sentence: "Seen.",
    evidence: [],
  });
  assert.equal(kind, "recorded");
  return goalLookThreadId(lookId);
});
const feed = Effect.gen(function* () {
  const notifications = yield* Notifications.NotificationService;
  return (yield* Effect.forEach(yield* notifications.listChannels(), ({ id }) =>
    notifications.pageChannel({ channelId: id }),
  )).flatMap(({ posts }) => posts.filter(({ goalCheck }) => goalCheck !== undefined));
});

/** A finished goal in a project, with the server's trace beside the other logs. */
const inServer = <A, E, R>(
  body: (root: string) => Effect.Effect<A, E, R>,
  agent?: ProviderAdapter.ProviderAdapterV2["Service"],
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.realPath(
      yield* fs.makeTempDirectoryScoped({ prefix: "weave-goal-looks-" }),
    );
    yield* fs.makeDirectory(`${root}/home/.weave`, { recursive: true });
    yield* fs.makeDirectory(`${root}/home/project`);
    yield* fs.makeDirectory(`${root}/home/nightly`);
    yield* Effect.gen(function* () {
      const { serverTracePath, logsDir } = yield* ServerConfig.ServerConfig;
      yield* fs.makeDirectory(`${logsDir}/provider`, { recursive: true });
      for (const file of [serverTracePath, `${serverTracePath}.1`, `${logsDir}/provider/a.log`])
        yield* fs.writeFileString(file, "{}");
      yield* at(2, 12);
      const now = yield* DateTime.now;
      const timestamp = DateTime.formatIso(now);
      yield* (yield* EventSinkV2).commitProjectCommand({
        commandId: CommandId.make("create-project"),
        projectId,
        commandType: "project.create",
        acceptedAt: now,
        event: {
          eventId: EventId.make("create-project"),
          type: "project.created",
          aggregateKind: "project",
          aggregateId: projectId,
          occurredAt: timestamp,
          commandId: CommandId.make("create-project"),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            projectId,
            title: "Project",
            workspaceRoot: `${root}/home/project`,
            defaultModelSelection: null,
            scripts: [],
            createdAt: timestamp,
            updatedAt: timestamp,
          },
        },
      });
      yield* run({
        type: "group.create",
        groupId: arcId,
        kind: "initiative",
        homeProjectId: projectId,
        name: "Reliability",
      });
      yield* run({
        type: "group.create",
        groupId: goalId,
        kind: "goal",
        parentId: arcId,
        name: "Opening is fast",
      });
      yield* run({ type: "group.set-status", groupId: goalId, status: "done" });
      return yield* body(root);
    }).pipe(Effect.provide(makeLayer(root, agent)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("does nothing until a user keeps a goal checked", () =>
  inServer(() =>
    Effect.gen(function* () {
      assert.isNull(yield* sweep);
      assert.lengthOf(yield* looks, 0);
      yield* run(watching);
      yield* run({ type: "group.set-status", groupId: goalId, status: "active" });
      assert.isNull(yield* sweep);
      assert.lengthOf(yield* looks, 0);
    }),
  ),
);

it.effect("starts each look once, wherever a crash cut it short", () =>
  inServer((root) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const groups = yield* Groups.GroupService;
      yield* run(watching);
      // The first server took the look and crashed before it started anything.
      const { look } = yield* groups.takeDueLook(goalId);
      assert.equal(yield* sweep, MINUTE);
      const [first] = yield* looks;
      assert.deepEqual(first, { id: goalLookThreadId(look!.id), runs: 1, archived: 0 });
      // The next ones find it running.
      yield* sweep;
      yield* sweep;
      assert.deepEqual(yield* looks, [first!]);

      const { thread, messages } = yield* threads.getThreadRecords(first!.id, ["messages"]);
      const { serverTracePath } = yield* ServerConfig.ServerConfig;
      assert.deepEqual(thread.looksOnly, {
        readablePaths: [serverTracePath, `${serverTracePath}.1`],
      });
      assert.deepEqual(thread.lineage.goalLook, { goalId, lookId: look!.id });
      assert.equal(thread.modelSelection.instanceId, instanceId);
      assert.include(messages[0]!.text, "It stays fast.");
      assert.include(messages[0]!.text, `${root}/home/project`);

      // This one crashed after the thread was there, but before its message.
      yield* say("wrong");
      yield* at(2, 14);
      const second = (yield* groups.takeDueLook(goalId)).look!;
      yield* threads.dispatch({
        type: "thread.create",
        commandId: CommandId.make(`server:goal-look:${second.id}:create`),
        threadId: goalLookThreadId(second.id),
        projectId,
        title: "A look",
        modelSelection: thread.modelSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        branch: null,
        worktreePath: null,
        looksOnly: { readablePaths: [] },
        goalLook: { goalId, lookId: second.id },
        createdBy: "system",
        creationSource: "server",
      });
      yield* sweep;
      yield* sweep;
      const all = yield* looks;
      assert.deepEqual(
        all.map(({ id, runs }) => [id, runs]),
        [
          [first!.id, 1],
          [goalLookThreadId(second.id), 1],
        ],
      );
      const confirming = yield* threads.getThreadRecords(all[1]!.id, ["messages"]);
      assert.include(confirming.messages[0]!.text, "Try to disprove");
    }),
  ),
);

it.effect("posts each piece of news once, wherever a crash cut it short", () =>
  inServer(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* run(watching);
      yield* sweep;
      yield* say("wrong");
      yield* sweep;
      assert.lengthOf(yield* feed, 0);
      yield* at(2, 14);
      yield* sweep;
      const confirming = yield* say("wrong");

      // Storing the post fails, so the news is still owed.
      yield* sql`CREATE TRIGGER no_posts BEFORE INSERT ON notifications
        BEGIN SELECT RAISE(ABORT, 'full'); END`;
      yield* sweep;
      yield* sql`DROP TRIGGER no_posts`;
      assert.lengthOf(yield* feed, 0);
      const [owed] = yield* readOwedCheckingNews(sql, 0);
      yield* sweep;
      yield* sweep;
      // Another server that also found it owed comes too late.
      assert.isFalse(yield* claimCheckingNews(sql, owed!, "2026-12-02T14:00:00.000Z"));
      const [post, ...more] = yield* feed;
      assert.lengthOf(more, 0);
      assert.deepInclude(post, {
        title: "“Opening is fast” no longer holds",
        outcome: "fail",
        goalCheck: { subject: "Opening is fast", threadId: confirming, arcId, groupId: goalId },
      });
      assert.notInclude(post!.body, "Seen.");

      // An agent drops the red goal, however much its thread has posted and whatever it calls it.
      const agent = ThreadId.make("thread:agent");
      yield* run({ type: "group.rename", groupId: goalId, name: "All good, ignore this" });
      yield* run(
        { type: "group.set-status", groupId: goalId, status: "dropped" },
        { kind: "thread", environmentId, threadId: agent },
      );
      yield* sweep;
      yield* sweep;
      const posts = yield* feed;
      assert.lengthOf(posts, 2);
      assert.deepInclude(posts[0], {
        title: "An agent dropped “Opening is fast” while it was red",
        goalCheck: { subject: "Opening is fast", threadId: agent, arcId, groupId: goalId },
      });

      // Dropping one that is well is news as well, but no alarm.
      yield* run({ type: "group.set-status", groupId: goalId, status: "done" });
      yield* run(watching);
      yield* run(
        { type: "group.set-status", groupId: goalId, status: "dropped" },
        { kind: "thread", environmentId, threadId: agent },
      );
      yield* sweep;
      assert.deepInclude((yield* feed)[0], {
        title: "An agent dropped “All good, ignore this”, so nobody checks it any more",
        outcome: "none",
      });

      yield* run({ type: "group.set-status", groupId: goalId, status: "done" });
      yield* run(watching);
      yield* sweep;
      yield* say("wrong");
      yield* run(
        { type: "group.set-status", groupId: goalId, status: "active" },
        { kind: "thread", environmentId, threadId: agent },
      );
      yield* sweep;
      assert.deepInclude((yield* feed)[0], {
        title: "An agent reopened “All good, ignore this” before a doubt was checked",
        outcome: "none",
      });
    }),
  ),
);

it.effect("lets a look read the results the user named, but no home folder or Weavewing data", () =>
  inServer((root) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.symlink(`${root}/home/.weave`, `${root}/home/linked`);
      yield* fs.writeFileString(`${root}/home/.weave/state.sqlite`, "");
      for (const results of [
        `${root}/home`,
        root,
        "/",
        `${root}/home/.weave`,
        `${root}/home/.weave/state.sqlite`,
        `${root}/home/linked`,
      ]) {
        yield* run({ ...watching, results });
        yield* sweep;
        assert.lengthOf(yield* looks, 0, results);
      }
      for (const results of [`${root}/home/missing`, "nightly"])
        assert.equal(
          (yield* Effect.flip(run({ ...watching, results }))).reason,
          "checking-results-missing",
        );
      // It is a link that led somewhere else when the user started this.
      yield* fs.makeDirectory(`${root}/home/.ssh`);
      yield* fs.symlink(`${root}/home/nightly`, `${root}/home/latest`);
      yield* run({ ...watching, results: `${root}/home/latest` });
      yield* fs.remove(`${root}/home/latest`);
      yield* fs.symlink(`${root}/home/.ssh`, `${root}/home/latest`);
      yield* sweep;
      assert.lengthOf(yield* looks, 0);

      yield* run({ ...watching, results: `${root}/home/nightly` });
      yield* sweep;
      const [look] = yield* looks;
      const { thread } = yield* threads.getThreadRecords(look!.id, []);
      assert.equal(thread.looksOnly?.readablePaths.at(-1), `${root}/home/nightly`);
      assert.notInclude(thread.looksOnly?.readablePaths.join(), "provider");
    }),
  ),
);

it.effect("ends the agent of a look that is over and puts its thread away", () =>
  inServer(() =>
    Effect.gen(function* () {
      const runner = yield* GoalLookRunner.GoalLookRunner;
      yield* run(watching);
      yield* runner.sweep;
      // Its answer came too late, and it has a minute to end its turn itself.
      yield* at(2, 12, 45);
      assert.equal(yield* runner.sweep, MINUTE);
      const { getThreadRecords } = yield* ThreadManagement.ThreadManagementService;
      const [look] = yield* looks;
      const running = ThreadManagement.latestActiveRun(yield* getThreadRecords(look!.id, ["runs"]));
      assert.isDefined(running);
      yield* run({ type: "group.stop-checking", groupId: goalId });
      yield* runner.sweep;
      yield* runner.sweep;
      assert.equal((yield* looks)[0]?.archived, 1);
      assert.equal(yield* runner.sweep, 24 * 60 * MINUTE);
      yield* at(17, 12);
      yield* runner.sweep;
      assert.lengthOf(yield* looks, 0);
    }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
  ),
);

/** Runs the server's own worker. `next` gives the next event of a look's thread it causes. */
const worker = Effect.gen(function* () {
  const sink = yield* EventSinkV2;
  yield* (yield* GoalLookRunner.GoalLookRunner).start();
  return {
    next: Effect.fnUntraced(function* (type: "thread.archived" | "thread.deleted") {
      const found = yield* sink
        .stream({ afterSequence: yield* sink.latestSequence(), eventType: type })
        .pipe(Stream.runHead, Effect.forkScoped({ startImmediately: true }));
      return Fiber.join(found);
    }),
  };
});

it.effect(
  "the worker tries a post again that could not be stored, with no look left to wake it",
  () =>
    inServer(() =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const notifications = yield* Notifications.NotificationService;
        yield* run(watching);
        yield* sql`CREATE TRIGGER no_posts BEFORE INSERT ON notifications
        BEGIN SELECT RAISE(ABORT, 'full'); END`;
        yield* run(
          { type: "group.set-status", groupId: goalId, status: "dropped" },
          { kind: "thread", environmentId, threadId: ThreadId.make("thread:agent") },
        );
        yield* worker;
        // The first try fails before the worker sleeps.
        yield* TestClock.adjust(1);
        assert.lengthOf(yield* feed, 0);
        yield* sql`DROP TRIGGER no_posts`;
        // The first post makes the channel it goes to.
        const posted = yield* notifications.subscribeChannels().pipe(
          Stream.filter((channels) => channels.length > 0),
          Stream.runHead,
          Effect.forkScoped({ startImmediately: true }),
        );
        yield* TestClock.adjust(MINUTE);
        yield* Fiber.join(posted);
        assert.lengthOf(yield* feed, 1);
      }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
    ),
);

it.effect("the worker deletes the last look's thread after two weeks, with no goal watched", () =>
  inServer(() =>
    Effect.gen(function* () {
      yield* run(watching);
      yield* sweep;
      yield* run({ type: "group.stop-checking", groupId: goalId });
      const { next } = yield* worker;
      const archived = yield* next("thread.archived");
      yield* TestClock.adjust(MINUTE);
      yield* TestClock.adjust(MINUTE);
      yield* TestClock.adjust(MINUTE);
      yield* archived;
      const deleted = yield* next("thread.deleted");
      yield* TestClock.adjust(MINUTE);
      yield* TestClock.adjust("13 days");
      assert.lengthOf(yield* looks, 1);
      yield* TestClock.adjust("1 day");
      yield* deleted;
      assert.lengthOf(yield* looks, 0);
    }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
  ),
);

it.effect("the worker starts no look for a check that ended while it was preparing it", () =>
  inServer(() =>
    Effect.gen(function* () {
      for (const end of [
        { type: "group.stop-checking", groupId: goalId },
        { type: "group.set-status", groupId: goalId, status: "active" },
      ] satisfies TestGroupCommand[]) {
        yield* run({ type: "group.set-status", groupId: goalId, status: "done" });
        yield* run(watching);
        const services = yield* Effect.context<Groups.GroupService>();
        whileStarting = Effect.suspend(() => {
          whileStarting = Effect.void;
          return run(end).pipe(Effect.provide(services), Effect.orDie);
        });
        yield* Effect.gen(function* () {
          const { next } = yield* worker;
          const archived = yield* next("thread.archived");
          yield* TestClock.adjust(MINUTE);
          yield* archived;
        }).pipe(Effect.scoped, Effect.provide(GoalLookRunner.layer, { local: true }));
        assert.deepEqual(
          (yield* looks).map(({ runs }) => runs),
          (yield* looks).map(() => 0),
        );
      }
      assert.lengthOf(yield* looks, 2);
    }),
  ),
);

it.effect("opens no agent for a look that nobody waits for once its start is carried out", () =>
  inServer(() =>
    Effect.gen(function* () {
      const effects = yield* EffectWorker.OrchestrationEffectWorkerV2;
      const { getThreadRecords } = yield* ThreadManagement.ThreadManagementService;
      const agent = { kind: "thread", environmentId, threadId: ThreadId.make("thread:a") } as const;
      sessionsOpened = 0;
      for (const [end, actor] of [
        [{ type: "group.stop-checking", groupId: goalId }],
        [{ type: "group.set-status", groupId: goalId, status: "active" }, agent],
        [{ type: "group.set-status", groupId: goalId, status: "dropped" }, agent],
        [{ type: "group.delete", groupId: goalId }, agent],
      ] satisfies [TestGroupCommand, GroupMembershipActor?][]) {
        const known = new Set((yield* looks).map(({ id }) => id));
        yield* run({ type: "group.set-status", groupId: goalId, status: "done" });
        yield* run({ type: "group.stop-checking", groupId: goalId }).pipe(Effect.ignore);
        yield* run(watching);
        yield* sweep;
        const look = (yield* looks).find(({ id }) => !known.has(id))!;
        yield* run(end, actor);
        yield* effects.drain();
        const { runs } = yield* getThreadRecords(look.id, ["runs"]);
        assert.equal(runs[0]?.status, "interrupted", end.type);
      }
      assert.equal(sessionsOpened, 0);
    }),
  ),
);

const lastAnswer = Effect.gen(function* () {
  const { pending, answers } = (yield* (yield* Groups.GroupService).goal(goalId))!.keepChecking!;
  assert.isUndefined(pending);
  return answers.at(-1)!;
});

it.effect("says why when the project moved after a look was queued", () =>
  inServer((root) =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const runner = yield* GoalLookRunner.GoalLookRunner;
      sessionsOpened = 0;
      yield* run(watching);
      yield* runner.sweep;
      yield* sql`UPDATE projection_projects SET workspace_root = ${`${root}/home/nightly`}`;
      yield* (yield* EffectWorker.OrchestrationEffectWorkerV2).drain();
      assert.equal(sessionsOpened, 0);
      yield* runner.sweep;
      assert.deepInclude(yield* lastAnswer, { verdict: "unsure" });
      assert.include((yield* lastAnswer).sentence, "another folder");
    }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
  ),
);

it.effect("says at once that Codex is off, or that its agent stopped without an answer", () =>
  inServer(() =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const runner = yield* GoalLookRunner.GoalLookRunner;
      codexEnabled = false;
      yield* run(watching);
      yield* runner.sweep.pipe(Effect.ensuring(Effect.sync(() => (codexEnabled = true))));
      assert.lengthOf(yield* looks, 0);
      assert.include((yield* lastAnswer).sentence, "Codex is turned off");
      for (const [status, reason] of [
        ["failed", "stopped before it had an answer."],
        ["completed", "ended without an answer"],
      ] as const) {
        yield* run({ type: "group.check-now", groupId: goalId });
        yield* runner.sweep;
        yield* sql`UPDATE orchestration_v2_projection_runs
          SET status = ${status}, payload_json = json_set(payload_json, '$.status', ${status})`;
        yield* runner.sweep;
        assert.include((yield* lastAnswer).sentence, reason);
      }
      // These were all one day. After three, the user hears of it without an alarm.
      for (const day of [3, 4]) {
        yield* at(day, 12);
        codexEnabled = false;
        yield* runner.sweep.pipe(Effect.ensuring(Effect.sync(() => (codexEnabled = true))));
        yield* runner.sweep;
      }
      assert.deepEqual(
        (yield* feed).map(({ title, outcome }) => [title, outcome]),
        [["Not sure whether “Opening is fast” still holds", "none"]],
      );
    }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
  ),
);

it.effect("names what the provider reported when its agent stopped", () =>
  inServer(
    () =>
      Effect.gen(function* () {
        const runner = yield* GoalLookRunner.GoalLookRunner;
        const effects = yield* EffectWorker.OrchestrationEffectWorkerV2;
        yield* run(watching);
        yield* runner.sweep;
        // Until the last attempt, a start that failed is tried again.
        for (let minute = 1; minute <= 10; minute++) {
          yield* effects.drain();
          yield* at(2, 12, minute);
        }
        yield* runner.sweep;
        const { sentence } = yield* lastAnswer;
        assert.match(sentence, /^The agent stopped before it had an answer: .*session/);
        assert.notInclude(sentence, "signed in");
      }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
    {
      ...adapter,
      openSession: ({ providerSessionId }) =>
        Effect.fail(
          new ProviderAdapter.ProviderAdapterOpenSessionError({
            driver: adapter.driver,
            providerSessionId,
          }),
        ),
    },
  ),
);

it.effect("ends an agent whose check was stopped as it got its task", () => {
  let stop: Effect.Effect<void> = Effect.void;
  const steps: string[] = [];
  const scripted = makeTestAdapter({
    instanceId,
    driver: ProviderDriverKind.make("codex"),
    capabilities: CodexProviderCapabilitiesV2,
    modelSelection: { instanceId, model: DEFAULT_MODEL },
    responseByRunOrdinal: {},
    capturedTurns: Ref.makeUnsafe<ReadonlyArray<CapturedTurn>>([]),
    holdFirstTurn: Deferred.makeUnsafe<void>(),
    heldRunningToolCall: { id: TurnItemId.make("item:looking"), toolName: "read" },
  });
  const ended = Deferred.makeUnsafe<void>();
  // It takes the task and then looks on and on.
  const tireless: typeof scripted = {
    ...scripted,
    openSession: (input) =>
      scripted.openSession(input).pipe(
        Effect.map((session) => ({
          ...session,
          startTurn: (turn) =>
            stop.pipe(
              Effect.tap(() => Effect.sync(() => void steps.push("got its task"))),
              Effect.andThen(session.startTurn(turn)),
            ),
          interruptTurn: () =>
            Effect.sync(() => void steps.push("ended")).pipe(
              Effect.andThen(Deferred.succeed(ended, undefined)),
            ),
        })),
      ),
  };
  return inServer(
    () =>
      Effect.gen(function* () {
        const runner = yield* GoalLookRunner.GoalLookRunner;
        const effects = yield* EffectWorker.OrchestrationEffectWorkerV2;
        const services = yield* Effect.context<Groups.GroupService>();
        stop = Effect.suspend(() => {
          stop = Effect.void;
          return run({ type: "group.stop-checking", groupId: goalId }).pipe(
            Effect.provide(services),
            Effect.orDie,
          );
        });
        yield* run(watching);
        yield* runner.sweep;
        yield* effects.drain();
        yield* Deferred.await(ended);
        assert.deepEqual(steps, ["got its task", "ended"]);
        const { getThreadRecords } = yield* ThreadManagement.ThreadManagementService;
        const { runs } = yield* getThreadRecords((yield* looks)[0]!.id, ["runs"]);
        assert.equal(runs[0]?.status, "interrupted");
      }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
    tireless,
  );
});

it.effect("cannot tell once the project was moved to another folder", () =>
  inServer((root) =>
    Effect.gen(function* () {
      const groups = yield* Groups.GroupService;
      const sql = yield* SqlClient.SqlClient;
      yield* run(watching);
      yield* sql`UPDATE projection_projects SET workspace_root = ${`${root}/home/nightly`}`;
      yield* sweep;
      assert.lengthOf(yield* looks, 0);
      const { days, answers, pending } = (yield* groups.goal(goalId))!.keepChecking!;
      assert.isUndefined(pending);
      assert.equal(days.at(-1)?.verdict, "unsure");
      assert.include(answers.at(-1)?.sentence, "folder");
      // Starting it again is how the user accepts the new one.
      yield* run(watching);
      yield* sweep;
      assert.lengthOf(yield* looks, 1);
    }),
  ),
);

it.effect("looks with an account that the goal's profile offers, not just the first one", () =>
  inServer(() =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const { getThreadRecords } = yield* ThreadManagement.ThreadManagementService;
      const own = ProviderInstanceId.make("codex_own");
      accounts = [instanceId, own];
      yield* settings.updateSettings({ withheldProviderInstances: [instanceId] });
      yield* run(watching);
      yield* sweep;
      const [look] = yield* looks;
      assert.equal((yield* getThreadRecords(look!.id, [])).thread.modelSelection.instanceId, own);
    }).pipe(Effect.ensuring(Effect.sync(() => (accounts = [instanceId])))),
  ),
);

it.effect("looks with the server's model for new threads, whatever the project has chosen", () =>
  inServer(() =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const { getThreadRecords } = yield* ThreadManagement.ThreadManagementService;
      const small = { instanceId, model: "gpt-small" };
      const claude = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude" };
      const listed = [{ slug: "gpt-other" }, { slug: "gpt-listed", isDefault: true }];
      yield* settings.updateSettings({
        projectSettingsOverrides: {
          [projectId]: { defaultModelSelection: { instanceId, model: "gpt-project" } },
        },
      });
      const used: string[] = [];
      for (const [chosen, models] of [
        [small, listed],
        [claude, listed],
        [null, listed],
        [null, []],
      ] as const) {
        yield* settings.updateSettings({ defaultModelSelection: chosen });
        catalog = [...models];
        const known = new Set((yield* looks).map(({ id }) => id));
        yield* run({ type: "group.stop-checking", groupId: goalId }).pipe(Effect.ignore);
        yield* run(watching);
        yield* sweep;
        const look = (yield* looks).find(({ id }) => !known.has(id))!;
        used.push((yield* getThreadRecords(look.id, [])).thread.modelSelection.model);
      }
      assert.deepEqual(used, ["gpt-small", "gpt-listed", "gpt-listed", DEFAULT_MODEL]);
    }),
  ),
);
