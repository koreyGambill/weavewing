import { describe, expect, it } from "vite-plus/test";

import { isDefaultSidebarRowLayout, resolveSidebarRowLayout } from "./sidebarRowItems";

const settings = (overrides: Partial<Parameters<typeof resolveSidebarRowLayout>[0]> = {}) => ({
  sidebarRowItems: {},
  sidebarRowItemOrder: [],
  sidebarRowDetailsLine: null,
  boringSidebarMultilineRows: false,
  ...overrides,
});

describe("sidebar row layout", () => {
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
  });

  it("reports the default layout only with nothing overridden", () => {
    expect(isDefaultSidebarRowLayout(settings())).toBe(true);
    expect(isDefaultSidebarRowLayout(settings({ sidebarRowDetailsLine: false }))).toBe(false);
    expect(isDefaultSidebarRowLayout(settings({ sidebarRowItemOrder: ["branch"] }))).toBe(false);
  });
});
