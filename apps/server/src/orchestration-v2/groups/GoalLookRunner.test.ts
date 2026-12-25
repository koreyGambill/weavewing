import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type * as ProviderAdapter from "@weave/provider-core/server/ProviderAdapter";
import {
  CommandId,
  EnvironmentId,
  EventId,
  GroupId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  type GroupCommand,
  type GroupMembershipActor,
} from "@weave/contracts";
import * as HostProcess from "@weave/shared/HostProcess";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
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
import { EventSinkV2 } from "../EventSink.ts";
import * as ProjectStore from "../ProjectStore.ts";
import * as ProviderAdapterRegistry from "../ProviderAdapterRegistry.ts";
import * as ProviderReplayHarness from "../testkit/ProviderReplayHarness.ts";
import * as ThreadManagement from "../ThreadManagementService.ts";
import * as GoalLookRunner from "./GoalLookRunner.ts";
import { goalLookThreadId } from "./goalLookThread.ts";
import * as Groups from "./GroupService.ts";
import { claimCheckingNews, readOwedCheckingNews } from "./GroupStore.ts";
import { groupsAsUser } from "./GroupService.testkit.ts";

const instanceId = ProviderInstanceId.make("codex");
const environmentId = EnvironmentId.make("environment:goal-looks");
const projectId = ProjectId.make("project:goal-looks");
const arcId = GroupId.make("00000000-0000-4000-8000-000000000001");
const goalId = GroupId.make("00000000-0000-4000-8000-000000000002");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No look may start an agent in these tests."),
} as ProviderAdapter.ProviderAdapterV2["Service"];

/** The server's data is in `<root>/home/.weave`, the project in `<root>/home/project`. */
const makeLayer = (root: string) => {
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
      listInstances: Effect.succeed([
        { instanceId, driverKind: ProviderDriverKind.make("codex"), enabled: true },
      ] as unknown as Effect.Success<ProviderInstanceRegistry["Service"]["listInstances"]>),
    }),
  );
  const orchestrator = ProviderReplayHarness.layerWithRegistry(
    { name: "goal-looks" },
    ProviderAdapterRegistry.layerFromAdapters([adapter]),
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
const run = Effect.fnUntraced(function* (command: GroupCommand, actor?: GroupMembershipActor) {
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
const inServer = <A, E, R>(body: (root: string) => Effect.Effect<A, E, R>) =>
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
    }).pipe(Effect.provide(makeLayer(root)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

it.effect("does nothing until a user keeps a goal checked", () =>
  inServer(() =>
    Effect.gen(function* () {
      assert.isFalse(yield* sweep);
      assert.lengthOf(yield* looks, 0);
      yield* run(watching);
      yield* run({ type: "group.set-status", groupId: goalId, status: "active" });
      assert.isFalse(yield* sweep);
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
      assert.isTrue(yield* sweep);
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

      // An agent drops the red goal, however much its thread has posted.
      const agent = ThreadId.make("thread:agent");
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
    }),
  ),
);

it.effect("lets a look read the results the user named, but no home folder or Weavewing data", () =>
  inServer((root) =>
    Effect.gen(function* () {
      const threads = yield* ThreadManagement.ThreadManagementService;
      const fs = yield* FileSystem.FileSystem;
      yield* fs.symlink(`${root}/home/.weave`, `${root}/home/linked`);
      for (const results of [
        `${root}/home`,
        root,
        "/",
        `${root}/home/.weave`,
        `${root}/home/.weave/state.sqlite`,
        `${root}/home/linked`,
        `${root}/home/missing`,
        "nightly",
      ]) {
        yield* run({ ...watching, results });
        yield* sweep;
        assert.lengthOf(yield* looks, 0, results);
      }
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
      yield* run({ type: "group.stop-checking", groupId: goalId });
      // It has a minute to end its turn itself.
      assert.isTrue(yield* runner.sweep);
      const { getThreadRecords } = yield* ThreadManagement.ThreadManagementService;
      const [look] = yield* looks;
      const running = ThreadManagement.latestActiveRun(yield* getThreadRecords(look!.id, ["runs"]));
      assert.isDefined(running);
      yield* at(2, 12, 2);
      yield* runner.sweep;
      yield* runner.sweep;
      assert.equal((yield* looks)[0]?.archived, 1);
      assert.isFalse(yield* runner.sweep);
      yield* at(17, 12);
      yield* runner.sweep;
      assert.lengthOf(yield* looks, 0);
    }).pipe(Effect.provide(GoalLookRunner.layer, { local: true })),
  ),
);
