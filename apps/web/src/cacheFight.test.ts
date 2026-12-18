import { RunId, type OrchestrationV2CacheOutcome } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { cacheFightPresentation } from "./cacheFight";

const minute = 60_000;
const laterTurn = {
  runId: RunId.make("run"),
  provider: "codex",
  firstTurn: false,
  cachedShare: 0.5,
  idleMs: null,
} satisfies OrchestrationV2CacheOutcome;

describe("cacheFightPresentation", () => {
  it("shows the first fight for either winner and awards the tie to the user", () => {
    expect(cacheFightPresentation({ ...laterTurn, firstTurn: true })).toMatchObject({
      userWon: true,
      title: "You win the cache",
    });
    expect(
      cacheFightPresentation({
        ...laterTurn,
        firstTurn: true,
        cachedShare: 0,
        provider: "antigravity",
      }),
    ).toMatchObject({
      userWon: false,
      title: "Antigravity takes the cache",
      detail: "0% cached on the first request · new conversation",
    });
  });

  it("skips routine cache hits and shows warm returns from 50 minutes onward", () => {
    expect(
      cacheFightPresentation({
        ...laterTurn,
        idleMs: 51 * minute,
        providerThreadChanged: true,
      }),
    ).toBeNull();
    expect(cacheFightPresentation({ ...laterTurn, idleMs: 50 * minute - 1 })).toBeNull();
    expect(
      cacheFightPresentation({
        ...laterTurn,
        idleMs: 50 * minute,
        msBeforeExpiry: 4 * minute,
      }),
    ).toMatchObject({
      userWon: true,
      title: "Just in time!",
      detail: "50% cached on the first request · 4m before expiry",
    });
  });

  it.each([
    ["expired", "cache expired 14m before the request"],
    ["model_switched", "model switched"],
    ["compacted", "compacted"],
    [undefined, "cache miss"],
  ] as const)("shows a later miss and explains %s", (missReason, caption) => {
    expect(
      cacheFightPresentation({
        ...laterTurn,
        cachedShare: 0.11,
        ...(missReason === undefined ? {} : { missReason }),
        msBeforeExpiry: -14 * minute,
      }),
    ).toMatchObject({
      userWon: false,
      title: "Codex takes the cache",
      detail: `11% cached on the first request · ${caption}`,
    });
  });
});
