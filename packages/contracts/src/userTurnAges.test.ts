import { describe, expect, it } from "vite-plus/test";

import { USER_TURN_AGE_LIMIT, userTurnAgeLabel } from "./userTurnAges.ts";

describe("userTurnAgeLabel", () => {
  it("names the turn count in the user's words", () => {
    expect(userTurnAgeLabel(0)).toBe("This turn");
    expect(userTurnAgeLabel(1)).toBe("1 turn ago");
    expect(userTurnAgeLabel(2)).toBe("2 turns ago");
    expect(userTurnAgeLabel(USER_TURN_AGE_LIMIT)).toBe("99 turns ago");
  });

  it("says a count past the limit is at least the limit", () => {
    expect(userTurnAgeLabel(USER_TURN_AGE_LIMIT + 1)).toBe("99+ turns ago");
  });

  it("shows nothing for an unknown age rather than a guess", () => {
    expect(userTurnAgeLabel(null)).toBeNull();
    expect(userTurnAgeLabel(undefined)).toBeNull();
  });
});
