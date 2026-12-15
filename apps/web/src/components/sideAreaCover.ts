const VARIABLE = "--side-area-cover-right";

let cover: string | null = null;
let target: HTMLElement | null = null;

function apply() {
  if (!target) return;
  if (cover === null) target.style.removeProperty(VARIABLE);
  else if (target.style.getPropertyValue(VARIABLE) !== cover)
    target.style.setProperty(VARIABLE, cover);
}

/**
 * Publishes how much of the window's right side the docked side panel covers, or `null` when it
 * covers none. The drop-down terminal stops there. The value goes on the terminal alone, not on
 * the document, because a custom property set on an ancestor restyles everything under it.
 */
export function publishSideAreaCover(px: number | null) {
  cover = px === null ? null : `${px}px`;
  apply();
}

/** Applies the current cover before the terminal measures its header. Only the owner can unbind. */
export function bindSideAreaCover(element: HTMLElement) {
  if (target && target !== element) target.style.removeProperty(VARIABLE);
  target = element;
  apply();
  return () => {
    if (target !== element) return;
    target = null;
    element.style.removeProperty(VARIABLE);
  };
}
