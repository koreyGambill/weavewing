import type { AppSpend, AppSpendDay } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mergeAppSpend } from "./appSpend";

const day = (entry: Omit<AppSpendDay, "day"> & { readonly day: string }) => entry as AppSpendDay;

describe("mergeAppSpend", () => {
  it("sums environments per provider and day with Claude first", () => {
    const first: AppSpend = {
      days: [
        day({ provider: "codex", day: "2026-12-01", costUsd: 2, tokens: 200, unpricedTokens: 0 }),
        day({
          provider: "claude",
          day: "2026-12-01",
          costUsd: 1.5,
          tokens: 100,
          unpricedTokens: 0,
        }),
      ],
    };
    const second: AppSpend = {
      days: [
        day({
          provider: "claude",
          day: "2026-12-01",
          costUsd: 0.5,
          tokens: 50,
          unpricedTokens: 10,
        }),
        day({ provider: "claude", day: "2026-12-02", costUsd: 3, tokens: 300, unpricedTokens: 0 }),
      ],
    };

    const merged = mergeAppSpend([first, second], new Set());

    expect(merged.providers).toEqual([
      { provider: "claude", costUsd: 5, tokens: 450, unpricedTokens: 10 },
      { provider: "codex", costUsd: 2, tokens: 200, unpricedTokens: 0 },
    ]);
    const firstDay = merged.daily.find((entry) => entry.day === "2026-12-01");
    expect(firstDay?.costUsd).toBe(4);
    expect(firstDay?.byProvider.get("claude")).toEqual({ costUsd: 2, totalTokens: 150 });
  });

  it("keeps a provider with no priced turns unpriced instead of zero", () => {
    const merged = mergeAppSpend(
      [
        {
          days: [
            day({
              provider: "antigravity",
              day: "2026-12-01",
              costUsd: null,
              tokens: 40,
              unpricedTokens: 40,
            }),
          ],
        },
      ],
      new Set(),
    );

    expect(merged.providers).toEqual([
      { provider: "antigravity", costUsd: null, tokens: 40, unpricedTokens: 40 },
    ]);
  });

  it("leaves out hidden providers", () => {
    const merged = mergeAppSpend(
      [
        {
          days: [
            day({ provider: "codex", day: "2026-12-01", costUsd: 2, tokens: 2, unpricedTokens: 0 }),
          ],
        },
      ],
      new Set(["codex"]),
    );

    expect(merged).toEqual({ providers: [], daily: [] });
  });
});
