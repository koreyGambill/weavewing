import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  projectFilter: null,
  isPinned: false,
  isSettled: false,
  autoSettleEnabled: true,
  isSnoozed: false,
  canSnoozeNow: true,
  isRegeneratingTitle: false,
  isRunning: false,
  supports: {
    settlement: true,
    autoSettleOptOut: true,
    snooze: true,
    pinning: true,
    titleRegeneration: true,
  },
  snoozePresets: [
    { id: "hour", label: "In 1 hour", whenLabel: "3:00 PM", snoozedUntil: "2026-08-07T15:00:00Z" },
  ],
};

describe("buildThreadActionMenuItems", () => {
  it.each([
    [[], false, false],
    [[], true, true],
    [[{ id: "g", name: "G" }], true, true],
    [null, true, true],
  ])(
    "offers Move up and down only when the list is reorderable, with or without groups (%j, %s)",
    (options, reorderable, shown) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        groups: options && { options, current: null, ungroupedName: "Ungrouped" },
        order: reorderable ? { canMoveUp: true, canMoveDown: false } : null,
      });
      const ids = items.map((item) => item.id);
      expect(ids.includes("move-up") && ids.includes("move-down")).toBe(shown);
    },
  );

  it.each([false, true])(
    "disables both lifecycle directions without permission (reversed: %s)",
    (reversed) => {
      const items = buildThreadActionMenuItems({
        ...baseState,
        canOperate: false,
        isPinned: reversed,
        isSettled: reversed,
        isSnoozed: reversed,
      });
      const expected = reversed
        ? [
            "unpin",
            "unsettle",
            "unsnooze",
            "rename",
            "edit-labels",
            "reroll-glyph",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ]
        : [
            "pin",
            "settle",
            "snooze",
            "rename",
            "edit-labels",
            "reroll-glyph",
            "regenerate-title",
            "auto-settle",
            "archive",
            "delete",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("disables archive, handoff and changing folder while the thread is running", () => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      isRunning: true,
      canChangeFolder: true,
      canHandoffThread: true,
    });
    expect(items.find((item) => item.id === "archive")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "handoff-thread")?.disabled).toBe(true);
    expect(items.find((item) => item.id === "change-folder")?.disabled).toBe(true);
  });

  it("offers Open in Workmap only for mappable threads, including to read-only clients", () => {
    const ids = (state: ThreadActionMenuState) =>
      buildThreadActionMenuItems(state).map((item) => [item.id, item.disabled === true]);
    expect(ids({ ...baseState, canOpenInWorkmap: false })).not.toContainEqual([
      "open-in-workmap",
      false,
    ]);
    expect(ids({ ...baseState, canOperate: false, canOpenInWorkmap: true })).toContainEqual([
      "open-in-workmap",
      false,
    ]);
    expect(threadActionRequiresOperate("open-in-workmap")).toBe(false);
  });
});
