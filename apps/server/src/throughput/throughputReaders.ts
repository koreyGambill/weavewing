// @effect-diagnostics globalDate:off -- Hour and day buckets and the controller's log lines use the host's local time zone.
import type {
  ThroughputBucket,
  ThroughputDispatch,
  ThroughputGates,
  ThroughputLatency,
  ThroughputScheduler,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const HOUR_MS = 3_600_000;
const FIVE_MINUTES_MS = 300_000;

/** Nearest-rank percentile of an ascending list, or null when it is empty. */
export function percentile(sorted: ReadonlyArray<number>, fraction: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil(fraction * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1] ?? null;
}

/** Share of busy CPU that admitted runs did not use; null when busy CPU is unknown or zero. */
export function outsideShare(admittedCores: number, busyCores: number | null): number | null {
  if (busyCores === null || !(busyCores > 0)) return null;
  return Math.min(1, Math.max(0, 1 - Math.min(admittedCores, busyCores) / busyCores));
}

const QueueSnapshot = Schema.Struct({
  resources: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      capacity: Schema.Number,
      held: Schema.Number,
      external: Schema.optional(Schema.NullOr(Schema.Number)),
    }),
  ),
  holders: Schema.optional(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          usage: Schema.optional(
            Schema.Struct({
              cpu_measured: Schema.optional(Schema.Boolean),
              current_cpu_cores: Schema.optional(Schema.Number),
            }),
          ),
        }),
      ),
    ),
  ),
  waiters: Schema.optional(Schema.NullOr(Schema.Array(Schema.Unknown))),
});
const decodeQueueSnapshot = Schema.decodeUnknownOption(Schema.fromJsonString(QueueSnapshot));

/**
 * Reads `sparkwing queue list -o json`. `busyCores` is the machine's own busy CPU over the same
 * moment; without it the scheduler's admitted and external split stands in, as the throughput
 * report does. Null when the output is not a queue snapshot with a cores resource.
 */
export function parseSchedulerQueue(
  stdout: string,
  busyCores: number | null,
): ThroughputScheduler | null {
  const snapshot = Option.getOrNull(decodeQueueSnapshot(stdout.trim()));
  const cores = snapshot?.resources.find((resource) => resource.key === "cores");
  if (!snapshot || !cores) return null;
  const holders = snapshot.holders ?? [];
  const admittedCores = holders.reduce(
    (sum, holder) => sum + Math.max(0, holder.usage?.current_cpu_cores ?? 0),
    0,
  );
  const externalCores = Math.max(0, cores.external ?? 0);
  const busy = busyCores ?? admittedCores + externalCores;
  return {
    capacityCores: Math.max(0, cores.capacity),
    heldCores: Math.max(0, cores.held),
    admittedCores,
    admittedMeasured: holders.every((holder) => holder.usage?.cpu_measured === true),
    externalCores,
    waiting: snapshot.waiters?.length ?? 0,
    outsideShare: outsideShare(admittedCores, busy),
  };
}

const JournalLine = Schema.Struct({
  ts: Schema.String,
  kind: Schema.String,
  data: Schema.optional(
    Schema.Struct({
      lease_id: Schema.optional(Schema.String),
      wait_ms: Schema.optional(Schema.Number),
    }),
  ),
});
const decodeJournalRecord = Schema.decodeUnknownOption(Schema.fromJsonString(JournalLine));

interface JournalRecord {
  readonly at: number;
  readonly kind: string;
  readonly lease: string | undefined;
  readonly waitMs: number;
}

/** A read of the admission journal: its records, oldest first, and whether it stopped at a cap. */
export interface Journal {
  readonly records: ReadonlyArray<JournalRecord>;
  readonly truncated: boolean;
}

/**
 * Parses `sparkwing daemon events --kind grant,release -o json`. Null when no line is a journal
 * record and no page record closes the output, so a changed format reads as unreadable rather
 * than as an idle day.
 */
