type Box = Pick<DOMRectReadOnly, "left" | "top" | "right" | "bottom">;

const CACHE_FIGHT_GUTTER_PX = 16;

/**
 * Picks the center of the wider chat margin that can hold the fight, the right on a tie, or
 * `null` to center it in the window. An obstacle overlapping the column, such as a docked tool
 * card, ends the margin it falls in, and a fight that would leave the viewport stays centered.
 */
export function cacheFightPlacement({
  column,
  content,
  fight,
  viewport,
  obstacles = [],
}: {
  readonly column: Box;
  readonly content: Box;
  readonly fight: { readonly width: number; readonly height: number };
  readonly viewport: Box;
  readonly obstacles?: readonly Box[];
}) {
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
  if (Math.max(left, right) < fight.width + CACHE_FIGHT_GUTTER_PX * 2) return null;
  const side = right >= left ? "right" : "left";
  const x = side === "right" ? content.right + right / 2 : leftStart + left / 2;
  const y = (column.top + column.bottom) / 2;
  if (
    x - fight.width / 2 < viewport.left ||
    x + fight.width / 2 > viewport.right ||
    y - fight.height / 2 < viewport.top ||
    y + fight.height / 2 > viewport.bottom
  )
    return null;
  return { side, x, y } as const;
}
