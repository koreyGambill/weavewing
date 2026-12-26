// Only the thread list knows its order. At phone width it mounts on its first opening, so a step
// asked for before then opens it and runs once it is there.
let step: (() => void) | null = null;
let openList: (() => void) | null = null;
let asked = false;

/** The mounted thread list's step to the next thread that needs the user. */
export function registerNextWaiting(handler: () => void): () => void {
  step = handler;
  if (asked) {
    asked = false;
    handler();
  }
  return () => {
    if (step === handler) step = null;
  };
}

/** Opens the thread list where it is not mounted yet. */
export function registerThreadListOpener(open: () => void): () => void {
  openList = open;
  return () => {
    if (openList === open) openList = null;
  };
}

export function goToNextWaiting(): void {
  if (step) step();
  else if (openList) {
    asked = true;
    openList();
  }
}
