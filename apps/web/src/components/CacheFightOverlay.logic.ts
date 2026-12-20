type Box = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

const CACHE_FIGHT_GUTTER_PX = 16;

/**
 * Picks the wider chat margin that can hold the fight, the right on a tie, or `null` to center it.
 * An obstacle overlapping the column, such as a docked tool card, ends the margin it falls in.
 */
export function cacheFightPlacement(
  column: Box,
  content: Box,
  fightWidth: number,
  obstacles: readonly Box[] = [],
) {
  let leftStart = column.left;
  let rightEnd = column.right;
  for (const obstacle of obstacles) {
    if (obstacle.bottom <= column.top || obstacle.top >= column.bottom) continue;
    if (obstacle.right > content.right && obstacle.left < rightEnd)
      rightEnd = Math.max(content.right, obstacle.left);
    if (obstacle.left < content.left && obstacle.right > leftStart)
      leftStart = Math.min(content.left, obstacle.right);
  }
  const left = content.left - leftStart;
  const right = rightEnd - content.right;
  if (Math.max(left, right) < fightWidth + CACHE_FIGHT_GUTTER_PX * 2) return null;
  const side = right >= left ? "right" : "left";
  return {
    side,
    left: side === "right" ? content.right : leftStart,
    top: column.top,
    width: side === "right" ? right : left,
    height: column.bottom - column.top,
  } as const;
}
