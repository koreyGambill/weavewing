import { ThreadId } from "@weave/contracts";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Ref from "effect/Ref";
import * as TestClock from "effect/testing/TestClock";

import { makeCommentAnswerPool, makeWarmGate } from "./commentAnswerPool.ts";

const owner = (n: number) => ThreadId.make(`owner-${n}`);

// Sessions start only when the test opens the gate, so every acquire overlaps the others' starts.
const gatedPool = (size: number) =>
  Effect.gen(function* () {
    const gate = yield* Deferred.make<void>();
    const started = yield* Ref.make(0);
    const retired = yield* Ref.make(0);
    const pool = yield* makeCommentAnswerPool({
      size: Effect.succeed(size),
      create: (ownerThreadId) =>
        Ref.update(started, (count) => count + 1).pipe(
          Effect.andThen(Deferred.await(gate)),
          Effect.as({ ownerThreadId }),
        ),
      retire: () => Ref.update(retired, (count) => count + 1),
      waitTimeout: "30 seconds",
    });
    return { pool, gate, started, retired };
  });

it.effect("never starts more sessions than the pool holds when acquires overlap", () =>
  Effect.gen(function* () {
    const { pool, gate, started } = yield* gatedPool(2);
    const fibers = yield* Effect.forEach([1, 2, 3, 4], (n) =>
      Effect.forkChild(pool.acquire(owner(n))),
    );
    yield* Effect.yieldNow;
    assert.equal(yield* Ref.get(started), 2);
    assert.equal((yield* pool.slots).length, 2);
    yield* Deferred.succeed(gate, undefined);
    yield* Fiber.join(fibers[0]!);
    yield* Fiber.join(fibers[1]!);
    assert.equal((yield* pool.slots).length, 2);
    // The other two still wait for a slot and give up after the wait limit.
    yield* TestClock.adjust("31 seconds");
    const late = yield* Fiber.join(fibers[2]!).pipe(Effect.flip);
    assert.equal(late._tag, "CommentAnswerPoolBusyError");
  }),
);

it.effect("starts one session when an owner's warm-ups overlap", () =>
  Effect.gen(function* () {
    const { pool, gate, started } = yield* gatedPool(5);
    const fibers = yield* Effect.forEach([1, 2, 3], () =>
      Effect.forkChild(pool.acquire(owner(1), { unlessPresent: true })),
    );
    yield* Effect.yieldNow;
    yield* Deferred.succeed(gate, undefined);
    const results = yield* Effect.forEach(fibers, Fiber.join);
    assert.equal(yield* Ref.get(started), 1);
    assert.equal(results.filter((slot) => slot !== null).length, 1);
  }),
);

it.effect("gives a slot back when its session fails to start", () =>
  Effect.gen(function* () {
    const pool = yield* makeCommentAnswerPool({
      size: Effect.succeed(1),
      create: () => Effect.fail("no provider"),
      retire: () => Effect.void,
      waitTimeout: "1 second",
    });
    const failed = yield* pool.acquire(owner(1)).pipe(Effect.flip);
    assert.equal(failed, "no provider");
    assert.equal((yield* pool.slots).length, 0);
  }),
);

it.effect("lets each thread warm up at most once every four minutes", () =>
  Effect.gen(function* () {
    const allowed = makeWarmGate("4 minutes");
    assert.isTrue(yield* allowed(owner(1)));
    assert.isFalse(yield* allowed(owner(1)));
    assert.isTrue(yield* allowed(owner(2)));
    yield* TestClock.adjust("3 minutes");
    assert.isFalse(yield* allowed(owner(1)));
    yield* TestClock.adjust("1 minute");
    assert.isTrue(yield* allowed(owner(1)));
    assert.isFalse(yield* allowed(owner(1)));
  }),
);

// Retirement waits on `retireGate`, and `live` counts sessions started but not yet retired.
const retiringPool = Effect.gen(function* () {
  const retireGate = yield* Deferred.make<void>();
  const live = yield* Ref.make(0);
  const mostLive = yield* Ref.make(0);
  const pool = yield* makeCommentAnswerPool({
    size: Effect.succeed(1),
    create: (ownerThreadId) =>
      Ref.updateAndGet(live, (count) => count + 1).pipe(
        Effect.tap((count) => Ref.update(mostLive, (most) => Math.max(most, count))),
        Effect.as({ ownerThreadId }),
      ),
    retire: () =>
      Deferred.await(retireGate).pipe(Effect.andThen(Ref.update(live, (count) => count - 1))),
    waitTimeout: "30 seconds",
  });
  return { pool, retireGate, mostLive };
});

