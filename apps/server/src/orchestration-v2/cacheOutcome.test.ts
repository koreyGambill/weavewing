import { RunId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveCacheOutcome } from "./cacheOutcome.ts";

const minute = 60_000;
const startedAt = DateTime.makeUnsafe("2026-12-18T18:00:00.000Z");
const earlier = (minutes: number) => DateTime.subtract(startedAt, { minutes });

const previous = {
  model: "sonnet",
  startedAt: earlier(51),
  completedAt: earlier(50),
  tokenUsage: {
    usedTokens: 110,
    updatedAt: DateTime.formatIso(earlier(50)),
    promptCacheTtlMs: 60 * minute,
  },
};
const input = {
  runId: RunId.make("cache-round"),
  provider: "claudeAgent",
  model: "sonnet",
  turn: {
    startedAt,
    completedAt: null,
    tokenUsage: {
      usedTokens: 120,
      inputTokens: 110,
      cachedInputTokens: 105,
      firstInputTokens: 100,
      firstCachedInputTokens: 20,
      updatedAt: DateTime.formatIso(startedAt),
    },
  },
  previous,
  previousModel: "sonnet",
  compacted: false,
};

describe("deriveCacheOutcome", () => {
  it.each([0, 50, 84])("scores a first turn with %i cached tokens", (firstCachedInputTokens) => {
    expect(
      deriveCacheOutcome({
        ...input,
        turn: {
          ...input.turn,
          tokenUsage: { ...input.turn.tokenUsage, firstCachedInputTokens },
        },
        previous: undefined,
        previousModel: null,
      }),
    ).toEqual({
      runId: input.runId,
      provider: input.provider,
      cachedShare: firstCachedInputTokens / 100,
      firstTurn: true,
      idleMs: null,
    });
  });

  it("uses explicit expiry ahead of the estimated lifetime", () => {
    expect(
      deriveCacheOutcome({
        ...input,
        previous: {
          ...previous,
          tokenUsage: {
            ...previous.tokenUsage,
            promptCacheExpiresAt: DateTime.formatIso(earlier(14)),
          },
        },
      }),
    ).toMatchObject({
      cachedShare: 0.2,
      firstTurn: false,
      missReason: "expired",
      msBeforeExpiry: -14 * minute,
    });
  });

  it("estimates expiry from the previous report when necessary", () => {
    expect(
      deriveCacheOutcome({
        ...input,
        previous: {
          ...previous,
          tokenUsage: { ...previous.tokenUsage, promptCacheTtlMs: 5 * minute },
        },
      }),
    ).toMatchObject({ missReason: "expired", msBeforeExpiry: -45 * minute });
  });

  it("detects a model switch from the reported root models", () => {
    expect(
      deriveCacheOutcome({
        ...input,
        turn: { ...input.turn, model: "opus" },
      })?.missReason,
    ).toBe("model_switched");
  });

  it("detects a compaction between requests", () => {
    expect(deriveCacheOutcome({ ...input, compacted: true })?.missReason).toBe("compacted");
  });

  it("keeps the elapsed idle time and remaining lifetime for a warm return", () => {
    expect(
      deriveCacheOutcome({
        ...input,
        turn: {
          ...input.turn,
          tokenUsage: { ...input.turn.tokenUsage, firstCachedInputTokens: 96 },
        },
      }),
    ).toMatchObject({ cachedShare: 0.96, idleMs: 50 * minute, msBeforeExpiry: 10 * minute });
  });

  it("omits providers outside the supported drivers and turns without first-request counters", () => {
    expect(deriveCacheOutcome({ ...input, provider: "cursor" })).toBeUndefined();
    expect(
      deriveCacheOutcome({
        ...input,
        turn: { ...input.turn, tokenUsage: previous.tokenUsage },
      }),
    ).toBeUndefined();
  });
});
