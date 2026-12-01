import { Atom, type AsyncResult } from "effect/reactivity";

/** Schedule from settlement so a slow linked-work lookup is never restarted by the timer. */
export const pollSettledChecklist = Atom.family(
  <A, E>(query: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
    Atom.transform(
      query,
      (get) => {
        const result = get(query);
        if (!result.waiting) {
          // @effect-diagnostics-next-line globalTimers:off - This timer belongs to the mounted atom.
          const timer = setTimeout(() => get.refresh(query), 5_000);
          get.addFinalizer(() => clearTimeout(timer));
        }
        return result;
      },
      { initialValueTarget: query },
    ),
);
