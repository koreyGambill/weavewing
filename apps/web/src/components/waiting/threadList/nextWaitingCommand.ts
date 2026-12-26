// Only the thread list knows its order, so it registers the step while it is mounted; the command
// palette sits outside it and calls through here.
let step: (() => void) | null = null;

export function registerNextWaiting(handler: () => void): () => void {
  step = handler;
  return () => {
    if (step === handler) step = null;
  };
}

/** Opens the next thread that needs the user; false on a page without the thread list. */
export function goToNextWaiting(): boolean {
  step?.();
  return step !== null;
}
