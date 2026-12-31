import {
  EnvironmentAuthorizationError,
  EnvironmentId,
  type Group,
  GroupId,
  type GroupChanges,
  type GroupProjection,
  type GroupStreamItem,
  type GroupSubscribeInput,
  ProjectId,
  WS_METHODS,
} from "@weave/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as TestClock from "effect/testing/TestClock";

import {
  AVAILABLE_CONNECTION_STATE,
  PrimaryConnectionTarget,
  type PreparedConnection,
} from "../connection/model.ts";
import * as EnvironmentSupervisor from "../connection/supervisor.ts";
import type * as RpcSession from "../rpc/session.ts";
import { groupList, loadSavedGroupOutline } from "./groupList.ts";
import { EnvironmentQueryStore } from "./queryPersistence.ts";

const environmentId = EnvironmentId.make("environment-1");
const at = "2026-01-01T00:00:00.000Z";
const goal = (n: number, name = `Goal ${n}`): Group => ({
  id: GroupId.make(`00000000-0000-4000-8000-00000000000${n}`),
  name,
  parentId: null,
  homeProject: { environmentId, projectId: ProjectId.make("project") },
  kind: "goal",
  order: n,
  notes: "",
  notesEditedAt: null,
  status: null,
  statusChangedAt: null,
  leadThread: null,
  briefRef: null,
  trackerLinks: [],
  createdAt: at,
  updatedAt: at,
});
const list = (sequence: number, ...groups: ReadonlyArray<Group>): GroupProjection => ({
  sequence,
  groups,
  memberships: [],
});
const changes = (afterSequence: number, change: Partial<GroupChanges> = {}): GroupChanges => ({
  kind: "changes",
  afterSequence,
  sequence: afterSequence + 1,
  groups: [],
  memberships: [],
  removedGroupIds: [],
  removedMembershipIds: [],
  ...change,
});

type Answers = Queue.Queue<GroupStreamItem, EnvironmentAuthorizationError>;

/** One device: what it stores outlives each run of the app. */
const makeDevice = Effect.fn("groupListTest.makeDevice")(function* () {
  const stored = new Map<string, string>();
  const saves = { count: 0 };
  const session = yield* SubscriptionRef.make<Option.Option<RpcSession.RpcSession>>(Option.none());
  const asked = yield* Queue.unbounded<GroupSubscribeInput>();
  const supervisor = EnvironmentSupervisor.EnvironmentSupervisor.of({
    target: new PrimaryConnectionTarget({
      environmentId,
      label: "Test",
      httpBaseUrl: "https://environment.example.test",
      wsBaseUrl: "wss://environment.example.test",
    }),
    state: yield* SubscriptionRef.make(AVAILABLE_CONNECTION_STATE),
    session,
    prepared: yield* SubscriptionRef.make<Option.Option<PreparedConnection>>(Option.none()),
    connect: Effect.void,
    disconnect: Effect.void,
    retryNow: Effect.void,
  });
  const connect = Effect.fn("groupListTest.connect")(function* (serverVersion = "1.0.0") {
    const answers: Answers = yield* Queue.unbounded<
      GroupStreamItem,
      EnvironmentAuthorizationError
    >();
    const next = {
      client: {
        [WS_METHODS.groupsSubscribe]: (input: GroupSubscribeInput) =>
          Stream.fromEffect(Queue.offer(asked, input)).pipe(
            Stream.drain,
            Stream.concat(Stream.fromQueue(answers)),
          ),
      },
      initialConfig: Effect.succeed({ environment: { serverVersion, databaseMigration: 5 } }),
    } as unknown as RpcSession.RpcSession;
    yield* SubscriptionRef.set(session, Option.some(next));
    return answers;
  });
  const store = {
    load: (_environment: EnvironmentId, key: string) =>
      Effect.sync(() => Option.fromNullishOr(stored.get(key))),
    save: (_environment: EnvironmentId, key: string, payload: string) =>
      Effect.sync(() => {
        saves.count++;
        stored.set(key, payload);
      }),
  };
  const outline = loadSavedGroupOutline(environmentId).pipe(
    Effect.provideService(EnvironmentQueryStore, store),
  );
  const run = Effect.fn("groupListTest.run")(function* () {
    const shown = yield* Queue.unbounded<GroupProjection>();
    const fiber = yield* groupList.pipe(
      Stream.runForEach((projection) => Queue.offer(shown, projection)),
      Effect.provideService(EnvironmentSupervisor.EnvironmentSupervisor, supervisor),
      Effect.provideService(EnvironmentQueryStore, store),
      Effect.exit,
      Effect.forkScoped,
    );
    return { shown, fiber };
  });
  return { stored, saves, asked, connect, run, outline };
});

