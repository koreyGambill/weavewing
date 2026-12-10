import { createContext, use } from "react";

/** Elements that keep their controls clear of the docked tools panel by padding their right edge. */
export interface DockedToolClearanceTargets {
  readonly current: () => readonly HTMLElement[];
  readonly register: (target: HTMLElement) => () => void;
  readonly subscribe: (listener: () => void) => () => void;
}

export function createDockedToolClearanceTargets(): DockedToolClearanceTargets {
  const targets = new Set<HTMLElement>();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    current: () => [...targets],
    register: (target) => {
      targets.add(target);
      notify();
      return () => {
        targets.delete(target);
        notify();
      };
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const DockedToolClearanceContext = createContext<DockedToolClearanceTargets | null>(null);

/** A ref that registers its element with the nearest tool sidebar layout while it is mounted. */
export function useDockedToolClearanceRef() {
  const targets = use(DockedToolClearanceContext);
  return (node: HTMLElement | null) => (node && targets ? targets.register(node) : undefined);
}
