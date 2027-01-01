/**
 * Runs `callback` in the next frame, for moving the keyboard to something that is only drawn then.
 * `clicked` says that the user pressed somewhere before that frame, which a stalled app can hold
 * back for long: the keyboard then stays where the press put it.
 */
export function nextFrameForFocus(callback: (clicked: boolean) => void) {
  let clicked = false;
  const onPointerDown = () => {
    clicked = true;
  };
  window.addEventListener("pointerdown", onPointerDown, true);
  requestAnimationFrame(() => {
    window.removeEventListener("pointerdown", onPointerDown, true);
    callback(clicked);
  });
}
