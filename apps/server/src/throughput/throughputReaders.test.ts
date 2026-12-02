// @effect-diagnostics nodeBuiltinImport:off -- Builds a throwaway Git repository to capture real reflog lines.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";

import {
  bucketLandings,
  cpuShare,
  parseControllerLogLine,
  parseJournal,
  parseProcCpuTicks,
  parseSchedulerQueue,
  percentile,
  reflogOrigin,
  summarizeControllerLog,
  summarizeDispatch,
  summarizeGates,
  summarizeLatency,
  type Journal,
} from "./throughputReaders.ts";

const HOUR = 3_600_000;
const MINUTE = 60_000;
const NOW = Date.parse("2026-11-30T18:30:00Z");

// @effect-diagnostics-next-line globalDate:off -- Fixtures write ISO times the way Sparkwing does.
const iso = (at: number) => new Date(at).toISOString();

function journal(
  records: ReadonlyArray<unknown>,
  page: unknown = { kind: "page", truncated: false },
) {
  return [...records, page].map((record) => JSON.stringify(record)).join("\n");
}
const grant = (minutesAgo: number, lease: string, waitMs?: number) => ({
  ts: iso(NOW - minutesAgo * MINUTE),
  kind: "grant",
  data: waitMs === undefined ? { lease_id: lease } : { lease_id: lease, wait_ms: waitMs },
});
const release = (minutesAgo: number, lease: string) => ({
  ts: iso(NOW - minutesAgo * MINUTE),
  kind: "release",
  data: { lease_id: lease },
});

/** Parses a synthetic journal, failing the test when it does not parse. */
function read(stdout: string): Journal {
  const parsed = parseJournal(stdout, false);
  if (typeof parsed === "string") throw new Error(`the synthetic journal did not parse: ${parsed}`);
  return parsed;
}

describe("percentile", () => {
  it("uses the nearest rank", () => {
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
    expect(percentile([5], 0.5)).toBe(5);
    expect(percentile([], 0.5)).toBeNull();
  });
});

describe("the scheduler's CPU split", () => {
  const queue = {
    resources: [
      {
        key: "cores",
        capacity: 16,
        held: 5.25,
        reserved: 2,
        external: 6,
        external_source: "measured",
        available: 2.75,
      },
    ],
    holders: [
      { usage: { cpu_measured: true, current_cpu_cores: 1.5 } },
      { usage: { cpu_measured: true, current_cpu_cores: 0.5 } },
    ],
    waiters: [{}, {}],
    external_measurement_age_ms: 3_000,
  };

  it("reads leases, sampled use, the outside estimate and its age", () => {
    expect(parseSchedulerQueue(JSON.stringify(queue))).toMatchObject({
      scheduler: {
        capacityCores: 16,
        heldCores: 5.25,
        admittedCores: 2,
        admittedMeasured: true,
        externalCores: 6,
        waiting: 2,
      },
      measurementAgeMs: 3_000,
    });
    expect(parseSchedulerQueue("{}")).toBeNull();
    expect(parseSchedulerQueue("not json")).toBeNull();
  });

  it("divides Sparkwing's outside estimate by its own admitted and outside total", () => {
    const reading = parseSchedulerQueue(JSON.stringify(queue));
    expect(reading && cpuShare(reading)).toEqual({
      share: 0.75,
      admittedCores: 2,
      externalCores: 6,
    });
  });

  it("treats an omitted external field with external_source measured as a measured zero", () => {
    const measuredZero = parseSchedulerQueue(
      JSON.stringify({
        ...queue,
        resources: [
          {
            key: "cores",
            capacity: 16,
            held: 5.25,
            reserved: 2,
            external_source: "measured",
            available: 8.75,
          },
        ],
      }),
    );
    expect(measuredZero?.scheduler.externalCores).toBe(0);
    expect(measuredZero && cpuShare(measuredZero)).toEqual({
      share: 0,
      admittedCores: 2,
      externalCores: 0,
    });
  });

  it("refuses to report an outside share when external_source is unattributed", () => {
    const unattributed = parseSchedulerQueue(
      JSON.stringify({
        ...queue,
        resources: [
          {
            key: "cores",
            capacity: 16,
            held: 4,
            reserved: 2,
            external: 2,
            external_source: "unattributed",
            available: 8,
          },
        ],
      }),
    );
    expect(unattributed?.scheduler.externalCores).toBeNull();
    expect(unattributed && cpuShare(unattributed)).toBe("unattributed");
  });

  it("is not measured while a holder has no sample, when unmeasured or unknown, or with no CPU", () => {
    const unsampled = parseSchedulerQueue(
      JSON.stringify({ ...queue, holders: [...queue.holders, { usage: { cpu_measured: false } }] }),
    );
    expect(unsampled && cpuShare(unsampled)).toBe("incomplete");
    const noUsage = parseSchedulerQueue(JSON.stringify({ ...queue, holders: [{}] }));
    expect(noUsage && cpuShare(noUsage)).toBe("incomplete");
    const unmeasured = parseSchedulerQueue(
      JSON.stringify({
        ...queue,
        resources: [{ key: "cores", capacity: 16, held: 0, external_source: "unmeasured" }],
      }),
    );
    expect(unmeasured && cpuShare(unmeasured)).toBe("no-external");
    const olderDaemon = parseSchedulerQueue(
      JSON.stringify({ ...queue, resources: [{ key: "cores", capacity: 16, held: 0 }] }),
    );
    expect(olderDaemon && cpuShare(olderDaemon)).toBe("no-external");
    const idle = parseSchedulerQueue(
      JSON.stringify({
        ...queue,
        holders: [],
        resources: [{ key: "cores", capacity: 16, held: 0, external_source: "measured" }],
      }),
    );
    expect(idle && cpuShare(idle)).toBe("no-cpu");
  });
});

