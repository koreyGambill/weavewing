/**
 * How long a chat may take to draw the cards and scroll to them before the notice comes anyway. The
 * thread list hears of a request first; in the running app its card followed after up to 2.6 seconds.
 */
const CARD_WAIT_MS = 3_000;
const LOOK_AGAIN_MS = 50;

/** What the user has to act on, as its card names itself in `data-attention-card`. */
export type AttentionCard = `${"approval" | "input" | "failure" | "question" | "task"}:${string}`;

/** Whether the user can see the whole card: not scrolled away, cut off or under something else. */
function isWhollySeen(card: Element): boolean {
  const { left, top, width, height } = card.getBoundingClientRect();
  if (width === 0 || height === 0) return false;
  return [0.05, 0.5, 0.95].every((part) => {
    const hit = document.elementFromPoint(left + width / 2, top + height * part);
    return hit !== null && card.contains(hit);
  });
}

const isSeen = (tabId: string, card: AttentionCard) =>
  [
    ...document.querySelectorAll(
      `[data-tile-content="${CSS.escape(tabId)}"] [data-attention-card="${CSS.escape(card)}"]`,
    ),
  ].some(isWhollySeen);

/**
 * Watches a tile until the user has everything still open in view. Resolves with what stays
 * unseen: nothing once all of it is seen or done, and the rest when the time is up or the user
 * leaves the window, whichever comes first.
 */
export function unseenAttentionCards<Item extends { readonly card: AttentionCard }>(
  tabId: string,
  stillOpen: () => ReadonlyArray<Item>,
): Promise<ReadonlyArray<Item>> {
  return new Promise((resolve) => {
    const until = performance.now() + CARD_WAIT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (unseen: ReadonlyArray<Item>) => {
      clearTimeout(timer);
      window.removeEventListener("blur", look);
      document.removeEventListener("visibilitychange", look);
      resolve(unseen);
    };
    const look = () => {
      clearTimeout(timer);
      const open = stillOpen();
      // A card drawn in a window the user left tells them nothing.
      if (document.visibilityState !== "visible" || !document.hasFocus()) return finish(open);
      const unseen = open.filter(({ card }) => !isSeen(tabId, card));
      if (unseen.length === 0 || performance.now() >= until) return finish(unseen);
      timer = setTimeout(look, LOOK_AGAIN_MS);
    };
    window.addEventListener("blur", look);
    document.addEventListener("visibilitychange", look);
    look();
  });
}
