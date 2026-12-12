import { describe, expect, it } from "vite-plus/test";

import { nextThreadGlyphSeed, resolveThreadGlyph } from "@weave/client-runtime/thread-glyphs";

describe("threadGlyphs", () => {
  it("retains a thread's identity across repeated resolutions and saved rerolls", () => {
    const original = resolveThreadGlyph("thread-a");
    const rerolledSeed = nextThreadGlyphSeed("thread-a");
    const rerolled = resolveThreadGlyph("thread-a", rerolledSeed);
    for (let index = 0; index < 10; index += 1) {
      resolveThreadGlyph(`other-thread-${index}`, index);
      expect(resolveThreadGlyph("thread-a", 0)).toEqual(original);
      expect(resolveThreadGlyph("thread-a", rerolledSeed)).toEqual(rerolled);
    }
    expect(original).toMatchObject({
      name: "cactus",
      colorName: "Amber",
      color: "#ffa100",
      lightColor: "#a06808",
    });
  });

  it("changes shape and color on every reroll, including UInt32 wraparound", () => {
    for (const threadId of ["", "thread-a", "thread-b", "🧵"]) {
      for (const seed of [0, 1, 23, 24, 77, 78, 65535, 4294967294, 4294967295]) {
        const nextSeed = nextThreadGlyphSeed(threadId, seed);
        expect(Number.isInteger(nextSeed)).toBe(true);
        expect(nextSeed).toBeGreaterThanOrEqual(0);
        expect(nextSeed).toBeLessThanOrEqual(4294967295);
        const previous = resolveThreadGlyph(threadId, seed);
        const next = resolveThreadGlyph(threadId, nextSeed);
        expect(next.name).not.toBe(previous.name);
        expect(next.colorName).not.toBe(previous.colorName);
      }
    }
  });

  it("normalizes malformed seeds without losing a renderable glyph", () => {
    for (const seed of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(resolveThreadGlyph("thread-a", seed)).toEqual(resolveThreadGlyph("thread-a", 0));
      expect(nextThreadGlyphSeed("thread-a", seed)).toBe(nextThreadGlyphSeed("thread-a", 0));
    }
    expect(resolveThreadGlyph("thread-a", 4294967296)).toEqual(resolveThreadGlyph("thread-a", 0));
  });

  // Recorded before feather and acorn were appended; saved threads must keep these.
  it.each([
    ["thread-a", undefined, "cactus", "Amber"],
    ["0f3c2a1e-7b9d-4c1a-9e2f-5d6b8a7c4e10", undefined, "spider", "Mauve"],
    ["9d7e6f5a-1b2c-4d3e-8f9a-0b1c2d3e4f5a", 3, "sailboat", "Coral"],
    ["a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d", 17, "elephant", "Copper"],
    ["thread-z", 2_147_483_647, "turtle", "Violet"],
  ] as const)("keeps the symbol and colour of %s with seed %s", (threadId, seed, name, color) => {
    const glyph = resolveThreadGlyph(threadId, seed);
    expect([glyph.name, glyph.colorName]).toEqual([name, color]);
  });

  it("reaches the newest symbols by rerolling", () => {
    const seen = new Set<string>();
    let seed = nextThreadGlyphSeed("thread-a");
    for (let step = 0; step < 100; step += 1) {
      seen.add(resolveThreadGlyph("thread-a", seed).name);
      seed = nextThreadGlyphSeed("thread-a", seed);
    }
    for (const name of [
      "feather",
      "acorn",
      "kite",
      "pebbles",
      "candle",
      "paperboat",
      "balloon",
      "die",
      "seagull",
      "jellyfish",
      "pinwheel",
      "anvil",
    ]) {
      expect(seen).toContain(name);
    }
  });
});
