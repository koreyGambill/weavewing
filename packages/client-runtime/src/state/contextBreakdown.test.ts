import { describe, expect, it } from "vite-plus/test";

import {
  contextBreakdown,
  contextTurnHistory,
  formatContextTurnDelta,
  formatContextTurnSummary,
} from "./contextWindow.ts";

const usage = (fields: {
  readonly usedTokens: number;
  readonly maxTokens?: number | null;
  readonly autoCompactThreshold?: number | null;
  readonly inputTokens?: number | null;
  readonly cachedInputTokens?: number | null;
  readonly outputTokens?: number | null;
  readonly reasoningOutputTokens?: number | null;
}) => ({
  usedTokens: fields.usedTokens,
  maxTokens: fields.maxTokens ?? null,
  autoCompactThreshold: fields.autoCompactThreshold ?? null,
  inputTokens: fields.inputTokens ?? null,
  cachedInputTokens: fields.cachedInputTokens ?? null,
  outputTokens: fields.outputTokens ?? null,
  reasoningOutputTokens: fields.reasoningOutputTokens ?? null,
});

describe("contextBreakdown", () => {
  it("splits the window into used, free and the auto-compact reserve", () => {
    expect(
      contextBreakdown(
        usage({ usedTokens: 200_000, maxTokens: 1_000_000, autoCompactThreshold: 900_000 }),
      ),
    ).toMatchObject({
      usedPercent: 20,
      rows: [
        { label: "Used", tokens: 200_000, percent: 20 },
        { label: "Free", tokens: 700_000, percent: 70 },
        { label: "Auto-compact reserve", tokens: 100_000, percent: 10 },
      ],
      compactsAtPercent: 90,
    });
  });

  it("shrinks the reserve once usage runs into it, and never goes negative", () => {
    expect(
      contextBreakdown(
        usage({ usedTokens: 950_000, maxTokens: 1_000_000, autoCompactThreshold: 900_000 }),
      ).rows,
    ).toEqual([
      { label: "Used", tokens: 950_000, percent: 95 },
      { label: "Free", tokens: 0, percent: 0 },
      { label: "Auto-compact reserve", tokens: 50_000, percent: 5 },
    ]);
  });

  it("reports only used tokens when the window size is unknown", () => {
    expect(contextBreakdown(usage({ usedTokens: 1_234 }))).toMatchObject({
      usedPercent: null,
      rows: [{ label: "Used", tokens: 1_234, percent: null }],
      compactsAtPercent: null,
    });
  });

  it.each([
    [100_000, 900_000, "normal"],
    [820_000, 900_000, "warning"],
    [905_000, 900_000, "critical"],
    [850_000, null, "warning"],
    [950_000, null, "critical"],
  ] as const)("marks %i used of a %s threshold as %s", (usedTokens, autoCompactThreshold, tone) => {
    expect(
      contextBreakdown(usage({ usedTokens, maxTokens: 1_000_000, autoCompactThreshold })).tone,
    ).toBe(tone);
  });

  it("lists only the token kinds the provider reported", () => {
    expect(
      contextBreakdown(
        usage({
          usedTokens: 10,
          maxTokens: 100,
          inputTokens: 8,
          outputTokens: 2,
          cachedInputTokens: 0,
        }),
      ).kinds,
    ).toEqual([
      { label: "Input", tokens: 8 },
      { label: "Cached input", tokens: 0 },
      { label: "Output", tokens: 2 },
    ]);
  });
});

describe("contextTurnHistory", () => {
  it("sorts defensively, computes growth and compaction deltas, and returns newest first", () => {
    const rows = contextTurnHistory(
      [
        { ordinal: 3, usedTokens: 42_000, inputTokens: 42_000, cachedInputTokens: 10_500 },
        { ordinal: 1, usedTokens: 45_000, inputTokens: 45_000, cachedInputTokens: 0 },
        { ordinal: 2, usedTokens: 100_240, inputTokens: 100_240, cachedInputTokens: 96_120 },
        { ordinal: 4, usedTokens: 42_000, inputTokens: 42_000, cachedInputTokens: 42_000 },
      ],
      29_000,
    );
    expect(rows).toEqual([
      {
        ordinal: 4,
        usedTokens: 42_000,
        deltaTokens: 0,
        inputTokens: 42_000,
        cachedInputTokens: 42_000,
        cacheHitPercent: 100,
      },
      {
        ordinal: 3,
        usedTokens: 42_000,
        deltaTokens: -58_240,
        inputTokens: 42_000,
        cachedInputTokens: 10_500,
        cacheHitPercent: 25,
      },
      {
        ordinal: 2,
        usedTokens: 100_240,
        deltaTokens: 55_240,
        inputTokens: 100_240,
        cachedInputTokens: 96_120,
        cacheHitPercent: 96,
      },
      {
        ordinal: 1,
        usedTokens: 45_000,
        deltaTokens: 16_000,
        inputTokens: 45_000,
        cachedInputTokens: 0,
        cacheHitPercent: 0,
      },
    ]);
  });

  it("leaves turn 1 delta null without startingTokens and handles missing or out-of-range cache counts", () => {
    const rows = contextTurnHistory(
      [
        { ordinal: 1, usedTokens: 30_000, inputTokens: null, cachedInputTokens: null },
        { ordinal: 2, usedTokens: 50_000, inputTokens: 0, cachedInputTokens: 5_000 },
        { ordinal: 3, usedTokens: 60_000, inputTokens: 50_000, cachedInputTokens: 75_000 },
        { ordinal: 4, usedTokens: 65_000, inputTokens: 50_000, cachedInputTokens: -10 },
        { ordinal: 5, usedTokens: 70_000, inputTokens: 50_000 },
      ],
      null,
    );
    expect(rows.map((row) => [row.ordinal, row.deltaTokens, row.cacheHitPercent])).toEqual([
      [5, 5_000, null],
      [4, 5_000, 0],
      [3, 10_000, 100],
      [2, 20_000, null],
      [1, null, null],
    ]);
  });

  it("handles a 500-turn thread in newest-first order", () => {
    const turns = Array.from({ length: 500 }, (_, index) => ({
      ordinal: index + 1,
      usedTokens: 20_000 + index * 500,
      inputTokens: 20_000 + index * 500,
      cachedInputTokens: 18_000 + index * 450,
    }));
    const rows = contextTurnHistory(turns, 19_000);
    expect(rows).toHaveLength(500);
    expect(rows[0]).toMatchObject({ ordinal: 500, deltaTokens: 500 });
    expect(rows.at(-1)).toMatchObject({ ordinal: 1, deltaTokens: 1_000 });
  });

  it("formats turn deltas and full summaries cleanly", () => {
    expect(formatContextTurnDelta(null)).toBe("-");
    expect(formatContextTurnDelta(0)).toBe("0");
    expect(formatContextTurnDelta(24_100)).toBe("+24k");
    expect(formatContextTurnDelta(-42_000)).toBe("-42k");

    expect(
      formatContextTurnSummary({
        ordinal: 2,
        usedTokens: 100_240,
        deltaTokens: 24_100,
        inputTokens: 100_240,
        cachedInputTokens: 96_120,
        cacheHitPercent: 96,
      }),
    ).toBe("Turn 2: 100,240 context (+24,100), 96,120 of 100,240 input cached (96%)");

    expect(
      formatContextTurnSummary({
        ordinal: 1,
        usedTokens: 32_000,
        deltaTokens: null,
        inputTokens: null,
        cachedInputTokens: null,
        cacheHitPercent: null,
      }),
    ).toBe("Turn 1: 32,000 context");
  });
});
