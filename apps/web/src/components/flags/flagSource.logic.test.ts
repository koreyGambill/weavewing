import type { EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { flagSourceOpening } from "./flagSource.logic";

const ENV = "env-1" as EnvironmentId;
const here = { environmentId: ENV, threadId: "thread-a" as ThreadId };
const flagged = { environmentId: ENV, threadId: "thread-b" as ThreadId };

describe("flagSourceOpening", () => {
  it("opens another thread's passage in a tile, the shown thread's in place, else by route", () => {
    expect(flagSourceOpening(here, flagged, true)).toBe("tile");
    expect(flagSourceOpening(here, flagged, false)).toBe("route");
    expect(flagSourceOpening(flagged, flagged, true)).toBe("in-place");
    expect(flagSourceOpening(null, flagged, false)).toBe("route");
  });
});
