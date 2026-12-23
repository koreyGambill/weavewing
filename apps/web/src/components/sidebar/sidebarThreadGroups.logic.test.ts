import type { SidebarThreadGroups } from "./sidebarThreadGroups.logic";
import { describe, expect, it } from "vite-plus/test";
import {
  placeSidebarFolderThreads,
  resolveSidebarFolderDrop,
  resolveSidebarGroupDrop,
  resolveSidebarGroupHit,
  resolveSidebarShelfHit,
  stepSidebarFolderThread,
} from "./sidebarThreadGroups.logic";

const state = (
  groups: Array<[id: string, keys: string[], collapsed?: boolean]>,
  ungroupedOrder: string[] = [],
): SidebarThreadGroups => ({
  groups: groups.map(([id, threadKeys, collapsed = false]) => ({
    id,
    name: id,
    collapsed,
    threadKeys,
  })),
  ungroupedOrder,
  ungroupedCollapsed: false,
  ungroupedName: null,
  ungroupedIndex: 0,
  fixedUngroupedOrder: [],
});

const families = (...keys: string[]) => keys.map((key) => key.split("+"));

describe("resolveSidebarGroupDrop", () => {
  const container = (id: string, ...keys: string[]) => ({
    group: { id, name: id, collapsed: false, threadKeys: [] },
    families: families(...keys),
  });
  const arranged = {
    groups: [container("demo", "a", "b"), container("empty")],
    ungrouped: families("x", "y+y1"),
    ungroupedAt: 0,
    freshAtEnd: false,
  };

  it("drops above or below a row in its container", () => {
    expect(
      resolveSidebarGroupDrop(arranged, "x", { kind: "thread", key: "b", after: false }),
    ).toEqual({ groupId: "demo", beforeKey: "b" });
    expect(
      resolveSidebarGroupDrop(arranged, "x", { kind: "thread", key: "b", after: true }),
    ).toEqual({ groupId: "demo", beforeKey: null });
  });

  it("treats a fork row as the end of its family", () => {
    expect(
      resolveSidebarGroupDrop(arranged, "a", { kind: "thread", key: "y1", after: false }),
    ).toEqual({ groupId: null, beforeKey: null });
  });

  it("drops onto a header at the top of that group", () => {
    expect(resolveSidebarGroupDrop(arranged, "x", { kind: "header", groupId: "demo" })).toEqual({
      groupId: "demo",
      beforeKey: "a",
    });
    expect(resolveSidebarGroupDrop(arranged, "x", { kind: "header", groupId: "empty" })).toEqual({
      groupId: "empty",
      beforeKey: null,
    });
  });

  it("returns null when the thread would land where it already is", () => {
    expect(resolveSidebarGroupDrop(arranged, "a", { kind: "thread", key: "a", after: true })).toBe(
      null,
    );
    expect(resolveSidebarGroupDrop(arranged, "a", { kind: "thread", key: "b", after: false })).toBe(
      null,
    );
    expect(resolveSidebarGroupDrop(arranged, "a", { kind: "header", groupId: "demo" })).toBe(null);
  });

  it("ignores rows outside the grouped area", () => {
    expect(
      resolveSidebarGroupDrop(arranged, "x", { kind: "thread", key: "pinned", after: false }),
    ).toBe(null);
  });
});

