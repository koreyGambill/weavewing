import * as Schema from "effect/Schema";
import { describe, expect, it } from "@effect/vitest";

import { ThroughputSummary } from "./throughput.ts";

const decodeSummary = Schema.decodeUnknownSync(ThroughputSummary);

const notMeasured = (reason: string) => ({
  status: "not-measured",
  measuredAt: 1,
  source: "Sparkwing queue",
  reason,
  detail: "Reading it failed.",
});

describe("ThroughputSummary", () => {
  it("decodes a not-measured reason this client does not know, so new reasons stay compatible", () => {
    const summary = {
      generatedAt: 1,
      machine: notMeasured("a-reason-added-later"),
      scheduler: notMeasured("stopped"),
      cpuShare: notMeasured("incomplete"),
      gates: notMeasured("missing"),
      landings: notMeasured("no-project"),
      controllerCpu: notMeasured("unsupported"),
      dispatch: notMeasured("not-covered"),
      controllerLatency15m: notMeasured("idle"),
      controllerLatency24h: notMeasured("too-costly"),
    };
    expect(decodeSummary(summary).machine).toMatchObject({
      reason: "a-reason-added-later",
    });
  });
});
