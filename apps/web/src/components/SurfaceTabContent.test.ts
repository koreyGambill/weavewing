import { scopedThreadKey, scopeThreadRef } from "@weave/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@weave/contracts";
import { expect, it } from "vite-plus/test";

import { surfaceTitle } from "./SurfaceTabContent";

it("names a related thread's tab by its own environment's title, not a namesake's", () => {
  const threadId = ThreadId.make("shared-id");
  const here = scopeThreadRef(EnvironmentId.make("here"), threadId);
  const there = scopeThreadRef(EnvironmentId.make("there"), threadId);
  const titles = new Map([[scopedThreadKey(there), "Renamed there"]]);
  const tab = (threadRef: typeof here) =>
    surfaceTitle(
      {
        id: `related-thread:${scopedThreadKey(threadRef)}`,
        kind: "related-thread",
        threadRef,
        relation: "thread",
        title: "Title when opened",
      },
      {},
      new Map(),
      new Map([[threadId, "Side chat here"]]),
      titles,
    );

  expect(tab(there)).toBe("Renamed there");
  expect(tab(here)).toBe("Title when opened");
});
