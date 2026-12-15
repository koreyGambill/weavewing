import { USER_TURN_AGES_MAX_TIMES } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { turnAgeOf, turnAgeTimes, turnAgesByTime } from "./turnAges.logic";

describe("turnAgeTimes", () => {
  it("asks once for each time, in order, and skips missing or malformed times", () => {
    expect(
      turnAgeTimes([
        "2026-01-02T00:00:00Z",
        undefined,
        "2026-01-01T00:00:00.000Z",
        "not a time",
        "2026-01-02T00:00:00.000Z",
        null,
      ]),
    ).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z"]);
  });

  it("keeps the newest times one read accepts", () => {
    const times = Array.from({ length: USER_TURN_AGES_MAX_TIMES + 2 }, (_, index) =>
      new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
    );
    const asked = turnAgeTimes(times);
    expect(asked).toHaveLength(USER_TURN_AGES_MAX_TIMES);
    expect(asked[0]).toBe(times[2]);
  });
});

describe("turnAgeOf", () => {
  it("reads an age by the time it was asked for, unknown when the server has none", () => {
    const ages = turnAgesByTime(
      ["2026-01-01T00:00:00.000Z", "2026-01-02T00:00:00.000Z", "2026-01-03T00:00:00.000Z"],
      [2, null, 0],
    );
    expect(turnAgeOf(ages, "2026-01-01T00:00:00Z")).toBe(2);
    expect(turnAgeOf(ages, "2026-01-02T00:00:00.000Z")).toBeNull();
    expect(turnAgeOf(ages, "2026-01-03T00:00:00.000Z")).toBe(0);
    expect(turnAgeOf(ages, undefined)).toBeNull();
    expect(turnAgeOf(ages, "2026-01-04T00:00:00.000Z")).toBeNull();
  });
});
