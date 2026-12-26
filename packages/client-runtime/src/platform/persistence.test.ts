import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { TestClock } from "effect/testing";

import { makeSaveGate } from "./persistence.ts";

const environmentId = EnvironmentId.make("environment-1");

const makeCopy = () => {
  const gate = makeSaveGate();
  const copy = new Set<string>();
  return {
    gate,
    copy,
    save: (name: string, until: Effect.Effect<void> = Effect.void) =>
      gate.save(environmentId, until.pipe(Effect.andThen(Effect.sync(() => void copy.add(name))))),
    forget: gate.forget(
      environmentId,
      Effect.sync(() => copy.clear()),
    ),
  };
};

describe("makeSaveGate", () => {
  it.effect("forgets a copy although a save hangs, and what that save still writes later", () =>
    Effect.gen(function* () {
      const { copy, save, forget } = makeCopy();
      yield* save("old");
      const hangs = yield* Deferred.make<void>();
      const hung = yield* save("hung", Deferred.await(hangs)).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const forgetting = yield* forget.pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(forgetting);
      expect([...copy]).toEqual([]);

      yield* Deferred.succeed(hangs, undefined);
      yield* Fiber.join(hung);
      // Queued behind the second clear, and refused itself.
      yield* save("late");
      expect([...copy]).toEqual([]);
    }),
  );

  it.effect("keeps what a hung save writes once saves are allowed again", () =>
    Effect.gen(function* () {
      const { gate, copy, save, forget } = makeCopy();
      const hangs = yield* Deferred.make<void>();
      const hung = yield* save("hung", Deferred.await(hangs)).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      const forgetting = yield* forget.pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(forgetting);
      yield* gate.allow(environmentId);
      yield* Deferred.succeed(hangs, undefined);
      yield* Fiber.join(hung);
      yield* save("new");
      expect([...copy]).toEqual(["hung", "new"]);
    }),
  );
});
