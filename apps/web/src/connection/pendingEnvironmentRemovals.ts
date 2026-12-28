import { Persistence } from "@weave/client-runtime/platform";
import type { EnvironmentId } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";

export const PENDING_REMOVALS_STORAGE_KEY = "weave:pending-server-removals:v1";
const PendingRemovals = Schema.Array(Persistence.PendingEnvironmentRemoval);
type PendingRemovals = typeof PendingRemovals.Type;

/** The servers whose removal has begun, in local storage so that a closed window does not lose them. */
export function makePendingEnvironmentRemovals() {
  const read = (): PendingRemovals =>
    getLocalStorageItem(PENDING_REMOVALS_STORAGE_KEY, PendingRemovals) ?? [];
  const change = (next: (notes: PendingRemovals) => PendingRemovals) =>
    Effect.sync(() => {
      const notes = read();
      const changed = next(notes);
      if (changed !== notes)
        setLocalStorageItem(PENDING_REMOVALS_STORAGE_KEY, changed, PendingRemovals);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not note an unfinished server removal.", { cause }),
      ),
    );
  const { add, markDelisted, done } = Persistence.pendingRemovalChanges;
  return Persistence.PendingEnvironmentRemovals.of({
    list: Effect.sync(read).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not read unfinished server removals.", { cause }).pipe(
          Effect.as<PendingRemovals>([]),
        ),
      ),
    ),
    add: Effect.fn("Persistence.PendingEnvironmentRemovals.add")((environmentId: EnvironmentId) =>
      change((notes) => add(notes, environmentId)),
    ),
    markDelisted: Effect.fn("Persistence.PendingEnvironmentRemovals.markDelisted")(
      (environmentId: EnvironmentId) => change((notes) => markDelisted(notes, environmentId)),
    ),
    done: Effect.fn("Persistence.PendingEnvironmentRemovals.done")((environmentId: EnvironmentId) =>
      change((notes) => done(notes, environmentId)),
    ),
  });
}
