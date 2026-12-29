import { describe, expect, it } from "vite-plus/test";
import {
  applyTileAction,
  CONVERSATION_TAB_ID,
  firstFloatingTile,
  getTileGroups,
  newTabId,
  parseTileLayout,
  resizeFloatingTile,
  syncTileLayout,
  clampTileWidths,
  tileMinimumWidth,
  TILE_MIN_WIDTH_PX,
} from "./threadTileLayout";

describe("thread tile layout", () => {
  it("persists the minimized stack and restores docked positions and floating bounds", () => {
    const original = applyTileAction(syncTileLayout(undefined, [], ["a"], "a", true), {
      type: "new-group",
      targetGroupId: "panels-group",
      axis: "vertical",
      side: "after",
      groupId: "float",
      splitId: "split-float",
    });
    const layout = applyTileAction(original, {
      type: "float-group",
      groupId: "float",
      rect: { x: 0.25, y: 0.25, width: 0.5, height: 0.5 },
    });
    const one = applyTileAction(layout, { type: "minimize-group", groupId: "panels-group" });
    const two = applyTileAction(one, { type: "minimize-group", groupId: "float" });
    expect(
      getTileGroups(two)
        .filter((group) => group.minimized)
        .map((group) => group.id),
    ).toEqual(["panels-group", "float"]);
    expect(applyTileAction(two, { type: "minimize-group", groupId: "conversation-group" })).toBe(
      two,
    );
    expect(parseTileLayout(JSON.parse(JSON.stringify(two)))).toEqual(two);
    const restored = applyTileAction(two, { type: "restore-minimized", groupId: "float" });
    expect(getTileGroups(restored).find((group) => group.id === "float")).toEqual(
      getTileGroups(layout).find((group) => group.id === "float"),
    );
    expect(applyTileAction(restored, { type: "restore-minimized", groupId: null }).root).toEqual(
      layout.root,
    );
  });

  it("puts a closed main chat back in its own tile, or in the focused one once tabs changed", () => {
    const before = applyTileAction(syncTileLayout(undefined, [], ["a"], "a", true), {
      type: "resize",
      splitId: "main-split",
      ratio: 0.4,
    });
    const groupOf = (layout: typeof before, tabId: string) =>
      getTileGroups(layout).find((group) => group.tabs.includes(tabId))?.id;
    const closed = applyTileAction(before, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
    expect(getTileGroups(closed)).toHaveLength(1);
    expect(applyTileAction(closed, { type: "reopen-conversation", before }).root).toEqual(
      before.root,
    );

    const changed = syncTileLayout(closed, ["a"], ["a", "b"], "b", false);
    const reopened = applyTileAction(changed, { type: "reopen-conversation", before });
    expect(groupOf(reopened, CONVERSATION_TAB_ID)).toBe(changed.focusedGroupId);
    expect(getTileGroups(reopened).flatMap((group) => group.tabs)).toEqual(
      expect.arrayContaining(["a", "b"]),
    );
    // Already open again, so the notice's button changes nothing.
    expect(applyTileAction(reopened, { type: "reopen-conversation", before })).toBe(reopened);
  });

  it("keeps an unavailable area in its tile until its surface arrives", () => {
    const initial = syncTileLayout(undefined, [], [], null, true);
    const group = getTileGroups(initial)[0]!;
    const tabId = newTabId("waiting");
    const blank = applyTileAction(initial, { type: "new-tab", groupId: group.id, tabId });
    const pending = applyTileAction(blank, { type: "pending-area", tabId, area: "notes" });
    expect(pending.pendingAreas).toEqual({ [tabId]: "notes" });
    const ready = syncTileLayout(pending, [], ["notes:one"], "notes:one", true);
    expect(getTileGroups(ready).find((entry) => entry.id === group.id)?.tabs).toContain(
      "notes:one",
    );
    expect(ready.pendingAreas).toBeUndefined();
  });
  it("floats, bounds, persists and docks groups without changing tab ownership", () => {
    const initial = syncTileLayout(undefined, [], ["a", "b"], "a", true);
    const floating = applyTileAction(initial, {
      type: "float-group",
      groupId: "panels-group",
      rect: { x: 0.8, y: -0.2, width: 0.6, height: 0.5 },
    });
    expect(getTileGroups(floating)[1]?.floating).toEqual({ x: 0.4, y: 0, width: 0.6, height: 0.5 });
    expect(getTileGroups(floating).flatMap((group) => group.tabs)).toEqual([
      CONVERSATION_TAB_ID,
      "a",
      "b",
    ]);
    expect(parseTileLayout(JSON.parse(JSON.stringify(floating)))).toEqual(floating);
    const synced = syncTileLayout(floating, ["a", "b"], ["a", "b", "c"], "c", true);
    expect(getTileGroups(synced)[1]?.floating).toEqual(getTileGroups(floating)[1]?.floating);
    const docked = applyTileAction(floating, { type: "restore-group", groupId: "panels-group" });
    expect(getTileGroups(docked)).toEqual([
      getTileGroups(initial)[0],
      { ...getTileGroups(initial)[1], lastFloating: getTileGroups(floating)[1]?.floating },
    ]);
    expect(parseTileLayout(JSON.parse(JSON.stringify(docked)))).toEqual(docked);
    const moved = applyTileAction(floating, {
      type: "dock-group",
      groupId: "panels-group",
      targetGroupId: "conversation-group",
      axis: "vertical",
      side: "after",
      splitId: "dock-split",
    });
    expect(getTileGroups(moved)[1]?.floating).toBeUndefined();
    const merged = applyTileAction(floating, {
      type: "merge-groups",
      groupId: "panels-group",
      targetGroupId: "conversation-group",
    });
    expect(getTileGroups(merged).map((group) => group.tabs)).toEqual([
      [CONVERSATION_TAB_ID, "a", "b"],
    ]);
  });

  it("resizes floating tiles from any edge inside the workspace and keeps one tile docked", () => {
    const rect = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 };
    const resize = (...args: Parameters<typeof resizeFloatingTile>) =>
      Object.values(resizeFloatingTile(...args)).map((value) => Math.round(value * 100) / 100);
    expect(resize(rect, { left: true, top: true }, { x: -0.1, y: -0.5 })).toEqual([
      0.1, 0, 0.5, 0.6,
    ]);
    expect(resize(rect, { right: true }, { x: 1, y: 1 })).toEqual([0.2, 0.2, 0.8, 0.4]);
    expect(resize(rect, { left: true, bottom: true }, { x: 0.5, y: -0.5 })).toEqual([
      0.4, 0.2, 0.2, 0.2,
    ]);
    expect(resize(rect, { left: true }, { x: 0.5, y: 0 }, 500)).toEqual([0.4, 0.2, 0.2, 0.4]);
    expect(resize(rect, { right: true }, { x: -1, y: 0 }, 500)).toEqual([0.2, 0.2, 0.2, 0.4]);
    const firstFloat = (...args: Parameters<typeof firstFloatingTile>) =>
      Object.fromEntries(
        Object.entries(firstFloatingTile(...args)).map(([key, value]) => [
          key,
          Math.round(value * 100) / 100,
        ]),
      );
    // Keeps the right edge, one title bar lower.
    expect(firstFloat({ x: 0.5, y: 0, width: 0.5, height: 0.5 }, 0.05)).toEqual({
      x: 0.35,
      y: 0.05,
      width: 0.65,
      height: 0.7,
    });
    expect(firstFloat({ x: 0, y: 0.5, width: 0.3, height: 0.5 }, 0.05)).toEqual({
      x: 0,
      y: 0.55,
      width: 0.3,
      height: 0.45,
    });
    // Slivers and bottom-edge tiles take the minimum size inside the workspace.
    expect(firstFloat({ x: 0, y: 0, width: 0.1, height: 1 }, 0.05)).toMatchObject({
      x: 0,
      width: 0.2,
    });
    expect(firstFloat({ x: 0.5, y: 0.95, width: 0.5, height: 0.05 }, 0.05)).toMatchObject({
      y: 0.8,
      height: 0.2,
    });
    const single = syncTileLayout(undefined, [], [], null, false);
    expect(
      applyTileAction(single, { type: "float-group", groupId: "conversation-group", rect }),
    ).toBe(single);
    const chatFloating = applyTileAction(syncTileLayout(undefined, [], ["a"], "a", true), {
      type: "float-group",
      groupId: "conversation-group",
      rect,
    });
    expect(
      applyTileAction(chatFloating, { type: "float-group", groupId: "panels-group", rect }),
    ).toBe(chatFloating);
    const maximized = applyTileAction(chatFloating, {
      type: "maximize",
      groupId: "panels-group",
    });
    const moved = applyTileAction(maximized, {
      type: "float-group",
      groupId: "conversation-group",
      rect: { ...rect, x: 0.3 },
    });
    expect([moved.maximizedGroupId, moved.focusedGroupId]).toEqual([
      "panels-group",
      "conversation-group",
    ]);
    expect(
      applyTileAction(maximized, { type: "restore-group", groupId: "conversation-group" })
        .maximizedGroupId,
    ).toBeNull();
  });

  it("treats chat as an ordinary area that closes, reopens and leaves a chooser when last", () => {
    const initial = syncTileLayout(undefined, [], ["files"], "files", true);
    const noChat = applyTileAction(initial, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
    expect(getTileGroups(noChat).map((group) => group.tabs)).toEqual([["files"]]);
    const stillNoChat = syncTileLayout(noChat, ["files"], ["files", "notes"], "notes", true);
    expect(getTileGroups(stillNoChat).map((group) => group.tabs)).toEqual([["files", "notes"]]);
    const chooser = syncTileLayout(noChat, ["files"], [], null, false);
    const chooserTab = newTabId(chooser.focusedGroupId);
    expect(getTileGroups(chooser)).toMatchObject([{ tabs: [chooserTab], activeTabId: chooserTab }]);
    expect(applyTileAction(chooser, { type: "close-tab", tabId: chooserTab })).toBe(chooser);
    expect(applyTileAction(chooser, { type: "close-group", groupId: chooser.focusedGroupId })).toBe(
      chooser,
    );
    const reopened = applyTileAction(chooser, {
      type: "move",
      tabId: CONVERSATION_TAB_ID,
      targetGroupId: chooser.focusedGroupId,
    });
    expect(getTileGroups(reopened)).toMatchObject([
      { tabs: [CONVERSATION_TAB_ID], activeTabId: CONVERSATION_TAB_ID },
    ]);
    const lastChat = applyTileAction(reopened, { type: "close-tab", tabId: CONVERSATION_TAB_ID });
    expect(getTileGroups(lastChat)).toMatchObject([{ tabs: [newTabId(lastChat.focusedGroupId)] }]);
    const shared = applyTileAction(initial, {
      type: "move",
      tabId: "files",
      targetGroupId: "conversation-group",
      index: 0,
    });
    expect(
      getTileGroups(applyTileAction(shared, { type: "close-tab", tabId: CONVERSATION_TAB_ID })),
    ).toMatchObject([{ tabs: ["files"], activeTabId: "files" }]);
    const closedTile = applyTileAction(initial, { type: "close-group", groupId: "panels-group" });
    expect(getTileGroups(closedTile).map((group) => group.id)).toEqual(["conversation-group"]);
    const lastTile = applyTileAction(closedTile, {
      type: "close-group",
      groupId: "conversation-group",
    });
    expect(getTileGroups(lastTile)).toMatchObject([
      { id: "conversation-group", tabs: [newTabId("conversation-group")] },
    ]);
    expect(parseTileLayout(JSON.parse(JSON.stringify(lastTile)))).toEqual(lastTile);
    // Layouts persisted before empty tiles held a New tab still decode.
    expect(
      getTileGroups(
        parseTileLayout({
          root: { kind: "group", id: "old", tabs: [], activeTabId: "" },
          focusedGroupId: "old",
        })!,
      ),
    ).toMatchObject([{ tabs: [newTabId("old")], activeTabId: newTabId("old") }]);
  });

  it("replaces a new tab in place with the area chosen for it, and closes it on its own", () => {
    let layout = syncTileLayout(undefined, [], ["files", "notes"], "files", true);
    layout = applyTileAction(layout, {
      type: "new-tab",
      groupId: "panels-group",
      tabId: newTabId("a"),
    });
    expect(getTileGroups(layout)[1]).toMatchObject({
      tabs: ["files", "notes", newTabId("a")],
      activeTabId: newTabId("a"),
    });
    expect(applyTileAction(layout, { type: "new-tab", groupId: "panels-group", tabId: "x" })).toBe(
      layout,
    );
    layout = applyTileAction(layout, {
      type: "move",
      tabId: "files",
      targetGroupId: "panels-group",
      index: 0,
    });
    expect(getTileGroups(layout)[1]?.activeTabId).toBe("files");
    const persisted = parseTileLayout(JSON.parse(JSON.stringify(layout)))!;
    const fresh = applyTileAction(persisted, {
      type: "new-tab",
      groupId: "panels-group",
      tabId: newTabId("b"),
    });
    expect(syncTileLayout(fresh, ["files", "notes"], ["files", "notes"], null, false)).toEqual(
      fresh,
    );
    const created = syncTileLayout(
      fresh,
      ["files", "notes"],
      ["files", "notes", "diff"],
      "diff",
      true,
    );
    expect(getTileGroups(created)[1]).toMatchObject({
      tabs: ["notes", "files", "diff"],
      activeTabId: "diff",
    });
    const existing = syncTileLayout(
      applyTileAction(fresh, {
        type: "new-tab",
        groupId: "conversation-group",
        tabId: newTabId("c"),
      }),
      ["files", "notes"],
      ["files", "notes"],
      "notes",
      true,
    );
    expect(getTileGroups(existing).map((group) => group.tabs)).toEqual([
      [CONVERSATION_TAB_ID, "notes"],
      ["files", newTabId("b")],
    ]);
    const chat = applyTileAction(
      applyTileAction(fresh, { type: "close-tab", tabId: CONVERSATION_TAB_ID }),
      { type: "move", tabId: CONVERSATION_TAB_ID, targetGroupId: "panels-group" },
    );
    expect(getTileGroups(chat)[0]?.tabs).toEqual(["notes", "files", CONVERSATION_TAB_ID]);
    const byCode = syncTileLayout(
      fresh,
      ["files", "notes"],
      ["files", "notes", "x"],
      "x",
      true,
      false,
    );
    expect(getTileGroups(byCode).map((group) => group.tabs)).toEqual([
      [CONVERSATION_TAB_ID, "x"],
      ["notes", "files", newTabId("b")],
    ]);
    const choosing = applyTileAction(fresh, {
      type: "new-tab",
      groupId: "conversation-group",
      tabId: newTabId("c"),
    });
    const revealed = syncTileLayout(
      choosing,
      ["files", "notes"],
      ["files", "notes"],
      "notes",
      true,
      false,
    );
    expect(getTileGroups(revealed).map((group) => group.tabs)).toEqual([
      [CONVERSATION_TAB_ID, newTabId("c")],
      ["notes", "files", newTabId("b")],
    ]);
    let blanks = syncTileLayout(undefined, [], [], null, false);
    for (const id of ["blank-a", "blank-b", "blank-c"]) {
      blanks = applyTileAction(blanks, {
        type: "new-tab",
        groupId: "conversation-group",
        tabId: newTabId(id),
      });
    }
    const blankTabs = [newTabId("blank-a"), newTabId("blank-b"), newTabId("blank-c")];
    expect(getTileGroups(blanks)[0]?.tabs).toEqual([CONVERSATION_TAB_ID, ...blankTabs]);
    const restoredBlanks = syncTileLayout(
      parseTileLayout(JSON.parse(JSON.stringify(blanks))),
      [],
      [],
      null,
      false,
    );
    expect(restoredBlanks).toEqual(blanks);
    const middleBlank = applyTileAction(restoredBlanks, {
      type: "activate",
      groupId: "conversation-group",
      tabId: blankTabs[1]!,
    });
    const filledBlank = syncTileLayout(middleBlank, [], ["notes"], "notes", true);
    expect(getTileGroups(filledBlank)[0]?.tabs).toEqual([
      CONVERSATION_TAB_ID,
      blankTabs[0],
      "notes",
      blankTabs[2],
    ]);
    const switchedBlank = applyTileAction(filledBlank, {
      type: "activate",
      groupId: "conversation-group",
      tabId: blankTabs[0]!,
    });
    expect(getTileGroups(switchedBlank)[0]?.activeTabId).toBe(blankTabs[0]);
    const closedBlank = applyTileAction(switchedBlank, { type: "close-tab", tabId: blankTabs[0]! });
    expect(getTileGroups(closedBlank)[0]?.tabs).toEqual([
      CONVERSATION_TAB_ID,
      "notes",
      blankTabs[2],
    ]);

    const lone = applyTileAction(syncTileLayout(undefined, [], [], null, false), {
      type: "new-tab",
      groupId: "conversation-group",
      tabId: newTabId("d"),
    });
    const closed = applyTileAction(lone, { type: "close-tab", tabId: newTabId("d") });
    expect(getTileGroups(closed)[0]?.activeTabId).toBe(CONVERSATION_TAB_ID);
  });

  it("moves tabs and splits conversation without losing or duplicating any tab", () => {
    let layout = syncTileLayout(undefined, [], ["a", "b"], "b", true);
    layout = applyTileAction(layout, {
      type: "move",
      tabId: "a",
      targetGroupId: "conversation-group",
      index: 0,
    });
    expect(getTileGroups(layout).map((group) => group.tabs)).toEqual([
      ["a", CONVERSATION_TAB_ID],
      ["b"],
    ]);
    layout = applyTileAction(layout, { type: "maximize", groupId: "conversation-group" });
    layout = applyTileAction(layout, {
      type: "split",
      tabId: CONVERSATION_TAB_ID,
      targetGroupId: "panels-group",
      axis: "vertical",
      side: "after",
      groupId: "chat-below",
      splitId: "vertical",
    });
    expect(getTileGroups(layout).map((group) => group.tabs)).toEqual([
      ["a"],
      ["b"],
      [CONVERSATION_TAB_ID],
    ]);
    expect(layout.focusedGroupId).toBe("chat-below");
    expect(layout.maximizedGroupId).toBeNull();
    expect(getTileGroups(layout).find((group) => group.id === "panels-group")?.tabs).toEqual(["b"]);
    layout = applyTileAction(layout, { type: "move", tabId: "b", targetGroupId: "chat-below" });
    expect(getTileGroups(layout).some((group) => group.id === "panels-group")).toBe(false);
    expect(layout.focusedGroupId).toBe("chat-below");
    expect(getTileGroups(layout).find((group) => group.id === "chat-below")?.activeTabId).toBe("b");
    expect(getTileGroups(layout).map((group) => group.tabs)).toEqual([
      ["a"],
      [CONVERSATION_TAB_ID, "b"],
    ]);
    expect(getTileGroups(layout).every((group) => group.tabs.length > 0)).toBe(true);
  });

  it("swaps whole groups with their identity and active tabs intact", () => {
    const initial = syncTileLayout(undefined, [], ["a", "b"], "b", true);
    const maximized = applyTileAction(initial, { type: "maximize", groupId: "panels-group" });
    const swapped = applyTileAction(maximized, {
      type: "swap-groups",
      firstGroupId: "panels-group",
      secondGroupId: "conversation-group",
    });
    expect(getTileGroups(swapped)).toEqual(getTileGroups(initial).toReversed());
    expect(swapped.focusedGroupId).toBe("panels-group");
    expect(swapped.maximizedGroupId).toBeNull();
    expect(parseTileLayout(JSON.parse(JSON.stringify(swapped)))).toEqual(swapped);
    const rotated = applyTileAction(initial, { type: "rotate" });
    expect(getTileGroups(rotated)).toEqual(getTileGroups(initial).toReversed());
    expect(rotated.focusedGroupId).toBe(initial.focusedGroupId);
    expect(applyTileAction(rotated, { type: "rotate" })).toEqual(initial);
    const three = applyTileAction(initial, {
      type: "new-group",
      groupId: "third",
      splitId: "third-split",
      targetGroupId: "panels-group",
      axis: "vertical",
      side: "after",
    });
    const beforeRotation = getTileGroups(three);
    expect(getTileGroups(applyTileAction(three, { type: "rotate" }))).toEqual([
      beforeRotation.at(-1),
      ...beforeRotation.slice(0, -1),
    ]);

    const merged = applyTileAction(maximized, {
      type: "merge-groups",
      groupId: "panels-group",
      targetGroupId: "conversation-group",
    });
    expect(getTileGroups(merged)).toEqual([
      {
        ...getTileGroups(initial)[0],
        tabs: [CONVERSATION_TAB_ID, "a", "b"],
        activeTabId: "b",
      },
    ]);
    expect(merged.focusedGroupId).toBe("conversation-group");
    expect(merged.maximizedGroupId).toBeNull();
    expect(parseTileLayout(JSON.parse(JSON.stringify(merged)))).toEqual(merged);
    for (const [groupId, targetGroupId] of [
      ["panels-group", "panels-group"],
      ["missing", "conversation-group"],
      ["panels-group", "missing"],
    ]) {
      expect(
        applyTileAction(maximized, {
          type: "merge-groups",
          groupId: groupId!,
          targetGroupId: targetGroupId!,
        }),
      ).toBe(maximized);
    }
    for (const [firstGroupId, secondGroupId] of [
      ["panels-group", "panels-group"],
      ["missing", "conversation-group"],
      ["panels-group", "initial-split"],
    ]) {
      expect(
        applyTileAction(maximized, {
          type: "swap-groups",
          firstGroupId: firstGroupId!,
          secondGroupId: secondGroupId!,
        }),
      ).toBe(maximized);
    }
  });

  it("docks whole groups across nested branches and collapses their old split", () => {
    let initial = syncTileLayout(undefined, [], ["a", "b", "c"], "b", true);
    initial = applyTileAction(initial, {
      type: "split",
      tabId: "c",
      targetGroupId: "panels-group",
      axis: "vertical",
      side: "after",
      groupId: "terminal-group",
      splitId: "nested-split",
    });
    const groups = getTileGroups(initial);
    expect(groups.map((group) => group.colorIndex)).toEqual([0, 1, 2]);
    for (const [groupId, targetGroupId, side, expected] of [
      ["panels-group", "conversation-group", "before", [groups[1], groups[0], groups[2]]],
      ["conversation-group", "panels-group", "after", [groups[1], groups[0], groups[2]]],
      ["panels-group", "terminal-group", "after", [groups[0], groups[2], groups[1]]],
    ] as const) {
      const docked = applyTileAction(initial, {
        type: "dock-group",
        groupId,
        targetGroupId,
        axis: "horizontal",
        side,
        splitId: "docked-split",
      });
      expect(getTileGroups(docked)).toEqual(expected);
      expect(docked.focusedGroupId).toBe(groupId);
      expect(docked.maximizedGroupId).toBeNull();
      expect(parseTileLayout(JSON.parse(JSON.stringify(docked)))).toEqual(docked);
      expect(docked.root).toMatchObject({
        kind: "split",
        id: groupId === "conversation-group" ? "nested-split" : "initial-split",
      });
    }
    for (const [groupId, targetGroupId, splitId] of [
      ["panels-group", "panels-group", "new-split"],
      ["missing", "conversation-group", "new-split"],
      ["panels-group", "missing", "new-split"],
      ["panels-group", "conversation-group", "nested-split"],
      ["panels-group", "conversation-group", "terminal-group"],
    ]) {
      expect(
        applyTileAction(initial, {
          type: "dock-group",
          groupId: groupId!,
          targetGroupId: targetGroupId!,
          axis: "vertical",
          side: "before",
          splitId: splitId!,
        }),
      ).toBe(initial);
    }
  });

  it("keeps new groups empty until an area is chosen and collapses them after that area closes", () => {
    const initial = syncTileLayout(undefined, [], [], null, false);
    const empty = applyTileAction(initial, {
      type: "new-group",
      targetGroupId: "conversation-group",
      axis: "horizontal",
      side: "after",
      groupId: "chooser-group",
      splitId: "chooser-split",
    });
    expect(getTileGroups(empty)).toEqual([
      ...getTileGroups(initial),
      {
        kind: "group",
        id: "chooser-group",
        tabs: [newTabId("chooser-group")],
        activeTabId: newTabId("chooser-group"),
        colorIndex: 1,
      },
    ]);
    expect(empty.focusedGroupId).toBe("chooser-group");
    expect(applyTileAction(empty, { type: "close-group", groupId: "chooser-group" })).toEqual(
      initial,
    );
    expect(
      getTileGroups(applyTileAction(empty, { type: "close-group", groupId: "conversation-group" })),
    ).toEqual([getTileGroups(empty)[1]]);
    expect(applyTileAction(empty, { type: "close-group", groupId: "missing" })).toBe(empty);
    const loneEmpty = parseTileLayout({
      root: { kind: "group", id: "empty", tabs: [], activeTabId: "" },
      focusedGroupId: "empty",
    })!;
    expect(applyTileAction(loneEmpty, { type: "close-group", groupId: "empty" })).toBe(loneEmpty);
    expect(
      applyTileAction(empty, {
        type: "merge-groups",
        groupId: "chooser-group",
        targetGroupId: "conversation-group",
      }),
    ).toBe(empty);
    const restored = parseTileLayout(JSON.parse(JSON.stringify(empty)));
    expect(restored).toEqual(empty);
    expect(syncTileLayout(restored, [], [], null, false)).toEqual(empty);
    const chosen = syncTileLayout(restored, [], ["files"], "files", true);
    expect(getTileGroups(chosen).map((group) => group.tabs)).toEqual([
      [CONVERSATION_TAB_ID],
      ["files"],
    ]);
    expect(getTileGroups(chosen)[1]?.activeTabId).toBe("files");
    expect(chosen.focusedGroupId).toBe("chooser-group");
    expect(syncTileLayout(chosen, ["files"], [], null, false)).toEqual(initial);
    const anotherChooser = applyTileAction(chosen, {
      type: "new-group",
      targetGroupId: "conversation-group",
      axis: "vertical",
      side: "after",
      groupId: "another-chooser",
      splitId: "another-split",
    });
    const existingChosen = syncTileLayout(anotherChooser, ["files"], ["files"], "files", true);
    expect(getTileGroups(existingChosen).map((group) => [group.id, group.tabs])).toEqual([
      ["conversation-group", [CONVERSATION_TAB_ID]],
      ["another-chooser", ["files"]],
    ]);
    expect(existingChosen.focusedGroupId).toBe("another-chooser");
    expect(getTileGroups(existingChosen)[1]?.activeTabId).toBe("files");
    const moved = applyTileAction(chosen, {
      type: "move",
      tabId: "files",
      targetGroupId: "conversation-group",
    });
    expect(getTileGroups(moved).map((group) => group.tabs)).toEqual([
      [CONVERSATION_TAB_ID, "files"],
    ]);
    const swapped = applyTileAction(empty, {
      type: "swap-groups",
      firstGroupId: "chooser-group",
      secondGroupId: "conversation-group",
    });
    expect(getTileGroups(swapped)).toEqual(getTileGroups(empty).toReversed());
    const docked = applyTileAction(swapped, {
      type: "dock-group",
      groupId: "chooser-group",
      targetGroupId: "conversation-group",
      axis: "vertical",
      side: "after",
      splitId: "docked-chooser",
    });
    expect(getTileGroups(docked)).toEqual(getTileGroups(empty));
    expect(parseTileLayout(JSON.parse(JSON.stringify(docked)))).toEqual(docked);
    for (const [targetGroupId, groupId, splitId] of [
      ["missing", "empty", "split"],
      ["conversation-group", "conversation-group", "split"],
      ["conversation-group", "empty", "conversation-group"],
      ["conversation-group", "same", "same"],
    ]) {
      expect(
        applyTileAction(initial, {
          type: "new-group",
          targetGroupId: targetGroupId!,
          groupId: groupId!,
          splitId: splitId!,
          axis: "horizontal",
          side: "after",
        }),
      ).toBe(initial);
    }
  });

  it("shows a tile beside the maximized one, swaps them and restores on outside focus", () => {
    let initial = syncTileLayout(undefined, [], ["files", "notes"], "files", true);
    initial = applyTileAction(initial, {
      type: "split",
      tabId: "notes",
      targetGroupId: "panels-group",
      axis: "vertical",
      side: "after",
      groupId: "notes-group",
      splitId: "notes-split",
    });
    expect(applyTileAction(initial, { type: "show-beside", groupId: "panels-group" })).toBe(
      initial,
    );
    const maximized = applyTileAction(initial, { type: "maximize", groupId: "conversation-group" });
    expect(applyTileAction(maximized, { type: "show-beside", groupId: "conversation-group" })).toBe(
      maximized,
    );
    expect(applyTileAction(maximized, { type: "show-beside", groupId: "missing" })).toBe(maximized);
    const paired = applyTileAction(maximized, { type: "show-beside", groupId: "panels-group" });
    expect([paired.maximizedGroupId, paired.besideGroupId, paired.focusedGroupId]).toEqual([
      "conversation-group",
      "panels-group",
      "panels-group",
    ]);
    expect(parseTileLayout(JSON.parse(JSON.stringify(paired)))).toEqual(paired);
    const swapped = applyTileAction(paired, { type: "swap-beside" });
    expect([swapped.maximizedGroupId, swapped.besideGroupId]).toEqual([
      "panels-group",
      "conversation-group",
    ]);
    expect(applyTileAction(maximized, { type: "swap-beside" })).toBe(maximized);
    expect(
      applyTileAction(paired, { type: "activate", groupId: "panels-group", tabId: "files" })
        .besideGroupId,
    ).toBe("panels-group");
    const outside = applyTileAction(paired, { type: "focus", groupId: "notes-group" });
    expect([outside.maximizedGroupId, outside.besideGroupId]).toEqual([null, undefined]);
    const restored = applyTileAction(paired, { type: "maximize", groupId: null });
    expect(restored).toEqual({ ...initial, focusedGroupId: "panels-group" });
    expect(applyTileAction(paired, { type: "show-beside", groupId: null })).toEqual({
      ...maximized,
      focusedGroupId: "panels-group",
    });
    const closedBeside = syncTileLayout(paired, ["files", "notes"], ["notes"], "notes", false);
    expect([closedBeside.maximizedGroupId, closedBeside.besideGroupId]).toEqual([
      "conversation-group",
      undefined,
    ]);
    const newArea = syncTileLayout(paired, ["files", "notes"], ["files", "notes", "x"], "x", true);
    expect(getTileGroups(newArea).find((group) => group.tabs.includes("x"))?.id).toBe(
      "panels-group",
    );
    expect(newArea.besideGroupId).toBe("panels-group");
    expect(parseTileLayout({ ...paired, maximizedGroupId: null })?.besideGroupId).toBeUndefined();
    expect(parseTileLayout({ ...paired, focusPairRatio: 12 })?.focusPairRatio).toBe(0.999);
    expect(applyTileAction(paired, { type: "resize-focus-pair", ratio: NaN })).toBe(paired);
  });

  it("preserves independent active tabs while external activation selects the owning group", () => {
    let layout = syncTileLayout(undefined, [], ["a", "b"], "a", true);
    layout = applyTileAction(layout, {
      type: "move",
      tabId: "b",
      targetGroupId: "conversation-group",
    });
    layout = syncTileLayout(layout, ["a", "b"], ["a", "b", "c"], "c", true);
    expect(getTileGroups(layout).map((group) => group.activeTabId)).toEqual(["c", "a"]);
    layout = syncTileLayout(layout, ["a", "b", "c"], ["a", "b", "c"], "a", true);
    expect(layout.focusedGroupId).toBe("panels-group");
    expect(getTileGroups(layout).map((group) => group.activeTabId)).toEqual(["c", "a"]);
    const focused = applyTileAction(layout, { type: "focus", groupId: "conversation-group" });
    expect(
      syncTileLayout(focused, ["a", "b", "c"], ["a", "b", "c"], "a", false).focusedGroupId,
    ).toBe("conversation-group");
  });

  it("closing a tab only changes its own group's active tab", () => {
    let layout = syncTileLayout(undefined, [], ["side", "browser"], "browser", true);
    layout = applyTileAction(layout, {
      type: "move",
      tabId: "side",
      targetGroupId: "conversation-group",
    });
    layout = applyTileAction(layout, {
      type: "activate",
      groupId: "conversation-group",
      tabId: CONVERSATION_TAB_ID,
    });
    layout = applyTileAction(layout, { type: "focus", groupId: "panels-group" });
    // The store falls back to the next surface in its flat list, which lives in the other group.
    const closed = syncTileLayout(layout, ["side", "browser"], ["side"], "side", true);
    expect(getTileGroups(closed).map((group) => [group.id, group.activeTabId])).toEqual([
      ["conversation-group", CONVERSATION_TAB_ID],
    ]);
    let three = syncTileLayout(undefined, [], ["a", "b", "c"], "b", true);
    three = applyTileAction(three, { type: "activate", groupId: "panels-group", tabId: "b" });
    expect(
      getTileGroups(syncTileLayout(three, ["a", "b", "c"], ["a", "c"], "a", true))[1]?.activeTabId,
    ).toBe("c");
  });

  it("prunes closed groups and restores a usable conversation after maximizing", () => {
    let layout = syncTileLayout(undefined, [], ["a"], "a", true);
    layout = applyTileAction(layout, { type: "maximize", groupId: "panels-group" });
    expect(layout.maximizedGroupId).toBe("panels-group");
    layout = applyTileAction(layout, { type: "resize", splitId: "initial-split", ratio: 0.7 });
    expect(layout.root.kind === "split" && layout.root.ratio).toBe(0.7);
    for (const [width, ratio, expected] of [
      [1000, 0.01, TILE_MIN_WIDTH_PX / 1000],
      [1000, 0.99, 1 - TILE_MIN_WIDTH_PX / 1000],
      [500, 0.7, 0.7],
      [300, 0.7, 0.7],
    ] as const) {
      const resized = applyTileAction(layout, {
        type: "resize",
        splitId: "initial-split",
        ratio,
      });
      const root = clampTileWidths(resized.root, width);
      expect(root.kind === "split" && root.ratio).toBeCloseTo(expected);
      expect(tileMinimumWidth(root)).toBe(2 * TILE_MIN_WIDTH_PX);
      // Neither tile ends up narrower than the header's minimum.
      const ratioAfter = root.kind === "split" ? root.ratio : 0;
      const canvas = Math.max(width, tileMinimumWidth(root));
      expect(Math.min(ratioAfter, 1 - ratioAfter) * canvas).toBeGreaterThanOrEqual(
        TILE_MIN_WIDTH_PX - 1e-6,
      );
    }
    const nested = applyTileAction(layout, {
      type: "new-group",
      targetGroupId: "panels-group",
      groupId: "third",
      splitId: "nested",
      axis: "horizontal",
      side: "after",
    });
    const root = clampTileWidths(nested.root, 400);
    expect(tileMinimumWidth(root)).toBe(3 * TILE_MIN_WIDTH_PX);
    expect(root.kind === "split" && root.ratio).toBeCloseTo(0.7);

    const headerInsets = new Map([["third", 64]]);
    const withWindowControls = clampTileWidths(nested.root, 400, headerInsets);
    expect(tileMinimumWidth(withWindowControls, headerInsets)).toBe(3 * TILE_MIN_WIDTH_PX + 64);
    expect(withWindowControls.kind === "split" && withWindowControls.ratio).toBeCloseTo(0.7);

    layout = syncTileLayout(layout, ["a"], [], null, false);
    expect(getTileGroups(layout).map((group) => group.tabs)).toEqual([[CONVERSATION_TAB_ID]]);
    expect(layout.maximizedGroupId).toBeNull();
  });

  it("restores the layout when activating or focusing a group outside the maximized tile", () => {
    const initial = syncTileLayout(undefined, [], ["a"], "a", true);
    const maximized = applyTileAction(initial, { type: "maximize", groupId: "panels-group" });
    expect(
      applyTileAction(maximized, {
        type: "activate",
        groupId: "conversation-group",
        tabId: CONVERSATION_TAB_ID,
      }).maximizedGroupId,
    ).toBeNull();
    expect(
      applyTileAction(maximized, { type: "focus", groupId: "conversation-group" }).maximizedGroupId,
    ).toBeNull();
    expect(
      applyTileAction(maximized, { type: "activate", groupId: "panels-group", tabId: "a" })
        .maximizedGroupId,
    ).toBe("panels-group");
  });

  it("rejects malformed or cyclic persisted trees and repairs duplicate or obsolete tabs", () => {
    const raw = {
      root: {
        kind: "group",
        id: "g",
        tabs: ["conversation", "conversation", "gone"],
        activeTabId: "gone",
      },
      focusedGroupId: "missing",
      maximizedGroupId: "missing",
    };
    const parsed = parseTileLayout(raw);
    expect(parsed).toBeDefined();
    expect(parsed && getTileGroups(parsed)[0]?.colorIndex).toBe(0);
    expect(
      getTileGroups(parseTileLayout({ ...raw, root: { ...raw.root, colorIndex: 7 } })!)[0]
        ?.colorIndex,
    ).toBe(7);
    for (const colorIndex of [-1, 8, 1.5, "blue"]) {
      expect(
        getTileGroups(parseTileLayout({ ...raw, root: { ...raw.root, colorIndex } })!)[0]
          ?.colorIndex,
      ).toBe(0);
    }
    const legacySplit = syncTileLayout(undefined, [], ["a"], "a", true);
    legacySplit.root = {
      kind: "split",
      id: "legacy",
      axis: "horizontal",
      ratio: 0.5,
      first: { kind: "group", id: "first", tabs: ["conversation"], activeTabId: "conversation" },
      second: { kind: "group", id: "second", tabs: ["a"], activeTabId: "a", colorIndex: 0 },
    };
    expect(getTileGroups(parseTileLayout(legacySplit)!).map((group) => group.colorIndex)).toEqual([
      1, 0,
    ]);
    expect(getTileGroups(syncTileLayout(parsed, [], [], null, false))[0]?.tabs).toEqual([
      CONVERSATION_TAB_ID,
    ]);
    const cycle: Record<string, unknown> = {
      kind: "split",
      id: "cycle",
      axis: "horizontal",
      ratio: 0.5,
    };
    cycle.first = cycle;
    cycle.second = raw.root;
    expect(parseTileLayout({ ...raw, root: cycle })).toBeUndefined();
    expect(parseTileLayout({ ...raw, root: { ...raw.root, tabs: [] } })).toBeUndefined();
  });
});
