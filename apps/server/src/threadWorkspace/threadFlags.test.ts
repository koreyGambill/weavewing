import { IsoDateTime, THREAD_FLAGS_LIMIT, ThreadId, type ThreadFlag } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { addFlag } from "./threadFlags.ts";
import { emptyWorkspace } from "./ThreadWorkspace.ts";

const at = IsoDateTime.make("2026-01-01T00:00:00.000Z");
const flag = (n: number): ThreadFlag => ({
  id: `F${n}`,
  reason: "Ready to send",
  source: { kind: "passage" },
  createdAt: at,
  runId: null,
  dismissedAt: at,
});

describe("addFlag", () => {
  it("refuses past the cap even when every flag is dismissed, and says dismissing frees nothing", () => {
    const flags = Array.from({ length: THREAD_FLAGS_LIMIT }, (_, index) => flag(index + 1));
    const full = { ...emptyWorkspace(ThreadId.make("thread")), flags };
    const refusal = addFlag(full, {
      reason: "Ready to send",
      source: { kind: "passage" },
      createdAt: at,
      runId: null,
    });
    expect(refusal).toMatchObject({ code: "invalid" });
    expect(refusal).toHaveProperty(
      "message",
      expect.stringContaining("dismissed flags still count"),
    );
    expect(refusal).toHaveProperty(
      "message",
      expect.not.stringContaining("Ask the user to dismiss"),
    );
  });
});
