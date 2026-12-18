import { RunId } from "@weave/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { deriveCacheOutcome } from "./cacheOutcome.ts";

const minute = 60_000;
const startedAt = DateTime.makeUnsafe("2026-12-18T18:00:00.000Z");
const earlier = (minutes: number) => DateTime.subtract(startedAt, { minutes });

const previous = {
  reportedModel: "sonnet",
  selectedModel: "sonnet",
  completedAt: DateTime.toEpochMillis(earlier(50)),
  sameProviderThread: true,
  expiresAt: null,
  usageUpdatedAt: DateTime.formatIso(earlier(50)),
  ttlMs: 60 * minute,
};
const input = {
  runId: RunId.make("cache-round"),
  provider: "claudeAgent",
  reportedModel: null,
  selectedModel: "sonnet",
  startedAt: DateTime.toEpochMillis(startedAt),
  firstInputTokens: 100,
  firstCachedInputTokens: 20,
  previous,
  compacted: false,
};
describe("deriveCacheOutcome", () => {
  it.each([0, 50, 84])("scores a first turn with %i cached tokens", (firstCachedInputTokens) => {
    expect(
      deriveCacheOutcome({
        ...input,
        firstCachedInputTokens,
        previous: null,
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
          expiresAt: DateTime.formatIso(earlier(14)),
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
          ttlMs: 5 * minute,
        },
      }),
    ).toMatchObject({ missReason: "expired", msBeforeExpiry: -45 * minute });
  });

  it("detects a model switch from the reported root models", () => {
    expect(
      deriveCacheOutcome({
        ...input,
        reportedModel: "opus",
      })?.missReason,
    ).toBe("model_switched");
  });

  it("marks provider thread switches and ignores the prior thread's expiry", () => {
    const prior = {
      ...previous,
      sameProviderThread: false,
      expiresAt: DateTime.formatIso(earlier(14)),
    };
    expect(deriveCacheOutcome({ ...input, previous: prior })).toEqual({
      runId: input.runId,
      provider: input.provider,
      cachedShare: 0.2,
      firstTurn: false,
      idleMs: 50 * minute,
      providerThreadChanged: true,
      missReason: "model_switched",
    });
  });

  it("detects a compaction between requests", () => {
    expect(deriveCacheOutcome({ ...input, compacted: true })?.missReason).toBe("compacted");
  });

  it("keeps the elapsed idle time and remaining lifetime for a warm return", () => {
    expect(
      deriveCacheOutcome({
        ...input,
        firstCachedInputTokens: 96,
      }),
    ).toMatchObject({ cachedShare: 0.96, idleMs: 50 * minute, msBeforeExpiry: 10 * minute });
  });

  it("omits providers outside the supported drivers and turns without first-request counters", () => {
    expect(deriveCacheOutcome({ ...input, provider: "cursor" })).toBeUndefined();
    expect(
      deriveCacheOutcome({
        ...input,
        firstCachedInputTokens: null,
      }),
    ).toBeUndefined();
  });
});
