/** What the user has to act on, as its card names itself in `data-attention-card`. */
export type AttentionCard = `${"approval" | "input" | "failure" | "question" | "task"}:${string}`;

/** Whether no scroll container, tile or window edge cuts the card off, and nothing covers it. */
function isWhollySeen(card: Element): boolean {
  const { left, top, right, bottom, width, height } = card.getBoundingClientRect();
  if (width === 0 || height === 0) return false;
  const holds = (box: Pick<DOMRect, "left" | "top" | "right" | "bottom">) =>
    left >= box.left - 1 &&
    top >= box.top - 1 &&
    right <= box.right + 1 &&
    bottom <= box.bottom + 1;
  if (!holds({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight }))
    return false;
  for (let parent = card.parentElement; parent !== null; parent = parent.parentElement)
    if (getComputedStyle(parent).overflow !== "visible" && !holds(parent.getBoundingClientRect()))
      return false;
  const [x, y] = [left + width / 2, top + height / 2];
  return [
    [x, y],
    [x, top + 2],
    [x, bottom - 2],
    [left + 2, y],
    [right - 2, y],
  ].every(([atX, atY]) => card.contains(document.elementFromPoint(atX!, atY!)));
}

export const attentionCardSeen = (tabId: string, card: AttentionCard): boolean =>
  [
    ...document.querySelectorAll(
      `[data-tile-content="${CSS.escape(tabId)}"] [data-attention-card="${CSS.escape(card)}"]`,
    ),
  ].some(isWhollySeen);
