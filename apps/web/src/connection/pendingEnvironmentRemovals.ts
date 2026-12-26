import { Persistence } from "@weave/client-runtime/platform";
import { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";

export const PENDING_REMOVALS_STORAGE_KEY = "weave:pending-server-removals:v1";
const PendingRemovals = Schema.Array(EnvironmentId);

/** The servers whose removal has begun, in local storage so that a closed window does not lose them. */
export function makePendingEnvironmentRemovals() {
  const read = () => getLocalStorageItem(PENDING_REMOVALS_STORAGE_KEY, PendingRemovals) ?? [];
  const change = (next: (ids: ReadonlyArray<EnvironmentId>) => ReadonlyArray<EnvironmentId>) =>
    Effect.sync(() => {
      const ids = read();
      const changed = next(ids);
      if (changed.length !== ids.length)
        setLocalStorageItem(PENDING_REMOVALS_STORAGE_KEY, changed, PendingRemovals);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not note an unfinished server removal.", { cause }),
      ),
    );
  return Persistence.PendingEnvironmentRemovals.of({
    list: Effect.sync(read).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not read unfinished server removals.", { cause }).pipe(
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
}