it.effect("applies changes, and asks for no more than those after a reconnect", () =>
  Effect.gen(function* () {
    const device = yield* makeDevice();
    const { shown } = yield* device.run();
    const answers = yield* device.connect();
    expect(yield* Queue.take(device.asked)).toEqual({ changes: true });
    yield* Queue.offer(answers, list(3, goal(1), goal(2)));
    expect(yield* Queue.take(shown)).toEqual(list(3, goal(1), goal(2)));
    yield* Queue.offer(
      answers,
      changes(3, { groups: [goal(1, "Renamed")], removedGroupIds: [goal(2).id] }),
    );
    expect(yield* Queue.take(shown)).toEqual(list(4, goal(1, "Renamed")));

    const again = yield* device.connect();
    expect(yield* Queue.take(device.asked)).toEqual({ changes: true, afterSequence: 4 });
    yield* Queue.offer(again, changes(4, { groups: [goal(3)] }));
    expect(yield* Queue.take(shown)).toEqual(list(5, goal(1, "Renamed"), goal(3)));

    // An updated server may have rewritten rows without an event.
    yield* device.connect("1.0.1");
    expect(yield* Queue.take(device.asked)).toEqual({ changes: true });
  }),
);

it.effect("loads the full list again when changes do not continue what it holds", () =>
  Effect.gen(function* () {
    const device = yield* makeDevice();
    const { shown } = yield* device.run();
    const answers = yield* device.connect();
    yield* Queue.take(device.asked);
    yield* Queue.offer(answers, list(3, goal(1)));
    yield* Queue.take(shown);
    yield* Queue.offer(answers, changes(4, { groups: [goal(2)] }));
    expect(yield* Queue.take(device.asked)).toEqual({ changes: true });
    yield* Queue.offer(answers, list(5, goal(1), goal(2)));
    expect(yield* Queue.take(shown)).toEqual(list(5, goal(1), goal(2)));
  }),
);

it.effect("continues the saved copy in the next run, but shows it only once confirmed", () =>
  Effect.gen(function* () {
    const device = yield* makeDevice();
    const first = yield* device.run();
    yield* Queue.offer(yield* device.connect(), list(3, goal(1)));
    yield* Queue.take(first.shown);
    yield* TestClock.adjust("1 second");
    yield* Fiber.interrupt(first.fiber);
    expect(device.stored.size).toBe(1);
    yield* Queue.clear(device.asked);

    const second = yield* device.run();
    expect(yield* Queue.take(device.asked)).toEqual({ changes: true, afterSequence: 3 });
    expect(yield* Queue.size(second.shown)).toBe(0);
    yield* Queue.offer(yield* device.connect(), changes(3, { sequence: 3 }));
    expect(yield* Queue.take(second.shown)).toEqual(list(3, goal(1)));
    yield* Fiber.interrupt(second.fiber);
    yield* Queue.clear(device.asked);

    yield* TestClock.adjust("12 hours");
    yield* device.run();
    expect(yield* Queue.take(device.asked)).toEqual({ changes: true });
  }),
);

