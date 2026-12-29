import type { LinkEntry } from "@weave/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { ALL_TIME, customRange, withinRange, pinnedTicketFilter } from "./indexedLinks.logic";

describe("indexed Links ranges", () => {
  it("covers whole local days, including the until day, and leaves an unset end open", () => {
    const range = customRange("2026-12-01", "2026-12-03");
    expect(range).toEqual({
      since: new Date("2026-12-01T00:00:00").toISOString(),
      until: new Date("2026-12-04T00:00:00").toISOString(),
    });
    expect(customRange("", "2026-12-03")).toEqual({
      until: new Date("2026-12-04T00:00:00").toISOString(),
    });
    expect(customRange("", "")).toEqual({});
    expect(customRange("not a day", "")).toEqual({});
  });

  it("keeps a dated row inside the bounds and an undated one only for all time", () => {
    const range = {
      choice: "custom",
      bounds: { since: "2026-12-01T00:00:00.000Z", until: "2026-12-04T00:00:00.000Z" },
    } as const;
    expect(withinRange("2026-12-02T10:00:00.000Z", range)).toBe(true);
    expect(withinRange("2026-12-04T00:00:00.000Z", range)).toBe(false);
    expect(withinRange("2026-11-30T23:59:59.000Z", range)).toBe(false);
    expect(withinRange(undefined, range)).toBe(false);
    expect(withinRange(undefined, ALL_TIME)).toBe(true);
  });

  it("reads custom days as UTC days when times show in UTC", () => {
    expect(customRange("2026-12-14", "2026-12-14", true)).toEqual({
      since: "2026-12-14T00:00:00.000Z",
      until: "2026-12-15T00:00:00.000Z",
    });
  });

  it("ends a range where the next day starts, though the clocks change at midnight", () => {
    vi.stubEnv("TZ", "America/Havana");
    try {
      // On 8 March midnight does not exist there, and the day starts at one.
      expect(customRange("2026-03-08", "2026-03-08")).toEqual({
        since: "2026-03-08T05:00:00.000Z",
        until: "2026-03-09T04:00:00.000Z",
      });
      expect(customRange("2026-03-07", "2026-03-07").until).toBe("2026-03-08T05:00:00.000Z");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("keeps every row while a custom range has no day picked", () => {
    expect(withinRange(undefined, { choice: "custom", bounds: {} })).toBe(true);
  });
});

describe("indexed Links tickets", () => {
  const entry = (kind: LinkEntry["kind"], target: string) => ({ kind, target });

  it("drops indexed tickets the pinned checklist rows already show, and nothing else", () => {
    const pinned = [
      { kind: "ticket", label: "BW-2" },
      { kind: "pull-request", label: "BW-3" },
    ];
    const isPinned = pinnedTicketFilter(pinned);
    expect(isPinned(entry("ticket", "BW-2"))).toBe(true);
    expect(isPinned(entry("ticket", "BW-3"))).toBe(false);
    expect(isPinned(entry("web", "https://example.com/BW-2"))).toBe(false);
    expect(pinnedTicketFilter([])(entry("ticket", "BW-2"))).toBe(false);
  });
});
