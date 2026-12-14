import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import { WORK_TABS } from "../components/ToolSidebar.logic";
import {
  normalizeStoredViewTabId,
  restoreViewSurface,
  persistViewSurface,
  viewAreaTitle,
  viewIdFromArea,
  viewSurface,
  viewTabTitle,
  viewTileThread,
  viewTileTitle,
  workTileTab,
} from "./viewTiles.logic";

const owner = scopeThreadRef("env" as EnvironmentId, ThreadId.make("owner"));
const other = scopeThreadRef("env" as EnvironmentId, ThreadId.make("other"));

describe("view tiles", () => {
  it("locks a thread view to the thread it showed, and only names a thread other than the tile's", () => {
    expect(viewSurface("checklist", owner, owner)).toEqual({
      id: "view:todos",
      kind: "view",
      viewId: "checklist",
    });
    const locked = viewSurface("links", owner, other);
    expect(locked).toEqual({
      id: "view:links:env:other",
      kind: "view",
      viewId: "links",
      threadRef: other,
    });
    expect(viewTileThread(locked, owner)).toEqual(other);
    expect(viewTileThread(viewSurface("checklist", owner, null), owner)).toEqual(owner);
    // Global views span threads: no lock, no thread.
    const usage = viewSurface("usage", owner, other);
    expect(usage).toEqual({ id: "view:usage", kind: "view", viewId: "usage" });
    expect(viewTileThread(usage, owner)).toBeNull();
  });

  it("titles a view tab with the locked thread only when it shows another thread", () => {
    expect(viewTabTitle("Activity", null)).toBe("Activity");
    expect(viewTabTitle("Activity", "Fix the build")).toBe("Activity · Fix the build");
  });

  it("names Work tiles and their saved areas for their tab, so several can be told apart", () => {
    expect(viewTileTitle("work-map", undefined)).toBe("Environments");
    expect(viewTileTitle("work-map", "work-map:activity")).toBe("Activity");
    expect(viewTileTitle("work-map", "work-map:pull-requests")).toBe("Pull requests");
    expect(viewTileTitle("links", undefined)).toBe("Links");
    expect(viewAreaTitle("view:work-map")).toBe("Environments");
    expect(viewAreaTitle("view:timeline")).toBe("Activity");
    expect(viewAreaTitle("view:activity:runs")).toBe("Activity");
    expect(viewAreaTitle("view:pull-requests")).toBe("Pull requests");
    expect(viewAreaTitle("view:todos")).toBe("Checklist");
    expect(viewAreaTitle("view:retired")).toBeNull();
  });

  it("names a Work tile's tab by its id, with a thread suffix when it shows another thread", () => {
    for (const tab of WORK_TABS) {
      expect(workTileTab(viewSurface("work-map", owner, owner, tab))).toBe(tab);
      expect(workTileTab(viewSurface("work-map", owner, other, tab))).toBe(tab);
    }
    expect(viewSurface("work-map", owner, other, "work-map:activity").id).toBe(
      "view:timeline:env:other",
    );
    expect(workTileTab(viewSurface("links", owner, owner))).toBeUndefined();
  });

  it("restores a Work tile whose stored tab disagrees with its id under its id", () => {
    const stored = { id: "view:work-map", kind: "view", viewId: "work-map" };
    const activity = { ...stored, workTab: "work-map:activity" };
    expect(restoreViewSurface(activity)).toEqual(stored);
  });

  it("restores such a tile under its stored tab's id when its own id is taken", () => {
    const activity = {
      id: "view:work-map",
      kind: "view",
      viewId: "work-map",
      workTab: "work-map:activity",
    };
    expect(restoreViewSurface(activity, new Set(["view:work-map"]))).toEqual({
      id: "view:timeline",
      kind: "view",
      viewId: "work-map",
    });
  });

  it("drops such a tile when both its id and its stored tab's id are taken", () => {
    const activity = {
      id: "view:work-map",
      kind: "view",
      viewId: "work-map",
      workTab: "work-map:activity",
    };
    expect(restoreViewSurface(activity, new Set(["view:work-map", "view:timeline"]))).toBeNull();
    expect(
      restoreViewSurface(
        { id: "view:work-map", kind: "view", viewId: "work-map" },
        new Set(["view:work-map"]),
      ),
    ).toBeNull();
  });

  it("reads saved view areas and recognises views that no longer exist", () => {
    expect(viewIdFromArea("view:todos")).toBe("checklist");
    expect(viewIdFromArea("notes")).toBeNull();
    expect(viewIdFromArea("view:retired")).toBeNull();
    expect(viewIdFromArea("view:related")).toBe("links");
    expect(viewIdFromArea("view:activity")).toBe("work-map");
    expect(normalizeStoredViewTabId("view:activity:env:other")).toBe("view:timeline:env:other");
  });

  it("reopens a Workmap tile as Work on its Workmap tab, stored so older builds still read it", () => {
    const stored = { id: "view:thread-map", kind: "view", viewId: "thread-map" };
    const restored = restoreViewSurface(stored);
    expect(restored).toEqual({ id: "view:thread-map", kind: "view", viewId: "work-map" });
    expect(restored && workTileTab(restored)).toBe("work-map:workmap");
    expect(restored && persistViewSurface(restored)).toEqual(stored);
    expect(viewSurface("work-map", owner, owner, "work-map:workmap")).toEqual(restored);
    expect(viewTileTitle("work-map", "work-map:workmap")).toBe("Workmap");
    expect(viewAreaTitle("view:thread-map")).toBe("Workmap");
    expect(normalizeStoredViewTabId("view:thread-map")).toBe("view:thread-map");
    expect(restoreViewSurface(stored, new Set(["view:work-map"]))).toEqual(restored);
  });

  it("keeps a migrated Checklist tab when the store reads it again", () => {
    const saved = { id: "view:todos", kind: "view", viewId: "todos" };
    const restored = restoreViewSurface(saved);
    expect(restored).toEqual(viewSurface("checklist", owner, owner));
    expect(restoreViewSurface(restored)).toEqual(restored);
  });
});