export function parseJournal(stdout: string, outputTruncated: boolean): Journal | null {
  const records: Array<JournalRecord> = [];
  let page = false;
  let pageTruncated = false;
  for (const line of stdout.split("\n")) {
    if (line.trim() === "") continue;
    if (line.includes('"kind":"page"')) {
      page = true;
      pageTruncated = line.includes('"truncated":true');
      continue;
    }
    const record = Option.getOrNull(decodeJournalRecord(line));
    const at = record === null ? Number.NaN : Date.parse(record.ts);
    if (record === null || !Number.isFinite(at)) continue;
    records.push({
      at,
      kind: record.kind,
      lease: record.data?.lease_id,
      waitMs: Math.max(0, Math.round(record.data?.wait_ms ?? 0)),
    });
  }
  if (records.length === 0 && !page && stdout.trim() !== "") return null;
  return {
    records: records.toSorted((a, b) => a.at - b.at),
    truncated: outputTruncated || pageTruncated,
  };
}

/**
 * The span a journal read covers back from `now`: the whole window, or for a read that stopped
 * at its cap, only back to its oldest record, because the cap keeps the newest records.
 */
function coveredMs(journal: Journal, now: number, windowMs: number): number {
  if (!journal.truncated) return windowMs;
  const oldest = journal.records[0]?.at ?? now;
  return Math.min(windowMs, Math.max(0, now - oldest));
}

/**
 * Admission statistics: each grant is one admitted job with its queue wait, and the release of
 * its lease ends its run.
 */
export function summarizeGates(
  journal: Journal,
  input: { readonly now: number; readonly windowMs: number },
): ThroughputGates {
  const grants = new Map<string, { readonly at: number; readonly waitMs: number }>();
  const unleased: Array<number> = [];
  const runs: Array<number> = [];
  for (const record of journal.records) {
    if (record.at < input.now - input.windowMs) continue;
    if (record.kind === "grant") {
      if (record.lease === undefined) unleased.push(record.waitMs);
      else grants.set(record.lease, { at: record.at, waitMs: record.waitMs });
    } else if (record.kind === "release" && record.lease !== undefined) {
      const grant = grants.get(record.lease);
      if (grant !== undefined && record.at >= grant.at) runs.push(record.at - grant.at);
    }
  }
  const waits = [...[...grants.values()].map((grant) => grant.waitMs), ...unleased].toSorted(
    (a, b) => a - b,
  );
  const sortedRuns = runs.toSorted((a, b) => a - b);
  return {
    // A capped read would undercount the day; report the span the records do cover instead.
    windowMs: coveredMs(journal, input.now, input.windowMs),
    admitted: waits.length,
    waitP50Ms: percentile(waits, 0.5),
    waitP90Ms: percentile(waits, 0.9),
    waitedOver5Min: waits.filter((wait) => wait > FIVE_MINUTES_MS).length,
    finished: sortedRuns.length,
    runP50Ms: percentile(sortedRuns, 0.5),
    runP90Ms: percentile(sortedRuns, 0.9),
    truncated: journal.truncated,
  };
}

/**
 * Grants per minute over the window ending at `now`; null when the read does not reach back to
 * the window's start, since a partial window would understate the rate.
 */
export function summarizeDispatch(
  journal: Journal,
  input: { readonly now: number; readonly windowMs: number },
): ThroughputDispatch | null {
  if (coveredMs(journal, input.now, input.windowMs) < input.windowMs) return null;
  const grants = journal.records.filter(
    (record) =>
      record.kind === "grant" && record.at >= input.now - input.windowMs && record.at <= input.now,
  ).length;
  return { windowMs: input.windowMs, grants, perMinute: grants / (input.windowMs / 60_000) };
}

/** The start of the server-local day `offsetDays` days from the day holding `at`. */
function localDayStart(at: number, offsetDays: number): number {
  const date = new Date(at);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offsetDays).getTime();
}

/**
 * Landings from `git reflog show --date=unix --format=%gd%x09%gs <ref>`: each update of the default
 * branch's remote-tracking ref is one landing at the time the checkout recorded it. Periods
 * before the reflog's oldest entry are null, because expired or never-recorded history is not
 * a quiet day. Null when the reflog has no entries at all.
 */
