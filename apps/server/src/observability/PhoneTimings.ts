// @effect-diagnostics-next-line nodeBuiltinImport:off -- Effect's Crypto would add a service and an error for two random ids.
import * as NodeCrypto from "node:crypto";

import type { PhoneTiming } from "@weave/contracts";
import { RotatingFileSink, RotatingFileSinkError } from "@weave/shared/logging";
import type { TraceRecord } from "@weave/shared/observability";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";

/** One file of this size and one rotated copy. A timing takes about 400 bytes. */
export const MAX_BYTES = 2 * 1024 * 1024;

/**
 * What the phone app says about how fast it responds, in a file of its own: the trace file rotates
 * within hours. No export reads it.
 */
export class PhoneTimings extends Context.Service<
  PhoneTimings,
  {
    /** Writes one timing if the user allows it right then. */
    readonly record: (timing: PhoneTiming) => Effect.Effect<void>;
  }
>()("weave/observability/PhoneTimings") {}

const encodeLine = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

export const make = Effect.fn("PhoneTimings.make")(function* ({
  filePath,
  maxBytes = MAX_BYTES,
}: {
  readonly filePath: string;
  readonly maxBytes?: number;
}) {
  const { getSettings } = yield* ServerSettings.ServerSettingsService;
  const sinkError = (operation: "initialize" | "write") => (cause: unknown) =>
    new RotatingFileSinkError({ operation, filePath, cause });
  const sink = yield* Effect.try({
    try: () => new RotatingFileSink({ filePath, maxBytes, maxFiles: 1, throwOnError: true }),
    catch: sinkError("initialize"),
  }).pipe(
    Effect.catch(() =>
      Effect.logWarning("phone timings file unavailable", { filePath }).pipe(Effect.as(undefined)),
    ),
  );

  return PhoneTimings.of({
    record: Effect.fnUntraced(function* (timing) {
      if (sink === undefined) return;
      const start = (yield* Clock.currentTimeMillis) - timing.startedAgoMs;
      const span: TraceRecord = {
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
      };
      const allowed = yield* getSettings.pipe(
        Effect.map((settings) => settings.recordPhoneTimings),
        Effect.orElseSucceed(() => false),
      );
      if (!allowed) return;
      yield* encodeLine(span).pipe(
        Effect.flatMap((line) =>
          Effect.try({ try: () => sink.write(`${line}\n`), catch: sinkError("write") }),
        ),
        Effect.catch(() => Effect.logWarning("phone timings write failed", { filePath })),
      );
    }, Effect.withTracerEnabled(false)),
  });
});

export const layer = Layer.effect(
  PhoneTimings,
  Effect.gen(function* () {
    const { serverTracePath } = yield* ServerConfig.ServerConfig;
    const path = yield* Path.Path;
    return yield* make({
      filePath: path.join(path.dirname(serverTracePath), "phone-timings.ndjson"),
    });
  }),
);
