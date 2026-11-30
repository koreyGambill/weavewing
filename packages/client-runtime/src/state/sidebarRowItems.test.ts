import { describe, expect, it } from "@effect/vitest";

import {
  FIXED_THREAD_ROW_ITEMS,
  isDefaultThreadRowItems,
  moveThreadRowItem,
  resolveThreadRowLayout,
  setThreadRowPlacement,
  THREAD_ROW_ITEMS,
} from "./sidebarRowItems.ts";

const pullRequests = THREAD_ROW_ITEMS.find((item) => item.id === "pullRequests")!;
const none = { placements: {}, order: [] };

describe("thread row items", () => {
  it("leaves the details line empty while it is off", () => {
    expect(resolveThreadRowLayout(none, false).details).toEqual([]);
    expect(resolveThreadRowLayout(none, true).details).toEqual([
      "pullRequests",
      "agents",
      "changes",
      "branch",
    ]);
    expect(resolveThreadRowLayout(none, false).title).toContain("terminal");
  });

  it("places items by override and ignores unknown ids and placements", () => {
    const layout = resolveThreadRowLayout(
      {
        placements: { pullRequests: "title", agents: "hidden", branch: "sideways", gone: "title" },
        order: [],
      },
      true,
    );
    expect(layout.title).toContain("pullRequests");
    expect(layout.title).not.toContain("gone");
    expect(layout.details).not.toContain("agents");
    expect(layout.details).toContain("branch");
  });

  it("orders stored ids first and appends items the order does not name", () => {
    const layout = resolveThreadRowLayout(
      { placements: {}, order: ["branch", "gone", "changes"] },
      true,
    );
    expect(layout.details).toEqual(["branch", "changes", "pullRequests", "agents"]);
  });

  it("stores only placements that differ from the default", () => {
    const moved = setThreadRowPlacement({}, pullRequests, "title");
    expect(moved).toEqual({ pullRequests: "title" });
    expect(setThreadRowPlacement(moved, pullRequests, "details")).toEqual({});
  });

  it("moves an item by steps, clamps at the ends, and clears an order back at the default", () => {
    const down = moveThreadRowItem([], "pullRequests", 2);
    expect(down.slice(0, 3)).toEqual(["agents", "changes", "pullRequests"]);
    expect(moveThreadRowItem(down, "pullRequests", -99)).toEqual([]);
    expect(moveThreadRowItem([], "waiting", 5)).toEqual([]);
  });

  it("reports the defaults only with nothing overridden", () => {
    expect(isDefaultThreadRowItems(none)).toBe(true);
    const [glyph] = FIXED_THREAD_ROW_ITEMS;
    const placements = setThreadRowPlacement({}, glyph, "hidden");
    expect(isDefaultThreadRowItems({ ...none, placements })).toBe(false);
    expect(setThreadRowPlacement(placements, glyph, "title")).toEqual({});
    expect(isDefaultThreadRowItems({ placements: { agents: "hidden" }, order: [] })).toBe(false);
    expect(isDefaultThreadRowItems({ placements: {}, order: ["branch"] })).toBe(false);
  });
});
