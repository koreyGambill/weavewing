import { assert, it } from "@effect/vitest";
import { RunId, ThreadId, type TurnTokenUsage, UsageDay } from "@weave/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { runUsage } from "../scheduledTasks/RunHistory.ts";
import { readAppSpend } from "./appSpend.ts";
import { ownTurnUsage, readOwnTurnUsage } from "./sessionUsage.ts";
import { readThreadCost } from "./threadCost.ts";
import * as UsageService from "./UsageService.ts";

type Turn = readonly [input: number, output: number, costUsd: number, more?: object | undefined];

const usage = (
  [inputTokens, outputTokens, reportedCostUsd, more]: Turn,
  other = { inputTokens: 0, outputTokens: 0 },
  withoutTotal = false,
): TurnTokenUsage => ({
  usageScope: "main_agent",
  usageStatus: "complete",
  hasSubagents: false,
  inputTokens,
  outputTokens,
  ...(withoutTotal ? {} : { otherUsage: other, reportedCostUsd }),
  ...more,
});
/** A turn as it was stored after a resume: its own use, plus all that the session had used. */
const resumed = (
  [input, output, cost, more]: Turn,
  [totalInput, totalOutput, totalCost]: Turn,
  extra: Turn = [0, 0, 0],
) =>
  usage([input, output, cost + totalCost + extra[2], more], {
    inputTokens: totalInput + extra[0],
    outputTokens: totalOutput + extra[1],
  });
const costs = (
  turns: ReadonlyArray<TurnTokenUsage>,
): ReadonlyArray<readonly [number | string, number]> =>
  ownTurnUsage(turns).map(({ reportedCostUsd, otherUsage }) => [
    reportedCostUsd === undefined ? "from its tokens" : Number(reportedCostUsd.toFixed(6)),
    otherUsage?.inputTokens ?? 0,
  ]);

const FIRST: Turn = [100_000, 1_000, 2];
const NEXT: Turn = [20_000, 100, 0.25];

it.each<[string, ReadonlyArray<TurnTokenUsage>, ReadonlyArray<readonly [number | string, number]>]>(
  [
    [
      "resumed once",
      [usage(FIRST), resumed(NEXT, FIRST)],
      [
        [2, 0],
        [0.25, 0],
      ],
    ],
    [
      "resumed again and again, with a turn in between",
      [
        usage(FIRST),
        resumed(NEXT, FIRST),
        resumed(NEXT, [120_000, 1_100, 2.25]),
        usage(NEXT),
        resumed(NEXT, [160_000, 1_300, 2.75]),
      ],
      [
        [2, 0],
        [0.25, 0],
        [0.25, 0],
        [0.25, 0],
        [0.25, 0],
      ],
    ],
    [
      // The turn that was cut off stored nothing, so its cost shows up here for the first time.
      "resumed after an interrupted turn",
      [
        usage(FIRST),
        { usageScope: "main_agent", usageStatus: "unavailable", hasSubagents: false },
        resumed(NEXT, FIRST, [30_000, 200, 0.5]),
      ],
      [
        [2, 0],
        ["from its tokens", 0],
        [0.75, 30_000],
      ],
    ],
    [
      // A rewound session holds less than Weavewing counted.
      "resumed after a rewind",
      [usage(FIRST), usage(FIRST), resumed(NEXT, FIRST), resumed(NEXT, [120_000, 1_100, 2.25])],
      [
        [2, 0],
        [2, 0],
        ["from its tokens", 0],
        [0.25, 0],
      ],
    ],
    [
      "with a compaction, which is work of its own",
      [
        usage([1_000_000, 9_000, 8]),
        usage([0, 0, 0.5, { localCommand: true }], { inputTokens: 90_000, outputTokens: 2_000 }),
        usage([5_000, 50, 0.6], { inputTokens: 90_000, outputTokens: 2_000 }),
        resumed(NEXT, [1_185_000, 13_050, 9.1]),
      ],
      [
        [8, 0],
        [0.5, 90_000],
        [0.6, 90_000],
        [0.25, 0],
      ],
    ],
    [
      // Far less than Weavewing counted, but far more than a compaction uses.
      "resumed in a long thread whose total was counted too high",
      [
        usage([90_000_000, 90_000, 40]),
        resumed([1_000, 10, 0.1], [9_000_000, 9_000, 4]),
        resumed(NEXT, [9_001_000, 9_010, 4.1]),
      ],
      [
        [40, 0],
        ["from its tokens", 0],
        [0.25, 0],
      ],
    ],
    [
      "that ran subagents",
      [
        usage(FIRST),
        usage([10_000, 100, 9, { hasSubagents: true }], {
          inputTokens: 900_000,
          outputTokens: 7_000,
        }),
        resumed(NEXT, [1_010_000, 8_100, 11]),
      ],
      [
        [2, 0],
        [9, 900_000],
        [0.25, 0],
      ],
    ],
    [
      "resumed when no cost was stored yet",
      [
        { ...usage(FIRST), reportedCostUsd: undefined },
        { ...resumed(NEXT, FIRST), reportedCostUsd: undefined },
        // Its tokens are known by the difference, its cost only from here on.
        resumed(NEXT, [120_000, 1_100, 2.25]),
        resumed(NEXT, [140_000, 1_200, 2.5]),
      ],
      [
        ["from its tokens", 0],
        ["from its tokens", 0],
        ["from its tokens", 0],
        [0.25, 0],
      ],
    ],
    [
      "resumed after turns without a total on record",
      [
        usage([3_000_000, 1_000, 0], undefined, true),
        resumed(NEXT, [3_000_000, 1_000, 2]),
        resumed(NEXT, [3_020_000, 1_100, 2.25]),
      ],
      [
        ["from its tokens", 0],
        ["from its tokens", 0],
        [0.25, 0],
      ],
    ],
    [
      // The server restarted, so the first turn has no total. The next one compacts.
      "with a compaction soon after a restart",
      [
        usage(NEXT, undefined, true),
        usage([5_000, 50, 0.6], { inputTokens: 90_000, outputTokens: 2_000 }),
      ],
      [
        ["from its tokens", 0],
        [0.6, 90_000],
      ],
    ],
  ],
)("counts only its own use for a session %s", (_, turns, expected) =>
  assert.deepEqual(costs(turns), expected),
);

