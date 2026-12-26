import { Persistence } from "@weave/client-runtime/platform";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as MobilePreferences from "../persistence/mobile-preferences";

type Notes = ReadonlyArray<Persistence.PendingEnvironmentRemoval>;

/** The servers whose removal has begun, in the preferences so that a closed app does not lose them. */
export const layer = Layer.effect(
  Persistence.PendingEnvironmentRemovals,
  Effect.gen(function* () {
    const store = yield* MobilePreferences.MobilePreferencesStore;
    const list = store.load.pipe(
      Effect.map((preferences): Notes => preferences.pendingEnvironmentRemovals ?? []),
    );
    const change = (next: (notes: Notes) => Notes) =>
      list.pipe(
        Effect.flatMap((notes) =>
          next(notes) === notes
            ? Effect.void
            : store.update(({ pendingEnvironmentRemovals = [] }) => ({
                pendingEnvironmentRemovals: next(pendingEnvironmentRemovals),
              })),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Could not note an unfinished server removal.", { error }),
        ),
        Effect.asVoid,
      );
    const { add, markDelisted, done } = Persistence.pendingRemovalChanges;
    return Persistence.PendingEnvironmentRemovals.of({
      list: list.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not read unfinished server removals.", { error }).pipe(
            Effect.as<Notes>([]),
          ),
        ),
      ),
      add: Effect.fn("Persistence.PendingEnvironmentRemovals.add")((environmentId) =>
        change((notes) => add(notes, environmentId)),
      ),
      markDelisted: Effect.fn("Persistence.PendingEnvironmentRemovals.markDelisted")(
        (environmentId) => change((notes) => markDelisted(notes, environmentId)),
      ),
      done: Effect.fn("Persistence.PendingEnvironmentRemovals.done")((environmentId) =>
        change((notes) => done(notes, environmentId)),
      ),
    });
  }),
);
