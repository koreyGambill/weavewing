import type { AppSpend, UsageProviderKind } from "@weave/contracts";
import type { DailyTotals } from "@weave/shared/usageMerge";

import { PROVIDER_ORDER } from "./usageProviders";

export interface AppSpendProviderTotal {
  readonly provider: UsageProviderKind;
  /** Null when none of the provider's turns had a reported cost or a known rate. */
  readonly costUsd: number | null;
  readonly tokens: number;
  readonly unpricedTokens: number;
}

export interface AppSpendTotals {
  readonly providers: readonly AppSpendProviderTotal[];
  readonly daily: readonly DailyTotals[];
}

const SPEND_ORDER: readonly UsageProviderKind[] = [
  "claude",
  ...PROVIDER_ORDER.filter((provider) => provider !== "claude"),
];

/** Sums spend across environments per provider and per day, Claude first. */
export function mergeAppSpend(
  spends: readonly AppSpend[],
  hiddenProviders: ReadonlySet<UsageProviderKind>,
): AppSpendTotals {
  const providers = new Map<
    UsageProviderKind,
    { costUsd: number | null; tokens: number; unpricedTokens: number }
  >();
  const days = new Map<string, Map<UsageProviderKind, { costUsd: number; totalTokens: number }>>();
  for (const spend of spends) {
    for (const entry of spend.days) {
      if (hiddenProviders.has(entry.provider)) continue;
      const total = providers.get(entry.provider) ?? {
        costUsd: null,
        tokens: 0,
        unpricedTokens: 0,
      };
      total.tokens += entry.tokens;
      total.unpricedTokens += entry.unpricedTokens;
      if (entry.costUsd !== null) total.costUsd = (total.costUsd ?? 0) + entry.costUsd;
      providers.set(entry.provider, total);

      const byProvider = days.get(entry.day) ?? new Map();
      const cell = byProvider.get(entry.provider) ?? { costUsd: 0, totalTokens: 0 };
      cell.costUsd += entry.costUsd ?? 0;
      cell.totalTokens += entry.tokens;
      byProvider.set(entry.provider, cell);
      days.set(entry.day, byProvider);
    }
  }
  return {
    providers: SPEND_ORDER.flatMap((provider) => {
      const total = providers.get(provider);
      return total === undefined ? [] : [{ provider, ...total }];
    }),
    daily: [...days.entries()].map(([day, byProvider]) => ({
      day,
      costUsd: [...byProvider.values()].reduce((sum, cell) => sum + cell.costUsd, 0),
      totalTokens: [...byProvider.values()].reduce((sum, cell) => sum + cell.totalTokens, 0),
      byProvider,
    })),
  };
}
