import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { makeSharedReads } from "./sharedReads.ts";

it.effect("shares a running read, but not with one who was told of a change since", () =>
  Effect.gen(function* () {
    const share = makeSharedReads<string, never>(yield* Effect.scope);
    const finish = yield* Deferred.make<void>();
    let reads = 0;
    const slow = Effect.suspend(() => {
      const read = ++reads;
      return Effect.as(Deferred.await(finish), `read ${read}`);
    });
    const ask = (from: number | "list", through: number, plans = false) =>
      share(from, through, plans, slow).pipe(Effect.forkChild({ startImmediately: true }));

    const first = yield* ask(3, 5);
    const same = yield* ask(3, 5);
    const toldLater = yield* ask(3, 6);
    const list = yield* ask("list", 5);
    const withPlans = yield* ask("list", 5, true);
    // The one that began the read leaves; the other still gets its answer.
    yield* Fiber.interrupt(first);
    yield* Deferred.succeed(finish, undefined);
    assert.equal(yield* Fiber.join(same), "read 1");
    assert.equal(yield* Fiber.join(toldLater), "read 2");
    assert.equal(yield* Fiber.join(list), "read 3");
    assert.equal(yield* Fiber.join(withPlans), "read 4");
    // It has ended, so whoever asks now reads anew.
    assert.equal(yield* Fiber.join(yield* ask(3, 5)), "read 5");
  }).pipe(Effect.scoped),
);
