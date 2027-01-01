import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "./atom-registry";

export const progressNoticesAtom = Atom.make<ReadonlyMap<symbol, string>>(new Map()).pipe(
  Atom.keepAlive,
);

/** Says what the app waits for, once that takes long enough to wonder. */
export function withProgressNotice<A>(message: string, work: () => Promise<A>): Promise<A> {
  const id = Symbol();
  const timer = setTimeout(() => {
    const next = new Map(appAtomRegistry.get(progressNoticesAtom));
    next.set(id, message);
    appAtomRegistry.set(progressNoticesAtom, next);
  }, 400);
  return work().finally(() => {
    clearTimeout(timer);
    const current = appAtomRegistry.get(progressNoticesAtom);
    if (!current.has(id)) return;
    const next = new Map(current);
    next.delete(id);
    appAtomRegistry.set(progressNoticesAtom, next);
  });
}
