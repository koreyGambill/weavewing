// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto would add a service and an error for two random ids.
import * as NodeCrypto from "node:crypto";

import type { PhoneTiming } from "@weave/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";

import * as ServerSettings from "../serverSettings.ts";
import * as BrowserTraceCollector from "./BrowserTraceCollector.ts";

/** Writes one timing to the trace file, which no export reads, if the user allows it right then. */
export const recordPhoneTiming = Effect.fnUntraced(function* (timing: PhoneTiming) {
  const { getSettings } = yield* ServerSettings.ServerSettingsService;
  const collector = yield* BrowserTraceCollector.BrowserTraceCollector;
  const start = (yield* Clock.currentTimeMillis) - timing.startedAgoMs;
  const record = {
    type: "otlp-span",
    name: timing.name,
    kind: "internal",
    traceId: NodeCrypto.randomBytes(16).toString("hex"),
    spanId: NodeCrypto.randomBytes(8).toString("hex"),
    sampled: true,
    startTimeUnixNano: `${start}000000`,
    endTimeUnixNano: `${start + timing.durationMs}000000`,
    durationMs: timing.durationMs,
    attributes: "loaded" in timing ? { "weave.loaded": timing.loaded } : {},
    events: [],
    links: [],
    resourceAttributes: { "service.name": "weave-mobile" },
    scope: { attributes: {} },
  } as const;
  const allowed = yield* getSettings.pipe(
    Effect.map((settings) => settings.recordPhoneTimings),
    Effect.orElseSucceed(() => false),
  );
  if (allowed) yield* collector.record([record]);
}, Effect.withTracerEnabled(false));
