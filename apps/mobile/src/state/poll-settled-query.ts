import { Atom, type AsyncResult } from "effect/reactivity";

/** Poll a mounted read after settlement so the timer never restarts a slow request. */
export const pollSettledQuery = Atom.family(
  <A, E>(query: Atom.Atom<AsyncResult.AsyncResult<A, E>>) =>
    Atom.transform(
      query,
      (get) => {
        const result = get(query);
        if (!result.waiting) {
          const timer = setTimeout(() => get.refresh(query), 5_000);
          get.addFinalizer(() => clearTimeout(timer));
        }
        return result;
      },
      { initialValueTarget: query },
    ),
);
