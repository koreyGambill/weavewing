import { assert, it } from "@effect/vitest";
import { ProfileId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as Sqlite from "../persistence/Sqlite.ts";
import * as Profiles from "./Profiles.ts";

it.effect("lists the profiles in the user's order, and nothing before there is a second one", () =>
  Effect.gen(function* () {
    const { subscribe } = yield* Profiles.Profiles;
    const first = Stream.runHead(subscribe()).pipe(Effect.flatMap(Effect.fromOption));
    assert.deepEqual(yield* first, []);
    const at = "2026-12-30T09:00:00.000Z";
    yield* (yield* SqlClient.SqlClient)`INSERT INTO profiles VALUES
      ('personal', 'Personal', 'home', 'emerald', 1, 0, ${at}, ${at}),
      ('work', 'Work', 'briefcase', 'indigo', 0, 1, ${at}, ${at})`;
    assert.deepEqual(yield* first, [
      {
        id: ProfileId.make("work"),
        name: "Work",
        symbol: "briefcase",
        color: "indigo",
        first: true,
      },
      {
        id: ProfileId.make("personal"),
        name: "Personal",
        symbol: "home",
        color: "emerald",
        first: false,
      },
    ]);
  }).pipe(Effect.provide(Profiles.layer.pipe(Layer.provideMerge(Sqlite.layerMemory)))),
);
