// Browsers keep a click's or key press's transient user activation for about five seconds.
const USER_ACTIVATION_LIFETIME_MS = 5_000;

let lastInputAt = Number.NEGATIVE_INFINITY;
let pointerHeld = false;

// Listening from module load covers input that happens before any page frame mounts, such as the
// click that opens a page full screen.
if (typeof document !== "undefined") {
  const capture = { capture: true } as const;
  document.addEventListener(
    "pointerdown",
    () => {
      pointerHeld = true;
      lastInputAt = Date.now();
    },
    capture,
  );
  document.addEventListener("pointerup", () => (pointerHeld = false), capture);
  document.addEventListener("pointercancel", () => (pointerHeld = false), capture);
  document.addEventListener("keydown", () => (lastInputAt = Date.now()), capture);
}

/**
 * Whether this document's own input could explain a live user activation. Input inside a page
 * frame never reaches this document, so live activation without recent input here came from the
 * page; recent input here may be a click on Send that a page is racing to change.
 */
export function hostInputIsRecent(now: number): boolean {
  return pointerHeld || now - lastInputAt < USER_ACTIVATION_LIFETIME_MS;
}
