import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { vi } from "vite-plus/test";

vi.mock("expo-sqlite", () => ({ openDatabaseAsync: vi.fn() }));
vi.mock("expo-secure-store", () => ({
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
}));

import { Persistence } from "@weave/client-runtime/platform";
import { EnvironmentId } from "@weave/contracts";

import * as PendingEnvironmentRemovals from "../connection/pending-environment-removals";
import * as MobileDatabase from "./mobile-database";
import * as MobilePreferences from "./mobile-preferences";
import * as MobileSecureStorage from "./mobile-secure-storage";

function preferencesLayer(stored: unknown) {
  let row: MobileDatabase.StoredPreferencesJson | null = {
    payload: JSON.stringify(stored),
    updatedAt: 1,
  };
  const database = {
    loadPreferencesJson: Effect.sync(() => Option.fromNullOr(row)),
    savePreferencesJson: (payload: string, updatedAt: number) =>
      Effect.sync(() => {
        row = { payload, updatedAt };
      }),
  } as unknown as MobileDatabase.MobileDatabase["Service"];
  const secureStorage = MobileSecureStorage.MobileSecureStorage.of({
    getItem: () => Effect.succeed(null),
    setItem: () => Effect.void,
    removeItem: () => Effect.void,
  });
  return MobilePreferences.layer.pipe(
    Layer.provide(Layer.succeed(MobileDatabase.MobileDatabase, database)),
    Layer.provide(Layer.succeed(MobileSecureStorage.MobileSecureStorage, secureStorage)),
  );
}

it.effect("keeps an unfinished server removal across loads until it is done", () =>
  Effect.gen(function* () {
    const [office, home] = [EnvironmentId.make("office"), EnvironmentId.make("home")];
    const notes = yield* Persistence.PendingEnvironmentRemovals;
    expect(yield* notes.list).toEqual([{ environmentId: office, delisted: true }]);
    yield* notes.add(home);
    yield* notes.add(home);
    // Every read decodes the stored preferences again, as the next start does.
    expect(yield* notes.list).toEqual([
      { environmentId: office, delisted: true },
      { environmentId: home, delisted: false },
    ]);
    yield* notes.markDelisted(home);
    yield* notes.done(office);
    expect(yield* notes.list).toEqual([{ environmentId: home, delisted: true }]);
  }).pipe(
    Effect.provide(
      PendingEnvironmentRemovals.layer.pipe(
        Layer.provide(
          preferencesLayer({
            pendingEnvironmentRemovals: [{ environmentId: "office", delisted: true }, "damaged"],
          }),
        ),
      ),
    ),
  ),
);

describe("environment accents", () => {
  it.effect("keeps saved accents and drops a malformed record on load", () =>
    Effect.gen(function* () {
      const kept = yield* MobilePreferences.MobilePreferencesStore.pipe(
        Effect.flatMap((store) => store.load),
        Effect.provide(preferencesLayer({ environmentAccents: { "env-work": "Teal" } })),
      );
      expect(kept.environmentAccents).toEqual({ "env-work": "Teal" });

      const dropped = yield* MobilePreferences.MobilePreferencesStore.pipe(
        Effect.flatMap((store) => store.load),
        Effect.provide(preferencesLayer({ environmentAccents: { "env-work": 3 } })),
      );
      expect(dropped).not.toHaveProperty("environmentAccents");
    }),
  );
});

describe("override receipt dismissals", () => {
  it.effect(
    "keeps each thread's dismissed sequence across loads and drops a malformed record",
    () =>
      Effect.gen(function* () {
        const seen = { "env-work:lead": 7, "env-home:lead": 2 };
        const kept = yield* MobilePreferences.MobilePreferencesStore.pipe(
          Effect.flatMap((store) => store.load),
          Effect.provide(preferencesLayer({ overrideReceiptsSeenThrough: seen })),
        );
        expect(kept.overrideReceiptsSeenThrough).toEqual(seen);

        const dropped = yield* MobilePreferences.MobilePreferencesStore.pipe(
          Effect.flatMap((store) => store.load),
          Effect.provide(
            preferencesLayer({ overrideReceiptsSeenThrough: { "env-work:lead": "7" } }),
          ),
        );
        expect(dropped).not.toHaveProperty("overrideReceiptsSeenThrough");
      }),
  );
});
