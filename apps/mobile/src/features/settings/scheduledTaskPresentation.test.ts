import { describe, expect, it } from "vite-plus/test";

import {
  formatNextScheduledTaskRun,
  webhookDeliveryLabel,
  webhookDeliveryLabelClassName,
} from "./scheduledTaskPresentation";

describe("formatNextScheduledTaskRun", () => {
  it("names the rounded unit for a run later today", () => {
    const now = new Date(2026, 10, 3, 10, 0, 0).getTime();
    const at = (minutes: number) => new Date(now + minutes * 60_000).toISOString();
    expect(formatNextScheduledTaskRun(at(59), now)).toBe("Next run in 59 minutes");
    expect(formatNextScheduledTaskRun(at(59.5), now)).toBe("Next run in 1 hour");
    expect(formatNextScheduledTaskRun(at(150), now)).toBe("Next run in 3 hours");
  });

  it("names a day of the coming week by itself, and the same weekday a week on by its date", () => {
    const now = new Date(2026, 10, 3, 10, 0, 0).getTime();
    const on = (day: number) =>
      formatNextScheduledTaskRun(new Date(2026, 10, day, 9, 0, 0).toISOString(), now);
    expect(on(4)).toMatch(/^Next run tomorrow at /);
    expect(on(6)).toMatch(/^Next run Friday at /);
    expect(on(10)).toMatch(/^Next run Nov 10 at /);
  });
});

describe("webhookDeliveryLabel", () => {
  it("names a pending coalesce window apart from a delivery that ran", () => {
    expect(webhookDeliveryLabel({ outcome: "accepted" })).toBe("Ran");
    expect(webhookDeliveryLabel({ outcome: "accepted", pendingWindow: true })).toBe(
      "Opened window",
    );
  });

  it("labels known outcomes and readably spells out ones added later", () => {
    expect(webhookDeliveryLabel({ outcome: "rejected_signature" })).toBe("Bad signature");
    expect(webhookDeliveryLabel({ outcome: "queue_full" })).toBe("queue full");
  });

  it("marks failed runs and bad signatures as errors", () => {
    expect(webhookDeliveryLabelClassName({ outcome: "dispatch_failed" })).toBe(
      "text-danger-foreground",
    );
    expect(webhookDeliveryLabelClassName({ outcome: "filtered" })).toBe(
      "text-foreground-secondary",
    );
  });
});
