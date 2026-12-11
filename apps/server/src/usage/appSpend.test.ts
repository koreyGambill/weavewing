import { assert, it } from "@effect/vitest";
import { type AppSpendInput, UsageDay } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { readAppSpend } from "./appSpend.ts";
import { parseRateTable, priceUsage } from "./usagePricing.ts";
import * as UsageService from "./UsageService.ts";

// $1 per thousand output tokens for the one model with a rate.
const rates = parseRateTable({
  "claude-sonnet-4-6": {
    litellm_provider: "anthropic",
    input_cost_per_token: 0,
    output_cost_per_token: 0.001,
  },
});
const usage = Layer.mock(UsageService.UsageService)({
  priceRecords: (records) => {
    const priced = records
      .map((record) => priceUsage(rates, record))
      .filter((cost) => cost.costSource !== "unpriced");
    return Effect.succeed(
      priced.length === 0 ? null : priced.reduce((sum, cost) => sum + cost.costUsd, 0),
    );
  },
});

const window = (input: Partial<AppSpendInput>): AppSpendInput => ({
  sinceDay: UsageDay.make("2026-12-01"),
  untilDay: UsageDay.make("2026-12-02"),
  timeZone: "America/Denver",
  ...input,
});

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const providerThread = (id: string, driver: string) =>
    sql`INSERT INTO orchestration_v2_projection_provider_threads
      (provider_thread_id, thread_id, provider, provider_instance_id, status, updated_at, payload_json)
      VALUES (${id}, 'thread:spend', ${driver}, ${driver}, 'idle', '2026-01-01T00:00:00Z', '{}')`;
  yield* providerThread("pt:claude", "claudeAgent");
  yield* providerThread("pt:codex", "codex");
  yield* providerThread("pt:agy", "antigravity");
  let ordinal = 0;
  const turn = (providerThreadId: string, completedAt: string, usage: object) => {
    ordinal += 1;
    return sql`INSERT INTO orchestration_v2_projection_provider_turns
      (provider_turn_id, thread_id, provider_thread_id, node_id, ordinal, status, completed_at, payload_json)
      VALUES (${`turn:${ordinal}`}, 'thread:spend', ${providerThreadId}, 'node:root', ${ordinal},
        'completed', ${completedAt}, ${JSON.stringify({ turnTokenUsage: usage })})`;
  };
  const usageRow = (input: number, output: number, extra: object = {}) => ({
    usageScope: "main_agent",
    usageStatus: "complete",
    hasSubagents: false,
    inputTokens: input,
    outputTokens: output,
    ...extra,
  });
  // Written before turns stored a reported cost: priced from tokens.
  yield* turn(
    "pt:claude",
    "2026-12-01T18:00:00.000Z",
    usageRow(1_000, 2_000, { models: ["claude-sonnet-4-6"] }),
  );
  // The reported cost covers an unknown model and the subagent tokens too.
  yield* turn(
    "pt:claude",
    "2026-12-01T19:00:00.000Z",
    usageRow(10, 20, {
      models: ["claude-next"],
      otherUsage: { inputTokens: 100, outputTokens: 200 },
      reportedCostUsd: 0.4,
    }),
  );
  // 03:00 UTC on the 3rd is still the 2nd in Denver.
  yield* turn(
    "pt:claude",
    "2026-12-03T03:00:00.000Z",
    usageRow(0, 3_000, { models: ["claude-sonnet-4-6"] }),
  );
  yield* turn(
    "pt:claude",
    "2026-12-03T08:00:00.000Z",
    usageRow(0, 9_000, { models: ["claude-sonnet-4-6"] }),
  );
  yield* turn(
    "pt:claude",
    "2026-12-01T20:00:00.000Z",
    usageRow(5, 5, { models: ["claude-sonnet-4-6"], localCommand: true }),
  );
  yield* turn("pt:codex", "2026-12-01T18:00:00.000Z", usageRow(7, 8, { models: ["gpt-unpriced"] }));
  // Antigravity turns carry no model id, so they cannot be priced.
  yield* turn("pt:agy", "2026-12-02T18:00:00.000Z", usageRow(30, 10));
});

const layer = Layer.merge(SqlitePersistence.layerMemory, usage);

it.effect("prices each provider's turns per day, preferring a reported cost", () =>
  Effect.gen(function* () {
    yield* seed;
    const spend = yield* readAppSpend(window({}));

    assert.deepStrictEqual(
      spend.days.map((day) => ({ ...day })),
      [
        {
          provider: "claude",
          day: UsageDay.make("2026-12-01"),
          costUsd: 2.4,
          tokens: 3_000 + 30 + 300,
          unpricedTokens: 0,
        },
        {
          provider: "codex",
          day: UsageDay.make("2026-12-01"),
          costUsd: null,
          tokens: 15,
          unpricedTokens: 15,
        },
        {
          provider: "antigravity",
          day: UsageDay.make("2026-12-02"),
          costUsd: null,
          tokens: 40,
          unpricedTokens: 40,
        },
        {
          provider: "claude",
          day: UsageDay.make("2026-12-02"),
          costUsd: 3,
          tokens: 3_000,
          unpricedTokens: 0,
        },
      ],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("limits an hourly window to turns completed inside it", () =>
  Effect.gen(function* () {
    yield* seed;
    const spend = yield* readAppSpend(
      window({
        sinceTime: "2026-12-01T18:30:00.000Z",
        untilTime: "2026-12-01T19:30:00.000Z",
      }),
    );

    assert.deepStrictEqual(
      spend.days.map(({ provider, costUsd }) => ({ provider, costUsd })),
      [{ provider: "claude", costUsd: 0.4 }],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("rejects a window that ends before it starts", () =>
  Effect.gen(function* () {
    const error = yield* readAppSpend(
      window({ sinceDay: UsageDay.make("2026-12-03"), untilDay: UsageDay.make("2026-12-01") }),
    ).pipe(Effect.flip);

    assert.strictEqual(error.reason, "invalidWindow");
  }).pipe(Effect.provide(layer)),
);
