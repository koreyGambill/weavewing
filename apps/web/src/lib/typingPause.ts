const TYPING_PAUSE_MS = 1_000;
const BUSY_RETRY_MS = 200;

let lastInputAt = Number.NEGATIVE_INFINITY;
let composing = false;
let tracking = false;

/** Notes typing from here on, so a later pause check knows of a word an input method has open. */
export function trackTyping(): void {
  if (tracking) return;
  tracking = true;
  const note = (event: Event) => {
    lastInputAt = performance.now();
    if (event.type === "compositionstart") composing = true;
    if (event.type === "compositionend") composing = false;
  };
  for (const type of ["keydown", "input", "compositionstart", "compositionend"])
    window.addEventListener(type, note, true);
}

/** Runs once nobody has typed for a moment and `isBusy` is over; at once when that is so already. */
export function afterTypingPause(run: () => void, isBusy: () => boolean): void {
  const rest = lastInputAt + TYPING_PAUSE_MS - performance.now();
  if (rest <= 0 && !composing && !isBusy()) return run();
  window.setTimeout(() => afterTypingPause(run, isBusy), Math.max(rest, BUSY_RETRY_MS));
}
