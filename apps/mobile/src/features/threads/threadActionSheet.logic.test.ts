import { describe, expect, it } from "vite-plus/test";

import { threadSheetActions, type ThreadSheetState } from "./threadActionSheet.logic";

const active: ThreadSheetState = {
  settled: false,
  snoozed: false,
  pinned: false,
  canOperate: true,
  wakeReason: null,
  canSnoozeNow: true,
  newThreadLabel: "New thread on branch",
  pullRequest: null,
  regeneratingTitle: false,
  canSettleDelegates: false,
  canFile: true,
  canArrange: true,
  supports: {
    settlement: true,
    snooze: true,
    pinning: true,
    autoSettleOptOut: true,
    titleRegeneration: true,
  },
};
const ids = (state: Partial<ThreadSheetState>) => {
  const { quick, lines } = threadSheetActions({ ...active, ...state });
  return { quick: quick.map(({ id }) => id), lines: lines.map(({ id }) => id) };
};

describe("threadSheetActions", () => {
  it("puts labels on top and pinning in the list, with every action offered once", () => {
    const { quick, lines } = ids({});
    expect(quick).toEqual(["labels", "settle", "snooze", "mark-unread", "rename", "delete"]);
    expect(lines).toEqual([
      "new-thread-on-branch",
      "folder",
      "regenerate-title",
      "arrange",
      "auto-settle",
      "copy",
      "pin",
      "archive",
    ]);
  });

  it("offers a snoozed or settled thread the way back and only what fits it there", () => {
    const snoozed = ids({ snoozed: true });
    expect(snoozed.quick).toEqual(["labels", "unsnooze", "mark-unread", "rename", "delete"]);
    expect(snoozed.lines).toEqual([
      "new-thread-on-branch",
      "regenerate-title",
      "auto-settle",
      "copy",
      "archive",
    ]);
    const settled = ids({ settled: true, pinned: true });
    expect(settled.quick).toEqual(["labels", "unsettle", "mark-unread", "rename", "delete"]);
    expect(settled.lines).toContain("unpin");
  });

  it("leaves out what an older server cannot do", () => {
    const old = ids({
      canFile: false,
      canArrange: false,
      supports: {
        settlement: false,
        snooze: false,
        pinning: false,
        autoSettleOptOut: false,
        titleRegeneration: false,
      },
    });
    expect(old.quick).toEqual(["labels", "mark-unread", "rename", "delete"]);
    expect(old.lines).toEqual(["new-thread-on-branch", "copy", "archive"]);
  });

  it("leaves looking and copying on a connection that may only read", () => {
    const { quick, lines } = ids({
      canOperate: false,
      wakeReason: "Its snooze time is over",
      pullRequest: { label: "Open pull request", detail: "#12 pull request open" },
    });
    expect(quick).toEqual([]);
    expect(lines).toEqual(["pull-requests", "copy"]);
  });
});
