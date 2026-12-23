import { describe, expect, it } from "vite-plus/test";

import { sidebarEdgeScrollSpeed } from "./sidebarEdgeScroll";

describe("scrolling the list from its edges during a drag", () => {
  const view = { top: 100, bottom: 700 };

  it("speeds up towards the edge, and past it", () => {
    const up = [180, 160, 110, 40].map((y) => sidebarEdgeScrollSpeed(view, 500, y));
    expect(up[0]).toBe(0);
    expect(up[1]).toBeLessThan(0);
    expect(up[2]).toBeLessThan(up[1]!);
    expect(up[3]).toBeLessThan(up[2]!);
    expect(sidebarEdgeScrollSpeed(view, 300, 690)).toBeCloseTo(-up[2]!);
  });

  it("leaves the list alone for a row picked up at the edge and carried away from it", () => {
    expect(sidebarEdgeScrollSpeed(view, 690, 690)).toBe(0);
    expect(sidebarEdgeScrollSpeed(view, 690, 680)).toBe(0);
    expect(sidebarEdgeScrollSpeed(view, 110, 120)).toBe(0);
  });

  it("keeps a middle that does not scroll in a short window", () => {
    const short = { top: 100, bottom: 220 };
    expect(sidebarEdgeScrollSpeed(short, 210, 160)).toBe(0);
    expect(sidebarEdgeScrollSpeed(short, 210, 120)).toBeLessThan(0);
  });
});
