const VARIABLE = "--side-area-cover-right";

let cover: string | null = null;
const targets = new Set<HTMLElement>();

function apply(target: HTMLElement) {
  if (cover === null) target.style.removeProperty(VARIABLE);
  else if (target.style.getPropertyValue(VARIABLE) !== cover)
    target.style.setProperty(VARIABLE, cover);
}

/**
 * Publishes how much of the window's right side the docked side panel covers, or `null` when it
 * covers none. The drop-down terminal and the alert banner stop there. The value goes on those
 * alone, not on the document, because a custom property set on an ancestor restyles everything
 * under it.
 */
export function publishSideAreaCover(px: number | null) {
  cover = px === null ? null : `${px}px`;
  targets.forEach(apply);
}

/** Applies the current cover at once, so the terminal can measure its header right after. */
export function bindSideAreaCover(element: HTMLElement) {
  targets.add(element);
  apply(element);
  return () => {
    targets.delete(element);
    element.style.removeProperty(VARIABLE);
  };
}
