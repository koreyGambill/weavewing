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
  viewTileTab,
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
      id: "view:library-everything:env:other",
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

  it("opens a new Library tile on the whole list, and a saved one on what it showed", () => {
    expect(viewTileTab(viewSurface("links", owner, owner))).toBe("links:everything");
    const saved = { id: "view:links", kind: "view", viewId: "links" };
    const restored = restoreViewSurface(saved);
    expect(restored && viewTileTab(restored)).toBe("links:links");
  });

  it("titles a view tab with the locked thread only when it shows another thread", () => {
    expect(viewTabTitle("Activity", null)).toBe("Activity");
    expect(viewTabTitle("Activity", "Fix the build")).toBe("Activity · Fix the build");
  });

  it("names Work tiles and their saved areas for their tab, so several can be told apart", () => {
    expect(viewTileTitle("work-map", undefined)).toBe("Environments");
    expect(viewTileTitle("work-map", "work-map:activity")).toBe("Activity");
    expect(viewTileTitle("work-map", "work-map:pull-requests")).toBe("Pull requests");
    expect(viewTileTitle("links", undefined)).toBe("Library");
    expect(viewAreaTitle("view:work-map")).toBe("Environments");
    expect(viewAreaTitle("view:timeline")).toBe("Activity");
    expect(viewAreaTitle("view:activity:runs")).toBe("Activity");
    expect(viewAreaTitle("view:pull-requests")).toBe("Pull requests");
    expect(viewAreaTitle("view:todos")).toBe("Marks");
    expect(viewAreaTitle("view:retired")).toBeNull();
  });

  it("names a Work tile's tab by its id, with a thread suffix when it shows another thread", () => {
    for (const tab of WORK_TABS) {
      expect(viewTileTab(viewSurface("work-map", owner, owner, tab))).toBe(tab);
      expect(viewTileTab(viewSurface("work-map", owner, other, tab))).toBe(tab);
    }
    expect(viewSurface("work-map", owner, other, "work-map:activity").id).toBe(
      "view:timeline:env:other",
    );
    expect(viewTileTab(viewSurface("checklist", owner, owner))).toBeUndefined();
  });

  it("keeps two Library tiles apart, each keeping its thread lock", () => {
    const links = viewSurface("links", owner, other, "links:links");
    const artifacts = viewSurface("links", owner, other, "links:artifacts");
    expect(links).toEqual({
      id: "view:links:env:other",
      kind: "view",
      viewId: "links",
      threadRef: other,
    });
    expect(artifacts).toEqual({
      id: "view:artifacts:env:other",
      kind: "view",
      viewId: "links",
      threadRef: other,
    });
    expect(viewTileTab(links)).toBe("links:links");
    expect(viewTileTab(artifacts)).toBe("links:artifacts");
    expect(viewTileThread(artifacts, owner)).toEqual(other);
    expect(viewTileTitle("links", "links:artifacts")).toBe("Library");
    expect(viewAreaTitle("view:artifacts")).toBe("Library");
    expect(viewAreaTitle("view:links")).toBe("Library");
    // A name that is not a Library tile's leaves the tile's id alone.
    expect(viewSurface("links", owner, owner, "work-map:activity").id).toBe("view:links");
  });

  it("reopens an Artifacts tile as a Library tile, stored so older builds still read it", () => {
    const stored = {
      id: "view:artifacts:env:other",
      kind: "view",
      viewId: "artifacts",
      threadRef: other,
    };
    const restored = restoreViewSurface(stored, new Set(["view:links:env:other"]));
    expect(restored).toEqual({
      id: "view:artifacts:env:other",
      kind: "view",
      viewId: "links",
      threadRef: other,
    });
    expect(restored && viewTileTab(restored)).toBe("links:artifacts");
    expect(restored && persistViewSurface(restored)).toEqual(stored);
    expect(normalizeStoredViewTabId("view:artifacts")).toBe("view:artifacts");
    expect(viewIdFromArea("view:artifacts")).toBe("links");
    const links = restoreViewSurface({ id: "view:links", kind: "view", viewId: "links" });
    expect(links && persistViewSurface(links)).toEqual({
      id: "view:links",
      kind: "view",
      viewId: "links",
    });
  });

  it("reopens a Library tile saved as Everything under its name", () => {
    const tile = viewSurface("links", owner, owner, "links:everything");
    const restored = restoreViewSurface(persistViewSurface(tile));
    expect(restored).toEqual(tile);
    expect(restored && viewTileTab(restored)).toBe("links:everything");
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
    expect(restored && viewTileTab(restored)).toBe("work-map:workmap");
    expect(restored && persistViewSurface(restored)).toEqual(stored);
    expect(viewSurface("work-map", owner, owner, "work-map:workmap")).toEqual(restored);
    expect(viewTileTitle("work-map", "work-map:workmap")).toBe("Workmap");
    expect(viewAreaTitle("view:thread-map")).toBe("Workmap");
    expect(normalizeStoredViewTabId("view:thread-map")).toBe("view:thread-map");
    expect(restoreViewSurface(stored, new Set(["view:work-map"]))).toEqual(restored);
  });

  it.each([
    ["initiative", "work-map:initiative", "Arc"],
    ["bitwing", "work-map:bitwing", "Bitwing"],
  ] as const)("reopens a saved %s tile and layout area as that Work tab", (key, tab, title) => {
    const stored = { id: `view:${key}`, kind: "view", viewId: key };
    const restored = restoreViewSurface(stored);
    expect(restored).toEqual({ id: `view:${key}`, kind: "view", viewId: "work-map" });
    if (!restored) throw new Error("Missing migrated tile");
    expect(viewTileTab(restored)).toBe(tab);
    expect(persistViewSurface(restored)).toEqual(stored);
    expect(viewSurface("work-map", owner, owner, tab)).toEqual(restored);
    expect(viewIdFromArea(`view:${key}`)).toBe("work-map");
    expect(viewAreaTitle(`view:${key}`)).toBe(title);
    const locked = restoreViewSurface({ ...stored, id: `view:${key}:env:other`, threadRef: other });
    expect(locked).toEqual({
      id: `view:${key}:env:other`,
      kind: "view",
      viewId: "work-map",
      threadRef: other,
    });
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
  expect(viewTileTab(restored)).toBe(tab);
  expect(restoreViewSurface(persistViewSurface(restored))).toEqual(restored);
});

