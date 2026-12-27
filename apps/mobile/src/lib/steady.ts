import { useInsertionEffect, useRef, useState } from "react";

/** Keeps the previous object while the next one says the same, so what is drawn from it stays put. */
export function useSteadyValue<A>(value: A, same: (left: A, right: A) => boolean): A {
  const [steady, setSteady] = useState(value);
  if (steady === value || same(steady, value)) return steady;
  setSteady(value);
  return value;
}

/** One function for the component's whole life that runs the latest `callback`. For event handlers only. */
export function useSteadyCallback<Args extends unknown[], Result>(
  callback: (...args: Args) => Result,
): (...args: Args) => Result {
  const latest = useRef(callback);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- native list rows keep the returned function without rendering again, so it must reach the callback of the last commit
  useInsertionEffect(() => {
    latest.current = callback;
  });
  const [steady] = useState(
    () =>
      (...args: Args) =>
        latest.current(...args),
  );
  return steady;
}

export function sameSet<A>(left: ReadonlySet<A>, right: ReadonlySet<A>): boolean {
  return left.size === right.size && [...left].every((value) => right.has(value));
}

export function sameMap<K, V>(
  left: ReadonlyMap<K, V>,
  right: ReadonlyMap<K, V>,
  same: (left: V, right: V) => boolean,
): boolean {
  if (left.size !== right.size) return false;
  for (const [key, value] of left) {
    const other = right.get(key);
    if (other === undefined || !same(value, other)) return false;
  }
  return true;
}
