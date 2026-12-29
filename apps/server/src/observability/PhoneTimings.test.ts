import { DEFAULT_SERVER_SETTINGS, PhoneTiming } from "@weave/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as PhoneTimings from "./PhoneTimings.ts";

const opened = {
  name: "mobile.thread.open",
  startedAgoMs: 900,
  durationMs: 400,
  loaded: "resumed",
} as const;

const decode = Schema.decodeUnknownEffect(PhoneTiming);

it.effect.each([
  ["another name", { ...opened, name: "web.input.slow" }],
  ["a field beyond the agreed ones", { ...opened, title: "Plans" }],
  ["a field named like an object's own method", { ...opened, toString: "Plans" }],
  ["a field named like an object's constructor", { ...opened, constructor: "Plans" }],
  ["a load on a tap", { ...opened, name: "mobile.input.slow" }],
  ["another load", { ...opened, loaded: "Plans" }],
  ["an opening without its load", { ...opened, loaded: undefined }],
  ["a time out of range", { ...opened, durationMs: 60_001 }],
  ["a time with a fraction", { ...opened, startedAgoMs: 0.5 }],
  ["several at once", [opened, opened]],
])("refuses %s", ([, input]) =>
  Effect.gen(function* () {
    expect(Exit.isSuccess(yield* Effect.exit(decode(opened)))).toBe(true);
    expect(Exit.isFailure(yield* Effect.exit(decode(input)))).toBe(true);
  }),
);

const readRecords = Effect.fn("readRecords")(function* (path: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(path))) return [];
  return (yield* fs.readFileString(path))
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
});

it.layer(NodeServices.layer)("the file of phone timings", (it) => {
  const setup = Effect.fn("setup")(function* (maxBytes?: number) {
    const fs = yield* FileSystem.FileSystem;
    const directory = yield* fs.makeTempDirectoryScoped({ prefix: "phone-timings-" });
    const filePath = `${directory}/phone-timings.ndjson`;
    const allowed = yield* Ref.make(false);
    const timings = yield* PhoneTimings.make({
      filePath,
      ...(maxBytes === undefined ? {} : { maxBytes }),
    }).pipe(
      Effect.provideService(ServerSettings.ServerSettingsService, {
        getSettings: Ref.get(allowed).pipe(
          Effect.map((recordPhoneTimings) => ({ ...DEFAULT_SERVER_SETTINGS, recordPhoneTimings })),
        ),
      } as unknown as ServerSettings.ServerSettingsService["Service"]),
    );
    return { filePath, allowed, timings };
  });

  it.effect("gets the agreed fields, only while the setting is on", () =>
    Effect.gen(function* () {
      const { filePath, allowed, timings } = yield* setup();
      yield* TestClock.setTime(10_000);
      yield* timings.record(opened);
      expect(yield* readRecords(filePath)).toEqual([]);
      yield* Ref.set(allowed, true);
      yield* timings.record(opened);
      const written = yield* readRecords(filePath);
      expect(written).toHaveLength(1);
      const { traceId, spanId, ...rest } = written[0]!;
      expect([traceId, spanId].map((id) => String(id).length)).toEqual([32, 16]);
      expect(rest).toEqual({
        type: "otlp-span",
        name: "mobile.thread.open",
        kind: "internal",
        sampled: true,
        startTimeUnixNano: "9100000000",
        endTimeUnixNano: "9500000000",
        durationMs: 400,
        attributes: { "weave.loaded": "resumed" },
        events: [],
        links: [],
        resourceAttributes: { "service.name": "weave-mobile" },
        scope: { attributes: {} },
      });
      yield* Ref.set(allowed, false);
      yield* timings.record(opened);
      expect(yield* readRecords(filePath)).toHaveLength(1);
    }),
  );

  it.effect("keeps a week of 500 a day, and never more than two files of its size", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const { filePath, allowed, timings } = yield* setup();
      yield* Ref.set(allowed, true);
      yield* timings.record(opened);
      const { size } = yield* fs.stat(filePath);
      expect(PhoneTimings.MAX_BYTES / Number(size)).toBeGreaterThan(7 * 500);

      const small = yield* setup(3 * Number(size));
      yield* Ref.set(small.allowed, true);
      yield* Effect.replicateEffect(small.timings.record(opened), 20, { discard: true });
      expect(yield* readRecords(small.filePath)).toHaveLength(2);
      expect(yield* readRecords(`${small.filePath}.1`)).toHaveLength(3);
      expect(yield* fs.exists(`${small.filePath}.2`)).toBe(false);
    }),
  );
});
