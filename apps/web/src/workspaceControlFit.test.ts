import { expect, it } from "vite-plus/test";

import { fitOverflowCount, fitPrefixCount } from "./workspaceControlFit";

it("keeps the maximum number of window controls at each pixel width", () => {
  const widths = [28, 28, 28, 28, 28];
  const overflowWidth = 24;
  const total = widths.reduce((sum, width) => sum + width, 0);
  for (let room = 0; room <= 600; room += 1) {
    const hidden = fitOverflowCount(room, widths, overflowWidth);
    if (room >= total) {
      expect(hidden).toBe(0);
      continue;
    }
    expect(hidden).toBeGreaterThan(0);
    const used = widths.slice(hidden).reduce((sum, width) => sum + width, overflowWidth);
    if (room >= overflowWidth) expect(used).toBeLessThanOrEqual(room);
    if (hidden > 1) expect(used + widths[hidden - 1]!).toBeGreaterThan(room);
  }
});

it("keeps each provider usage indicator visible until its width is needed", () => {
  const widths = [23, 31, 25, 33];
  for (let room = 0; room <= 300; room += 1) {
    const count = fitPrefixCount(room, widths);
    const used = widths.slice(0, count).reduce((sum, width) => sum + width, 0);
    expect(used).toBeLessThanOrEqual(room);
    if (count < widths.length) expect(used + widths[count]!).toBeGreaterThan(room);
  }
});
