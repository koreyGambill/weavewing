// @effect-diagnostics globalDate:off -- Fixtures write journal and log timestamps the way Sparkwing does.
import { describe, expect, it } from "@effect/vitest";

import {
  bucketLandings,
  outsideShare,
  parseControllerLogLine,
  parseProcCpuTicks,
  parseSchedulerQueue,
  parseJournal,
  percentile,
  summarizeDispatch,
  summarizeGates,
  type Journal,
  summarizeLatency,
} from "./throughputReaders.ts";

const HOUR = 3_600_000;
const NOW = Date.parse("2026-11-30T18:30:00Z");

function journal(records: ReadonlyArray<object>, page = { kind: "page", truncated: false }) {
  return [...records, page].map((record) => JSON.stringify(record)).join("\n");
}

const grant = (minutesAgo: number, lease: string, waitMs: number) => ({
  ts: new Date(NOW - minutesAgo * 60_000).toISOString(),
  kind: "grant",
  pipeline: "test",
  data: { lease_id: lease, wait_ms: waitMs },
});
const release = (minutesAgo: number, lease: string) => ({
  ts: new Date(NOW - minutesAgo * 60_000).toISOString(),
  kind: "release",
  data: { lease_id: lease },
});

describe("outsideShare", () => {
  it("is the busy CPU that admitted runs did not use, and unknown without busy CPU", () => {
    expect(outsideShare(2, 8)).toBe(0.75);
    // Admitted use can read above busy CPU across two samplers; the share never goes negative.
    expect(outsideShare(10, 8)).toBe(0);
    expect(outsideShare(1, null)).toBeNull();
    expect(outsideShare(1, 0)).toBeNull();
  });
});

