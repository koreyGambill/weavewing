import {
  PROFILES_LIMIT,
  type Profile,
  ProfileId,
  type ProfileList,
  ProfilesError,
  ProfilesRefusedError,
  type ProfilesUpdateInput,
} from "@weave/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as DateTime from "effect/DateTime";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Random from "effect/Random";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as ServerSettings from "../serverSettings.ts";
import * as ThreadNotes from "../threadNotes/ThreadNotes.ts";

/** Whether a second profile may be made. Shut until everything it needs is in place. */
export const MayCreate = Context.Reference<boolean>("weave/profiles/MayCreate", {
  defaultValue: () => false,
});

/** The user's profiles. Only the app asks for them; agents learn of no profile but by name. */
export class Profiles extends Context.Service<
  Profiles,
  {
    /** The list, and again after every change. */
    readonly subscribe: () => Stream.Stream<ProfileList, ProfilesError>;
    /** Changes the list, and answers with the new one. Only the user does this, never an agent. */
    readonly update: (
      input: ProfilesUpdateInput,
    ) => Effect.Effect<ProfileList, ProfilesError | ProfilesRefusedError>;
  }
>()("weave/profiles/Profiles") {}

const ID_CHARACTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
/** Two names the user could not tell apart. */
const folded = (name: string) => name.normalize("NFKC").toLowerCase();

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const notes = yield* ThreadNotes.ThreadNotes;
  const settings = yield* ServerSettings.ServerSettingsService;
  const changes = yield* PubSub.unbounded<ProfileList>();
  /** Lists go out in the order they were stored, or a window would keep an older one. */
  const oneAtATime = yield* Semaphore.make(1);
  const failed = (cause: unknown) => new ProfilesError({ cause });
  const refuse = (reason: ProfilesRefusedError["reason"]) =>
    Effect.fail(new ProfilesRefusedError({ reason }));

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
    Effect.mapError(failed),
    Effect.withSpan("Profiles.list"),
  );

  /** The name in plain letters and six random characters. It names the profile's notes file. */
  const newId = Effect.fn("Profiles.newId")(function* (name: string) {
    const plain =
      name
        .normalize("NFKD")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .slice(0, 33)
        .replace(/^-+|-+$/g, "") || "profile";
    while (true) {
      const random = yield* Effect.forEach(Array.from({ length: 6 }), () =>
        Random.nextIntBetween(0, ID_CHARACTERS.length, { halfOpen: true }),
      );
      const id = ProfileId.make(`${plain}-${random.map((at) => ID_CHARACTERS[at]).join("")}`);
      // A deleted profile leaves its page behind, and a new one must not open it.
      const [page, own] = yield* Effect.all([
        notes.hasPage(id),
        settings.hasProfileSettings(id),
      ]).pipe(Effect.mapError(failed));
      if (!page && !own) return id;
    }
  });

  const insert = Effect.fnUntraced(function* (
    look: Pick<Profile, "name" | "symbol" | "color">,
    place: number,
  ) {
    const at = DateTime.formatIso(yield* DateTime.now);
    const id = yield* newId(look.name);
    yield* sql`INSERT INTO profiles ${sql.insert({
      profile_id: id,
      name: look.name,
      symbol: look.symbol,
      color: look.color,
      sort_order: place,
      is_first: place === 0 ? 1 : 0,
      created_at: at,
      updated_at: at,
    })}`.pipe(Effect.mapError(failed));
    return id;
  });

  const change = Effect.fnUntraced(function* (input: ProfilesUpdateInput) {
    const before = yield* list;
    const isTaken = (name: string, but?: ProfileId) =>
      before.some((profile) => profile.id !== but && folded(profile.name) === folded(name));
    switch (input._tag) {
      case "create": {
        if (!(yield* MayCreate)) return yield* refuse("closed");
        const { first, profile } = input;
        // Another window may have made the second one meanwhile, or not yet.
        if ((before.length === 0) !== (first !== undefined)) return yield* refuse("changed");
        if (before.length >= PROFILES_LIMIT) return yield* refuse("too-many");
        if (isTaken(profile.name) || (first && folded(first.name) === folded(profile.name)))
          return yield* refuse("name-taken");
        if (first) yield* insert(first, 0);
        const [last] = yield* sql<{ readonly place: number }>`
          SELECT max(sort_order) AS place FROM profiles`.pipe(Effect.mapError(failed));
        const id = yield* insert(profile, last!.place + 1);
        return yield* settings
          .createProfileSettings(id, input.settings, input.withheldProviderInstances)
          .pipe(Effect.mapError(failed));
      }
      case "edit": {
        const { id, name, symbol, color } = input;
        if (!before.some((profile) => profile.id === id)) return yield* refuse("changed");
        if (name !== undefined && isTaken(name, id)) return yield* refuse("name-taken");
        return yield* sql`UPDATE profiles SET ${sql.update({
          ...(name === undefined ? {} : { name }),
          ...(symbol === undefined ? {} : { symbol }),
          ...(color === undefined ? {} : { color }),
          updated_at: DateTime.formatIso(yield* DateTime.now),
        })} WHERE profile_id = ${id}`.pipe(Effect.mapError(failed));
      }
      case "order": {
        const known = new Set(before.map(({ id }) => id));
        if (input.ids.length !== known.size || !input.ids.every((id) => known.delete(id)))
          return yield* refuse("changed");
        return yield* Effect.forEach(
          input.ids,
          (id, place) => sql`UPDATE profiles SET sort_order = ${place} WHERE profile_id = ${id}`,
          { discard: true },
        ).pipe(Effect.mapError(failed));
      }
    }
  });

  return Profiles.of({
    // It stays open, as a client takes the end of a subscription for a lost connection.
    subscribe: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const later = yield* PubSub.subscribe(changes);
          return Stream.concat(Stream.fromEffect(list), Stream.fromSubscription(later));
        }),
      ),
    update: Effect.fn("Profiles.update")(function* (input) {
      const now = yield* sql
        .withTransaction(Effect.andThen(change(input), list))
        .pipe(Effect.catchTags({ SqlError: (cause) => Effect.fail(failed(cause)) }));
      // First its settings: an app that knew the profile without them would use the first one's.
      if (input._tag === "create") yield* settings.announceProfileSettings;
      yield* PubSub.publish(changes, now);
      return now;
    }, oneAtATime.withPermit),
  });
});

export const layer = Layer.effect(Profiles, make);
