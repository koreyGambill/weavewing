import { type ProfileId, type ProfileList, ProfilesError } from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

/** The user's profiles. Only the app asks for them; agents learn of no profile but by name. */
export class Profiles extends Context.Service<
  Profiles,
  {
    /** The list, and again after every change. Nothing changes it before profiles can be created. */
    readonly subscribe: () => Stream.Stream<ProfileList, ProfilesError>;
  }
>()("weave/profiles/Profiles") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const list = sql<{
    readonly id: ProfileId;
    readonly name: string;
    readonly symbol: string;
    readonly color: string;
    readonly is_first: number;
  }>`SELECT profile_id AS id, name, symbol, color, is_first FROM profiles
    ORDER BY sort_order, profile_id`.pipe(
    Effect.map((rows): ProfileList =>
      rows.map(({ is_first, ...profile }) => ({ ...profile, first: is_first === 1 })),
    ),
    Effect.mapError((cause) => new ProfilesError({ cause })),
    Effect.withSpan("Profiles.list"),
  );
  return Profiles.of({
    // It stays open, as a client takes the end of a subscription for a lost connection.
    subscribe: () => Stream.concat(Stream.fromEffect(list), Stream.never),
  });
});

export const layer = Layer.effect(Profiles, make);
