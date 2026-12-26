import { DEFAULT_SERVER_SETTINGS, PhoneTiming } from "@weave/contracts";
import type { TraceRecord } from "@weave/shared/observability";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSettings from "../serverSettings.ts";
import * as BrowserTraceCollector from "./BrowserTraceCollector.ts";
import { recordPhoneTiming } from "./PhoneTimings.ts";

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

it.effect("writes the agreed fields, only while the setting is on", () =>
  Effect.gen(function* () {
    const written: Array<TraceRecord> = [];
    const allowed = yield* Ref.make(false);
    const record = recordPhoneTiming(opened).pipe(
      Effect.provideService(ServerSettings.ServerSettingsService, {
        getSettings: Ref.get(allowed).pipe(
          Effect.map((recordPhoneTimings) => ({ ...DEFAULT_SERVER_SETTINGS, recordPhoneTimings })),
        ),
      } as unknown as ServerSettings.ServerSettingsService["Service"]),
      Effect.provideService(BrowserTraceCollector.BrowserTraceCollector, {
        record: (records) => Effect.sync(() => void written.push(...records)),
      }),
    );
    yield* TestClock.setTime(10_000);
    yield* record;
    expect(written).toEqual([]);
    yield* Ref.set(allowed, true);
    yield* record;
    const [{ traceId, spanId, ...rest } = expect.fail()] = written;
    expect([traceId, spanId].map((id) => id.length)).toEqual([32, 16]);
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
    yield* record;
    expect(written).toHaveLength(1);
  }),
);
