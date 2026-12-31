import { assert, it } from "@effect/vitest";
import {
  ProfileId,
  type ProfilesUpdateInput,
  ProviderInstanceId,
  ServerSettingsError,
} from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Sqlite from "../persistence/Sqlite.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as ThreadNotes from "../threadNotes/ThreadNotes.ts";
import * as Profiles from "./Profiles.ts";

const work = { name: "Work", symbol: "briefcase", color: "indigo" } as const;
const personal = { name: "Personal", symbol: "home", color: "emerald" } as const;

/** The ids asked about. The first one has a page already, as after a deleted profile. */
const askedFor: Array<ProfileId> = [];
/** Fails to store settings that leave out this account, as a full disk would. */
const unstorable = ProviderInstanceId.make("unstorable");
const layer = Profiles.layer.pipe(
  Layer.provideMerge(
    Layer.sync(ThreadNotes.ThreadNotes, () => {
      askedFor.length = 0;
      return {
        hasPage: (id: ProfileId) => Effect.sync(() => askedFor.push(id) === 1),
      } as unknown as ThreadNotes.ThreadNotes["Service"];
    }),
  ),
  Layer.provide(
    Layer.mock(ServerSettingsService, {
      hasProfileSettings: () => Effect.succeed(false),
      createProfileSettings: (_id, _from, withheld) =>
        withheld?.includes(unstorable)
          ? Effect.fail(
              new ServerSettingsError({ settingsPath: "", operation: "write-file", cause: "full" }),
            )
          : Effect.void,
      announceProfileSettings: Effect.void,
    }),
  ),
  Layer.provideMerge(Sqlite.layerMemory),
);
const open = Effect.provideService(Profiles.MayCreate, true);
const names = Effect.map((list: ReadonlyArray<{ readonly name: string }>) =>
  list.map(({ name }) => name),
);
const refusal = (input: ProfilesUpdateInput) =>
  Effect.gen(function* () {
    const { update } = yield* Profiles.Profiles;
    const error = yield* Effect.flip(update(input));
    return error._tag === "ProfilesRefusedError" ? error.reason : error._tag;
  });

it.effect("makes no profile while that is shut", () =>
  Effect.gen(function* () {
    assert.equal(
      yield* refusal({ _tag: "create", first: work, settings: "fresh", profile: personal }),
      "closed",
    );
    const { subscribe } = yield* Profiles.Profiles;
    assert.deepEqual(
      yield* Stream.runHead(subscribe()).pipe(Effect.flatMap(Effect.fromOption)),
      [],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("leaves no half profile when its settings can't be stored", () =>
  Effect.gen(function* () {
    const { subscribe } = yield* Profiles.Profiles;
    const failed = yield* refusal({
      _tag: "create",
      first: work,
      settings: "fresh",
      profile: personal,
      withheldProviderInstances: [unstorable],
    });
    assert.equal(failed, "ProfilesError");
    // Not even the first one's name.
    assert.deepEqual(
      yield* Stream.runHead(subscribe()).pipe(Effect.flatMap(Effect.fromOption)),
      [],
    );
  }).pipe(open, Effect.provide(layer)),
);

it.effect("makes, changes and orders profiles, and tells every window", () =>
  Effect.gen(function* () {
    const { subscribe, update } = yield* Profiles.Profiles;
    const seen = yield* subscribe().pipe(Stream.take(4), Stream.runCollect, Effect.forkScoped);
    yield* Effect.yieldNow;

    const made = yield* update({
      _tag: "create",
      first: work,
      settings: "fresh",
      profile: personal,
    });
    assert.deepEqual(
      made.map(({ id: _, ...profile }) => profile),
      [
        { ...work, first: true },
        { ...personal, first: false },
      ],
    );
    const [first, second] = made as [(typeof made)[0], (typeof made)[0]];
    // The id names the notes file, so it is plain and stays through a new name.
    assert.match(first.id, /^work-[a-z0-9]{6}$/);
    assert.match(second.id, /^personal-[a-z0-9]{6}$/);
    // The first try would have opened the page that a deleted profile left behind.
    assert.deepEqual(askedFor.slice(1), [first.id, second.id]);
    assert.notEqual(askedFor[0], first.id);

    const edited = yield* update({ _tag: "edit", id: second.id, name: "Home", color: "sky" });
    assert.deepEqual(edited[1], {
      ...personal,
      name: "Home",
      color: "sky",
      id: second.id,
      first: false,
    });
    assert.deepEqual(yield* names(update({ _tag: "order", ids: [second.id, first.id] })), [
      "Home",
      "Work",
    ]);
    assert.deepEqual(
      (yield* Fiber.join(seen)).map((list) => list.map(({ name }) => name)),
      [[], ["Work", "Personal"], ["Work", "Home"], ["Home", "Work"]],
    );
  }).pipe(open, Effect.scoped, Effect.provide(layer)),
);

it.effect("refuses what would confuse two profiles or was decided on an old list", () =>
  Effect.gen(function* () {
    const { update } = yield* Profiles.Profiles;
    const look = { symbol: "book", color: "rose" } as const;
    assert.equal(
      yield* refusal({ _tag: "create", settings: "fresh", profile: personal }),
      "changed",
    );
    assert.equal(
      yield* refusal({
        _tag: "create",
        first: work,
        settings: "fresh",
        profile: { ...look, name: "WORK" },
      }),
      "name-taken",
    );
    const [first, second] = yield* update({
      _tag: "create",
      first: work,
      settings: "fresh",
      profile: personal,
    });
    assert.equal(
      yield* refusal({
        _tag: "create",
        first: work,
        settings: "fresh",
        profile: { ...look, name: "Third" },
      }),
      "changed",
    );
    assert.equal(
      yield* refusal({ _tag: "create", settings: "fresh", profile: { ...look, name: "personal" } }),
      "name-taken",
    );
    assert.equal(yield* refusal({ _tag: "edit", id: second!.id, name: "work" }), "name-taken");
    assert.equal(
      yield* refusal({ _tag: "edit", id: ProfileId.make("gone"), name: "New" }),
      "changed",
    );
    assert.equal(yield* refusal({ _tag: "order", ids: [first!.id] }), "changed");
    assert.equal(yield* refusal({ _tag: "order", ids: [first!.id, first!.id] }), "changed");
    // Its own name in other letters is no other profile's.
    yield* update({ _tag: "edit", id: second!.id, name: "PERSONAL" });
    for (let number = 3; number <= 9; number++)
      yield* update({
        _tag: "create",
        settings: "fresh",
        profile: { ...look, name: `Number ${number}` },
      });
    assert.equal(
      yield* refusal({ _tag: "create", settings: "fresh", profile: { ...look, name: "Tenth" } }),
      "too-many",
    );
  }).pipe(open, Effect.provide(layer)),
);
