import { describe, expect, it, vi } from "vite-plus/test";

import { parseSendLaterTime } from "./sendLaterTime.logic";

const now = new Date(2026, 11, 18, 14, 15);

describe("parseSendLaterTime", () => {
  it.each([
    ["45", 45],
    ["45m", 45],
    ["45min", 45],
    ["45 mins", 45],
    ["1 minute", 1],
    ["2 minutes", 2],
    ["2h", 120],
    ["1 hr", 60],
    ["2hrs", 120],
    ["1 hour", 60],
    ["2 hours", 120],
    ["1h30m", 90],
    [" IN  1 H  30 M ", 90],
    ["3d", 4320],
    ["1 day", 1440],
    ["2 days 1 hour", 2940],
  ])("resolves %s as a delay", (input, minutes) => {
    expect(parseSendLaterTime(input, now)).toBe(
      new Date(now.getTime() + minutes * 60_000).toISOString(),
    );
  });

  it.each([
    ["3pm", 18, 15, 0],
    [" 3 : 30 PM ", 18, 15, 30],
    ["15:30", 18, 15, 30],
    ["9am", 19, 9, 0],
    ["14:15", 19, 14, 15],
    ["12am", 19, 0, 0],
    ["12pm", 19, 12, 0],
    ["tomorrow", 19, 9, 0],
    ["tomorrow 3pm", 19, 15, 0],
    ["tomorrow 15:30", 19, 15, 30],
  ])("resolves %s to its next local occurrence", (input, day, hour, minute) => {
    expect(parseSendLaterTime(input, now)).toBe(
      new Date(2026, 11, day, hour, minute).toISOString(),
    );
  });

  it("uses the second occurrence of a repeated clock time before rolling to tomorrow", () => {
    vi.stubEnv("TZ", "America/Denver");
    try {
      expect(parseSendLaterTime("1:30am", new Date("2026-11-01T01:45:00-06:00"))).toBe(
        "2026-11-01T08:30:00.000Z",
      );
      expect(parseSendLaterTime("1:30am", new Date("2026-11-01T01:45:00-07:00"))).toBe(
        "2026-11-02T08:30:00.000Z",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    "",
    "soon",
    "in",
    "0",
    "0m",
    "-5m",
    "1h -5m",
    "1h30",
    "1h and 30m",
    "1h extra",
    "999999999999999m",
    "2912100d",
    "9999999999",
    "tomorrow 3",
    "0pm",
    "13pm",
    "24:00",
    "3:60pm",
    "2000-01-01T09:00",
  ])("rejects an invalid or non-future time (%s)", (input) => {
    expect(parseSendLaterTime(input, now)).toBeNull();
  });
});
