import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  ChannelId,
  scriptAutomationPlaceholders,
  ScheduledTaskError,
  ScheduledTaskId,
  type ScheduledTaskUpsertInput,
  ScriptError,
} from "@weave/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as ScriptAutomation from "../scripts/ScriptAutomation.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ScheduledTaskService from "./ScheduledTaskService.ts";

const channelId = ChannelId.make("00000000-0000-4000-8000-000000000002");
const automation = (name: string): ScheduledTaskUpsertInput => {
  const agent = {
    type: "script" as const,
    path: `/scripts/${name}.sh`,
    afterwards: [{ do: "post" as const, channelId, when: { type: "always" as const } }],
  };
  return {
    ...scriptAutomationPlaceholders(agent),
    id: ScheduledTaskId.make(name),
    title: name,
    enabled: true,
    schedule: { type: "interval", everyMs: 60_000 },
    agent,
  };
};
const owner = { mayRunScripts: true };

const layerWith = (start: ScriptAutomation.ScriptAutomation["Service"]["start"]) =>
  ScheduledTaskService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.succeed(ScriptAutomation.ScriptAutomation, { start }),
        ManagedPolicy.layerTest(),
        ServerSettings.layerTest(),
        Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
        Layer.mock(ThreadManagementService.ThreadManagementService)({}),
        Layer.mock(SecretRequests.SecretRequests)({}),
        Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
          namedProjectsRoot: "/projects",
          isScratchProject: () => Effect.succeed(false),
        }),
        NodeCrypto.layer,
        Scheduler.layer,
      ),
    ),
    Layer.provideMerge(SqlitePersistence.layerMemory),
  );

const taskAs = (id: string, status: string) =>
  Effect.flatMap(ScheduledTaskService.ScheduledTaskService, (service) =>
    service.subscribeList().pipe(
      Stream.flatMap(({ tasks }) => Stream.fromIterable(tasks)),
      Stream.filter((task) => task.id === id && task.lastRunStatus === status),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    ),
  );

it.effect("a slow script holds up no other automation, and its end is recorded", () =>
  Effect.gen(function* () {
    const started = yield* Queue.unbounded<string>();
    const end = yield* Deferred.make<string | null>();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      yield* service.upsert(automation("slow"), owner);
      yield* service.upsert(automation("quick"), owner);
      yield* TestClock.adjust("2 minutes");
      assert.sameMembers(
        [yield* Queue.take(started), yield* Queue.take(started)],
        ["slow", "quick"],
      );
      yield* taskAs("quick", "succeeded");
      yield* taskAs("slow", "running");
      // Another script does not free an automation whose run goes on.
      yield* service.upsert(
        { ...automation("slow"), agent: { type: "script", path: "/scripts/b.sh", afterwards: [] } },
        owner,
      );
      const refused = yield* Effect.flip(service.runNow({ id: automation("slow").id! }, owner));
      assert.include(refused.message, "already running");
      yield* TestClock.adjust("2 minutes");
      yield* Deferred.succeed(end, "It ended with exit code 2.");
      const slow = yield* taskAs("slow", "failed");
      assert.equal(slow.lastRunError, "It ended with exit code 2.");
      assert.isNotNull(slow.nextRunAt);
      const { runs } = yield* service.listRuns({ id: slow.id });
      assert.deepEqual(
        runs.map(({ status }) => status),
        ["skipped", "failed"],
      );
    }).pipe(
      Effect.provide(
        layerWith((task) =>
          Queue.offer(started, task.title).pipe(
            Effect.as({
              finished: task.title === "slow" ? Deferred.await(end) : Effect.succeed(null),
            }),
          ),
        ),
      ),
    );
  }),
);

it.effect("skips a due run while the user's own run of the same script goes on", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const { task } = yield* service.upsert(automation("busy"), owner);
    yield* TestClock.adjust("2 minutes");
    const { runs } = yield* service.subscribeList().pipe(
      Stream.mapEffect(() => service.listRuns({ id: task.id })),
      Stream.filter((history) => history.runs.length > 0),
      Stream.runHead,
      Effect.map(Option.getOrThrow),
    );
    assert.equal(runs[0]?.status, "skipped");
  }).pipe(
    Effect.provide(
      layerWith((task) => {
        const cause = new ScriptError({ reason: "already-running" });
        return Effect.fail(
          new ScheduledTaskError({ taskId: task.id, message: cause.message, cause }),
        );
      }),
    ),
  ),
);

