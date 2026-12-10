import { ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { canHaveDelegates } from "./threadSettled.ts";

const lead = ThreadId.make("lead");

describe("canHaveDelegates", () => {
  it("is true for a lead or fork and false for a subagent", () => {
    expect(
      canHaveDelegates({
        lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: lead },
      }),
    ).toBe(true);
    expect(
      canHaveDelegates({
        lineage: { parentThreadId: lead, relationshipToParent: "fork", rootThreadId: lead },
      }),
    ).toBe(true);
    expect(
      canHaveDelegates({
        lineage: { parentThreadId: lead, relationshipToParent: "subagent", rootThreadId: lead },
      }),
    ).toBe(false);
  });
});