it.each([
  ["activity", "view:timeline", "work-map:activity"],
  ["pull-requests", "view:pull-requests", "work-map:pull-requests"],
])("round-trips a migrated %s tile, its id naming its tab", (viewId, id, tab) => {
  const restored = restoreViewSurface({ id: `view:${viewId}`, kind: "view", viewId });
  expect(restored).toEqual({ id, kind: "view", viewId: "work-map" });
  if (!restored) throw new Error("Missing migrated tile");
  expect(workTileTab(restored)).toBe(tab);
  expect(restoreViewSurface(persistViewSurface(restored))).toEqual(restored);
});

it("reopens a Waiting tile stored locked to a thread as the unlocked Waiting tile", () => {
  const locked = {
    id: "view:questions:env:other",
    kind: "view",
    viewId: "questions",
    threadRef: other,
  };
  const unlocked = { id: "view:questions", kind: "view", viewId: "questions" };
  expect(normalizeStoredViewTabId(locked.id)).toBe(unlocked.id);
  expect(restoreViewSurface(locked)).toEqual(unlocked);
  expect(restoreViewSurface(locked, new Set([unlocked.id]))).toBeNull();
  const opened = viewSurface("questions", owner, other);
  expect(opened).toEqual(unlocked);
  expect(viewTileThread(opened, owner)).toBeNull();
});

it("reopens a Decisions or Thread record tile, locked or not, as the one unlocked Collaboration tile", () => {
  const collaboration = { id: "view:questions", kind: "view", viewId: "questions" };
  for (const viewId of ["decisions", "thread-record"]) {
    const unlocked = { id: `view:${viewId}`, kind: "view", viewId };
    const locked = { ...unlocked, id: `view:${viewId}:env:other`, threadRef: other };
    for (const stored of [unlocked, locked]) {
      expect(normalizeStoredViewTabId(stored.id)).toBe(collaboration.id);
      expect(restoreViewSurface(stored)).toEqual(collaboration);
      // A Collaboration tile already open keeps its place; the retired tile adds no second one.
      expect(restoreViewSurface(stored, new Set([collaboration.id]))).toBeNull();
    }
    // A saved layout names the view's area without a thread.
    expect(viewIdFromArea(unlocked.id)).toBe("questions");
    expect(viewAreaTitle(`view:${viewId}`)).toBe("Collaboration");
  }
  expect(viewTileTitle("questions", undefined)).toBe("Collaboration");
});

it("keeps a migrated Activity tile locked to its original thread", () => {
  const restored = restoreViewSurface({
    id: "view:activity:env:other",
    kind: "view",
    viewId: "activity",
    threadRef: other,
  });
  expect(restored).toEqual({
    id: "view:timeline:env:other",
    kind: "view",
    viewId: "work-map",
    threadRef: other,
  });
  if (!restored) throw new Error("Missing migrated Activity tile");
  expect(viewTileThread(restored, owner)).toEqual(other);
});
