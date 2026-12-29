import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import type { TraceRecord } from "@weave/shared/observability";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import { compareActionTimes } from "../../scripts/compare-action-times.ts";
import * as ActionTimes from "./ActionTimes.ts";

const span = (
  name: string,
  durationMs: number,
  attributes: Record<string, unknown> = {},
  exit: "Success" | "Interrupted" = "Success",
) =>
  ({
    type: "effect-span",
    name,
    traceId: "t",
    spanId: "s",
    sampled: true,
    kind: "internal",
    startTimeUnixNano: "0",
    endTimeUnixNano: "0",
    durationMs,
    attributes,
    events: [],
    links: [],
    exit: exit === "Success" ? { _tag: exit } : { _tag: exit, cause: "" },
  }) satisfies TraceRecord;

const decodeDay = Schema.decodeEffect(ActionTimes.DayTimes);
const opened = span("ws.orchestrationV2.subscribeThread", 100);
const noon = Date.UTC(2026, 11, 26, 12);
const minutes = (count: number) => count * 60_000;

it.layer(NodeServices.layer)("the daily file of action times", (it) => {
  const setup = Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "action-times-" });
    const saves = yield* Queue.unbounded<void>();
    yield* TestClock.setTime(noon);
    const start = Effect.fn("start")(function* (
      version = "1.0.0 aaa",
      gitStarter?: () => { side: "on" | "off" | undefined; since: number },
    ) {
      const scope = yield* Scope.make();
      const times = yield* ActionTimes.make({
        directory,
        version,
        ...(gitStarter && { gitStarter }),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          rename: (from, to) => fs.rename(from, to).pipe(Effect.tap(Queue.offer(saves, undefined))),
        }),
        Scope.provide(scope),
      );
      return { ...times, stop: Scope.close(scope, Exit.void) };
    });
    const read = Effect.fn("read")(function* (day = "2026-12-26") {
      const text = yield* fs.readFileString(`${directory}/${day}.json`);
      return yield* decodeDay(text);
    });
    const counts = read().pipe(
      Effect.map((versions) =>
        versions.map(({ version, actions }) => [
          version,
          Object.values(actions["Open a thread"] ?? {}),
        ]),
      ),
    );
    return { fs, directory, saves, start, read, counts };
  });

  it.effect("keeps times with and without the Git starter apart", () =>
    Effect.gen(function* () {
      const { start, counts } = yield* setup;
      let side: "on" | "off" | undefined = "on";
      let since = 0;
      const times = yield* start("1.0.0 aaa", () => ({ side, since }));
      times.add(span("ws.orchestrationV2.subscribeThread", 100));
      side = "off";
      times.add(span("ws.orchestrationV2.subscribeThread", 100));
      times.add(span("ws.orchestrationV2.subscribeThread", 100));
      side = "on";
      times.add(span("ws.orchestrationV2.subscribeThread", 100));
      times.add(span("ws.orchestrationV2.subscribeThread", 100));
      side = undefined;
      times.add(span("ws.orchestrationV2.subscribeThread", 100));
      // Git changed its way while this one ran, so it counts for neither side.
      const spanning = span("ws.orchestrationV2.subscribeThread", 100);
      for (side of ["on", "off", undefined] as const) {
        since = Number(spanning.startTimeUnixNano) / 1e6 + 1;
        times.add(spanning);
      }
      yield* times.stop;
      expect(yield* counts).toEqual([
        ["1.0.0 aaa | git starter off", [2]],
        ["1.0.0 aaa | git starter on", [3]],
        ["1.0.0 aaa", [1]],
      ]);
    }),
  );

  it.effect("adds up starts of one day, and keeps versions apart", () =>
    Effect.gen(function* () {
      const { start, counts } = yield* setup;
      for (const version of ["1.0.0 aaa", "1.0.0 bbb", "1.0.0 aaa"]) {
        const run = yield* start(version);
        run.add(opened);
        run.add(opened);
        yield* run.stop;
      }
      expect(yield* counts).toEqual([
        ["1.0.0 bbb", [2]],
        ["1.0.0 aaa", [4]],
      ]);
    }),
  );

  it.effect("has all but the last minutes after a crash, once", () =>
    Effect.gen(function* () {
      const { start, saves, counts } = yield* setup;
      const crashed = yield* start();
      crashed.add(opened);
      crashed.add(opened);
      yield* TestClock.adjust(minutes(10));
      yield* Queue.take(saves);
      crashed.add(opened);
      // Never stopped, so its last one is lost.
      const next = yield* start();
      next.add(opened);
      yield* next.stop;
      expect(yield* counts).toEqual([["1.0.0 aaa", [3]]]);
    }),
  );

  it.effect("starts a new file after midnight and removes files older than 90 days", () =>
    Effect.gen(function* () {
      const { fs, directory, start, read } = yield* setup;
      for (const name of ["2026-09-27.json", "2026-09-28.json", "notes.json"]) {
        yield* fs.writeFileString(`${directory}/${name}`, "[]");
      }
      yield* TestClock.setTime(noon + minutes(12 * 60 - 5));
      const run = yield* start();
      expect(yield* fs.exists(`${directory}/2026-09-27.json`)).toBe(true);
      run.add(opened);
      yield* TestClock.setTime(noon + minutes(12 * 60 + 5));
      yield* run.save;
      run.add(opened);
      yield* run.stop;
      expect((yield* fs.readDirectory(directory)).toSorted()).toEqual([
        "2026-09-28.json",
        "2026-12-26.json",
        "2026-12-27.json",
        "notes.json",
      ]);
      expect(yield* read("2026-12-27")).toHaveLength(1);
    }),
  );

  it.effect("holds listed actions that succeeded, and nothing a span says besides", () =>
    Effect.gen(function* () {
      const { fs, directory, start } = yield* setup;
      const run = yield* start();
      const secret = { "weave.thread_id": "secret", title: "secret", "url.path": "/secret" };
      run.add(span("ws.rpc.git.status", 5, secret));
      run.add(
        span("ws.rpc.orchestration.dispatchCommand", 5, {
          ...secret,
          "orchestration_v2.command_type": "message.dispatch",
        }),
      );
      run.add(span("ws.rpc.projects.subscribeSecret", 5));
      run.add(span("secret", 5));
      run.add(span("orchestrationV2.providerTurnStart.start", 5));
      run.add(span("readChatReplaySource", 5));
      // As the page reports them: only a click or key press from 100 ms, a frame from 200 ms.
      run.add(span("web.input.slow", 100, { ...secret, "weave.input": "pointer" }));
      run.add(span("web.input.slow", 100, { ...secret, "weave.input": "key" }));
      for (const odd of [["pointer"], { toString: 1 }, null])
        run.add(span("web.input.slow", 100, { "weave.input": odd }));
      run.add(span("web.frame.long", 200, { ...secret, "weave.since_input_ms": 5 }));
      run.add(span("ws.rpc.vcs.pull", 5, {}, "Interrupted"));
      run.add(span("ws.rpc.vcs.pull", Number.NaN));
      yield* run.stop;
      const text = yield* fs.readFileString(`${directory}/2026-12-26.json`);
      expect(text).not.toContain("secret");
      const [day] = yield* decodeDay(text);
      expect(day?.actions).toEqual({
        "Files and branches": { 17: 1 },
        "Send a message": { 17: 1 },
        "Start the agent's turn": { 17: 1 },
        "Start a turn: read the chat to replay": { 17: 1 },
        "Only slow ones: click": { 48: 1 },
        "Only slow ones: key press": { 48: 1 },
        "Only slow ones: page stood still": { 56: 1 },
      });
    }),
  );

  it.effect("writes nothing when nobody did anything", () =>
    Effect.gen(function* () {
      const { fs, directory, start } = yield* setup;
      const run = yield* start();
      run.add(span("sqlite", 5));
      yield* run.stop;
      expect(yield* fs.readDirectory(directory)).toEqual([]);
    }),
  );
});

