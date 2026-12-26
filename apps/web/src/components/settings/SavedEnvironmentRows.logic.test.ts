import type { EnvironmentConnectionPresentation } from "@weave/client-runtime/connection";
import { describe, expect, it } from "vite-plus/test";

import { savedBackendStatus } from "./SavedEnvironmentRows.logic";

const status = (connection: EnvironmentConnectionPresentation, enabled = true) =>
  savedBackendStatus({ entry: { enabled }, connection });

describe("savedBackendStatus", () => {
  it("offers pairing again only for an expired session or removed access", () => {
    expect(status({ phase: "session-expired", error: "expired", traceId: "trace-1" })).toEqual({
      text: "Session expired",
      tone: "error",
      pairAgain: true,
    });
    expect(status({ phase: "access-removed", error: "removed", traceId: null })).toEqual({
      text: "Access removed",
      tone: "error",
      pairAgain: true,
      deleteData: true,
    });
    expect(status({ phase: "error", error: "invalid", traceId: null })).not.toHaveProperty(
      "pairAgain",
    );
    expect(status({ phase: "unsupported", error: null, traceId: null })).not.toHaveProperty(
      "pairAgain",
    );
    expect(
      status({ phase: "session-expired", error: null, traceId: null }, false),
    ).not.toHaveProperty("pairAgain");
  });
});
