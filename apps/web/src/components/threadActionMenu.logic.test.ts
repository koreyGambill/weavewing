import { EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildThreadActionMenuItems,
  threadActionRequiresOperate,
  type ThreadActionMenuState,
} from "./threadActionMenu.logic";

const labelsOf = { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make("thread") };

const baseState: ThreadActionMenuState = {
  canOperate: true,
  branch: null,
  filters: [],
  labelsOf,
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
  it.each([false, true])("offers Move up and down only in a hand order (%s)", (byHand) => {
    const items = buildThreadActionMenuItems({
      ...baseState,
      order: byHand ? { canMoveUp: true, canMoveDown: false } : null,
    });
    const ids = items.map((item) => item.id);
    expect(ids.includes("move-up") && ids.includes("move-down")).toBe(byHand);
  });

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
            "edit-labels",
            "unsettle",
            "unsnooze",
            "rename",
            "delete",
            "regenerate-title",
            "reroll-glyph",
            "auto-settle",
            "unpin",
            "archive",
          ]
        : [
            "edit-labels",
            "settle",
            "snooze",
            "rename",
            "delete",
            "regenerate-title",
            "reroll-glyph",
            "auto-settle",
            "pin",
            "archive",
          ];
      expect(items.filter((item) => item.disabled).map((item) => item.id)).toEqual(expected);
      expect(
        items.find((item) => item.id === "snooze")?.children?.every((child) => child.disabled) ??
          true,
      ).toBe(true);
    },
  );

  it("puts what is done most in the row and everything else in four groups, each with a symbol", () => {
    const items = buildThreadActionMenuItems(
      {
        ...baseState,
        branch: "main",
        canOpenInWorkmap: true,
        canChangeFolder: true,
        canHandoffThread: true,
        canSettleDelegates: true,
        order: { canMoveUp: true, canMoveDown: true },
        filters: [
          { kind: "arc", id: "arc-1", label: "Launch", mode: "only" },
          { kind: "project", id: "shop", label: "shop", mode: null },
        ],
      },
      {
        groups: [{ id: "group-new", label: "New thread folder…" }],
        removeEnvironment: { id: "remove-environment", label: "Remove", icon: "monitor-x" },
      },
    );
    expect(items.filter((item) => item.inRow).map((item) => item.id)).toEqual([
      "edit-labels",
      "settle",
      "snooze",
      "mark-unread",
      "rename",
      "delete",
    ]);
    const groups: string[][] = [[]];
    for (const item of items.filter((entry) => !entry.inRow)) {
      if (item.separatorBefore) groups.push([]);
      groups.at(-1)!.push(item.id);
    }
    expect(groups).toEqual([
      ["new-thread-on-branch", "open-in-workmap", "filter"],
      ["group-add", "regenerate-title", "reroll-glyph", "move-up", "move-down"],
      ["change-folder", "handoff-thread", "settle-delegates", "auto-settle", "remove-environment"],
      ["copy", "project-settings", "pin", "archive"],
    ]);
    expect(items.every((item) => item.icon !== undefined)).toBe(true);
    expect(items.find((item) => item.id === "filter")?.children).toMatchObject([
      { id: "filter:project:shop", label: "Project", detail: "shop", filterMode: null },
      { id: "filter:arc:arc-1", label: "Arc", detail: "Launch", filterMode: "only" },
    ]);
  });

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
