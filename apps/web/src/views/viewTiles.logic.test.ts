import { scopeThreadRef } from "@weave/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@weave/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  normalizeStoredViewTabId,
  openedViewSurface,
  restoreViewSurface,
  persistViewSurface,
  viewAreaTitle,
  viewIdFromArea,
  viewSurface,
  viewTabTitle,
  viewTileThread,
  viewTileTitle,
  type ViewSurface,
} from "./viewTiles.logic";
import type { WorkTab } from "../components/ToolSidebar.logic";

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
    expect(viewTileTitle("work-map", undefined)).toBe("Work map");
    expect(viewTileTitle("work-map", "work-map:activity")).toBe("Activity");
    expect(viewTileTitle("work-map", "work-map:pull-requests")).toBe("Pull requests");
    expect(viewTileTitle("links", undefined)).toBe("Links");
    expect(viewAreaTitle("view:work-map")).toBe("Work map");
    expect(viewAreaTitle("view:timeline")).toBe("Activity");
    expect(viewAreaTitle("view:activity:runs")).toBe("Activity");
    expect(viewAreaTitle("view:pull-requests")).toBe("Pull requests");
    expect(viewAreaTitle("view:todos")).toBe("Checklist");
    expect(viewAreaTitle("view:retired")).toBeNull();
  });

  it("opens a Work tile per tab under Work's tile ids, and focuses one already showing it", () => {
    const work = (id: ViewSurface["id"], workTab: WorkTab): ViewSurface => ({
      id,
      kind: "view",
      viewId: "work-map",
      workTab,
    });
    const open = (thread: typeof owner, tab: WorkTab) =>
      openedViewSurface(surfaces, "work-map", owner, thread, tab);
    // An Activity tile changed to Map holds the Activity id, so Activity opens under another.
    const surfaces = [work("view:timeline", "work-map:map")];
    expect(open(owner, "work-map:activity")).toEqual(work("view:work-map", "work-map:activity"));
    expect(open(owner, "work-map:map")).toBe(surfaces[0]);
    expect(open(owner, "work-map:pull-requests")).toEqual(
      work("view:pull-requests", "work-map:pull-requests"),
    );
    // A tile locked to another thread is a different tile.
    expect(open(other, "work-map:map").id).toBe("view:work-map:env:other");
  });

  it("reads saved view areas and recognises views that no longer exist", () => {
    expect(viewIdFromArea("view:todos")).toBe("checklist");
    expect(viewIdFromArea("notes")).toBeNull();
    expect(viewIdFromArea("view:retired")).toBeNull();
    expect(viewIdFromArea("view:related")).toBe("links");
    expect(viewIdFromArea("view:activity")).toBe("work-map");
    expect(normalizeStoredViewTabId("view:activity:env:other")).toBe("view:timeline:env:other");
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
])("round-trips a migrated %s tile and its tab selection", (viewId, id, workTab) => {
  const restored = restoreViewSurface({ id: `view:${viewId}`, kind: "view", viewId });
  expect(restored).toEqual({ id, kind: "view", viewId: "work-map", workTab });
  if (!restored) throw new Error("Missing migrated tile");
  const switched = { ...restored, workTab: "work-map:map" as const };
  expect(restoreViewSurface(persistViewSurface(switched))).toEqual(switched);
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
    workTab: "work-map:activity",
  });
  if (!restored) throw new Error("Missing migrated Activity tile");
  expect(viewTileThread(restored, owner)).toEqual(other);
});
