import { describe, expect, it } from "vite-plus/test";
import { matchesToolFilter } from "./threadToolFilters.logic";

describe("thread tool filters", () => {
  it("matches every word in any field, ignoring case", () => {
    expect(matchesToolFilter(["T-42", "Render tickets"], "t-42 RENDER")).toBe(true);
    expect(matchesToolFilter(["T-42", null, undefined], "")).toBe(true);
    expect(matchesToolFilter(["T-42"], "t-42 slack")).toBe(false);
  });
});
