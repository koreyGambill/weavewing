import * as Context from "effect/Context";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Tracer from "effect/Tracer";

import { randomUUID } from "../lib/utils";

/** `service.instance.id` for this page load, shared by every resource the UI exports. */
export const serviceInstanceId = randomUUID();

let delegate: Tracer.Tracer | null = null;

export function setDelegate(next: Tracer.Tracer | null): void {
  delegate = next;
}

export function hasDelegate(): boolean {
  return delegate !== null;
}

/** `start` is a `performance.now()` time, `duration` is in milliseconds. */
export interface FinishedSpan {
  readonly name: string;
  readonly start: number;
  readonly duration: number;
  readonly attributes: Readonly<Record<string, string | number>>;
}

export function recordSpan({ name, start, duration, attributes }: FinishedSpan) {
  const nanos = (time: number) => BigInt(Math.round((performance.timeOrigin + time) * 1_000_000));
  const span = delegate?.span({
    name,
    parent: Option.none(),
    annotations: Context.empty(),
    links: [],
    startTime: nanos(start),
    kind: "internal",
    root: true,
    sampled: true,
  });
  if (!span) return;
  for (const [key, value] of Object.entries(attributes)) span.attribute(key, value);
  span.end(nanos(start + duration), Exit.void);
}

// Install before exporters exist so spans reach whichever exporter is configured later.
export const layer = Layer.succeed(
  Tracer.Tracer,
  Tracer.make({
    span(options) {
      return delegate?.span(options) ?? new Tracer.NativeSpan(options);
    },
  }),
);
