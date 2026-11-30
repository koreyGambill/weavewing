import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderThreadId,
  ProviderTurnId,
  ThreadId,
  type ThreadCostEntry,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import {
  apiKeyThreadCost,
  threadApiCostQuery,
  threadCostLedgerRevision,
  threadCostNotes,
} from "./threadCost.ts";

const providers = [
  {
    instanceId: ProviderInstanceId.make("claudeApi"),
    auth: { status: "authenticated", type: "apiKey" },
  },
  {
    instanceId: ProviderInstanceId.make("codex"),
    auth: { status: "authenticated", type: "chatgpt" },
  },
] as const;

const entry = (instance: string, overrides: Partial<ThreadCostEntry> = {}): ThreadCostEntry => ({
  providerInstanceId: ProviderInstanceId.make(instance),
  tokens: 100,
  costUsd: 1,
  unpricedTokens: 0,
  otherTokens: 0,
  otherCostUsdEstimate: null,
  ...overrides,
});

describe("apiKeyThreadCost", () => {
  it("counts only API-key instances and adds the subagent estimate", () => {
    expect(
      apiKeyThreadCost(
        {
          instances: [
            entry("claudeApi", { otherTokens: 50, otherCostUsdEstimate: 0.5 }),
            entry("codex", { costUsd: 9 }),
          ],
        },
        providers,
      ),
    ).toEqual({
      costUsd: 1.5,
      tokens: 100,
      unpricedTokens: 0,
      otherTokens: 50,
      excludesOtherInstances: true,
    });
  });

  it("keeps an unpriced API-key thread visible without a price", () => {
    expect(
      apiKeyThreadCost(
        { instances: [entry("claudeApi", { costUsd: null, unpricedTokens: 100 })] },
        providers,
      )?.costUsd,
    ).toBeNull();
  });

  it("has nothing to show without API-key usage", () => {
    expect(apiKeyThreadCost({ instances: [entry("codex")] }, providers)).toBeNull();
  });
});

describe("threadCostNotes", () => {
  it("qualifies the total when some work has no known rate", () => {
    const cost = apiKeyThreadCost(
      {
        instances: [
          entry("claudeApi", {
            costUsd: 1.5,
            tokens: 1_000,
            unpricedTokens: 200,
            otherTokens: 500,
            otherCostUsdEstimate: null,
          }),
          entry("codex"),
        ],
      },
      providers,
    );
    expect(cost === null ? [] : threadCostNotes(cost)).toEqual([
      "Estimated at list price for usage with known rates. Your bill may differ.",
      "Subagent and compaction costs are included when a rate is available.",
      "200 tokens have no list price and are left out.",
      "Turns on subscription providers are left out.",
    ]);
  });

  it("leaves the unpriced note to the missing-price message when nothing has a price", () => {
    expect(
      threadCostNotes({
        costUsd: null,
        tokens: 100,
        unpricedTokens: 100,
        otherTokens: 0,
        excludesOtherInstances: false,
      }),
    ).toEqual([]);
  });
});

describe("threadApiCostQuery", () => {
  function setup() {
    let fetches = 0;
    const query = Atom.make(() => {
      fetches += 1;
      return fetches;
    }).pipe(Atom.keepAlive);
    const registry = AtomRegistry.make();
    const read = (providerInstanceId: string, revision: string | null | undefined) => {
      const atom = threadApiCostQuery(() => query, {
        environmentId: EnvironmentId.make("env"),
        threadId: ThreadId.make("thread"),
        providerInstanceId: ProviderInstanceId.make(providerInstanceId),
        providers,
        revision,
      });
      return atom === null ? null : registry.get(atom);
    };
    return { read, fetches: () => fetches };
  }

  it("never asks for a thread on a subscription provider", () => {
    const { read, fetches } = setup();
    expect(read("codex", null)).toBeNull();
    expect(fetches()).toBe(0);
  });

  it("keeps the last answer mid-turn and refetches when the ledger changes without a context report", async () => {
    const { read, fetches } = setup();
    const turn = {
      id: ProviderTurnId.make("turn-1"),
      providerThreadId: ProviderThreadId.make("provider-thread"),
      turnTokenUsage: {
        usageScope: "main_agent",
        usageStatus: "complete",
        inputTokens: 100,
        outputTokens: 50,
        hasSubagents: false,
      },
    } as const;
    const revised = {
      ...turn,
      turnTokenUsage: { ...turn.turnTokenUsage, outputTokens: 75 },
    };
    expect(read("claudeApi", threadCostLedgerRevision([turn]))).toBe(1);
    expect(read("claudeApi", undefined)).toBe(1);
    await Promise.resolve();
    expect(fetches()).toBe(1);
    read("claudeApi", threadCostLedgerRevision([revised]));
    await Promise.resolve();
    expect(read("claudeApi", threadCostLedgerRevision([revised]))).toBe(2);
  });
});
