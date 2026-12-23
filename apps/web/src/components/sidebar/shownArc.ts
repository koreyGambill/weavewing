import type { GroupId } from "@weave/contracts";

type ShownArc = (threadKey: string) => GroupId | undefined;

let registeredShownArc: ShownArc | null = null;

export function registerShownArc(shownArc: ShownArc): () => void {
  registeredShownArc = shownArc;
  return () => {
    if (registeredShownArc === shownArc) registeredShownArc = null;
  };
}

/** The arc the sidebar lists the thread's row under. None while no sidebar is mounted. */
export const shownArcOf: ShownArc = (threadKey) => registeredShownArc?.(threadKey);