export function bucketLandings(
  stdout: string,
  now: number,
): {
  readonly perHour: ReadonlyArray<ThroughputBucket>;
  readonly perDay: ReadonlyArray<ThroughputBucket>;
  readonly byPush: number;
  readonly byFetch: number;
  readonly lastUpdateAt: number | null;
  readonly measuredSince: number;
} | null {
  const updates: Array<{ readonly at: number; readonly push: boolean }> = [];
  for (const line of stdout.split("\n")) {
    const match = /@\{(\d+)\}\t(.*)$/.exec(line);
    const at = Number(match?.[1]) * 1000;
    if (!match || !Number.isFinite(at) || at > now) continue;
    updates.push({ at, push: (match[2] ?? "").startsWith("update by push") });
  }
  if (updates.length === 0) return null;
  const firstHour = Math.floor(now / HOUR_MS) * HOUR_MS - 23 * HOUR_MS;
  const dayStarts = Array.from({ length: 15 }, (_, index) => localDayStart(now, index - 13));
  const windowStart = Math.min(firstHour, dayStarts[0] ?? firstHour);
  const measuredSince = Math.max(windowStart, Math.min(...updates.map((update) => update.at)));
  const bucket = (startAt: number, endAt: number) => ({
    startAt,
    count: endAt <= measuredSince ? null : 0,
  });
  const perHour = Array.from({ length: 24 }, (_, index) =>
    bucket(firstHour + index * HOUR_MS, firstHour + (index + 1) * HOUR_MS),
  );
  const perDay = dayStarts
    .slice(0, 14)
    .map((startAt, index) => bucket(startAt, dayStarts[index + 1] ?? now));
  const count = (buckets: Array<{ startAt: number; count: number | null }>, at: number) => {
    const target = buckets.findLast((entry) => entry.startAt <= at);
    if (target && target.count !== null) target.count++;
  };
  let byPush = 0;
  let byFetch = 0;
  let lastUpdateAt: number | null = null;
  for (const update of updates) {
    if (update.at < (dayStarts[0] ?? 0)) continue;
    lastUpdateAt = Math.max(lastUpdateAt ?? 0, update.at);
    if (update.push) byPush++;
    else byFetch++;
    count(perDay, update.at);
    if (update.at >= firstHour) count(perHour, update.at);
  }
  return { perHour, perDay, byPush, byFetch, lastUpdateAt, measuredSince };
}

const LOG_LINE = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}) .*\bdur_ms=(\d+)\b/;

/** One request line from the controller's log, with its server-local timestamp. */
export function parseControllerLogLine(
  line: string,
): { readonly at: number; readonly durMs: number } | null {
  const match = LOG_LINE.exec(line);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, durMs] = match.map(Number);
  const at = new Date(
    year ?? 0,
    (month ?? 1) - 1,
    day ?? 1,
    hour ?? 0,
    minute ?? 0,
    second ?? 0,
  ).getTime();
  return Number.isFinite(at) && durMs !== undefined ? { at, durMs } : null;
}

/** Mean and 90th percentile of request durations; null for no requests. */
export function summarizeLatency(
  durations: ReadonlyArray<number>,
  windowMs: number,
): ThroughputLatency | null {
  if (durations.length === 0) return null;
  const sorted = durations.toSorted((a, b) => a - b);
  return {
    windowMs,
    requests: sorted.length,
    meanMs: sorted.reduce((sum, value) => sum + value, 0) / sorted.length,
    p90Ms: percentile(sorted, 0.9) ?? 0,
  };
}

/** User plus system CPU ticks from a `/proc/<pid>/stat` line; null when it does not parse. */
export function parseProcCpuTicks(stat: string): number | null {
  // The command name can hold spaces and parentheses, so fields count from its closing one.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  const user = Number(fields[11]);
  const system = Number(fields[12]);
  return Number.isFinite(user) && Number.isFinite(system) && fields.length > 12
    ? user + system
    : null;
}