it.effect(
  "says whether the list it goes on from has the plans of goals, also in the next run",
  () =>
    Effect.gen(function* () {
      const device = yield* makeDevice();
      const first = yield* device.run();
      const answers = yield* device.connect();
      yield* Queue.take(device.asked);
      yield* Queue.offer(answers, { ...list(3, goal(1)), goalPlans: true });
      yield* Queue.take(first.shown);
      yield* Queue.offer(answers, changes(3, { groups: [goal(2)] }));
      expect(yield* Queue.take(first.shown)).toEqual({
        ...list(4, goal(1), goal(2)),
        goalPlans: true,
      });
      yield* TestClock.adjust("1 minute");
      yield* Fiber.interrupt(first.fiber);
      yield* Queue.clear(device.asked);

      const next = yield* device.run();
      expect(yield* Queue.take(device.asked)).toEqual({
        changes: true,
        afterSequence: 4,
        goalPlans: true,
      });
      yield* Queue.offer(yield* device.connect(), list(4, goal(1), goal(2)));
      expect(yield* Queue.take(next.shown)).toEqual(list(4, goal(1), goal(2)));
      yield* Queue.clear(device.asked);
      yield* device.connect();
      expect(yield* Queue.take(device.asked)).toEqual({ changes: true, afterSequence: 4 });
    }),
);

it.effect("writes nothing to the device after a reconnect without any change", () =>
  Effect.gen(function* () {
    const device = yield* makeDevice();
    const { shown } = yield* device.run();
    yield* Queue.offer(yield* device.connect(), list(3, goal(1)));
    yield* Queue.take(shown);
    yield* TestClock.adjust("1 minute");
    expect(device.saves.count).toBe(1);
    const again = yield* device.connect();
    yield* Queue.offer(again, changes(3, { sequence: 3 }));
    expect(yield* Queue.take(shown)).toEqual(list(3, goal(1)));
    yield* TestClock.adjust("1 minute");
    expect(device.saves.count).toBe(1);
    yield* Queue.offer(again, changes(3, { groups: [goal(2)] }));
    yield* Queue.take(shown);
    yield* TestClock.adjust("1 minute");
    expect(device.saves.count).toBe(2);
  }),
);

it.effect("shows nothing any longer once the server refuses to let it read", () =>
  Effect.gen(function* () {
    const device = yield* makeDevice();
    const { shown, fiber } = yield* device.run();
    const answers = yield* device.connect();
    yield* Queue.offer(answers, list(3, goal(1)));
    yield* Queue.take(shown);
    yield* TestClock.adjust("1 second");
    expect(device.stored.size).toBe(1);
    yield* Queue.fail(
      answers,
      new EnvironmentAuthorizationError({
        message: "Not allowed.",
        requiredScope: "orchestration:read",
      }),
    );
    expect(yield* Queue.take(shown)).toEqual(list(0));
    yield* Fiber.join(fiber);
    // In the next run the saved copy stays unseen, because nothing confirms it.
    const next = yield* device.run();
    yield* TestClock.adjust("1 minute");
    expect(yield* Queue.size(next.shown)).toBe(0);
  }),
);

it.effect("gives a list to draw the saved folders and arcs, with their goals but no notes", () =>
  Effect.gen(function* () {
    const device = yield* makeDevice();
    expect(yield* device.outline).toBeNull();
    const { shown } = yield* device.run();
    const answers = yield* device.connect();
    yield* Queue.offer(answers, list(3, goal(1)));
    yield* Queue.take(shown);
    yield* TestClock.adjust("1 second");
    // Nothing but goals gives a list nothing to draw.
    expect(yield* device.outline).toBeNull();

    const arc: Group = {
      ...goal(2, "Launch"),
      kind: "initiative",
      status: "paused",
      homeProfileId: "work" as NonNullable<Group["homeProfileId"]>,
    };
    const asking: Group = { ...goal(1), parentId: arc.id, status: "needs_you" };
    yield* Queue.offer(answers, list(4, { ...arc, notes: "Private words" }, asking));
    yield* Queue.take(shown);
    yield* TestClock.adjust("11 seconds");
    expect(yield* device.outline).toEqual(list(4, arc, { ...asking, status: "active" }));

    device.stored.set("groups", "{}");
    expect(yield* device.outline).toBeNull();
  }),
);
