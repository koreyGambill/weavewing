import { describe, expect, it } from "vite-plus/test";
import {
  claudeLedgerDelta,
  claudeModelLedger,
  claudeResumedLedgerBaseline,
  nextClaudeModelLedger,
  normalizeClaudeTurnTokenUsage,
} from "./ClaudeTurnTokenUsage.ts";
import {
  accumulateCodexTurnTokenUsage,
  completeCodexTurnTokenUsage,
  getCodexTurnAccumulator,
  makeCodexTurnTokenUsageState,
} from "./CodexTurnTokenUsage.ts";

import { turnUsage } from "../scheduledTasks/RunHistory.ts";
import { parseRateTable, priceUsage } from "../usage/usagePricing.ts";

const breakdown = (input: number, cached: number, output: number) => ({
  totalTokens: input + output,
  inputTokens: input,
  cachedInputTokens: cached,
  outputTokens: output,
  reasoningOutputTokens: 0,
});
const update = (total: ReturnType<typeof breakdown>, last = total) => ({
  total,
  last,
  modelContextWindow: 200_000,
});

describe("billable native turn usage", () => {
  it("adds each Codex response once and excludes the prior resumed history", () => {
    const state = makeCodexTurnTokenUsageState();
    state.activeTurnId = "turn";
    const first = update(breakdown(1010, 505, 102), breakdown(10, 5, 2));
    accumulateCodexTurnTokenUsage(state, "turn", first);
    accumulateCodexTurnTokenUsage(state, "turn", first);
    accumulateCodexTurnTokenUsage(
      state,
      "turn",
      update(breakdown(1030, 515, 108), breakdown(20, 10, 6)),
    );
    expect(completeCodexTurnTokenUsage(state, "turn", true)).toEqual({
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: false,
      inputTokens: 30,
      cachedInputTokens: 15,
      outputTokens: 8,
      reasoningTokens: 0,
      longPrompts: {
        thresholdTokens: 272_000,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
        outputTokens: 0,
      },
    });
  });

  it("bills the long-prompt rate for single requests above its size, not for a turn's sum", () => {
    const rates = parseRateTable({
      "gpt-long": {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 2e-7,
        input_cost_per_token_above_272k_tokens: 4e-6,
        output_cost_per_token_above_272k_tokens: 1.5e-5,
        cache_read_input_token_cost_above_272k_tokens: 4e-7,
      },
    });
    const costOf = (requests: ReadonlyArray<ReturnType<typeof breakdown>>) => {
      const state = makeCodexTurnTokenUsageState();
      state.activeTurnId = "turn";
      let total = breakdown(0, 0, 0);
      for (const request of requests) {
        total = breakdown(
          total.inputTokens + request.inputTokens,
          total.cachedInputTokens + request.cachedInputTokens,
          total.outputTokens + request.outputTokens,
        );
        accumulateCodexTurnTokenUsage(state, "turn", update(total, request));
      }
      const usage = completeCodexTurnTokenUsage(state, "turn", true);
      const { longPrompts: _sizes, ...sumOnly } = usage;
      const price = (stored: typeof usage) =>
        priceUsage(rates, turnUsage(stored, "gpt-long", null)!.record!).costUsd;
      return { cost: price(usage), withoutSizes: price(sumOnly as typeof usage) };
    };
    const short = breakdown(100_000, 80_000, 1_000);
    const long = breakdown(300_000, 200_000, 1_000);
    const shortCost = 20_000 * 2e-6 + 80_000 * 2e-7 + 1_000 * 1e-5;
    const longCost = 100_000 * 4e-6 + 200_000 * 4e-7 + 1_000 * 1.5e-5;

    const many = costOf(Array.from({ length: 10 }, () => short));
    expect(many.cost).toBeCloseTo(10 * shortCost, 9);
    // An older turn without request sizes keeps the price of its sum.
    expect(many.withoutSizes).toBeCloseTo(200_000 * 4e-6 + 800_000 * 4e-7 + 10_000 * 1.5e-5, 9);
    expect(costOf([short, long, short]).cost).toBeCloseTo(2 * shortCost + longCost, 9);
  });

  it("states no long-prompt cache writes once the turn's own count is unknown", () => {
    const state = makeCodexTurnTokenUsageState();
    state.activeTurnId = "turn";
    const written = { ...breakdown(300_000, 0, 0), cacheWriteInputTokens: 100_000 };
    accumulateCodexTurnTokenUsage(state, "turn", update(written));
    // A later update leaves the count out, so the writes are priced as plain input.
    accumulateCodexTurnTokenUsage(
      state,
      "turn",
      update(breakdown(301_000, 0, 0), breakdown(1_000, 0, 0)),
    );
    const usage = completeCodexTurnTokenUsage(state, "turn", true);
    const rates = parseRateTable({
      "gpt-long": {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 1e-5,
        cache_creation_input_token_cost: 3e-6,
        input_cost_per_token_above_272k_tokens: 4e-6,
        cache_creation_input_token_cost_above_272k_tokens: 5e-6,
      },
    });
    expect(priceUsage(rates, turnUsage(usage, "gpt-long", null)!.record!).costUsd).toBeCloseTo(
      300_000 * 4e-6 + 1_000 * 2e-6,
      9,
    );
  });

  it("keeps previous responses when compaction resets Codex cumulative counters", () => {
    const state = makeCodexTurnTokenUsageState();
    state.activeTurnId = "turn";
    accumulateCodexTurnTokenUsage(state, "turn", update(breakdown(100, 40, 20)));
    accumulateCodexTurnTokenUsage(state, "turn", update(breakdown(20, 5, 3)));
    getCodexTurnAccumulator(state, "turn").hasSubagents = true;
    expect(completeCodexTurnTokenUsage(state, "turn", false)).toMatchObject({
      usageStatus: "partial",
      hasSubagents: true,
      inputTokens: 120,
      cachedInputTokens: 45,
      outputTokens: 23,
    });
  });

  it("does not bill late Codex updates against the next active turn", () => {
    const state = makeCodexTurnTokenUsageState();
    state.activeTurnId = "next";
    accumulateCodexTurnTokenUsage(state, "previous", update(breakdown(100, 10, 20)));
    accumulateCodexTurnTokenUsage(
      state,
      "next",
      update(breakdown(104, 12, 21), breakdown(4, 2, 1)),
    );
    expect(completeCodexTurnTokenUsage(state, "next", true)).toMatchObject({
      inputTokens: 4,
      outputTokens: 1,
    });
    expect(completeCodexTurnTokenUsage(state, "missing", false).usageStatus).toBe("unavailable");
  });

  it("counts Claude cached input inside total input and bounds thinking output", () => {
    expect(
      normalizeClaudeTurnTokenUsage(
        {
          subtype: "success",
          usage: {
            input_tokens: 100,
            cache_read_input_tokens: 40,
            cache_creation_input_tokens: 10,
            output_tokens: 20,
            output_tokens_details: { thinking_tokens: 25 },
          },
        },
        true,
        "completed",
      ),
    ).toEqual({
      usageStatus: "complete",
      usageScope: "main_agent",
      hasSubagents: true,
      inputTokens: 150,
      cachedInputTokens: 40,
      cacheCreationTokens: 10,
      outputTokens: 20,
      reasoningTokens: 20,
    });
  });

  it("does not turn a zeroed Claude crash result into a measured zero-cost turn", () => {
    expect(
      normalizeClaudeTurnTokenUsage(
        {
          subtype: "error_during_execution",
          usage: {
            input_tokens: 0,
            output_tokens: 0,
          },
        },
        false,
        "failed",
      ).usageStatus,
    ).toBe("unavailable");
    expect(
      normalizeClaudeTurnTokenUsage(
        {
          subtype: "success",
          usage: {
            input_tokens: 4,
            output_tokens: 2,
          },
        },
        false,
        "interrupted",
      ),
    ).toMatchObject({ usageStatus: "partial", inputTokens: 4, outputTokens: 2 });
  });

  it.each(["failed", "interrupted", "completed"] as const)(
    "retains measured Claude steering usage as partial after %s without final usage",
    (status) => {
      expect(
        normalizeClaudeTurnTokenUsage(
          status === "completed" ? { subtype: "success" } : undefined,
          true,
          status,
          [
            { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 20 },
            { input_tokens: 5, cache_read_input_tokens: 2, output_tokens: 3 },
          ],
        ),
      ).toEqual({
        usageStatus: "partial",
        usageScope: "main_agent",
        hasSubagents: true,
        inputTokens: 147,
        cachedInputTokens: 42,
        outputTokens: 23,
      });
    },
  );

  it.each([undefined, null, {}])(
    "keeps unavailable Claude usage unavailable without measured segments (%s)",
    (usage) => {
      expect(
        normalizeClaudeTurnTokenUsage({ subtype: "success", usage }, false, "completed")
          .usageStatus,
      ).toBe("unavailable");
    },
  );

  it("retains measured thinking tokens without a final result", () => {
    expect(
      normalizeClaudeTurnTokenUsage(undefined, false, "failed", [
        { input_tokens: 4, output_tokens: 3, output_tokens_details: { thinking_tokens: 2 } },
      ]),
    ).toMatchObject({
      usageStatus: "partial",
      inputTokens: 4,
      outputTokens: 3,
      reasoningTokens: 2,
    });
  });

  it.each([undefined, null])(
    "retains earlier cache counts when a steering segment reports %s",
    (cache) => {
      expect(
        normalizeClaudeTurnTokenUsage(undefined, false, "failed", [
          { input_tokens: 100, cache_read_input_tokens: 40, output_tokens: 20 },
          { input_tokens: 5, cache_read_input_tokens: cache, output_tokens: 3 },
        ]),
      ).toMatchObject({
        usageStatus: "partial",
        inputTokens: 145,
        cachedInputTokens: 40,
        outputTokens: 23,
      });
    },
  );

  it.each(["cache_read_input_tokens", "cache_creation_input_tokens"])(
    "keeps Claude usage partial when the final %s is invalid",
    (field) => {
      expect(
        normalizeClaudeTurnTokenUsage(
          { subtype: "success", usage: { input_tokens: 5, output_tokens: 3, [field]: -1 } },
          false,
          "completed",
          [{ input_tokens: 100, output_tokens: 20, [field]: 40 }],
        ),
      ).toMatchObject({ usageStatus: "partial", inputTokens: 145, outputTokens: 23 });
    },
  );

  it("measures Claude ledger growth only from a known, nondecreasing baseline", () => {
    const ledger = (output: number) =>
      claudeModelLedger({ "claude-sonnet-4-6": { inputTokens: 100, outputTokens: output } });
    expect(claudeLedgerDelta(ledger(10), ledger(25))).toEqual({ inputTokens: 0, outputTokens: 15 });
    expect(claudeLedgerDelta(ledger(25), ledger(10))).toBeUndefined();
    expect(claudeLedgerDelta(undefined, ledger(10))).toBeUndefined();
    expect(claudeModelLedger({})).toBeUndefined();
  });

  it("finds what a resumed process counts from", () => {
    const ledger = (input: number, output: number, costUSD: number) =>
      claudeModelLedger({ sonnet: { inputTokens: input, outputTokens: output, costUSD } });
    const usage = { input_tokens: 5, cache_read_input_tokens: 95, output_tokens: 10 };
    const kept = ledger(90, 8, 2);
    const numbered = { usage, result_index: 0 };
    expect(claudeResumedLedgerBaseline(kept, ledger(190, 18, 2.5), numbered)).toBe(kept);
    expect(claudeResumedLedgerBaseline(undefined, ledger(190, 18, 2.5), numbered)).toBeUndefined();
    // An older version starts at zero, and its helper calls hide that.
    expect(claudeResumedLedgerBaseline(kept, ledger(600, 60, 6), { usage })).toBeUndefined();
    const own = ledger(100, 10, 0.5);
    for (const result of [numbered, { usage }]) {
      const baseline = claudeResumedLedgerBaseline(kept, own, result);
      const growth = claudeLedgerDelta(baseline, own);
      expect(growth).toEqual({ inputTokens: 100, outputTokens: 10, costUsd: 0.5 });
      // The next turn keeps its cost, although the session's total went down here.
      expect(nextClaudeModelLedger(baseline, own, growth)).toBe(own);
    }
  });

  it("measures Claude's reported cost as ledger growth, unknown when a model reports none", () => {
    const ledger = (sonnetCost: number, haikuCost?: number) =>
      claudeModelLedger({
        "claude-sonnet-4-6": { inputTokens: 100, outputTokens: 10, costUSD: sonnetCost },
        "claude-haiku-4-5": { inputTokens: 50, outputTokens: 5, costUSD: haikuCost },
      });
    expect(claudeLedgerDelta(new Map(), ledger(0.04, 0.01))?.costUsd).toBeCloseTo(0.05);
    expect(claudeLedgerDelta(ledger(0.04, 0.01), ledger(0.07, 0.02))?.costUsd).toBeCloseTo(0.04);
    expect(claudeLedgerDelta(ledger(0.04, 0.01), ledger(0.07))?.costUsd).toBeUndefined();
    expect(claudeLedgerDelta(ledger(0.04, 0.01), ledger(0.03, 0.01))?.costUsd).toBeUndefined();
  });

  it("treats a model with token growth and zero reported cost as unpriced, not zero dollars", () => {
    const first = claudeModelLedger({
      "claude-sonnet-4-6": { inputTokens: 100, outputTokens: 10, costUSD: 0.04 },
      "claude-haiku-4-5": { inputTokens: 50, outputTokens: 5, costUSD: 0.01 },
    });
    const unpricedModel = claudeModelLedger({
      "gateway-model": { inputTokens: 100, outputTokens: 10, costUSD: 0 },
    });
    expect(claudeLedgerDelta(new Map(), unpricedModel)?.costUsd).toBeUndefined();

    // An unchanged model from an earlier turn has zero growth and does not invalidate the turn.
    const nextSonnetOnly = claudeModelLedger({
      "claude-sonnet-4-6": { inputTokens: 200, outputTokens: 20, costUSD: 0.07 },
      "claude-haiku-4-5": { inputTokens: 50, outputTokens: 5, costUSD: 0.01 },
    });
    expect(claudeLedgerDelta(first, nextSonnetOnly)?.costUsd).toBeCloseTo(0.03);

    // A model whose cost went backwards cannot anchor the following turn.
    const dipped = claudeModelLedger({
      "claude-sonnet-4-6": { inputTokens: 200, outputTokens: 20, costUSD: 0.03 },
      "claude-haiku-4-5": { inputTokens: 50, outputTokens: 5, costUSD: 0.01 },
    });
    const dippedGrowth = claudeLedgerDelta(first, dipped);
    expect(dippedGrowth?.costUsd).toBeUndefined();
    const afterDip = nextClaudeModelLedger(first, dipped, dippedGrowth);
    const recovered = claudeModelLedger({
      "claude-sonnet-4-6": { inputTokens: 300, outputTokens: 30, costUSD: 0.06 },
      "claude-haiku-4-5": { inputTokens: 50, outputTokens: 5, costUSD: 0.01 },
    });
    const recoveryGrowth = claudeLedgerDelta(afterDip, recovered);
    expect(recoveryGrowth?.costUsd).toBeUndefined();
    const reanchored = nextClaudeModelLedger(afterDip, recovered, recoveryGrowth);
    const steady = claudeModelLedger({
      "claude-sonnet-4-6": { inputTokens: 400, outputTokens: 40, costUSD: 0.09 },
      "claude-haiku-4-5": { inputTokens: 50, outputTokens: 5, costUSD: 0.01 },
    });
    expect(claudeLedgerDelta(reanchored, steady)?.costUsd).toBeCloseTo(0.03);

    expect(
      normalizeClaudeTurnTokenUsage(
        { subtype: "success", usage: { input_tokens: 0, output_tokens: 0 } },
        false,
        "completed",
        [],
        { ledger: { inputTokens: 0, outputTokens: 0, costUsd: 0 } },
      ),
    ).not.toHaveProperty("reportedCostUsd");
  });

  it("stores the turn's ledger cost on every usage status", () => {
    const ledger = { inputTokens: 0, outputTokens: 0, costUsd: 0.25 };
    expect(
      normalizeClaudeTurnTokenUsage(
        { subtype: "success", usage: { input_tokens: 5, output_tokens: 3 } },
        false,
        "completed",
        [],
        { ledger: { ...ledger, inputTokens: 5, outputTokens: 3 } },
      ),
    ).toMatchObject({ usageStatus: "complete", reportedCostUsd: 0.25 });
    // Growth below the turn's own tokens comes from a wrong baseline, so its cost is wrong too.
    expect(
      normalizeClaudeTurnTokenUsage(
        { subtype: "success", usage: { input_tokens: 5, output_tokens: 3 } },
        false,
        "completed",
        [],
        { ledger: { ...ledger, inputTokens: 4, outputTokens: 3 } },
      ),
    ).not.toHaveProperty("reportedCostUsd");
    expect(normalizeClaudeTurnTokenUsage(undefined, false, "failed", [], { ledger })).toMatchObject(
      { usageStatus: "unavailable", reportedCostUsd: 0.25 },
    );
    expect(
      normalizeClaudeTurnTokenUsage(
        { subtype: "success", usage: { input_tokens: 5, output_tokens: 3 } },
        false,
        "completed",
      ),
    ).not.toHaveProperty("reportedCostUsd");
  });

  it("adds Claude steering segments to the final measured result once", () => {
    expect(
      normalizeClaudeTurnTokenUsage(
        { subtype: "success", usage: { input_tokens: 5, output_tokens: 3 } },
        false,
        "completed",
        [{ input_tokens: 4, output_tokens: 2 }],
      ),
    ).toMatchObject({ usageStatus: "complete", inputTokens: 9, outputTokens: 5 });
  });
});
