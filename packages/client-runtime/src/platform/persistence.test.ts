import { EnvironmentId } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";

import { makeSaveGate, summarizeSavedCopy } from "./persistence.ts";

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

it("counts listed, archived and separately saved threads once each", () => {
  const shell = Option.some({ threads: [{ id: "a" }], archivedThreads: [{ id: "b" }] } as never);
  expect(summarizeSavedCopy({ shell, threadIds: ["b", "c"], any: true })).toEqual({
    threads: 3,
    any: true,
  });
});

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
      yield* Effect.yieldNow;
      yield* save("late");
      expect([...copy]).toEqual([]);
    }),
  );

  it.effect("waits for the write of an interrupted save, which the storage still finishes", () =>
    Effect.gen(function* () {
      const { copy, save, forget } = makeCopy();
      const written = yield* Deferred.make<void>();
      const interrupted = yield* save("interrupted", Deferred.await(written)).pipe(
        Effect.forkChild({ startImmediately: true }),
      );
      yield* Fiber.interrupt(interrupted);
      const forgetting = yield* forget.pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("1 second");
      expect(forgetting.pollUnsafe()).toBeUndefined();
      yield* Deferred.succeed(written, undefined);
      yield* Fiber.join(forgetting);
      expect([...copy]).toEqual([]);
    }),
  );

  it.effect("a save that never ends holds up no later one", () =>
    Effect.gen(function* () {
      const { gate, copy, save, forget } = makeCopy();
      yield* save("hung", Effect.never).pipe(Effect.forkChild({ startImmediately: true }));
      const forgetting = yield* forget.pipe(Effect.forkChild({ startImmediately: true }));
      yield* TestClock.adjust("2 seconds");
      yield* Fiber.join(forgetting);
      yield* gate.allow(environmentId);
      const later = yield* save("later").pipe(
        Effect.timeoutOption("1 second"),
        Effect.forkChild({ startImmediately: true }),
      );
      yield* TestClock.adjust("1 second");
      yield* Fiber.join(later);
      expect([...copy]).toEqual(["later"]);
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
