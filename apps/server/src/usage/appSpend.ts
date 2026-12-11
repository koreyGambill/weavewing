// @effect-diagnostics globalDate:off
import {
  type AppSpend,
  type AppSpendDay,
  type AppSpendInput,
  TurnTokenUsage,
  UsageDay,
  type UsageProviderKind,
  UsageReadError,
} from "@weave/contracts";
import * as NodeSqliteClient from "@weave/shared/nodeSqliteClient";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import { BUILT_IN_USAGE_DRIVERS } from "../provider/builtInDrivers.ts";
import { turnUsage } from "../scheduledTasks/RunHistory.ts";
import { makeDayFormatter } from "./usageAggregation.ts";
import type { PricedRecord } from "./usagePricing.ts";
import * as UsageService from "./UsageService.ts";

const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsage));

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_APP_SPEND_DAYS = 366;

const providerByDriver = new Map<string, UsageProviderKind>(
  BUILT_IN_USAGE_DRIVERS.flatMap(({ driverKind, usage }) =>
    usage === undefined ? [] : [[driverKind, usage.provider] as const],
  ),
);

function parseDayMs(day: string): number | null {
  const ms = Date.parse(`${day}T00:00:00Z`);
  if (Number.isNaN(ms)) return null;
  return DateTime.formatIso(DateTime.makeUnsafe(ms)).slice(0, 10) === day ? ms : null;
}

function windowBounds(input: AppSpendInput) {
  const sinceDayMs = parseDayMs(input.sinceDay);
  const untilDayMs = parseDayMs(input.untilDay);
  if (sinceDayMs === null || untilDayMs === null || sinceDayMs > untilDayMs) return null;
  if ((untilDayMs - sinceDayMs) / DAY_MS + 1 > MAX_APP_SPEND_DAYS) return null;

  if ((input.sinceTime === undefined) !== (input.untilTime === undefined)) return null;
  if (input.sinceTime !== undefined && input.untilTime !== undefined) {
    const sinceMs = Date.parse(input.sinceTime);
    const untilMs = Date.parse(input.untilTime);
    if (
      Number.isNaN(sinceMs) ||
      Number.isNaN(untilMs) ||
      sinceMs >= untilMs ||
      untilMs - sinceMs > MAX_APP_SPEND_DAYS * DAY_MS
    ) {
      return null;
    }
    return { sinceMs, untilMs };
  }
  // A day in any zone lies within a day of its UTC date; the day filter trims the rest.
  return { sinceMs: sinceDayMs - DAY_MS, untilMs: untilDayMs + 2 * DAY_MS };
}

interface DayGroup {
  readonly provider: UsageProviderKind;
  readonly day: string;
  tokens: number;
  unpricedTokens: number;
  /** Keyed by model and whether its records carry a reported cost, so each batch prices all or none. */
  readonly byModel: Map<string, { records: PricedRecord[]; tokens: number }>;
}

/**
 * Spend per provider and day for turns this server ran in the window: a provider-reported cost
 * where the turn has one, else its tokens at list price.
 */
export const readAppSpend = Effect.fn("UsageAppSpend.read")(function* (input: AppSpendInput) {
  const bounds = windowBounds(input);
  if (bounds === null || input.sinceDay > input.untilDay || bounds.sinceMs >= bounds.untilMs) {
    return yield* new UsageReadError({
      reason: "invalidWindow",
      detail: `Spend window ${input.sinceDay} to ${input.untilDay} is not valid`,
    });
  }
  const sql = yield* SqlClient.SqlClient;
  const usage = yield* UsageService.UsageService;
  const turns = yield* sql<{
    driver: string;
    completed_at: string;
    usage_json: string;
    model: string | null;
  }>`
    SELECT p.provider AS driver, t.completed_at,
      json_extract(t.payload_json, '$.turnTokenUsage') AS usage_json,
      json_extract(t.payload_json, '$.model') AS model
    FROM orchestration_v2_projection_provider_turns t
    JOIN orchestration_v2_projection_provider_threads p
      ON p.provider_thread_id = t.provider_thread_id
    WHERE t.completed_at >= ${DateTime.formatIso(DateTime.makeUnsafe(bounds.sinceMs))}
      AND t.completed_at < ${DateTime.formatIso(DateTime.makeUnsafe(bounds.untilMs))}
      AND json_extract(t.payload_json, '$.turnTokenUsage') IS NOT NULL`.pipe(
    NodeSqliteClient.readOnly,
    Effect.orDie,
  );

  const dayOf = makeDayFormatter(input.timeZone);
  const groups = new Map<string, DayGroup>();
  for (const turn of turns) {
    const provider = providerByDriver.get(turn.driver);
    const completedMs = Date.parse(turn.completed_at);
    if (provider === undefined || Number.isNaN(completedMs)) continue;
    if (completedMs < bounds.sinceMs || completedMs >= bounds.untilMs) continue;
    const day = dayOf(completedMs);
    if (day < input.sinceDay || day > input.untilDay) continue;
    const decoded = decodeUsage(turn.usage_json);
    if (Option.isNone(decoded)) continue;
    const used = turnUsage(decoded.value, turn.model, null);
    if (used === null) continue;

    const key = `${provider}\0${day}`;
    let group = groups.get(key);
    if (group === undefined) {
      group = { provider, day, tokens: 0, unpricedTokens: 0, byModel: new Map() };
      groups.set(key, group);
    }
    const otherTokens = used.otherTokens ?? 0;
    group.tokens += used.tokens + otherTokens;
    const priced = [
      { record: used.record, tokens: used.tokens },
      { record: used.otherRecord, tokens: otherTokens },
    ];
    for (const { record, tokens } of priced) {
      if (tokens === 0 && record?.reportedCostUsd == null) continue;
      if (record === null) {
        // The other share is already in the main record's reported cost.
        if (used.record?.reportedCostUsd == null) group.unpricedTokens += tokens;
        continue;
      }
      const pricing = `${record.model}\0${record.reportedCostUsd === null ? "list" : "reported"}`;
      const batch = group.byModel.get(pricing) ?? { records: [], tokens: 0 };
      batch.records.push(record);
      batch.tokens += tokens;
      group.byModel.set(pricing, batch);
    }
  }

  const days: AppSpendDay[] = [];
  for (const group of groups.values()) {
    let costUsd: number | null = null;
    let unpricedTokens = group.unpricedTokens;
    for (const { records, tokens } of group.byModel.values()) {
      const cost = yield* usage.priceRecords(records);
      if (cost === null) unpricedTokens += tokens;
      else costUsd = (costUsd ?? 0) + cost;
    }
    days.push({
      provider: group.provider,
      day: UsageDay.make(group.day),
      costUsd,
      tokens: group.tokens,
      unpricedTokens,
    });
  }
  days.sort((a, b) => a.day.localeCompare(b.day) || a.provider.localeCompare(b.provider));
  const result: AppSpend = { days };
  return result;
});