describe("the admission journal", () => {
  it("counts admitted jobs, waits that were reported, and the first release of each lease", () => {
    const records = read(
      journal([
        grant(600, "a", 0),
        release(590, "a"),
        release(589, "a"),
        grant(300, "b", 400_000),
        release(280, "b"),
        grant(10, "c", 30_000),
        grant(9, "d"),
        // A lease granted before the window: its release alone counts nothing.
        release(5, "old"),
        // Outside the 24-hour window, and ahead of this clock.
        grant(2_000, "e", 900_000),
        grant(-5, "f", 900_000),
      ]),
    );
    expect(summarizeGates(records, { now: NOW, windowMs: 24 * HOUR })).toEqual({
      windowMs: 24 * HOUR,
      admitted: 4,
      waitSamples: 3,
      waitP50Ms: 30_000,
      waitP90Ms: 400_000,
      waitedOver5Min: 1,
      finished: 2,
      runP50Ms: 600_000,
      runP90Ms: 1_200_000,
      truncated: false,
    });
  });

  it("needs a complete answer ending in its page record", () => {
    expect(parseJournal("", false)).toBe("no-page");
    expect(parseJournal(JSON.stringify(grant(1, "a", 0)), false)).toBe("no-page");
    expect(parseJournal(journal([grant(1, "a", 0)]), true)).toBe("output-truncated");
    // The page marker is parsed, not matched as text inside another record.
    expect(
      parseJournal(JSON.stringify({ ts: iso(NOW), kind: "grant", note: '"kind":"page"' }), false),
    ).toBe("no-page");
    // An empty page cannot distinguish a quiet day from an empty Sparkwing home or missing journal.
    expect(parseJournal(journal([]), false)).toBe("no-records");
  });

  it("treats Sparkwing's skipped-record stderr warning as not measured", () => {
    expect(
      parseJournal(
        journal([grant(5, "a", 1_000), release(4, "a")]),
        false,
        "Skipped 2 unreadable journal records.\n",
      ),
    ).toBe("skipped-records");
    expect(parseJournal(journal([grant(5, "a", 1_000)]), false, "", true)).toBe("skipped-records");
  });

  it("skips and counts unusable records, and distrusts a journal with too many", () => {
    const good = Array.from({ length: 40 }, (_, index) => grant(index + 1, `ok-${index}`, 0));
    const parsed = parseJournal(
      journal([...good, { ts: iso(NOW), kind: "grant", data: {} }]),
      false,
    );
    expect(typeof parsed === "string" ? parsed : parsed.skipped).toBe(1);
    expect(
      parseJournal(journal([...good.slice(0, 10), { kind: "grant" }, "not a record"]), false),
    ).toBe("malformed");
  });

  it("reports the span a capped read covers instead of the full day", () => {
    const records = read(
      journal([grant(120, "a", 0), grant(60, "b", 0)], { kind: "page", truncated: true }),
    );
    const gates = summarizeGates(records, { now: NOW, windowMs: 24 * HOUR });
    expect(gates.truncated).toBe(true);
    expect(gates.windowMs).toBe(2 * HOUR);
  });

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
    expect(summarizeDispatch(records, { now: NOW, windowMs: 15 * MINUTE })).toEqual({
      windowMs: 15 * MINUTE,
      grants: 3,
      perMinute: 0.2,
    });
  });

  it("is not measured when a capped read does not reach back 15 minutes", () => {
    const capped = read(
      journal([grant(10, "a", 0), grant(2, "b", 0)], { kind: "page", truncated: true }),
    );
    expect(summarizeDispatch(capped, { now: NOW, windowMs: 15 * MINUTE })).toBeNull();
    const reaching = read(
      journal([grant(20, "a", 0), grant(2, "b", 0)], { kind: "page", truncated: true }),
    );
    expect(summarizeDispatch(reaching, { now: NOW, windowMs: 15 * MINUTE })?.grants).toBe(1);
  });
});

