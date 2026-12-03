import { describe, expect, it } from "vite-plus/test";

import {
  contextCarryFromValue,
  contextCarryValue,
  effectiveContextCarry,
  fixedContextCarryChoices,
} from "./ContextCarryMenu.logic";

describe("ContextCarryMenu logic", () => {
  it("gates Summary choice and value parsing on contextCarrySummary", () => {
    expect(fixedContextCarryChoices(false).map((choice) => choice.mode)).toEqual([
      "whole",
      "messages",
    ]);
    expect(fixedContextCarryChoices(true).map((choice) => choice.mode)).toEqual([
      "whole",
      "messages",
      "summary",
    ]);
    expect(effectiveContextCarry({ mode: "summary" }, false)).toEqual({ mode: "whole" });
    expect(effectiveContextCarry({ mode: "summary" }, true)).toEqual({ mode: "summary" });
    expect(contextCarryFromValue("summary", false)).toEqual({ mode: "whole" });
    expect(contextCarryFromValue("summary", true)).toEqual({ mode: "summary" });
    expect(contextCarryFromValue("messages", false)).toEqual({ mode: "messages" });
    expect(contextCarryFromValue("recent:64000", false)).toEqual({
      mode: "recent",
      tokens: 64_000,
    });
    expect(contextCarryValue({ mode: "summary" })).toBe("summary");
    expect(contextCarryValue({ mode: "recent", tokens: 64_000 })).toBe("recent:64000");
  });
});
