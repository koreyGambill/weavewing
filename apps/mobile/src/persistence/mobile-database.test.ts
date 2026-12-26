import { describe, expect, it } from "@effect/vitest";
import { Persistence } from "@weave/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

const openDatabaseAsync = vi.hoisted(() => vi.fn());

vi.mock("expo-sqlite", () => ({ openDatabaseAsync }));

import * as MobileDatabase from "./mobile-database";

describe("offline pull request cache", () => {
  const environmentId = "cached-environment" as import("@weave/contracts").EnvironmentId;
  const otherEnvironment = "other-environment" as import("@weave/contracts").EnvironmentId;

  async function sqliteDatabase() {
    const { DatabaseSync } = await import("node:sqlite");
    const sqlite = new DatabaseSync(":memory:");
    sqlite.exec("PRAGMA user_version = 1");
    const database = {
      execAsync: async (sql: string) => {
        sqlite.exec(sql);
      },
      runAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).run(...args),
      getFirstAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).get(...args),
      getAllAsync: async (sql: string, ...args: Array<string | number>) =>
        sqlite.prepare(sql).all(...args),
      withExclusiveTransactionAsync: async (run: (transaction: unknown) => Promise<void>) => {
        await run(database);
      },
      closeAsync: async () => {
        sqlite.close();
      },
    };
    openDatabaseAsync.mockResolvedValueOnce(database);
    return Object.assign(sqlite, { connection: database });
  }

  it.effect("keeps the newer copy when an older save or deletion finishes after it", () =>
    Effect.gen(function* () {
      const { connection } = yield* Effect.promise(sqliteDatabase);
      const database = yield* MobileDatabase.make;
      const run = connection.runAsync;
      // The native queue is concurrent, so the first call can finish last.
      const finishAfter = Effect.fn("finishAfter")(function* (
        older: Effect.Effect<void, MobileDatabase.MobileDatabaseError>,
      ) {
        const finish = Promise.withResolvers<void>();
        connection.runAsync = async (...args: Parameters<typeof run>) => {
          connection.runAsync = run;
          await finish.promise;
          return run(...args);
        };
        const fiber = yield* older.pipe(Effect.forkChild({ startImmediately: true }));
        yield* database.saveCache(environmentId, "thread", "thread", 1, "newer");
        finish.resolve();
        yield* Fiber.join(fiber);
        expect(yield* database.loadCache(environmentId, "thread", "thread")).toEqual(
          Option.some("newer"),
        );
      });
      yield* finishAfter(database.saveCache(environmentId, "thread", "thread", 1, "older"));
      yield* finishAfter(database.removeCache(environmentId, "thread", "thread"));

      yield* database.saveCache(environmentId, "thread", "thread", 1, "stale", () => false);
      expect(yield* database.loadCache(environmentId, "thread", "thread")).toEqual(
        Option.some("newer"),
      );
      yield* database.removeCache(environmentId, "thread", "thread");
      expect((yield* database.loadCache(environmentId, "thread", "thread"))._tag).toBe("None");
    }).pipe(Effect.scoped),
  );

  it.effect("restores saved records and clears them with the environment", () =>
    Effect.gen(function* () {
      yield* Effect.promise(sqliteDatabase);
      const database = yield* MobileDatabase.make;
      yield* database.saveCache(environmentId, "pull-request", "v1:list", 1, '{"entries":[]}');
      yield* database.saveCache(otherEnvironment, "pull-request", "v1:list", 1, "other");
      expect(yield* database.loadCache(environmentId, "pull-request", "v1:list")).toEqual(
        Option.some('{"entries":[]}'),
      );
      const [saved] = yield* database.listCacheKeys(environmentId);
      expect(saved).toMatchObject({ kind: "pull-request", cacheKey: "v1:list" });
      yield* database.clearEnvironmentCache(environmentId);
      expect(yield* database.listCacheKeys(environmentId)).toEqual([]);
      expect((yield* database.loadCache(environmentId, "pull-request", "v1:list"))._tag).toBe(
        "None",
      );
      expect((yield* database.loadCache(otherEnvironment, "pull-request", "v1:list"))._tag).toBe(
        "Some",
      );
      yield* (yield* Persistence.EnvironmentSaveGate).forget(environmentId, Effect.void);
      yield* database.saveCache(environmentId, "thread", "late", 1, "late");
      expect((yield* database.loadCache(environmentId, "thread", "late"))._tag).toBe("None");
    }).pipe(Effect.provideService(Persistence.EnvironmentSaveGate, Persistence.makeSaveGate())),
  );
});