it("never changes a turn that was stored with its own use", () => {
  const compaction: TurnTokenUsage = {
    ...resumed(NEXT, FIRST, [3_000_000, 900, 4]),
    otherUsageIsOwn: true,
  };
  assert.deepEqual(ownTurnUsage([usage(FIRST), compaction, usage(NEXT)]), [
    usage(FIRST),
    compaction,
    usage(NEXT),
  ]);
});

it("leaves turns without a session total as they are", () => {
  const turns = [usage(FIRST), usage(NEXT), usage(FIRST)];
  assert.deepEqual(ownTurnUsage(turns), turns);
  // Other providers store neither a cost nor what else the session used.
  const codex: TurnTokenUsage = {
    usageScope: "main_agent",
    usageStatus: "complete",
    hasSubagents: true,
    inputTokens: 500_000,
    outputTokens: 5,
  };
  assert.deepEqual(ownTurnUsage([codex, codex]), [codex, codex]);
});

it.effect("reads the earlier turns of each session, not those of another one in its thread", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const store = (session: string, ordinal: number, stored: TurnTokenUsage) =>
      sql`INSERT INTO orchestration_v2_projection_provider_turns
        (provider_turn_id, thread_id, provider_thread_id, node_id, ordinal, status, payload_json)
        VALUES (${`${session}:${ordinal}`}, 'thread:one', ${session}, 'node:root', ${ordinal},
          'completed', ${JSON.stringify({ turnTokenUsage: stored })})`;
    yield* store("claude:a", 1, usage(FIRST));
    // Another provider, and a new Claude session, before the first one goes on.
    yield* store("codex:x", 1, usage([1, 1, 7]));
    yield* store("claude:b", 1, usage([300_000, 4_000, 5]));
    const last = { session_id: "claude:a", ordinal: 2, usage: resumed(NEXT, FIRST) };
    yield* store(last.session_id, last.ordinal, last.usage);
    const fresh = { session_id: "claude:b", ordinal: 1, usage: usage([300_000, 4_000, 5]) };

    const own = yield* readOwnTurnUsage([last, fresh]);
    assert.deepEqual(
      own.map(({ session_id, usage: { reportedCostUsd } }) => [session_id, reportedCostUsd]),
      [
        ["claude:a", 0.25],
        ["claude:b", 5],
      ],
    );
  }).pipe(Effect.provide(SqlitePersistence.layerMemory)),
);

it.effect("gives the usage page, a thread's cost and an automation's run the same own cost", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const threadId = ThreadId.make("thread:one");
    yield* sql`INSERT INTO orchestration_v2_projection_provider_threads
      (provider_thread_id, thread_id, provider, provider_instance_id, status, updated_at, payload_json)
      VALUES ('claude:a', ${threadId}, 'claudeAgent', 'claudeAgent', 'idle', '2026-12-01T00:00:00Z', '{}')`;
    for (const [ordinal, day, stored] of [
      [1, "01", usage(FIRST)],
      [2, "05", resumed(NEXT, FIRST)],
    ] as const) {
      yield* sql`INSERT INTO orchestration_v2_projection_run_attempts
        (attempt_id, thread_id, run_id, attempt_ordinal, root_node_id, provider, provider_thread_id, status, payload_json)
        VALUES (${`attempt:${ordinal}`}, ${threadId}, ${`run:${ordinal}`}, 1, 'node:root', 'claudeAgent', 'claude:a', 'completed', '{}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_turns
        (provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal, status, completed_at, payload_json)
        VALUES (${`turn:${ordinal}`}, ${threadId}, 'claude:a', 'node:root', ${`attempt:${ordinal}`}, ${ordinal},
          'completed', ${`2026-12-${day}T12:00:00.000Z`}, ${JSON.stringify({ turnTokenUsage: stored })})`;
    }
    const day = UsageDay.make("2026-12-05");
    const spend = yield* readAppSpend({ sinceDay: day, untilDay: day, timeZone: "UTC" });
    assert.deepEqual(
      spend.days.map(({ costUsd, tokens }) => [costUsd, tokens]),
      [[0.25, 20_100]],
    );
    const { instances } = yield* readThreadCost(threadId);
    assert.deepEqual(
      instances.map(({ costUsd, tokens, otherTokens }) => [costUsd, tokens, otherTokens]),
      [[2.25, 121_100, 0]],
    );
    const run = yield* runUsage(threadId, RunId.make("run:2"));
    assert.deepEqual(
      [run.records.map(({ reportedCostUsd }) => reportedCostUsd), run.tokens, run.otherTokens],
      [[0.25], 20_100, 0],
    );
  }).pipe(
    Effect.provide(
      Layer.merge(
        SqlitePersistence.layerMemory,
        Layer.mock(UsageService.UsageService)({
          priceRecords: (records) =>
            Effect.succeed(records.reduce((sum, record) => sum + (record.reportedCostUsd ?? 0), 0)),
        }),
      ),
    ),
  ),
);
