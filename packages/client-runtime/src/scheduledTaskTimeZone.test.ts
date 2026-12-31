import { expect, it, vi } from "vite-plus/test";

import { scheduleTimeZoneLabel } from "./scheduledTaskTimeZone.ts";

it("uses short names instead of full IANA zones", () => {
  expect(scheduleTimeZoneLabel(undefined)).toBeUndefined();
  expect(scheduleTimeZoneLabel("Unsupported/Zone")).toBeUndefined();
  expect(scheduleTimeZoneLabel("Etc/UTC")).toBe("UTC");
  expect(scheduleTimeZoneLabel("America/Los_Angeles")).toMatch(/^(PT|Los Angeles Time)$/);
  expect(scheduleTimeZoneLabel("America/Los_Angeles", "2027-01-15T17:00:00Z")).toBe("PST");
  expect(scheduleTimeZoneLabel("America/Los_Angeles", "2027-07-15T16:00:00Z")).toBe("PDT");
});

it("keeps the whole name when the engine cuts it into parts, as the iPhone's does", () => {
  const formatToParts = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockReturnValue([
    { type: "year", value: "2027" },
    { type: "literal", value: ", " },
    { type: "timeZoneName", value: "GMT" },
    { type: "literal", value: "+" },
    { type: "literal", value: "9" },
  ]);
  try {
    expect(scheduleTimeZoneLabel("Asia/Tokyo", "2027-01-15T17:00:00Z")).toBe("GMT+9");
  } finally {
    formatToParts.mockRestore();
  }
});
