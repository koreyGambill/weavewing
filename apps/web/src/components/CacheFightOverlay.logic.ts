type Box = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

const CACHE_FIGHT_GUTTER_PX = 16;

/**
 * Picks the empty margin beside a chat column's content that can hold the fight, preferring the
 * wider one and the right on a tie. Returns the margin's box, spanning the column's height, or
 * `null` when neither margin fits and the fight belongs in the middle of the window.
 */
export function cacheFightPlacement(column: Box, content: Box, fightWidth: number) {
  const left = content.left - column.left;
  const right = column.right - content.right;
  if (Math.max(left, right) < fightWidth + CACHE_FIGHT_GUTTER_PX * 2) return null;
  const side = right >= left ? "right" : "left";
  return {
    side,
    left: side === "right" ? content.right : column.left,
    top: column.top,
    width: side === "right" ? right : left,
    height: column.bottom - column.top,
  } as const;
}
