import { Persistence } from "@weave/client-runtime/platform";
import { EnvironmentQueryStore } from "@weave/client-runtime/state/query-persistence";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { TestClock } from "effect/testing";

import { projectionOf, threadWithHistory } from "../../test/fakeEnvironment";
import * as ConnectionStorage from "./storage";

describe("IndexedDB query cache", () => {
  it.effect("round trips per environment and clears with the environment", () =>
    Effect.gen(function* () {
      const store = (yield* EnvironmentQueryStore)!;
      const first = EnvironmentId.make("query-first");
      yield* store.save(first, "pr", "cached");
      expect(yield* store.load(first, "pr")).toEqual(Option.some("cached"));
      expect(yield* store.load(EnvironmentId.make("query-second"), "pr")).toEqual(Option.none());
      yield* (yield* Persistence.EnvironmentCacheStore).clear(first);
      expect(yield* store.load(first, "pr")).toEqual(Option.none());
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );

  it.effect("waits for a save that has begun, and skips later ones, before it clears", () =>
    Effect.gen(function* () {
      const store = (yield* EnvironmentQueryStore)!;
      const gate = yield* Persistence.EnvironmentSaveGate;
      const environmentId = EnvironmentId.make("query-refused");
      const begun = yield* store
        .save(environmentId, "pr", "begun")
        .pipe(Effect.forkChild({ startImmediately: true }));
      const cache = yield* Persistence.EnvironmentCacheStore;
      yield* gate.forget(environmentId, cache.clear(environmentId));
      yield* Fiber.join(begun);
      yield* store.save(environmentId, "late", "late");
      expect(yield* store.load(environmentId, "pr")).toEqual(Option.none());
      expect(yield* store.load(environmentId, "late")).toEqual(Option.none());
      yield* gate.allow(environmentId);
      yield* store.save(environmentId, "pr", "again");
      expect(yield* store.load(environmentId, "pr")).toEqual(Option.some("again"));
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );

  it.effect("says whether anything of an environment is saved, without a thread list too", () =>
    Effect.gen(function* () {
      const store = (yield* EnvironmentQueryStore)!;
      const saved = yield* Persistence.SavedEnvironmentCopy;
      const environmentId = EnvironmentId.make("query-summary");
      expect(yield* saved.read(environmentId)).toEqual({ threads: 0, any: false });
      yield* store.save(environmentId, "pr", "cached");
      expect(yield* saved.read(environmentId)).toEqual({ threads: 0, any: true });
      yield* (yield* Persistence.EnvironmentCacheStore).clear(environmentId);
      expect(yield* saved.read(environmentId)).toEqual({ threads: 0, any: false });
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );

  it.effect("two tabs' bursts of saves end within 256 rows and 32 MiB", () =>
    Effect.gen(function* () {
      const openTab = Layer.build(Layer.fresh(ConnectionStorage.layer)).pipe(
        Effect.map((context) => Context.get(context, EnvironmentQueryStore)!),
      );
      const tabs = [yield* openTab, yield* openTab];
      const environmentId = EnvironmentId.make("query-bounded");
      const saveAll = (keys: ReadonlyArray<string>, payload: (key: string) => string) =>
        Effect.forEach(keys, (key, index) =>
          tabs[index % 2]!.save(environmentId, key, payload(key)).pipe(
            Effect.andThen(TestClock.adjust("1 millis")),
          ),
        );
      const loadAll = (keys: ReadonlyArray<string>) =>
        Effect.forEach(keys, (key) => tabs[0]!.load(environmentId, key)).pipe(
          Effect.map((loaded) => loaded.filter(Option.isSome).map((stored) => stored.value)),
        );

      const rows = Array.from({ length: 300 }, (_, index) => `row-${index}`);
      yield* saveAll(rows, (key) => key);
      const keptRows = yield* loadAll(rows);
      expect(keptRows.length).toBeLessThanOrEqual(256);
      expect(keptRows).not.toContain("row-0");
      expect(keptRows).toContain("row-299");

      const answer = "x".repeat(4 * 1024 * 1024);
      const large = Array.from({ length: 9 }, (_, index) => `large-${index}`);
      yield* saveAll(large, () => answer);
      const keptBytes = (yield* loadAll([...rows, ...large])).reduce(
        (total, payload) => total + payload.length,
        0,
      );
      expect(keptBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
      expect(yield* tabs[1]!.load(environmentId, "large-8")).toEqual(Option.some(answer));
    }),
  );

  it.effect("drops the older copy when an answer grows too large to keep", () =>
    Effect.gen(function* () {
      const store = (yield* EnvironmentQueryStore)!;
      const environmentId = EnvironmentId.make("query-oversize");
      yield* store.save(environmentId, "diff", "small");
      yield* store.save(environmentId, "diff", "x".repeat(4 * 1024 * 1024 + 1));
      expect(yield* store.load(environmentId, "diff")).toEqual(Option.none());
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );
});

describe("IndexedDB thread copies", () => {
  it.effect("lists the threads of one environment, and not those it dropped", () =>
    Effect.gen(function* () {
      const cache = yield* Persistence.EnvironmentCacheStore;
      const own = EnvironmentId.make("copies-own");
      const other = EnvironmentId.make("copies-other");
      const save = (environmentId: EnvironmentId, name: string) =>
        cache.saveThread(environmentId, {
          snapshotSequence: 1,
          projection: projectionOf(threadWithHistory(name, 1)),
        });
      yield* save(own, "first");
      yield* save(own, "second");
      yield* save(other, "elsewhere");
      expect(new Set(yield* cache.listThreads(own))).toEqual(new Set(["first", "second"]));
      yield* cache.removeThread(own, ThreadId.make("first"));
      expect(yield* cache.listThreads(own)).toEqual(["second"]);
      expect(yield* cache.listThreads(other)).toEqual(["elsewhere"]);
    }).pipe(Effect.provide(ConnectionStorage.layer)),
  );
});