describe("percentile", () => {
  it("uses the nearest rank", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentile([5], 0.5)).toBe(5);
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe("parseSchedulerQueue", () => {
  const queue = {
    resources: [
      { key: "cores", capacity: 16, held: 5.25, reserved: 3.2, external: 6.5 },
      { key: "memory", capacity: 1, held: 0, external: 0 },
    ],
    holders: [
      { usage: { cpu_measured: true, current_cpu_cores: 1.5 }, pipeline: "test" },
      { usage: { cpu_measured: true, current_cpu_cores: 0.5 }, pipeline: "gate" },
    ],
    waiters: [{}, {}],
  };

  it("reads capacity, leases, measured use and waiting, and the share against busy CPU", () => {
    expect(parseSchedulerQueue(JSON.stringify(queue), 8)).toEqual({
      capacityCores: 16,
      heldCores: 5.25,
      admittedCores: 2,
      admittedMeasured: true,
      externalCores: 6.5,
      waiting: 2,
      outsideShare: 0.75,
    });
  });

  it("falls back to the scheduler's own split without busy CPU, and flags unmeasured holders", () => {
    const parsed = parseSchedulerQueue(
      JSON.stringify({ ...queue, holders: [...queue.holders, { pipeline: "gate" }] }),
      null,
    );
    expect(parsed?.outsideShare).toBeCloseTo(6.5 / 8.5);
    expect(parsed?.admittedMeasured).toBe(false);
  });

  it("rejects output that is not a queue snapshot", () => {
    expect(parseSchedulerQueue("{}", 8)).toBeNull();
    expect(parseSchedulerQueue("not json", 8)).toBeNull();
    expect(parseSchedulerQueue(JSON.stringify({ resources: [] }), 8)).toBeNull();
  });
});

/** Parses a synthetic journal, failing the test when it does not parse. */
function read(stdout: string): Journal {
  const parsed = parseJournal(stdout, false);
  if (parsed === null) throw new Error("the synthetic journal did not parse");
  return parsed;
}

describe("summarizeGates", () => {
  it("counts admitted jobs with their waits and the run time of each released lease", () => {
    const records = read(
      journal([
        grant(600, "a", 0),
        release(590, "a"),
        grant(300, "b", 400_000),
        release(280, "b"),
        grant(10, "c", 30_000),
        // A lease granted before the window: its release alone counts nothing.
        release(5, "old"),
        // Outside the 24-hour window.
        grant(2_000, "d", 900_000),
      ]),
    );
    expect(summarizeGates(records, { now: NOW, windowMs: 24 * HOUR })).toEqual({
      windowMs: 24 * HOUR,
      admitted: 3,
      waitP50Ms: 30_000,
      waitP90Ms: 400_000,
      waitedOver5Min: 1,
      finished: 2,
      runP50Ms: 600_000,
      runP90Ms: 1_200_000,
      truncated: false,
    });
  });

  it("reports the span a capped read covers instead of the full day", () => {
    const records = read(
      journal([grant(120, "a", 0), grant(60, "b", 0)], { kind: "page", truncated: true }),
    );
    const gates = summarizeGates(records, { now: NOW, windowMs: 24 * HOUR });
    expect(gates.truncated).toBe(true);
    expect(gates.windowMs).toBe(2 * HOUR);
  });

  it("measures an empty journal as no admissions and rejects unrecognized output", () => {
    expect(summarizeGates(read(journal([])), { now: NOW, windowMs: 24 * HOUR }).admitted).toBe(0);
    expect(parseJournal("garbage\nmore garbage", false)).toBeNull();
  });
});

describe("summarizeDispatch", () => {
  const window = 15 * 60_000;

  it("is the grants per minute over the last 15 minutes", () => {
    const records = read(
      journal([
        grant(30, "old", 0),
        grant(14, "a", 0),
        release(13, "a"),
        grant(9, "b", 0),
        grant(1, "c", 0),
      ]),
    );
    expect(summarizeDispatch(records, { now: NOW, windowMs: window })).toEqual({
      windowMs: window,
      grants: 3,
      perMinute: 0.2,
    });
  });

  it("is not measured when a capped read does not reach back 15 minutes", () => {
    const capped = read(
      journal([grant(10, "a", 0), grant(2, "b", 0)], { kind: "page", truncated: true }),
    );
    expect(summarizeDispatch(capped, { now: NOW, windowMs: window })).toBeNull();
    const reaching = read(
      journal([grant(20, "a", 0), grant(2, "b", 0)], { kind: "page", truncated: true }),
    );
    expect(summarizeDispatch(reaching, { now: NOW, windowMs: window })?.grants).toBe(1);
  });
});

describe("bucketLandings", () => {
  const entry = (hoursAgo: number, subject: string) =>
    `origin/main@{${Math.floor((NOW - hoursAgo * HOUR) / 1000)}}\t${subject}`;

  it("counts each update of the ref per hour and per day, split by push and fetch", () => {
    const landings = bucketLandings(
      [
        entry(0.1, "update by push"),
        entry(0.2, "update by push"),
        entry(5, "fetch --prune origin: fast-forward"),
        entry(30, "update by push"),
        entry(24 * 20, "update by push"),
      ].join("\n"),
      NOW,
    );
    expect(landings).not.toBeNull();
    expect(landings?.byPush).toBe(3);
    expect(landings?.byFetch).toBe(1);
    expect(landings?.perHour).toHaveLength(24);
    expect(landings?.perHour.at(-1)?.count).toBe(2);
    expect(landings?.perHour.reduce((sum, bucket) => sum + (bucket.count ?? 0), 0)).toBe(3);
    expect(landings?.perDay).toHaveLength(14);
    expect(landings?.perDay.reduce((sum, bucket) => sum + (bucket.count ?? 0), 0)).toBe(4);
    expect(landings?.perDay.every((bucket) => bucket.count !== null)).toBe(true);
    expect(landings?.lastUpdateAt).toBe(Math.floor((NOW - 0.1 * HOUR) / 1000) * 1000);
  });

  it("leaves periods before the reflog's oldest entry unmeasured rather than zero", () => {
    const landings = bucketLandings(entry(30, "update by push"), NOW);
    expect(landings?.measuredSince).toBe(Math.floor((NOW - 30 * HOUR) / 1000) * 1000);
    expect(landings?.perDay.slice(0, 10).every((bucket) => bucket.count === null)).toBe(true);
    expect(landings?.perDay.at(-1)?.count).toBe(0);
    expect(landings?.perHour.every((bucket) => bucket.count === 0)).toBe(true);
  });

  it("has nothing to measure for an empty reflog", () => {
    expect(bucketLandings("", NOW)).toBeNull();
  });
});

describe("controller readings", () => {
  it("parses a request line's local time and duration", () => {
    const line =
      "2026/11/30 16:06:51 INFO http request_id=abc method=GET route=/api/v1/runs/{run} status=200 dur_ms=87";
    expect(parseControllerLogLine(line)).toEqual({
      at: new Date(2026, 10, 30, 16, 6, 51).getTime(),
      durMs: 87,
    });
    expect(parseControllerLogLine("INFO http dur_ms=87")).toBeNull();
  });

  it("summarizes durations as mean and 90th percentile", () => {
    expect(summarizeLatency([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000], 60_000)).toEqual({
      windowMs: 60_000,
      requests: 10,
      meanMs: 550,
      p90Ms: 900,
    });
    expect(summarizeLatency([], 60_000)).toBeNull();
  });

  it("reads user and system ticks past a command name with spaces and parentheses", () => {
    const fields = Array.from({ length: 50 }, (_, index) => String(index));
    fields[11] = "2110221";
    fields[12] = "1907909";
    expect(parseProcCpuTicks(`456181 (spark (wing) d) ${fields.join(" ")}`)).toBe(4_018_130);
    expect(parseProcCpuTicks("garbage")).toBeNull();
  });
});
