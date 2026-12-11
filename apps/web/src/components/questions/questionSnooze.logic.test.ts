import { describe, expect, it } from "vite-plus/test";

import { customSnoozeAt, snoozePresetAt, snoozeRequest, snoozeTurns } from "./questionSnooze.logic";

describe("snooze menu values", () => {
  const now = new Date(2026, 11, 10, 22, 30);

  it("wakes the time presets half an hour, an hour, four hours, or at nine the next morning", () => {
    expect(snoozePresetAt("30m", now)).toBe(new Date(2026, 11, 10, 23, 0).toISOString());
    expect(snoozePresetAt("1h", now)).toBe(new Date(2026, 11, 10, 23, 30).toISOString());
    expect(snoozePresetAt("4h", now)).toBe(new Date(2026, 11, 11, 2, 30).toISOString());
    expect(snoozePresetAt("tomorrow", now)).toBe(new Date(2026, 11, 11, 9, 0).toISOString());
  });

  it("takes only a custom time after now and a whole turn count the server accepts", () => {
    expect(customSnoozeAt("2026-12-11T08:15", now)).toBe(
      new Date(2026, 11, 11, 8, 15).toISOString(),
    );
    expect(customSnoozeAt("2026-12-10T21:00", now)).toBeNull();
    expect(customSnoozeAt("", now)).toBeNull();
    expect([snoozeTurns("5"), snoozeTurns("0"), snoozeTurns("2.5"), snoozeTurns("100")]).toEqual([
      5,
      null,
      null,
      null,
    ]);
  });

  it("leaves a blank note out of the request", () => {
    expect(snoozeRequest({ until: "needed" }, "  ")).toEqual({ wake: { until: "needed" } });
    expect(snoozeRequest({ until: "needed" }, " Before billing ")).toEqual({
      wake: { until: "needed" },
      note: "Before billing",
    });
  });
});
