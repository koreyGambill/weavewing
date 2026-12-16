import { ThreadId, type ThreadRecordEntry } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mergeRecordPages } from "./recordEntries.logic";

const entry = (position: number, state: ThreadRecordEntry["state"]): ThreadRecordEntry =>
  ({
    id: `00000000-0000-4000-8000-${String(position).padStart(12, "0")}`,
    threadId: ThreadId.make("chat"),
    kind: "instruction",
    label: `Entry ${position}`,
    text: "Text",
    appliesTo: "this thread",
    revision: 1,
    position,
    author: state === "proposed" ? "agent" : "user",
    writtenAt: "2026-01-01T00:00:00.000Z",
    state,
  }) as ThreadRecordEntry;

const range = (from: number, to: number, state: ThreadRecordEntry["state"]) =>
  Array.from({ length: to - from + 1 }, (_, index) => entry(from + index, state));

const labels = (entries: ReadonlyArray<ThreadRecordEntry>) => entries.map(({ label }) => label);

describe("mergeRecordPages", () => {
  it("finds no proposal on a first page of 24 confirmed entries and offers the next page", () => {
    const merged = mergeRecordPages([{ entries: range(1, 24, "active"), next: 24 }]);
    expect(merged.proposals).toEqual([]);
    expect(merged.active).toHaveLength(24);
    expect(merged.next).toBe(24);
  });

  it("lists proposals that follow 24 confirmed entries once the next page loads", () => {
    const merged = mergeRecordPages([
      { entries: range(1, 24, "active"), next: 24 },
      { entries: range(25, 27, "proposed"), next: null },
    ]);
    expect(labels(merged.proposals)).toEqual(["Entry 25", "Entry 26", "Entry 27"]);
    expect(merged.next).toBeNull();
  });

  it("keeps record order across pages that mix confirmed entries and proposals", () => {
    const merged = mergeRecordPages([
      { entries: [...range(1, 20, "active"), ...range(21, 24, "proposed")], next: 24 },
      { entries: [...range(25, 30, "active"), ...range(31, 48, "proposed")], next: 48 },
      { entries: range(49, 76, "proposed").slice(0, 24), next: 72 },
      { entries: range(73, 76, "proposed"), next: null },
    ]);
    expect(merged.proposals).toHaveLength(4 + 18 + 24 + 4);
    expect(merged.proposals[0]?.label).toBe("Entry 21");
    expect(merged.proposals.at(-1)?.label).toBe("Entry 76");
    expect(merged.next).toBeNull();
  });

  it("drops a resolved proposal without skipping or repeating the ones after it", () => {
    // Rejecting Entry 21 pulls Entry 25 into the refreshed first page; the second page still
    // starts after the cursor it was loaded with, so Entry 25 appears in both.
    const merged = mergeRecordPages([
      { entries: [...range(1, 20, "active"), ...range(22, 25, "proposed")], next: 25 },
      { entries: range(25, 30, "proposed"), next: null },
    ]);
    expect(labels(merged.proposals)).toEqual(
      ["22", "23", "24", "25", "26", "27", "28", "29", "30"].map((n) => `Entry ${n}`),
    );
  });

  it("waits for a page still loading without offering a cursor past it", () => {
    const merged = mergeRecordPages([{ entries: range(1, 24, "active"), next: 24 }, null]);
    expect(merged.proposals).toEqual([]);
    expect(merged.next).toBeNull();
  });

  it("lists entries in force apart from proposals and leaves retired and expired ones out", () => {
    const merged = mergeRecordPages([
      {
        entries: [
          entry(1, "active"),
          entry(2, "proposed"),
          entry(3, "retired"),
          entry(4, "expired"),
        ],
        next: null,
      },
      { entries: [entry(1, "active"), entry(5, "active")], next: null },
    ]);
    expect(labels(merged.active)).toEqual(["Entry 1", "Entry 5"]);
    expect(labels(merged.proposals)).toEqual(["Entry 2"]);
  });
});
