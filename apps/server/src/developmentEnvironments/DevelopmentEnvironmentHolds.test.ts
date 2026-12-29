import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  type OrchestrationV2DomainEvent,
  XwingEnvironmentId,
  XwingOperationFailedError,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as XwingEnvironments from "../xwing/XwingEnvironments.ts";
import * as XwingOperations from "../xwing/XwingOperations.ts";
import * as DevelopmentEnvironmentHolds from "./DevelopmentEnvironmentHolds.ts";

const ID = XwingEnvironmentId.make("c838284042dc51de");
const binding = {
  xwingEnvironmentId: ID,
  threadId: "thread-1",
  title: "Work",
};

const run = <A, E>(
  effect: Effect.Effect<A, E, DevelopmentEnvironmentHolds.DevelopmentEnvironmentHolds>,
  registered: "created" | "unchanged" | "fails",
) => {
  const calls: Array<string> = [];
  const operations = Layer.mock(XwingOperations.XwingOperations)({
    registerHold: (input) =>
      registered === "fails"
        ? Effect.fail(
            new XwingOperationFailedError({
              operation: "registerHold",
              category: "failed",
              exitCode: 1,
              cause: new Error("token=hunter2"),
            }),
          )
        : Effect.sync(() => {
            calls.push(`register ${input.key}`);
            return {
              hold: {
                environmentId: ID,
                owner: input.owner,
                key: input.key,
                label: input.label,
                createdAt: "now",
                updatedAt: "now",
                environmentStatus: "active" as const,
              },
              result: registered,
            };
          }),
    releaseHold: (input) =>
      Effect.sync(() => {
        calls.push(`release ${input.key}`);
        return {
          environmentId: ID,
          owner: input.owner,
          key: input.key,
          environmentStatus: "active" as const,
          result: "released" as const,
        };
      }),
  });
  return effect.pipe(
    Effect.exit,
    Effect.map((exit) => ({ exit, calls })),
    Effect.provide(
      DevelopmentEnvironmentHolds.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            operations,
            Layer.mock(ServerEnvironmentIdentity)({
              getEnvironmentId: Effect.succeed(EnvironmentId.make("server-1")),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
            Layer.mock(XwingEnvironments.XwingEnvironments)({}),
          ),
        ),
      ),
    ),
  );
};

const retain = <A, E>(commit: Effect.Effect<A, E>, keepOnFailure = false) =>
  Effect.flatMap(DevelopmentEnvironmentHolds.DevelopmentEnvironmentHolds, (holds) =>
    holds.retain(binding, commit, { keepOnFailure }),
  );

const key = DevelopmentEnvironmentHolds.holdKey(binding.threadId);

it.effect.each([
  {
    case: "a new binding that commits keeps its hold",
    registered: "created",
    fails: false,
    keepOnFailure: false,
    calls: [`register ${key}`],
  },
  {
    case: "a new binding that fails releases its hold",
    registered: "created",
    fails: true,
    keepOnFailure: false,
    calls: [`register ${key}`, `release ${key}`],
  },
  {
    case: "a failed binding keeps a hold the thread already had",
    registered: "unchanged",
    fails: true,
    keepOnFailure: false,
    calls: [`register ${key}`],
  },
  {
    case: "a failed launch keeps its hold, since the thread may exist",
    registered: "created",
    fails: true,
    keepOnFailure: true,
    calls: [`register ${key}`],
  },
] as const)("$case", ({ registered, fails, keepOnFailure, calls: expected }) =>
  Effect.gen(function* () {
    const { exit, calls } = yield* run(
      retain(fails ? Effect.fail("rejected") : Effect.succeed("bound"), keepOnFailure),
      registered,
    );
    assert.equal(exit._tag, fails ? "Failure" : "Success");
    assert.deepEqual(calls, [...expected]);
  }),
);

it.effect("does not bind when Xwing cannot register the hold", () =>
  Effect.gen(function* () {
    let committed = false;
    const { exit } = yield* run(
      retain(
        Effect.sync(() => {
          committed = true;
        }),
      ),
      "fails",
    );
    assert.isFalse(committed);
    assert.include(JSON.stringify(exit), "hold-unavailable");
    assert.notInclude(JSON.stringify(exit), "hunter2");
  }),
);

it("keys each thread once and maps keys back to their thread", () => {
  const key = DevelopmentEnvironmentHolds.holdKey("thread-1");
  assert.notEqual(key, DevelopmentEnvironmentHolds.holdKey("thread-2"));
  assert.match(key, /^[A-Za-z0-9][A-Za-z0-9._:@/+=-]{0,127}$/);
  assert.equal(DevelopmentEnvironmentHolds.holdThread(key, ["thread-2", "thread-1"]), "thread-1");
  assert.isNull(DevelopmentEnvironmentHolds.holdThread(key, ["thread-2"]));
});

it.effect("reconciles when a helper ends, not when an ended one is saved again", () =>
  Effect.gen(function* () {
    let passes = 0;
    const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const passesAfter = Effect.fnUntraced(function* (...statuses: ReadonlyArray<string>) {
      const before = passes;
      for (const status of statuses)
        yield* Queue.offer(events, {
          type: "subagent.updated",
          payload: { id: "helper-1", status },
        } as unknown as OrchestrationV2DomainEvent);
      yield* TestClock.adjust("10 seconds");
      return passes - before;
    });
    yield* Effect.gen(function* () {
      const holds = yield* DevelopmentEnvironmentHolds.DevelopmentEnvironmentHolds;
      yield* holds.follow(Stream.fromQueue(events)).pipe(Effect.forkScoped);
      yield* TestClock.adjust("10 seconds");
      assert.equal(passes, 1);

      assert.equal(yield* passesAfter("running"), 0);
      assert.equal(yield* passesAfter("completed"), 1);
      assert.equal(yield* passesAfter("completed", "completed"), 0);
      assert.equal(yield* passesAfter("running", "completed"), 1);

      // A change that was missed still heals.
      yield* TestClock.adjust(DevelopmentEnvironmentHolds.RECONCILE_INTERVAL);
      assert.equal(passes, 4);
    }).pipe(
      Effect.provide(
        DevelopmentEnvironmentHolds.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              Layer.mock(XwingOperations.XwingOperations)({
                listHolds: () => Effect.sync(() => ((passes += 1), [])),
              }),
              Layer.mock(ServerEnvironmentIdentity)({
                getEnvironmentId: Effect.succeed(EnvironmentId.make("server-1")),
              }),
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                listDevelopmentEnvironmentHoldBindings: () => Effect.succeed([]),
              }),
              Layer.mock(XwingEnvironments.XwingEnvironments)({ list: () => Effect.succeed([]) }),
            ),
          ),
        ),
      ),
    );
  }),
);