describe("project folder order", () => {
  // The flat list interleaved b1 between a1 and a2; a3 has never been arranged.
  const current = state([["g", ["a2"]]], ["a1", "b1", "a2"]);
  const folderA = families("a1", "a2", "a3+a3fork");
  const folders = {
    groups: [
      { group: { id: "A", name: "A", collapsed: false, threadKeys: [] }, families: folderA },
      { group: { id: "B", name: "B", collapsed: false, threadKeys: [] }, families: families("b1") },
    ],
    ungrouped: [],
    ungroupedAt: 0,
    freshAtEnd: true,
  };

  it("reorders within a folder in the slots its threads held, leaving groups and other folders", () => {
    const next = placeSidebarFolderThreads(current, folderA, ["a3"], "a1");
    expect(next.ungroupedOrder).toEqual(["a3", "b1", "a1", "a2"]);
    expect(next.groups).toBe(current.groups);
    expect(placeSidebarFolderThreads(current, folderA, ["a1"], null).ungroupedOrder).toEqual([
      "a2",
      "b1",
      "a3",
      "a1",
    ]);
  });

  it("drops only inside the dragged thread's own folder", () => {
    expect(resolveSidebarFolderDrop(folders, "a3", { kind: "header", groupId: "A" })).toEqual({
      groupId: "A",
      beforeKey: "a1",
    });
    expect(
      resolveSidebarFolderDrop(folders, "a1", { kind: "thread", key: "a3fork", after: false }),
    ).toEqual({
      groupId: "A",
      beforeKey: null,
    });
    expect(
      resolveSidebarFolderDrop(folders, "a1", { kind: "thread", key: "b1", after: false }),
    ).toBe(null);
    expect(resolveSidebarFolderDrop(folders, "a1", { kind: "header", groupId: "B" })).toBe(null);
    expect(
      resolveSidebarFolderDrop(folders, "x", { kind: "thread", key: "a1", after: false }),
    ).toBe(null);
  });

  it("steps a thread within its folder and stops at the folder's ends", () => {
    expect(stepSidebarFolderThread(current, folders, "a2", -1)?.ungroupedOrder).toEqual([
      "a2",
      "b1",
      "a1",
      "a3",
    ]);
    expect(stepSidebarFolderThread(current, folders, "a1", -1)).toBe(null);
    expect(stepSidebarFolderThread(current, folders, "a3", 1)).toBe(null);
    expect(stepSidebarFolderThread(current, folders, "a3fork", -1)).toBe(null);
  });

  it("keeps a thread shown in two sections, as labels show it, inside the one dragged from", () => {
    const labels = {
      ...folders,
      groups: [folders.groups[0]!, { ...folders.groups[1]!, families: families("b1", "a2", "b2") }],
    };
    const inB = { kind: "thread", key: "b1", after: false, groupId: "B" } as const;
    expect(resolveSidebarFolderDrop(labels, "a2", inB, "B")).toEqual({
      groupId: "B",
      beforeKey: "b1",
    });
    expect(resolveSidebarFolderDrop(labels, "a2", inB, "A")).toBe(null);
    // A row outside every section, such as one in a named group, falls back to the first match.
    expect(
      resolveSidebarFolderDrop(labels, "a2", { kind: "header", groupId: "A" }, "named-group"),
    ).toEqual({ groupId: "A", beforeKey: "a1" });
    expect(stepSidebarFolderThread(current, labels, "a2", -1, "B")?.ungroupedOrder).toEqual([
      "a1",
      "a2",
      "b1",
      "b2",
    ]);
    expect(stepSidebarFolderThread(current, labels, "a2", -1, "A")?.ungroupedOrder).toEqual([
      "a2",
      "b1",
      "a1",
      "a3",
    ]);
    expect(stepSidebarFolderThread(current, labels, "a2", 1, "B")?.ungroupedOrder).toEqual([
      "a1",
      "b1",
      "b2",
      "a2",
    ]);
  });
});

describe("resolveSidebarGroupHit", () => {
  const rows = [
    { kind: "header" as const, groupId: "demo", top: 0, bottom: 32 },
    { kind: "thread" as const, key: "a", top: 33, bottom: 113 },
    { kind: "end" as const, groupId: "demo", top: 114, bottom: 114 },
    { kind: "header" as const, groupId: null, top: 114, bottom: 146 },
    { kind: "thread" as const, key: "b", top: 147, bottom: 227 },
    { kind: "end" as const, groupId: null, top: 228, bottom: 228 },
  ];

  it("hits a header or the near half of a row", () => {
    expect(resolveSidebarGroupHit(rows, 10)).toEqual({ kind: "header", groupId: "demo" });
    expect(resolveSidebarGroupHit(rows, 40)).toEqual({ kind: "thread", key: "a", after: false });
    expect(resolveSidebarGroupHit(rows, 100)).toEqual({ kind: "thread", key: "a", after: true });
    expect(resolveSidebarGroupHit(rows, 113.5)).toEqual({ kind: "thread", key: "a", after: true });
  });

  it("misses above the first header and well below the last group", () => {
    expect(resolveSidebarGroupHit(rows, -5)).toBe(null);
    expect(resolveSidebarGroupHit(rows, 240)).toBe(null);
  });
});

describe("resolveSidebarShelfHit", () => {
  const layout = {
    listTop: 100,
    firstGroupTop: 300,
    pinnedRows: [{ key: "pinned-a", top: 110, bottom: 190 }],
    pinnedHeaderId: "pinned-header",
    settledTop: 900,
    settledHeaderId: "settled-header",
  };

  it("pins above the first group, at a pinned row or else at the top", () => {
    expect(resolveSidebarShelfHit({ ...layout, y: 150 })).toEqual({
      section: "pinned",
      overId: "pinned-a",
    });
    expect(resolveSidebarShelfHit({ ...layout, y: 250 })).toEqual({
      section: "pinned",
      overId: "pinned-header",
    });
  });

  it("settles from just above the Settled header down, and misses in between", () => {
    expect(resolveSidebarShelfHit({ ...layout, y: 898 })).toEqual({
      section: "settled",
      overId: "settled-header",
    });
    expect(resolveSidebarShelfHit({ ...layout, y: 600 })).toBe(null);
    expect(resolveSidebarShelfHit({ ...layout, y: 40 })).toBe(null);
  });
});