it.effect("keeps a retiring session out of use and counted until it is gone", () =>
  Effect.gen(function* () {
    const { pool, retireGate, mostLive } = yield* retiringPool;
    const first = yield* pool.acquire(owner(1));
    const retiring = yield* Effect.forkChild(pool.release(first!, { retire: true }));
    yield* Effect.yieldNow;
    const again = yield* Effect.forkChild(pool.acquire(owner(1)));
    const other = yield* Effect.forkChild(pool.acquire(owner(2), { unlessPresent: true }));
    yield* Effect.yieldNow;
    assert.isUndefined(again.pollUnsafe());
    assert.isUndefined(other.pollUnsafe());
    yield* Deferred.succeed(retireGate, undefined);
    yield* Fiber.join(retiring);
    const next = yield* Fiber.join(again);
    assert.notStrictEqual(next, first);
    assert.equal(yield* Ref.get(mostLive), 1);
  }),
);

it.effect("starts a new owner's session only after the session it replaces has retired", () =>
  Effect.gen(function* () {
    const { pool, retireGate, mostLive } = yield* retiringPool;
    const first = yield* pool.acquire(owner(1));
    yield* pool.release(first!, { retire: false });
    const replacing = yield* Effect.forkChild(pool.acquire(owner(2)));
    yield* Effect.yieldNow;
    assert.isUndefined(replacing.pollUnsafe());
    assert.equal(yield* Ref.get(mostLive), 1);
    yield* Deferred.succeed(retireGate, undefined);
    const second = yield* Fiber.join(replacing);
    assert.equal(second?.ownerThreadId, owner(2));
    assert.equal(yield* Ref.get(mostLive), 1);
  }),
);

it.effect("replaces one session for a new owner, however many ask for it at once", () =>
  Effect.gen(function* () {
    const retireGate = yield* Deferred.make<void>();
    const retired: Array<string> = [];
    const pool = yield* makeCommentAnswerPool({
      size: Effect.succeed(2),
      waitTimeout: "30 seconds",
      create: (ownerThreadId) => Effect.succeed(ownerThreadId),
      retire: (session) =>
        Effect.sync(() => retired.push(session)).pipe(Effect.andThen(Deferred.await(retireGate))),
    });
    for (const n of [1, 2])
      yield* pool.release((yield* pool.acquire(owner(n)))!, { retire: false });
    const answer = yield* Effect.forkChild(pool.acquire(owner(3)));
    yield* Effect.yieldNow;
    const warmUp = yield* Effect.forkChild(pool.acquire(owner(3), { unlessPresent: true }));
    yield* Effect.yieldNow;
    yield* Deferred.succeed(retireGate, undefined);
    assert.equal((yield* Fiber.join(answer))?.ownerThreadId, owner(3));
    assert.isNull(yield* Fiber.join(warmUp));
    assert.deepEqual(retired, [owner(1)]);
    assert.deepEqual(
      (yield* pool.slots).map((slot) => slot.ownerThreadId),
      [owner(3), owner(2)],
    );
  }),
);

it.effect.each(["the old session ends", "the new session starts"] as const)(
  "lets an answer wait for a warm-up's replacement while %s",
  (moment) =>
    Effect.gen(function* () {
      const retireGate = yield* Deferred.make<void>();
      const startGate = yield* Deferred.make<void>();
      const starting = yield* Deferred.make<void>();
      const retired: Array<string> = [];
      const pool = yield* makeCommentAnswerPool({
        size: Effect.succeed(2),
        waitTimeout: "30 seconds",
        create: (ownerThreadId) =>
          ownerThreadId === owner(3)
            ? Deferred.succeed(starting, undefined).pipe(
                Effect.andThen(Deferred.await(startGate)),
                Effect.as(ownerThreadId),
              )
            : Effect.succeed(ownerThreadId),
        retire: (session) =>
          Effect.sync(() => retired.push(session)).pipe(Effect.andThen(Deferred.await(retireGate))),
      });
      for (const n of [1, 2])
        yield* pool.release((yield* pool.acquire(owner(n)))!, { retire: false });
      const warmUp = yield* Effect.forkChild(pool.acquire(owner(3), { unlessPresent: true }));
      yield* Effect.yieldNow;
      if (moment === "the new session starts") {
        yield* Deferred.succeed(retireGate, undefined);
        yield* Deferred.await(starting);
      }
      const answer = yield* Effect.forkChild(pool.acquire(owner(3)));
      yield* Effect.yieldNow;
      yield* Deferred.succeed(retireGate, undefined);
      yield* Deferred.succeed(startGate, undefined);
      yield* pool.release((yield* Fiber.join(warmUp))!, { retire: false });
      assert.equal((yield* Fiber.join(answer))?.ownerThreadId, owner(3));
      assert.deepEqual(retired, [owner(1)]);
    }),
);