/** Runs git in `cwd` with a fixed identity; the test setup already isolates global config. */
function git(cwd: string, ...args: ReadonlyArray<string>) {
  return NodeChildProcess.execFileSync(
    "git",
    ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args],
    { cwd, encoding: "utf8" },
  );
}

describe("landings from the reflog", () => {
  it("classifies the messages git itself writes for a push, a fetch and anything else", () => {
    const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "throughput-reflog-"));
    try {
      git(root, "init", "--bare", "--initial-branch=main", "remote.git");
      git(root, "clone", "remote.git", "work");
      git(root, "clone", "remote.git", "other");
      const work = NodePath.join(root, "work");
      const other = NodePath.join(root, "other");
      git(work, "commit", "--allow-empty", "-m", "one");
      git(work, "push", "origin", "HEAD:main");
      git(work, "commit", "--allow-empty", "-m", "two");
      git(work, "push", "origin", "HEAD:main");
      git(other, "fetch", "origin");
      git(other, "checkout", "-b", "main", "origin/main");
      git(other, "commit", "--allow-empty", "-m", "three");
      git(other, "push", "origin", "HEAD:main");
      git(work, "fetch", "origin");
      git(work, "update-ref", "-m", "moved by hand", "refs/remotes/origin/main", "HEAD");
      const reflog = git(
        work,
        "reflog",
        "show",
        "--date=unix",
        "--format=%gd%x09%gs",
        "refs/remotes/origin/main",
        "--",
      );
      const subjects = reflog
        .trim()
        .split("\n")
        .map((line) => line.split("\t")[1] ?? "");
      expect(subjects.map(reflogOrigin)).toEqual(["other", "fetch", "push", "push"]);
      const latest = Math.max(
        ...reflog
          .trim()
          .split("\n")
          .map((line) => Number(/@\{(\d+)\}/.exec(line)?.[1]) * 1000),
      );
      const landings = bucketLandings(reflog, latest + MINUTE);
      expect(landings).toMatchObject({ byPush: 2, byFetch: 1, byOther: 1 });
      expect(landings?.perHour.reduce((sum, bucket) => sum + (bucket.count ?? 0), 0)).toBe(4);
    } finally {
      NodeFS.rmSync(root, { recursive: true, force: true });
    }
  });

  it("leaves periods before the reflog's oldest entry unmeasured rather than zero", () => {
    const entry = `origin/main@{${Math.floor((NOW - 30 * HOUR) / 1000)}}\tupdate by push`;
    const landings = bucketLandings(entry, NOW);
    expect(landings?.measuredSince).toBe(Math.floor((NOW - 30 * HOUR) / 1000) * 1000);
    expect(landings?.perDay.slice(0, 10).every((bucket) => bucket.count === null)).toBe(true);
    expect(landings?.perHour.every((bucket) => bucket.count === 0)).toBe(true);
    expect(bucketLandings("", NOW)).toBeNull();
  });

  it("covers the full 24 hours ending at now, including updates from 23 to 24 hours ago", () => {
    const reflog = [
      `origin/main@{${Math.floor((NOW - 24 * HOUR - 5 * MINUTE) / 1000)}}\tupdate by push`,
      `origin/main@{${Math.floor((NOW - 23 * HOUR - 45 * MINUTE) / 1000)}}\tupdate by push`,
      `origin/main@{${Math.floor((NOW - 10 * MINUTE) / 1000)}}\tupdate by push`,
    ].join("\n");
    const landings = bucketLandings(reflog, NOW);
    expect(landings?.perHour).toHaveLength(24);
    expect(landings?.perHour.reduce((sum, bucket) => sum + (bucket.count ?? 0), 0)).toBe(2);
    expect(landings?.perHour[0]).toEqual({ startAt: NOW - 24 * HOUR, count: 1 });
    expect(landings?.perHour.at(-1)).toEqual({ startAt: NOW - HOUR, count: 1 });
  });
});

