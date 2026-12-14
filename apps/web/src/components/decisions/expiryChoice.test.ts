import { describe, expect, it } from "vite-plus/test";

import { endOfLocalDay, expiryThroughDay, lastLocalDay, localDay } from "./expiryChoice";

describe("expiryThroughDay", () => {
  it("lasts through the chosen day and ends at the next local midnight", () => {
    const end = new Date(2030, 5, 13);
    expect(expiryThroughDay("2030-06-12", new Date(2030, 5, 12, 23, 59).getTime())).toEqual({
      kind: "date",
      at: end.toISOString(),
    });
  });

  it("refuses a day that is over at the instant it ends", () => {
    const end = new Date(2030, 5, 13).getTime();
    expect(expiryThroughDay("2030-06-12", end - 1)).not.toBeNull();
    expect(expiryThroughDay("2030-06-12", end)).toBeNull();
  });

  it("refuses dates that do not exist and malformed input", () => {
    expect(endOfLocalDay("2027-02-30")).toBeNull();
    expect(endOfLocalDay("2027-2-3")).toBeNull();
    expect(endOfLocalDay("")).toBeNull();
    expect(endOfLocalDay("2028-02-29")).toEqual(new Date(2028, 2, 1));
  });

  it("rolls over the end of a month and year", () => {
    expect(endOfLocalDay("2030-12-31")).toEqual(new Date(2031, 0, 1));
  });
});

describe("lastLocalDay", () => {
  it("reads a local-midnight end back as the day before, so a kept date shows the day chosen", () => {
    expect(lastLocalDay(new Date(2030, 5, 13).toISOString())).toBe("2030-06-12");
  });

  it("reads any other end as the day it falls on", () => {
    expect(lastLocalDay(new Date(2030, 5, 13, 9, 30).toISOString())).toBe("2030-06-13");
    expect(localDay(new Date(2030, 0, 5))).toBe("2030-01-05");
  });
});
