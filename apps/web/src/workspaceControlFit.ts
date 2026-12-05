const PIXEL_TOLERANCE = 0.5;

export function fitOverflowCount(room: number, widths: readonly number[], overflowWidth: number) {
  let occupied = widths.reduce((total, width) => total + width, 0);
  if (occupied <= room + PIXEL_TOLERANCE) return 0;

  occupied += overflowWidth;
  for (let index = 0; index < widths.length; index += 1) {
    occupied -= widths[index]!;
    if (occupied <= room + PIXEL_TOLERANCE) return index + 1;
  }
  return widths.length;
}

export function fitPrefixCount(room: number, widths: readonly number[]) {
  let occupied = 0;
  let count = 0;
  for (const width of widths) {
    occupied += width;
    if (occupied > room + PIXEL_TOLERANCE) break;
    count += 1;
  }
  return count;
}
