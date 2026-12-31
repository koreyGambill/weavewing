import { describe, expect, it } from "@effect/vitest";

import {
  isDefaultThreadRowItems,
  orderedThreadRowItems,
  resolveThreadRowPlacement,
  THREAD_ROW_ITEMS,
} from "./sidebarRowItems.ts";

const pullRequests = THREAD_ROW_ITEMS.find((item) => item.id === "pullRequests")!;

describe("thread row items", () => {
  it("places an item by override and ignores an unknown placement", () => {
    expect(resolveThreadRowPlacement({ pullRequests: "title" }, pullRequests)).toBe("title");
    expect(resolveThreadRowPlacement({ pullRequests: "sideways" }, pullRequests)).toBe("details");
  });

  it("orders stored ids first and appends items the order does not name", () => {
    const ids = orderedThreadRowItems(["branch", "gone", "changes"]).map(({ id }) => id);
    expect(ids.slice(0, 4)).toEqual(["branch", "changes", "pullRequests", "agents"]);
  });

  it("reports the defaults only with nothing overridden", () => {
    expect(isDefaultThreadRowItems({ placements: {}, order: [] })).toBe(true);
    expect(isDefaultThreadRowItems({ placements: { glyph: "hidden" }, order: [] })).toBe(false);
    expect(isDefaultThreadRowItems({ placements: { agents: "hidden" }, order: [] })).toBe(false);
    expect(isDefaultThreadRowItems({ placements: {}, order: ["branch"] })).toBe(false);
  });
});
