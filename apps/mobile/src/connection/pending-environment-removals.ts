import { Persistence } from "@weave/client-runtime/platform";
import { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as MobilePreferences from "../persistence/mobile-preferences";

/** The servers whose removal has begun, in the preferences so that a closed app does not lose them. */
export const layer = Layer.effect(
  Persistence.PendingEnvironmentRemovals,
  Effect.gen(function* () {
    const store = yield* MobilePreferences.MobilePreferencesStore;
    const list = store.load.pipe(
      Effect.map((preferences) =>
        (preferences.pendingEnvironmentRemovals ?? []).map((id) => EnvironmentId.make(id)),
      ),
    );
    const change = (next: (ids: ReadonlyArray<EnvironmentId>) => ReadonlyArray<EnvironmentId>) =>
      list.pipe(
        Effect.flatMap((ids) =>
          next(ids).length === ids.length
            ? Effect.void
            : store.update(({ pendingEnvironmentRemovals = [] }) => ({
                pendingEnvironmentRemovals: next(
                  pendingEnvironmentRemovals.map((id) => EnvironmentId.make(id)),
                ),
              })),
        ),
        Effect.catch((error) =>
          Effect.logWarning("Could not note an unfinished server removal.", { error }),
        ),
        Effect.asVoid,
      );
    return Persistence.PendingEnvironmentRemovals.of({
      list: list.pipe(
        Effect.catch((error) =>
          Effect.logWarning("Could not read unfinished server removals.", { error }).pipe(
            Effect.as<ReadonlyArray<EnvironmentId>>([]),
          ),
        ),
      ),
      add: Effect.fn("Persistence.PendingEnvironmentRemovals.add")((environmentId) =>
        change((ids) => (ids.includes(environmentId) ? ids : [...ids, environmentId])),
      ),
      done: Effect.fn("Persistence.PendingEnvironmentRemovals.done")((environmentId) =>
        change((ids) => ids.filter((id) => id !== environmentId)),
      ),
    });
  }),
);
