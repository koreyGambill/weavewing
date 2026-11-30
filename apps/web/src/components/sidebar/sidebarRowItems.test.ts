import { describe, expect, it } from "vite-plus/test";

import {
  isDefaultSidebarRowLayout,
  moveSidebarRowItem,
  resolveSidebarRowLayout,
  setSidebarRowPlacement,
  SIDEBAR_FIXED_ROW_ITEMS,
  SIDEBAR_ROW_ITEMS,
} from "./sidebarRowItems";

const settings = (overrides: Partial<Parameters<typeof resolveSidebarRowLayout>[0]> = {}) => ({
  sidebarRowItems: {},
  sidebarRowItemOrder: [],
  sidebarRowDetailsLine: null,
  boringSidebarMultilineRows: false,
  ...overrides,
});

const pullRequests = SIDEBAR_ROW_ITEMS.find((item) => item.id === "pullRequests")!;

describe("sidebar row items", () => {
  it.each([
    { detailsLine: null, legacy: false, shown: false },
    { detailsLine: null, legacy: true, shown: true },
    { detailsLine: false, legacy: true, shown: false },
    { detailsLine: true, legacy: false, shown: true },
  ])("shows the details line from its setting or the retired folder toggle: %o", (row) => {
    const layout = resolveSidebarRowLayout(
      settings({ sidebarRowDetailsLine: row.detailsLine, boringSidebarMultilineRows: row.legacy }),
    );
    expect(layout.details.length > 0).toBe(row.shown);
    expect(layout.title).toContain("terminal");
  });

  it("places items by override and ignores unknown ids and placements", () => {
    const layout = resolveSidebarRowLayout(
      settings({
        sidebarRowDetailsLine: true,
        sidebarRowItems: {
          pullRequests: "title",
          agents: "hidden",
          branch: "sideways",
          gone: "title",
        },
      }),
    );
    expect(layout.title).toContain("pullRequests");
    expect(layout.title).not.toContain("gone");
    expect(layout.details).not.toContain("agents");
    expect(layout.details).toContain("branch");
  });

  it("orders stored ids first and appends items the order does not name", () => {
    const layout = resolveSidebarRowLayout(
      settings({ sidebarRowDetailsLine: true, sidebarRowItemOrder: ["branch", "gone", "changes"] }),
    );
    expect(layout.details).toEqual(["branch", "changes", "pullRequests", "agents"]);
  });

  it("stores only placements that differ from the default", () => {
    const moved = setSidebarRowPlacement(settings(), pullRequests, "title");
    expect(moved).toEqual({ pullRequests: "title" });
    expect(
      setSidebarRowPlacement(settings({ sidebarRowItems: moved }), pullRequests, "details"),
    ).toEqual({});
  });

  it("moves an item by steps, clamps at the ends, and clears an order back at the default", () => {
    const down = moveSidebarRowItem(settings(), "pullRequests", 2);
    expect(down.slice(0, 3)).toEqual(["agents", "changes", "pullRequests"]);
    expect(
      moveSidebarRowItem(settings({ sidebarRowItemOrder: down }), "pullRequests", -99),
    ).toEqual([]);
    expect(moveSidebarRowItem(settings(), "waiting", 5)).toEqual([]);
  });

  it("reports the default layout only with nothing overridden", () => {
    expect(isDefaultSidebarRowLayout(settings())).toBe(true);
    expect(isDefaultSidebarRowLayout(settings({ sidebarRowDetailsLine: false }))).toBe(false);
    const [glyph] = SIDEBAR_FIXED_ROW_ITEMS;
    const hidden = setSidebarRowPlacement(settings(), glyph, "hidden");
    expect(isDefaultSidebarRowLayout(settings({ sidebarRowItems: hidden }))).toBe(false);
    expect(setSidebarRowPlacement(settings({ sidebarRowItems: hidden }), glyph, "title")).toEqual(
      {},
    );
    expect(isDefaultSidebarRowLayout(settings({ sidebarRowItemOrder: ["branch"] }))).toBe(false);
  });
});
