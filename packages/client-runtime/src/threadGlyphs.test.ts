import { describe, expect, it } from "vitest";

import { nextThreadGlyphSeed, resolveThreadGlyph } from "./threadGlyphs.ts";

describe("resolveThreadGlyph", () => {
  // Values recorded before the symbol list grew; saved threads must keep them.
  it.each([
    ["thread-a", undefined, "cactus", "Amber"],
    ["0f3c2a1e-7b9d-4c1a-9e2f-5d6b8a7c4e10", undefined, "spider", "Mauve"],
    ["9d7e6f5a-1b2c-4d3e-8f9a-0b1c2d3e4f5a", 3, "sailboat", "Coral"],
    ["a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d", 17, "elephant", "Copper"],
    ["thread-z", 2_147_483_647, "turtle", "Violet"],
  ])("keeps the symbol and colour of %s with seed %s", (threadId, seed, name, colorName) => {
    const glyph = resolveThreadGlyph(threadId, seed);
    expect([glyph.name, glyph.colorName]).toEqual([name, colorName]);
  });

  it("reaches every symbol, including the newest, by rerolling", () => {
    const seen = new Set<string>();
    let seed = nextThreadGlyphSeed("thread-a", undefined);
    for (let step = 0; step < 100; step += 1) {
      seen.add(resolveThreadGlyph("thread-a", seed).name);
      seed = nextThreadGlyphSeed("thread-a", seed);
    }
    expect(seen).toContain("feather");
    expect(seen).toContain("acorn");
  });

  it("keeps the colour sequence when a saved seed rerolls into the full list", () => {
    const rerolled = resolveThreadGlyph("thread-a", nextThreadGlyphSeed("thread-a", 3));
    expect(rerolled.colorName).toBe(resolveThreadGlyph("thread-a", 4).colorName);
  });
});
