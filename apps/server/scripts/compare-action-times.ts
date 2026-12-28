// @effect-diagnostics nodeBuiltinImport:off globalConsole:off - a standalone reader that never loads the server.
import * as NodeFS from "node:fs";

import * as Schema from "effect/Schema";

import { bucketMs, DayTimes, ONLY_SLOW } from "../src/observability/ActionTimes.ts";

const decodeDay = Schema.decodeSync(DayTimes);
type Counts = Record<string, number>;

const MIN_COUNT = 20;
/** Smaller changes are not worth a look. */
const MIN_CHANGE = 1.2;
/** 99%: with 40 comparisons a run, 95% would raise a false alarm too often. */
const Z = 2.58;

const total = (counts: Counts) => Object.values(counts).reduce((sum, count) => sum + count, 0);

/** The percentile and the range its true value lies in, or undefined when there are too few. */
function estimate(counts: Counts, p: number) {
  const buckets = Object.entries(counts).toSorted(([a], [b]) => Number(a) - Number(b));
  const n = total(counts);
  const at = (rank: number) => {
    let seen = 0;
    return bucketMs(Number(buckets.find(([, count]) => (seen += count) >= rank)?.[0]));
  };
  const spread = Z * Math.sqrt(n * p * (1 - p));
  const [low, high] = [Math.floor(p * n - spread), Math.ceil(p * n + spread) + 1];
  if (n < MIN_COUNT || low < 1 || high > n) return undefined;
  return { ms: at(Math.ceil(p * n)), low: at(low), high: at(high) };
}

function compare(before: Counts, after: Counts, p: number) {
  const [old, now] = [estimate(before, p), estimate(after, p)];
  if (old === undefined || now === undefined) return { verdict: "too few", text: "too few" };
  const verdict =
    now.low > old.high && now.ms >= old.ms * MIN_CHANGE
      ? "slower"
      : now.high < old.low && old.ms >= now.ms * MIN_CHANGE
        ? "faster"
        : `at most ${Math.round((bucketMs(1) * Math.max(1, now.high / old.low) - 1) * 100)}% slower`;
  return {
    verdict,
    text: `${Number(old.ms.toPrecision(2))} to ${Number(now.ms.toPrecision(2))} ms, ${verdict}`,
  };
}

/** Takes the days from oldest to newest. `wanted` is part of the version to compare with. */
export function compareActionTimes(days: ReadonlyArray<typeof DayTimes.Type>, wanted = "") {
  const versions = new Map<string, { load: number; saves: number; actions: Map<string, Counts> }>();
  for (const { version, load, saves, actions } of days.flat()) {
    const sum = versions.get(version) ?? { load: 0, saves: 0, actions: new Map<string, Counts>() };
    // The version that ran last comes last.
    versions.delete(version);
    versions.set(version, sum);
    sum.load += load;
    sum.saves += saves;
    for (const [action, counts] of Object.entries(actions)) {
      const into = sum.actions.get(action) ?? {};
      for (const [bucket, count] of Object.entries(counts)) {
        into[bucket] = (into[bucket] ?? 0) + count;
      }
      sum.actions.set(action, into);
    }
  }
  const newest = [...versions].at(-1);
  const previous = [...versions].slice(0, -1).findLast(([version]) => version.includes(wanted));
  if (newest === undefined || previous === undefined) return "No earlier version to compare with.";

  const names = new Set([...previous[1].actions.keys(), ...newest[1].actions.keys()]);
  const rows = [...names].toSorted().map((action) => {
    const old = previous[1].actions.get(action) ?? {};
    const now = newest[1].actions.get(action) ?? {};
    // Once a quick one drops below the limit it is missing, and the rest look slower.
    const judge = (p: number) =>
      action.startsWith(ONLY_SLOW)
        ? { verdict: "not compared", text: "not compared" }
        : compare(old, now, p);
    const [median, p95] = [judge(0.5), judge(0.95)];
    return { action, median, p95, count: `${total(old)} to ${total(now)}` };
  });
  const list = (found: typeof rows) => found.map(({ action }) => action).join("; ") || "nothing";
  const [oldLoad, newLoad] = [previous, newest].map(([, { load, saves }]) => load / saves);
  return [
    `${previous[0]} to ${newest[0]}`,
    `Slower: ${list(rows.filter((row) => [row.median.verdict, row.p95.verdict].includes("slower")))}`,
    `Too little data to say: ${list(rows.filter((row) => row.median.verdict === "too few"))}`,
    `Load of the computer: ${oldLoad?.toFixed(1)} to ${newLoad?.toFixed(1)}. A busier computer makes everything slower.`,
    "",
    "| action | count | median | 95% |",
    "| :-- | --: | :-- | :-- |",
    ...rows.map((row) => `| ${row.action} | ${row.count} | ${row.median.text} | ${row.p95.text} |`),
  ].join("\n");
}

if (import.meta.main) {
  const [directory, wanted] = process.argv.slice(2);
  if (directory === undefined) {
    console.error("Usage: compare-action-times.ts <logs/action-times> [part of an older version]");
    process.exitCode = 1;
  } else {
    const names = NodeFS.readdirSync(directory).filter((name) => name.endsWith(".json"));
    const days = names
      .toSorted()
      .map((name) => NodeFS.readFileSync(`${directory}/${name}`, "utf8"))
      .map((text) => decodeDay(text));
    console.log(compareActionTimes(days, wanted));
  }
}