it.each([
  ["links", "links:links"],
  ["library-everything", "links:everything"],
  ["artifacts", "links:artifacts"],
])("reopens a saved %s tile as the Library, its id naming what it shows", (viewId, tab) => {
  const id = `view:${viewId}`;
  const restored = restoreViewSurface({ id, kind: "view", viewId });
  expect(restored).toEqual({ id, kind: "view", viewId: "links" });
  expect(restored && viewTileTab(restored)).toBe(tab);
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

it("reopens a Decisions or Thread record tile as a Context tile on Instructions, on the same thread", () => {
  for (const viewId of ["decisions", "thread-record"]) {
    const unlocked = { id: `view:${viewId}`, kind: "view", viewId };
    const locked = { ...unlocked, id: `view:${viewId}:env:other`, threadRef: other };
    expect(normalizeStoredViewTabId(unlocked.id)).toBe("view:details");
    expect(restoreViewSurface(unlocked)).toEqual({
      id: "view:details",
      kind: "view",
      viewId: "details",
      contextTab: "details:instructions",
    });
    const restoredLocked = restoreViewSurface(locked);
    expect(restoredLocked).toEqual({
      id: "view:details:env:other",
      kind: "view",
      viewId: "details",
      threadRef: other,
      contextTab: "details:instructions",
    });
    // The tab belongs to the open tile; the stored form is a plain Context tile.
    expect(restoredLocked && persistViewSurface(restoredLocked)).toEqual({
      id: "view:details:env:other",
      kind: "view",
      viewId: "details",
      threadRef: other,
    });
    // A Context tile already open keeps its place; the retired tile adds no second one.
    expect(restoreViewSurface(unlocked, new Set(["view:details"]))).toBeNull();
    // A saved layout names the view's area without a thread.
    expect(viewIdFromArea(unlocked.id)).toBe("details");
    expect(viewAreaTitle(`view:${viewId}`)).toBe("Context");
  }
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

it("reopens an Inspect or Context usage tile as a Context tile on Usage, and a Context tile on Thread", () => {
  for (const viewId of ["inspect", "context"]) {
    expect(restoreViewSurface({ id: `view:${viewId}`, kind: "view", viewId })).toEqual({
      id: "view:details",
      kind: "view",
      viewId: "details",
      contextTab: "details:inspect",
    });
  }
  expect(restoreViewSurface({ id: "view:details", kind: "view", viewId: "details" })).toEqual({
    id: "view:details",
    kind: "view",
    viewId: "details",
  });
});
