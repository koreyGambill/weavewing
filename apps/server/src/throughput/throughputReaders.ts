import type {
  ThroughputBucket,
  ThroughputCpuShare,
  ThroughputDispatch,
  ThroughputGates,
  ThroughputLatency,
  ThroughputScheduler,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

const HOUR_MS = 3_600_000;
const FIVE_MINUTES_MS = 300_000;
// A journal with more unusable records than this is not trusted at all.
const MAX_SKIPPED_SHARE = 0.05;
// Log lines a few seconds out of order are concurrent writers; more means the clock moved.
const LOG_ORDER_TOLERANCE_MS = 2_000;

/** Nearest-rank percentile of an ascending list, or null when it is empty. */
export function percentile(sorted: ReadonlyArray<number>, fraction: number): number | null {
  if (sorted.length === 0) return null;
  const rank = Math.max(1, Math.ceil(fraction * sorted.length));
  return sorted[Math.min(sorted.length, rank) - 1] ?? null;
}

const QueueSnapshot = Schema.Struct({
  resources: Schema.Array(
    Schema.Struct({
      key: Schema.String,
      capacity: Schema.Number,
      held: Schema.Number,
      reserved: Schema.optional(Schema.NullOr(Schema.Number)),
      external: Schema.optional(Schema.NullOr(Schema.Number)),
      external_source: Schema.optional(Schema.NullOr(Schema.String)),
      available: Schema.optional(Schema.NullOr(Schema.Number)),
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
  external_measurement_age_ms: Schema.optional(Schema.NullOr(Schema.Number)),
});
const decodeQueueSnapshot = Schema.decodeUnknownOption(Schema.fromJsonString(QueueSnapshot));

/**
 * How Sparkwing produced the cores row's `external` reading: `measured` (or another future named
 * host-reading source), `unattributed` (host reading still includes some admitted jobs' CPU),
 * `unmeasured` (host sampler failed), or `unknown` (older daemon with empty `external_source`).
 */
export type ExternalSourceStatus = "measured" | "unattributed" | "unmeasured" | "unknown";

/** One queue snapshot, its external-CPU attribution status, and how old that measurement was. */
export interface QueueReading {
  readonly scheduler: ThroughputScheduler;
  readonly externalStatus: ExternalSourceStatus;
  readonly measurementAgeMs: number | null;
}

/** Reads `sparkwing queue list -o json`; null when it is not a snapshot with a cores resource. */
export function parseSchedulerQueue(stdout: string): QueueReading | null {
  const snapshot = Option.getOrNull(decodeQueueSnapshot(stdout.trim()));
  const cores = snapshot?.resources.find((resource) => resource.key === "cores");
  if (!snapshot || !cores) return null;
  const holders = snapshot.holders ?? [];
  const admittedCores = holders.reduce(
    (sum, holder) => sum + Math.max(0, holder.usage?.current_cpu_cores ?? 0),
    0,
  );
  const age = snapshot.external_measurement_age_ms;
  const rawSource = typeof cores.external_source === "string" ? cores.external_source.trim() : "";
  let externalStatus: ExternalSourceStatus;
  let externalCores: number | null;
  if (rawSource === "") {
    externalStatus = "unknown";
    externalCores = null;
  } else if (rawSource === "unmeasured") {
    externalStatus = "unmeasured";
    externalCores = null;
  } else if (rawSource === "unattributed") {
    externalStatus = "unattributed";
    externalCores = null;
  } else if (cores.external === undefined) {
    // Go's `omitempty` omits a measured zero on the wire when `external_source` stands behind it.
    externalStatus = "measured";
    externalCores = 0;
  } else if (typeof cores.external === "number" && Number.isFinite(cores.external)) {
    externalStatus = "measured";
    externalCores = Math.max(0, cores.external);
  } else {
    externalStatus = "unmeasured";
    externalCores = null;
  }
  return {
    scheduler: {
      capacityCores: Math.max(0, cores.capacity),
      heldCores: Math.max(0, cores.held),
      admittedCores,
      // A holder without a sample yet would count as zero, so its absence makes the split partial.
      admittedMeasured: holders.every(
        (holder) =>
          holder.usage?.cpu_measured === true && typeof holder.usage.current_cpu_cores === "number",
      ),
      externalCores,
      waiting: snapshot.waiters?.length ?? 0,
    },
    externalStatus,
    measurementAgeMs: typeof age === "number" && Number.isFinite(age) && age >= 0 ? age : null,
  };
}

/** Why Sparkwing's CPU split cannot be divided into a share. */
export type CpuShareGap = "incomplete" | "unattributed" | "no-external" | "no-cpu";

/**
 * Sparkwing's estimate of the CPU outside admitted jobs, from its own admitted and external
 * figures only; never mixed with another sampler's busy CPU and never computed from an
 * unattributed host reading that still carries Sparkwing jobs' CPU.
 */
export function cpuShare(
  reading: Pick<QueueReading, "scheduler" | "externalStatus">,
): ThroughputCpuShare | CpuShareGap {
  if (reading.externalStatus === "unattributed") return "unattributed";
  if (!reading.scheduler.admittedMeasured) return "incomplete";
  if (reading.externalStatus !== "measured" || reading.scheduler.externalCores === null) {
    return "no-external";
  }
  const total = reading.scheduler.admittedCores + reading.scheduler.externalCores;
  if (!(total > 0)) return "no-cpu";
  return {
    share: reading.scheduler.externalCores / total,
    admittedCores: reading.scheduler.admittedCores,
    externalCores: reading.scheduler.externalCores,
  };
}

const JournalPage = Schema.Struct({ kind: Schema.Literal("page"), truncated: Schema.Boolean });
const decodeJournalPage = Schema.decodeUnknownOption(Schema.fromJsonString(JournalPage));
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
const decodeJournalLine = Schema.decodeUnknownOption(Schema.fromJsonString(JournalLine));

interface JournalRecord {
  readonly at: number;
  readonly kind: "grant" | "release";
  readonly lease: string;
  /** Absent when the grant did not report its wait. */
  readonly waitMs: number | null;
}

/** A read of the admission journal: its usable records, oldest first, and whether it was capped. */
export interface Journal {
  readonly records: ReadonlyArray<JournalRecord>;
  readonly truncated: boolean;
  readonly skipped: number;
}

/** Why a journal read is not trusted or cannot establish coverage. */
export type JournalGap =
  | "output-truncated"
  | "no-page"
  | "no-records"
  | "malformed"
  | "skipped-records";

const SKIPPED_JOURNAL_STDERR = /Skipped\s+(\d+)\s+unreadable journal records\./;

/**
 * Parses `sparkwing daemon events --kind grant,release -o json`. Its last line must be the page
 * record, and stderr must not report unreadable records Sparkwing discarded before emitting JSON.
 * An empty page cannot distinguish a quiet day from an empty Sparkwing home or missing journal,
 * so zero records reads as `no-records`. A grant or release without its lease or time is skipped
 * and counted.
 */
export function parseJournal(
  stdout: string,
  outputTruncated: boolean,
  stderr = "",
  stderrTruncated = false,
): Journal | JournalGap {
  if (outputTruncated) return "output-truncated";
  if (stderrTruncated) return "skipped-records";
  const stderrSkipped = SKIPPED_JOURNAL_STDERR.exec(stderr);
  if (stderrSkipped !== null && Number(stderrSkipped[1]) > 0) return "skipped-records";
  const lines = stdout.split("\n").filter((line) => line.trim() !== "");
  const page = Option.getOrNull(decodeJournalPage(lines.at(-1) ?? ""));
  if (page === null) return "no-page";
  const records: Array<JournalRecord> = [];
  let skipped = 0;
  for (const line of lines.slice(0, -1)) {
    const record = Option.getOrNull(decodeJournalLine(line));
    const at = record === null ? Number.NaN : Date.parse(record.ts);
    const lease = record?.data?.lease_id;
    if (
      record === null ||
      (record.kind !== "grant" && record.kind !== "release") ||
      !Number.isFinite(at) ||
      lease === undefined ||
      lease === ""
    ) {
      skipped++;
      continue;
    }
    const wait = record.data?.wait_ms;
    records.push({
      at,
      kind: record.kind,
      lease,
      waitMs:
        record.kind === "grant" && typeof wait === "number" && Number.isFinite(wait) && wait >= 0
          ? Math.round(wait)
          : null,
    });
  }
  if (skipped > 0 && skipped / (records.length + skipped) > MAX_SKIPPED_SHARE) return "malformed";
  if (records.length === 0) return "no-records";
  return { records: records.toSorted((a, b) => a.at - b.at), truncated: page.truncated, skipped };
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

/** Records inside `(now - windowMs, now]`; later ones come from a clock ahead of ours. */
function inWindow(journal: Journal, now: number, windowMs: number) {
  return journal.records.filter((record) => record.at > now - windowMs && record.at <= now);
}

/**
 * Admission statistics: each grant is one admitted job, and the first release of its lease ends
 * its run. Waits cover only grants that reported one.
 */
export function summarizeGates(
  journal: Journal,
  input: { readonly now: number; readonly windowMs: number },
): ThroughputGates {
  const grants = new Map<string, number>();
  const released = new Set<string>();
  const waits: Array<number> = [];
  const runs: Array<number> = [];
  let admitted = 0;
  for (const record of inWindow(journal, input.now, input.windowMs)) {
    if (record.kind === "grant") {
      admitted++;
      grants.set(record.lease, record.at);
      if (record.waitMs !== null) waits.push(record.waitMs);
    } else if (!released.has(record.lease)) {
      const grantedAt = grants.get(record.lease);
      if (grantedAt === undefined) continue;
      released.add(record.lease);
      runs.push(record.at - grantedAt);
    }
  }
  const sortedWaits = waits.toSorted((a, b) => a - b);
  const sortedRuns = runs.toSorted((a, b) => a - b);
  return {
    // A capped read would undercount the day; report the span the records do cover instead.
    windowMs: coveredMs(journal, input.now, input.windowMs),
    admitted,
    waitSamples: sortedWaits.length,
    waitP50Ms: percentile(sortedWaits, 0.5),
    waitP90Ms: percentile(sortedWaits, 0.9),
    waitedOver5Min: sortedWaits.filter((wait) => wait > FIVE_MINUTES_MS).length,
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
  const grants = inWindow(journal, input.now, input.windowMs).filter(
    (record) => record.kind === "grant",
  ).length;
  return { windowMs: input.windowMs, grants, perMinute: grants / (input.windowMs / 60_000) };
}

/** The start of the server-local day `offsetDays` days from the day holding `at`. */
function localDayStart(at: number, offsetDays: number): number {
  // @effect-diagnostics-next-line globalDate:off -- Day buckets follow the host's local calendar.
  const date = new Date(at);
  // @effect-diagnostics-next-line globalDate:off -- Day buckets follow the host's local calendar.
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offsetDays).getTime();
}

/** How a reflog entry of a remote-tracking ref came to be written. */
export type ReflogOrigin = "push" | "fetch" | "other";

/**
 * Git writes "update by push" when a push updates the remote-tracking ref (transport.c), and a
 * fetch writes its reflog action, "fetch ..." or "pull ..." for a pull, as the message prefix
 * (builtin/fetch.c, builtin/pull.c). Anything else, such as a manual `update-ref`, is other.
 */
export function reflogOrigin(subject: string): ReflogOrigin {
  if (subject.startsWith("update by push")) return "push";
  if (/^(fetch|pull)(\s|:|$)/.test(subject)) return "fetch";
  return "other";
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
  readonly byOther: number;
  readonly lastUpdateAt: number | null;
  readonly measuredSince: number;
} | null {
  const updates: Array<{ readonly at: number; readonly origin: ReflogOrigin }> = [];
  for (const line of stdout.split("\n")) {
    const match = /@\{(\d+)\}\t(.*)$/.exec(line);
    const at = Number(match?.[1]) * 1000;
    if (!match || !Number.isFinite(at) || at > now) continue;
    updates.push({ at, origin: reflogOrigin(match[2] ?? "") });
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
  const byOrigin = { push: 0, fetch: 0, other: 0 };
  let lastUpdateAt: number | null = null;
  for (const update of updates) {
    if (update.at < (dayStarts[0] ?? 0)) continue;
    lastUpdateAt = Math.max(lastUpdateAt ?? 0, update.at);
    byOrigin[update.origin]++;
    count(perDay, update.at);
    if (update.at >= firstHour) count(perHour, update.at);
  }
  return {
    perHour,
    perDay,
    byPush: byOrigin.push,
    byFetch: byOrigin.fetch,
    byOther: byOrigin.other,
    lastUpdateAt,
    measuredSince,
  };
}

const LOG_LINE = /^(\d{4})\/(\d{2})\/(\d{2}) (\d{2}):(\d{2}):(\d{2}) .*\bdur_ms=(\d+)\b/;

/** One request line from the controller's log, with its server-local timestamp. */
export function parseControllerLogLine(
  line: string,
): { readonly at: number; readonly durMs: number } | null {
  const match = LOG_LINE.exec(line);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, durMs] = match.map(Number);
  // @effect-diagnostics-next-line globalDate:off -- The controller writes local wall-clock time.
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

/** Why a read of the controller's log gives no latency. */
export type ControllerLogGap = "unreadable" | "no-records" | "clock-change" | "out-of-order";

/** The UTC offset in effect at `at`, in minutes. */
function utcOffsetMinutes(at: number): number {
  // @effect-diagnostics-next-line globalDate:off -- The log's local times depend on the host's offset.
  return new Date(at).getTimezoneOffset();
}

/**
 * Latency over the window ending at `now` from the controller log's newest lines, in file order.
 * Lines after `now` are dropped. A window that crosses a change of the local UTC offset, or lines
 * that run backwards in time, read as not measured rather than as a guess at the wall clock.
 */
export function summarizeControllerLog(
  lines: ReadonlyArray<string>,
  now: number,
  windowMs: number,
): ThroughputLatency | ControllerLogGap {
  if (utcOffsetMinutes(now) !== utcOffsetMinutes(now - windowMs)) return "clock-change";
  let candidates = 0;
  let malformed = 0;
  let latest = Number.NEGATIVE_INFINITY;
  let oldest = now;
  const durations: Array<number> = [];
  for (const line of lines) {
    if (!line.includes("dur_ms=")) continue;
    candidates++;
    const request = parseControllerLogLine(line);
    if (request === null) {
      malformed++;
      continue;
    }
    if (request.at < latest - LOG_ORDER_TOLERANCE_MS) return "out-of-order";
    latest = Math.max(latest, request.at);
    if (request.at > now || request.at < now - windowMs) continue;
    oldest = Math.min(oldest, request.at);
    durations.push(request.durMs);
  }
  if (malformed * 2 > candidates) return "unreadable";
  return summarizeLatency(durations, Math.max(0, now - oldest)) ?? "no-records";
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
