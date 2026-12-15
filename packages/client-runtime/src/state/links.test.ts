import { describe, expect, it } from "vite-plus/test";

import { linkDateBounds } from "./links.ts";

describe("linkDateBounds", () => {
  const now = Date.UTC(2026, 11, 14, 12);

  it("measures presets back from now and leaves everything unbounded", () => {
    expect(linkDateBounds("1d", now)).toEqual({ since: "2026-12-13T12:00:00.000Z" });
    expect(linkDateBounds("7d", now)).toEqual({ since: "2026-12-07T12:00:00.000Z" });
    expect(linkDateBounds("30d", now)).toEqual({ since: "2026-11-14T12:00:00.000Z" });
    expect(linkDateBounds("all", now)).toEqual({});
  });

  it("passes custom bounds through without adding absent ones", () => {
    expect(linkDateBounds({ until: "2026-12-01T00:00:00.000Z" }, now)).toEqual({
      until: "2026-12-01T00:00:00.000Z",
    });
  });
});
