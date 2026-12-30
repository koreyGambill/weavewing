import type { UpcomingEvent } from "@weave/contracts";
import { assert, describe, it } from "@effect/vitest";

import { menuBarEntry } from "./menuBarEntry.ts";

const NOW = 1_798_621_200_000;
const event = (title: string, overrides: Partial<UpcomingEvent> = {}): UpcomingEvent => ({
  id: `office/${title}/single`,
  title,
  start: NOW + 53 * 60_000,
  end: NOW + 68 * 60_000,
  tentative: false,
  calendar: "Office",
  color: "#3b82f6",
  ...overrides,
});

describe("menuBarEntry", () => {
  it("keeps a long text short enough for the menu bar, and its time whole", () => {
    const entry = menuBarEntry([event("Quarterly planning for the storefront")], NOW);
    assert.equal(entry?.title, "Quarterly planning fo… in 53m");
  });

  it("offers to join only an event with a meeting link", () => {
    const meeting = event("Standup", { meetingUrl: "https://meet.google.com/abc-defg-hij" });
    const entry = menuBarEntry([event("Lunch"), meeting], NOW);
    assert.equal(entry?.title, "Lunch +1 in 53m");
    assert.deepEqual(
      entry?.rows.filter((row) => row.type === "join"),
      [{ type: "join", label: "Join on meet.google.com", event: meeting }],
    );
  });

  it("has no entry without an event to announce", () => {
    assert.isNull(menuBarEntry([], NOW));
    assert.isNull(menuBarEntry([event("Later", { start: NOW + 61 * 60_000 })], NOW));
  });
});