it.effect("lets an answer wait for a warm-up's first run, but not for ever", () =>
  Effect.gen(function* () {
    const retired: Array<string> = [];
    const pool = yield* makeCommentAnswerPool({
      size: Effect.succeed(2),
      waitTimeout: "30 seconds",
      create: (ownerThreadId) => Effect.succeed(ownerThreadId),
      retire: (session) => Effect.sync(() => void retired.push(session)),
    });
    for (const n of [1, 2])
      yield* pool.release((yield* pool.acquire(owner(n)))!, { retire: false });
    // The warm-up has its session and still runs its first turn in it.
    const warmUp = (yield* pool.acquire(owner(3), { unlessPresent: true }))!;
    const answer = yield* Effect.forkChild(pool.acquire(owner(3)));
    yield* TestClock.adjust("10 seconds");
    assert.deepEqual(retired, [owner(1)]);
    yield* pool.release(warmUp, { retire: false });
    assert.equal(yield* Fiber.join(answer), warmUp);
    assert.deepEqual(retired, [owner(1)]);

    // An answer still running is no warm-up, so a second one gets its own session.
    assert.notEqual(yield* pool.acquire(owner(3)), warmUp);
    assert.deepEqual(retired, [owner(1), owner(2)]);
  }),
);

it.effect("replaces another session when a warm-up takes too long for the answer", () =>
  Effect.gen(function* () {
    const pool = yield* makeCommentAnswerPool({
      size: Effect.succeed(2),
      waitTimeout: "30 seconds",
      create: (ownerThreadId) => Effect.succeed(ownerThreadId),
      retire: () => Effect.void,
    });
    for (const n of [1, 2])
      yield* pool.release((yield* pool.acquire(owner(n)))!, { retire: false });
    const warmUp = yield* pool.acquire(owner(3), { unlessPresent: true });
    const answer = yield* Effect.forkChild(pool.acquire(owner(3)));
    yield* TestClock.adjust("31 seconds");
    const slot = yield* Fiber.join(answer);
    assert.equal(slot?.ownerThreadId, owner(3));
    assert.notEqual(slot, warmUp);
  }),
);

it.effect("gives the place back when the replacing request goes away or cannot start", () =>
  Effect.gen(function* () {
    const retiring = yield* Deferred.make<void>();
    const retireGate = yield* Deferred.make<void>();
    const pool = yield* makeCommentAnswerPool({
      size: Effect.succeed(1),
      waitTimeout: "1 second",
      create: (ownerThreadId) =>
        ownerThreadId === owner(9) ? Effect.fail("no provider") : Effect.succeed(ownerThreadId),
      retire: () =>
        Deferred.succeed(retiring, undefined).pipe(Effect.andThen(Deferred.await(retireGate))),
    });
    yield* pool.release((yield* pool.acquire(owner(1)))!, { retire: false });
    const gone = yield* Effect.forkChild(pool.acquire(owner(2)));
    yield* Deferred.await(retiring);
    yield* Fiber.interrupt(gone);
    assert.deepEqual(yield* pool.slots, []);
    yield* Deferred.succeed(retireGate, undefined);
    yield* pool.release((yield* pool.acquire(owner(1)))!, { retire: false });
    assert.equal(yield* pool.acquire(owner(9)).pipe(Effect.flip), "no provider");
    assert.deepEqual(yield* pool.slots, []);
  }),
);

it.effect("never runs two sessions for one owner while an evicted session retires", () =>
  Effect.gen(function* () {
    const retiringA = yield* Deferred.make<void>();
    const finishA = yield* Deferred.make<void>();
    const live: Array<string> = [];
    let mostForOneOwner = 0;
    const pool = yield* makeCommentAnswerPool({
      size: Effect.succeed(2),
      waitTimeout: "30 seconds",
      create: (ownerThreadId) =>
        Effect.sync(() => {
          live.push(ownerThreadId);
          mostForOneOwner = Math.max(
            mostForOneOwner,
            live.filter((candidate) => candidate === ownerThreadId).length,
          );
          return ownerThreadId;
        }),
      retire: (session) =>
        Effect.gen(function* () {
          if (session === owner(1)) {
            yield* Deferred.succeed(retiringA, undefined);
            yield* Deferred.await(finishA);
          }
          live.splice(live.indexOf(session), 1);
        }),
    });
    const a = yield* pool.acquire(owner(1), { unlessPresent: true });
    const c = yield* pool.acquire(owner(3), { unlessPresent: true });
    yield* pool.release(a!, { retire: false });
    // Owner 2 evicts owner 1's idle session, which takes a while to retire.
    const b = yield* Effect.forkChild(pool.acquire(owner(2), { unlessPresent: true }));
    yield* Deferred.await(retiringA);
    yield* pool.release(c!, { retire: false });
    // A warm-up for owner 1 still sees its retiring session and starts nothing.
    assert.isNull(yield* pool.acquire(owner(1), { unlessPresent: true }));
    yield* Deferred.succeed(finishA, undefined);
    assert.equal((yield* Fiber.join(b))?.ownerThreadId, owner(2));
    assert.equal(mostForOneOwner, 1);
  }),
);
