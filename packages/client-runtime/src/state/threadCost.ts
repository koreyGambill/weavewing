import type {
  EnvironmentId,
  ProviderInstanceId,
  ServerProvider,
  ThreadCost,
  ThreadCostInput,
  ThreadId,
} from "@t3tools/contracts";
import { formatTokens } from "@t3tools/shared/usageFormat";
import type { Atom } from "effect/reactivity";

import { revisionedQuery } from "./revisionedQuery";

export interface ThreadApiCost {
  /** Main agent at list price, plus the subagent and compaction estimate. Null when no model has a rate. */
  readonly costUsd: number | null;
  readonly tokens: number;
  readonly unpricedTokens: number;
  readonly otherTokens: number;
  /** Some of the thread ran on an instance that is not billed by API key, and is left out. */
  readonly excludesOtherInstances: boolean;
}

export function isApiKeyInstance(
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "auth">>,
  instanceId: ProviderInstanceId | null,
): boolean {
  return (
    instanceId !== null &&
    providers.some(
      (provider) => provider.instanceId === instanceId && provider.auth.type === "apiKey",
    )
  );
}

/** The thread's cost on API-key instances only, or null before any of them used tokens. */
export function apiKeyThreadCost(
  cost: ThreadCost,
  providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "auth">>,
): ThreadApiCost | null {
  let costUsd = 0;
  let tokens = 0;
  let unpricedTokens = 0;
  let otherTokens = 0;
  let priced = false;
  let excludesOtherInstances = false;
  for (const entry of cost.instances) {
    if (!isApiKeyInstance(providers, entry.providerInstanceId)) {
      excludesOtherInstances = true;
      continue;
    }
    tokens += entry.tokens;
    unpricedTokens += entry.unpricedTokens;
    otherTokens += entry.otherTokens;
    if (entry.costUsd !== null) {
      priced = true;
      costUsd += entry.costUsd;
    }
    if (entry.otherCostUsdEstimate !== null) {
      priced = true;
      costUsd += entry.otherCostUsdEstimate;
    }
  }
  if (tokens + otherTokens === 0) return null;
  return {
    costUsd: priced ? costUsd : null,
    tokens,
    unpricedTokens,
    otherTokens,
    excludesOtherInstances,
  };
}

/**
 * The thread-cost query to read, or null when the thread's provider is not billed by API key.
 * `settledAt` changes when a turn's usage settles and refetches; undefined (mid-turn) keeps the
 * last answer.
 */
export function threadApiCostQuery<A>(
  threadCost: (key: {
    readonly environmentId: EnvironmentId;
    readonly input: ThreadCostInput;
  }) => Atom.Atom<A>,
  input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId | null;
    readonly providerInstanceId: ProviderInstanceId | null;
    readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "auth">>;
    readonly settledAt: string | null | undefined;
  },
): Atom.Atom<A> | null {
  if (input.threadId === null || !isApiKeyInstance(input.providers, input.providerInstanceId)) {
    return null;
  }
  return revisionedQuery(
    threadCost({ environmentId: input.environmentId, input: { threadId: input.threadId } }),
    input.settledAt,
  );
}

/** What qualifies the amount: it is estimated, and which work is estimated or left out. */
export function threadCostNotes(cost: ThreadApiCost): ReadonlyArray<string> {
  const notes = [
    `Estimated at list price from ${formatTokens(cost.tokens + cost.otherTokens)} reported tokens. Your bill may differ.`,
  ];
  if (cost.otherTokens > 0) {
    notes.push(
      `Subagents and compaction (${formatTokens(cost.otherTokens)} tokens) are estimated.`,
    );
  }
  if (cost.unpricedTokens > 0 && cost.costUsd !== null) {
    notes.push(`${formatTokens(cost.unpricedTokens)} tokens have no list price and are left out.`);
  }
  if (cost.excludesOtherInstances) notes.push("Turns on subscription providers are left out.");
  return notes;
}