it.effect("notes a skipped run only for a time that was set when the run began", () =>
  Effect.gen(function* () {
    const ends = yield* Queue.unbounded<null>();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(automation("noted"), owner);
      yield* service.runNow({ id: task.id }, owner);
      const slower = { type: "interval" as const, everyMs: 90_000 };
      yield* service.upsert({ ...automation("noted"), schedule: slower }, owner);
      yield* TestClock.adjust("100 seconds");
      yield* Queue.offer(ends, null);
      yield* taskAs("noted", "succeeded");
      // Due 90 seconds after that end, so in the middle of this run.
      yield* TestClock.adjust("30 seconds");
      yield* service.runNow({ id: task.id }, owner);
      yield* TestClock.adjust("70 seconds");
      yield* Queue.offer(ends, null);
      const history = yield* service.subscribeList().pipe(
        Stream.mapEffect(() => service.listRuns({ id: task.id })),
        Stream.filter(({ runs }) => runs.length >= 3),
        Stream.runHead,
        Effect.map(Option.getOrThrow),
      );
      assert.deepEqual(
        history.runs.map(({ status }) => status),
        ["skipped", "succeeded", "succeeded"],
      );
    }).pipe(Effect.provide(layerWith(() => Effect.succeed({ finished: Queue.take(ends) }))));
  }),
);

it.effect("keeps hold of a script whose caller went away while it was starting", () =>
  Effect.gen(function* () {
    const reached = yield* Deferred.make<void>();
    const go = yield* Deferred.make<void>();
    yield* Effect.gen(function* () {
      const service = yield* ScheduledTaskService.ScheduledTaskService;
      const { task } = yield* service.upsert(automation("left"), owner);
      const caller = yield* Effect.forkChild(service.runNow({ id: task.id }, owner));
      yield* Deferred.await(reached);
      const leaving = yield* Effect.forkChild(Fiber.interrupt(caller), { startImmediately: true });
      yield* Deferred.succeed(go, undefined);
      yield* Fiber.join(leaving);
      assert.lengthOf((yield* service.listRuns({ id: task.id })).runs, 1);
      yield* taskAs("left", "succeeded");
      yield* service.runNow({ id: task.id }, owner);
      assert.lengthOf((yield* service.listRuns({ id: task.id })).runs, 2);
    }).pipe(
      Effect.provide(
        layerWith(() =>
          Deferred.succeed(reached, undefined).pipe(
            Effect.andThen(Deferred.await(go)),
            Effect.as({ finished: Effect.succeed(null) }),
          ),
        ),
      ),
    );
  }),
);

it.effect("lets only a caller with the terminal right save, switch on or run a script", () =>
  Effect.gen(function* () {
    const service = yield* ScheduledTaskService.ScheduledTaskService;
    const input = automation("guarded");
    const refused = <A, R>(effect: Effect.Effect<A, ScheduledTaskError, R>) =>
      Effect.flip(effect).pipe(
        Effect.map(({ message }) => assert.include(message, "permission to use terminals")),
      );
    yield* refused(service.upsert(input));
    const { task } = yield* service.upsert(input, owner);
    const { id } = task;
    // Neither a new title nor turning it into an agent's automation goes around the check.
    yield* refused(service.upsert({ ...input, title: "Other", agent: undefined }));
    yield* refused(service.upsert({ ...input, agent: { type: "turn" } }));
    yield* refused(service.runNow({ id }));
    yield* refused(service.runNow({ id }, { byAgent: true }));
    yield* service.setEnabled({ id, enabled: false });
    yield* refused(service.setEnabled({ id, enabled: true }));
    yield* refused(service.delete({ id }, { byAgent: true }));
    const event = { type: "event" as const, event: "thread_created" as const };
    assert.include(
      (yield* Effect.flip(service.upsert({ ...input, schedule: event }, owner))).message,
      "set times only",
    );
    yield* service.delete({ id });
  }).pipe(Effect.provide(layerWith(() => Effect.die("must not start")))),
);
