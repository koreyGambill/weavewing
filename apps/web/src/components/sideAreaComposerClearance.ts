import { observeResize } from "../lib/observeResize";

const COMPOSER = "[data-chat-composer-stack]";
const CLEARANCE = "--side-area-composer-clearance";
const GAP_PX = 8;

/** Leave room for the composer controls wherever the floating panel crosses a chat tile. */
export function observeSideAreaComposerClearance(panel: HTMLElement, floating = false): () => void {
  const workspace = panel.closest("[data-tool-sidebar-layout]");
  if (!workspace) return () => {};

  let stopResize: (() => void) | undefined;
  const watchComposers = () => {
    stopResize?.();
    const composers = [...workspace.querySelectorAll(COMPOSER)];
    const measure = () => {
      const { bottom } = workspace.getBoundingClientRect();
      const origin =
        panel.offsetParent?.getBoundingClientRect() ?? workspace.getBoundingClientRect();
      const [x = 0, y = 0] = floating ? panel.style.translate.split(" ").map(parseFloat) : [];
      const top = origin.top + panel.offsetTop + y;
      const left = origin.left + panel.offsetLeft + x;
      const right = left + panel.offsetWidth;
      let clearance = 0;
      for (const composer of composers) {
        if (!composer.checkVisibility({ checkVisibilityCSS: true })) continue;
        const bounds = composer.getBoundingClientRect();
        if (bounds.right <= left || bounds.left >= right || (!floating && bounds.bottom <= top))
          continue;
        clearance = Math.max(
          clearance,
          bottom - (floating ? bounds.top - GAP_PX : Math.max(top, bounds.top - GAP_PX)),
        );
      }
      panel.style.setProperty(CLEARANCE, `${Math.ceil(clearance)}px`);
      if (floating) {
        const available = bottom - clearance - top;
        panel.style.setProperty("--floating-composer-height", `${Math.max(48, available)}px`);
        panel.style.setProperty("--floating-composer-shift", `${Math.min(0, available - 48)}px`);
      }
    };
    measure();
    stopResize = observeResize(
      floating ? [workspace, ...composers] : [workspace, panel, ...composers],
      measure,
    );
  };
  watchComposers();
  const observer = new MutationObserver((records) => {
    const changed = records.some((record) =>
      [...record.addedNodes, ...record.removedNodes].some(
        (node) =>
          node instanceof Element && (node.matches(COMPOSER) || node.querySelector(COMPOSER)),
      ),
    );
    if (changed) watchComposers();
  });
  observer.observe(workspace, { childList: true, subtree: true });
  // A panel that moves to another column by a class change crosses different composers.
  const moved = new MutationObserver(watchComposers);
  moved.observe(panel, { attributeFilter: ["class"] });
  return () => {
    observer.disconnect();
    moved.disconnect();
    stopResize?.();
    panel.style.removeProperty(CLEARANCE);
    panel.style.removeProperty("--floating-composer-height");
    panel.style.removeProperty("--floating-composer-shift");
  };
}