describe("the controller's log", () => {
  function logTime(at: number) {
    // @effect-diagnostics-next-line globalDate:off -- The controller writes local wall-clock time.
    const date = new Date(at);
    const pad = (value: number) => String(value).padStart(2, "0");
    return `${date.getFullYear()}/${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }
  const line = (at: number, durMs: number) =>
    `${logTime(at)} INFO http request_id=r method=GET route=/api/v1/runs status=200 dur_ms=${durMs}`;
  const WINDOW = 15 * MINUTE;

  it("parses a request line's local time and duration", () => {
    expect(parseControllerLogLine(line(NOW, 87))).toEqual({
      at: Math.floor(NOW / 1000) * 1000,
      durMs: 87,
    });
    expect(parseControllerLogLine("INFO http dur_ms=87")).toBeNull();
  });

  it("counts only requests inside the window, never ones ahead of the clock", () => {
    const lines = [line(NOW - 20 * MINUTE, 999), line(NOW - 60_000, 100), line(NOW - 30_000, 300)];
    expect(summarizeControllerLog(lines, NOW, WINDOW)).toMatchObject({ requests: 2, meanMs: 200 });
    expect(
      summarizeControllerLog([...lines, line(NOW + 60_000, 5_000)], NOW, WINDOW),
    ).toMatchObject({ requests: 2, meanMs: 200 });
  });

  it("reads no request records, a changed format and times running backwards as not measured", () => {
    expect(summarizeControllerLog(["2026/11/30 10:00:00 INFO started"], NOW, WINDOW)).toBe(
      "no-records",
    );
    expect(summarizeControllerLog([line(NOW - 20 * MINUTE, 5)], NOW, WINDOW)).toBe("no-records");
    expect(
      summarizeControllerLog(
        [line(NOW - 60_000, 5), "garbled dur_ms=5", "garbled dur_ms=6"],
        NOW,
        WINDOW,
      ),
    ).toBe("unreadable");
    expect(
      summarizeControllerLog([line(NOW - 60_000, 5), line(NOW - 10 * MINUTE, 5)], NOW, WINDOW),
    ).toBe("out-of-order");
  });

  it("declines a window that crosses a change of the local UTC offset", () => {
    const saved = process.env.TZ;
    process.env.TZ = "America/Denver";
    try {
      // Daylight time ended at 08:00 UTC on 1 November 2026 in Denver.
      const afterChange = Date.parse("2026-11-01T08:05:00Z");
      expect(summarizeControllerLog([], afterChange, WINDOW)).toBe("clock-change");
    } finally {
      if (saved === undefined) delete process.env.TZ;
      else process.env.TZ = saved;
    }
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