const day = (version: string, load: number, actions: Record<string, Record<string, number>>) => [
  { version, load, saves: 1, actions },
];
// Buckets: 48 is 97 ms, 49 is 107 ms, 56 is 208 ms.
const fast = { 47: 100, 48: 200, 49: 100 };

it("names what got slower, and what has too little data", () => {
  const report = compareActionTimes([
    day("1 aaa", 2, { Open: fast, Search: fast, Rare: { 48: 19 } }),
    day("1 bbb", 6, { Open: { 55: 100, 56: 200, 57: 100 }, Search: fast, Rare: { 90: 400 } }),
  ]);
  expect(report).toContain("1 aaa to 1 bbb\nSlower: Open\nToo little data to say: Rare\n");
  expect(report).toContain("Load of the computer: 2.0 to 6.0");
  expect(report).toMatch(/\| Open \| 400 to 400 \| 97 to 210 ms, slower/);
  expect(report).toMatch(/\| Search .* at most 10% slower/);
});

it("counts what is only reported when slow, but calls it neither slower nor faster", () => {
  const name = "Only slow ones: click";
  const report = compareActionTimes([
    day("1 aaa", 1, { [name]: { 49: 400, 60: 40 } }),
    // The many short ones got faster still and are no longer reported.
    day("1 bbb", 1, { [name]: { 60: 40 } }),
  ]);
  expect(report).toContain("Slower: nothing\nToo little data to say: nothing\n");
  expect(report).toMatch(
    /\| Only slow ones: click \| 440 to 40 \| not compared \| not compared \|/,
  );
});

it("finds a slower tail behind an unchanged median", () => {
  const report = compareActionTimes([
    day("1 aaa", 1, { Open: { 48: 500 } }),
    day("1 bbb", 1, { Open: { 48: 440, 80: 60 } }),
  ]);
  expect(report).toContain("Slower: Open");
});

it("adds up the days of a version and compares with an earlier one by name", () => {
  const half = { Open: { 48: 15 } };
  const days = [day("1 aaa", 1, half), day("1 aaa", 1, half), day("1 bbb", 1, half)];
  const newest = day("1 ccc", 1, { Open: { 56: 30 } });
  expect(compareActionTimes([...days, newest])).toContain("Too little data to say: Open");
  expect(compareActionTimes([...days, newest], "aaa")).toContain("Slower: Open");
  expect(compareActionTimes(days.slice(0, 2))).toBe("No earlier version to compare with.");
});
