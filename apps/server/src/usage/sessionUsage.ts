import { TurnTokenUsage } from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsage));
const encodeFirst = Schema.encodeSync(
  Schema.fromJsonString(Schema.Record(Schema.String, Schema.Number)),
);

/** One stored turn's use, or nothing for a turn without any on record. */
export const storedUsage = <Row extends { readonly usage_json: string | null }>(row: Row) =>
  Option.match(row.usage_json === null ? Option.none() : decodeUsage(row.usage_json), {
    onNone: () => [],
    onSome: (usage) => [{ ...row, usage }],
  });

const MAX_COMPACTION_TOKENS = 2_000_000;

interface SessionTotal {
  readonly input: number;
  readonly output: number;
  /** Unknown for a session with turns from before their cost was stored. */
  readonly costUsd: number | undefined;
}

const near = (value: number, total: number, share: number) =>
  Math.abs(value - total) <= share * total + 5;

/**
 * What each turn of one session used itself, given all its stored turns in order. Older Claude
 * turns hold the whole session so far where a new process resumed it. Such a turn keeps the
 * difference to the total, or only its own tokens, to be priced as an estimate, if none is known.
 */
export function ownTurnUsage(turns: ReadonlyArray<TurnTokenUsage>): ReadonlyArray<TurnTokenUsage> {
  let total: SessionTotal | null = { input: 0, output: 0, costUsd: 0 };
  return turns.map((usage) => {
    if (usage.otherUsageIsOwn) return usage;
    const { otherUsage: other, reportedCostUsd: cost, ...own } = usage;
    const input = usage.inputTokens ?? 0;
    const output = usage.outputTokens ?? 0;
    if (other === undefined) {
      if (input + output > 0) total = null;
      return usage;
    }
    const before: SessionTotal | null = total;
    const after: SessionTotal = {
      input: input + other.inputTokens,
      output: output + other.outputTokens,
      costUsd: cost,
    };
    if (before !== null && before.input > 0) {
      const same =
        near(other.inputTokens, before.input, 0.002) &&
        near(other.outputTokens, before.output, 0.01);
      // An interrupted turn stored nothing, so the next one can hold a little more than the total.
      const more =
        !usage.hasSubagents &&
        other.inputTokens > before.input &&
        other.inputTokens < 2 * before.input &&
        other.outputTokens > before.output;
      if (same || more) {
        total = after;
        return {
          ...own,
          otherUsage: {
            inputTokens: Math.max(0, other.inputTokens - before.input),
            outputTokens: Math.max(0, other.outputTokens - before.output),
          },
          ...(cost !== undefined && before.costUsd !== undefined && cost > before.costUsd
            ? { reportedCostUsd: cost - before.costUsd }
            : {}),
        };
      }
    }
    // Without subagents only a compaction adds to a turn's own use, about one context window.
    const repeats =
      !usage.hasSubagents &&
      other.inputTokens > input &&
      (other.inputTokens > MAX_COMPACTION_TOKENS ||
        (usage.localCommand !== true &&
          before !== null &&
          before.input > 0 &&
          other.inputTokens >= before.input / 2));
    if (repeats) {
      total = after;
      return own;
    }
    total =
      before === null
        ? null
        : {
            input: before.input + after.input,
            output: before.output + after.output,
            costUsd:
              before.costUsd === undefined || cost === undefined
                ? undefined
                : before.costUsd + cost,
          };
    return usage;
  });
}

/**
 * Replaces the use of stored turns by their own. `turns` holds a run of turns for each session; the
 * ones before it are read only where one of them could hold more than its own use.
 */
export const readOwnTurnUsage = Effect.fn("SessionUsage.readOwnTurnUsage")(function* <
  Turn extends {
    readonly session_id: string;
    readonly ordinal: number;
    readonly usage: TurnTokenUsage;
  },
>(turns: ReadonlyArray<Turn>) {
  const sessions = Map.groupBy(turns, ({ session_id }) => session_id);
  const first: Record<string, number> = {};
  for (const [id, held] of sessions) {
    held.sort((a, b) => a.ordinal - b.ordinal);
    if (
      held.some(({ usage }) => !usage.otherUsageIsOwn && (usage.otherUsage?.inputTokens ?? 0) > 0)
    )
      first[id] = held[0]!.ordinal;
  }
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{ session_id: string; usage_json: string | null }>`
    SELECT t.provider_thread_id AS session_id,
      json_extract(t.payload_json, '$.turnTokenUsage') AS usage_json
    FROM json_each(${encodeFirst(first)}) AS held
    CROSS JOIN orchestration_v2_projection_provider_turns AS t
      ON t.provider_thread_id = held.key AND t.ordinal < held.value
    ORDER BY t.provider_thread_id, t.ordinal`.pipe(NodeSqliteClient.readOnly);
  const earlier = Map.groupBy(rows.flatMap(storedUsage), ({ session_id }) => session_id);
  return [...sessions].flatMap(([id, held]) => {
    if (first[id] === undefined) return held;
    const before = earlier.get(id) ?? [];
    const own = ownTurnUsage([...before, ...held].map(({ usage }) => usage));
    return held.map((turn, index) => ({ ...turn, usage: own[before.length + index]! }));
  });
});
