import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ThreadCostEntry,
} from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it } from "vite-plus/test";

import { apiKeyThreadCost, threadApiCostQuery, threadCostNotes } from "./threadCost.ts";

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
  it("says which work is estimated or left out", () => {
    expect(
      threadCostNotes({
        costUsd: 1.5,
        tokens: 1_000,
        unpricedTokens: 200,
        otherTokens: 500,
        excludesOtherInstances: true,
      }),
    ).toEqual([
      "Estimated at list price from 1.50K reported tokens. Your bill may differ.",
      "Subagents and compaction (500 tokens) are estimated.",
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
    ).toEqual(["Estimated at list price from 100 reported tokens. Your bill may differ."]);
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
    const read = (providerInstanceId: string, settledAt: string | null | undefined) => {
      const atom = threadApiCostQuery(() => query, {
        environmentId: EnvironmentId.make("env"),
        threadId: ThreadId.make("thread"),
        providerInstanceId: ProviderInstanceId.make(providerInstanceId),
        providers,
        settledAt,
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

  it("keeps the last answer mid-turn and refetches once the turn settles", async () => {
    const { read, fetches } = setup();
    expect(read("claudeApi", "turn-1")).toBe(1);
    expect(read("claudeApi", undefined)).toBe(1);
    await Promise.resolve();
    expect(fetches()).toBe(1);
    read("claudeApi", "turn-2");
    await Promise.resolve();
    expect(read("claudeApi", "turn-2")).toBe(2);
  });
});
