import { EnvironmentId, ScopedThreadRef, ThreadId } from "@weave/contracts";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";
import {
  adoptRetiredRail,
  canHideView,
  describeLockedThread,
  fitToolRail,
  INITIAL_SIDE_AREA,
  addToolGroup,
  defaultToolGroups,
  deleteToolGroup,
  moveToolEntry,
  moveToolToGroup,
  overflowSections,
  railItems,
  restoreToolGroups,
  stepTool,
  stepToolGroup,
  toolGroupEntryId,
  storedHiddenViews,
  toolOrderOf,
  updateToolGroup,
  type ToolGroup,
  migrateViewId,
  migrateViewTarget,
  resolveDetailsDestinations,
  resolveSideAreaThread,
  resolveSideAreaWidth,
  resolveViewLayout,
  restoreSideArea,
  storedSideAreaView,
  transitionSideArea,
  VIEW_IDS,
  viewFollowsThread,
  workLockSubject,
  type SideAreaAction,
  type SideAreaState,
} from "./ToolSidebar.logic";

const threadA = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("a") };
const threadB = { environmentId: EnvironmentId.make("env"), threadId: ThreadId.make("b") };

const run = (state: SideAreaState, ...actions: SideAreaAction[]) =>
  actions.reduce(transitionSideArea, state);

const decodeBasePanel = Schema.decodeUnknownSync(
  Schema.Struct({
    open: Schema.Boolean,
    view: Schema.String,
    width: Schema.Finite,
    pinned: Schema.Boolean,
    locked: Schema.NullOr(ScopedThreadRef),
    threadView: Schema.optionalKey(Schema.String),
    hidden: Schema.optionalKey(Schema.Unknown),
  }),
);

const basePanel = {
  open: true,
  view: "inbox",
  width: 480,
  pinned: true,
  locked: threadA,
  threadView: "details",
  hidden: ["calendar", "usage"],
};

describe("side area", () => {
  it("fills the available rail and reserves one slot for overflow only when needed", () => {
    const buttons = Array.from({ length: 12 }, () => ({ height: 28, isBreak: false }));
    for (let height = 28; height < 600; height++) {
      const fitting = fitToolRail(buttons, height, 4, 28);
      const slots = fitting + (fitting < 12 ? 1 : 0);
      expect(slots * 32 - 4).toBeLessThanOrEqual(height);
      if (fitting < 12) expect(Math.min(12, slots + 1) * 32 - 4).toBeGreaterThan(height);
    }
  });

  it("restores a stored flat order as one unnamed group and retains unlisted tools", () => {
    const groups = restoreSideArea({
      ...basePanel,
      toolOrder: ["usage", "quick-help", "settings", "unknown", "usage", "checklist"],
    }).toolGroups;
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({ label: "", mark: "" });
    expect(toolOrderOf(groups).slice(0, 2)).toEqual(["usage", "checklist"]);
    expect(new Set(toolOrderOf(groups))).toEqual(
      new Set(toolOrderOf(INITIAL_SIDE_AREA.toolGroups)),
    );
  });

  it("closes a saved Quick Help panel while retaining its sidebar preferences", () => {
    expect(
      restoreSideArea({
        ...basePanel,
        open: true,
        view: "quick-help",
        width: 420,
        pinned: true,
        stripExpanded: true,
        hidden: ["quick-help", "usage"],
        threadView: "links",
      }),
    ).toMatchObject({
      open: false,
      view: "details",
      width: 420,
      pinned: true,
      stripExpanded: true,
      hidden: ["usage"],
      threadView: "links",
    });
  });

  it("keeps a stored order with the Feed anywhere", () => {
    const groups = restoreSideArea({
      ...basePanel,
      toolOrder: ["checklist", "details", "inbox"],
    }).toolGroups;
    expect(toolOrderOf(groups).slice(0, 3)).toEqual(["checklist", "details", "inbox"]);
  });

  it("gives a merged view's place in a stored order to the view that holds it now", () => {
    const order = toolOrderOf(
      restoreSideArea({
        ...basePanel,
        toolOrder: ["alerts", "waiting", "checklist", "automations", "inbox", "calendar"],
      }).toolGroups,
    );
    expect(order.slice(0, 4)).toEqual(["inbox", "questions", "checklist", "automations"]);
  });

  it("returns a floated tool to the still-open side panel", () => {
    const open = run(INITIAL_SIDE_AREA, { type: "show", view: "inbox" });
    const floated = run(open, { type: "float" }, { type: "dismiss" });
    expect(floated).toMatchObject({ open: true, floating: true, view: "inbox" });
    expect(run(floated, { type: "float" })).toMatchObject({ open: true, floating: false });
    expect(run(floated, { type: "show", view: "checklist" }).floating).toBe(false);
  });

  it.each(["throughput", "work-map"] as const)(
    "downgrades %s to Inbox while preserving the base panel settings",
    (selected) => {
      const stored = { ...basePanel, ...storedSideAreaView(selected, null), stripVisible: false };
      // Inbox is a recognized ID in base, which discards the panel if the ID is unknown.
      expect(decodeBasePanel(stored)).toEqual(basePanel);
      expect(restoreSideArea(stored)).toMatchObject({
        ...basePanel,
        view: selected,
        stripVisible: false,
      });
    },
  );

  it("opens a stored alerts view, now merged, as the Inbox", () => {
    expect(restoreSideArea({ ...basePanel, view: "alerts" })).toMatchObject({ view: "inbox" });
  });

  it("opens a stored Waiting on you view as the Waiting tool", () => {
    expect(restoreSideArea({ ...basePanel, view: "waiting" })).toMatchObject({ view: "questions" });
  });

  it("stores Questions behind a recognized view id so a downgrade keeps panel settings", () => {
    const stored = { ...basePanel, ...storedSideAreaView("questions", null) };
    // Older builds read the base `view`, so it must be an id they recognize or they reset the panel.
    expect(migrateViewId(stored.view)).toBe("checklist");
    expect(restoreSideArea(stored)).toMatchObject({ ...basePanel, view: "questions" });
  });

  it("opens a stored Decisions or Thread record panel as Context on its Overrides tab", () => {
    // Earlier builds stored both behind Checklist, with their own id in selectedView.
    for (const selectedView of ["decisions", "thread-record"]) {
      const stored = { ...basePanel, view: "checklist", selectedView };
      expect(restoreSideArea(stored)).toMatchObject({
        view: "details",
        contextTab: "details:instructions",
        revealSection: "details:instructions",
      });
    }
    expect(migrateViewTarget("decisions")).toEqual({
      view: "details",
      section: "details:instructions",
    });
  });

  it("gives a stored Decisions tool place to Context once", () => {
    const groups = restoreToolGroups(
      [{ id: "g1", label: "", mark: "", tools: ["decisions", "checklist", "details"] }],
      undefined,
    );
    expect(toolOrderOf(groups).slice(0, 2)).toEqual(["details", "checklist"]);
    expect(toolOrderOf(groups).filter((id) => id === "details")).toHaveLength(1);
  });

  it("keeps Collaboration and Context shown when only the retired Decisions or Thread record was hidden", () => {
    for (const hidden of [["thread-record"], ["decisions"], ["decisions", "thread-record"]]) {
      expect(restoreSideArea({ ...basePanel, hidden }).hidden).toEqual([]);
      expect(adoptRetiredRail(INITIAL_SIDE_AREA, { hidden }).hidden).toEqual([]);
    }
    expect(adoptRetiredRail(INITIAL_SIDE_AREA, { hidden: ["waiting"] }).hidden).toEqual([
      "questions",
    ]);
  });

  it("opens a base panel with its pinned, locked, resized and hidden settings intact", () => {
    expect(restoreSideArea(decodeBasePanel(basePanel))).toMatchObject({
      ...basePanel,
      stripVisible: true,
    });
  });

  it("keeps the strip open independently of its floating view", () => {
    const initial = INITIAL_SIDE_AREA;
    expect(initial).toMatchObject({ open: false, stripVisible: true });
    const links = { type: "pressStripView", view: "links" } as const;
    const work = { type: "pressStripView", view: "work-map" } as const;
    const opened = run(initial, links);
    expect(opened).toMatchObject({ open: true, view: "links", stripVisible: true });
    expect(run(opened, links)).toMatchObject({ open: false, stripVisible: true });
    const switched = run(opened, work);
    expect(switched).toMatchObject({ open: true, view: "work-map", stripVisible: true });
    const maximized = run(switched, { type: "maximize" });
    expect(maximized.maximized).toBe(true);
    expect(run(maximized, { type: "maximize" }).maximized).toBe(false);
    const hidden = run(maximized, { type: "toggleStrip" });
    expect(hidden).toMatchObject({ open: false, stripVisible: false, maximized: false });
    expect(run(hidden, { type: "toggleStrip" })).toMatchObject({ open: false, stripVisible: true });
    expect(restoreSideArea(hidden).stripVisible).toBe(false);
  });

  it("floats over the content by default and remembers taking real room instead", () => {
    expect(INITIAL_SIDE_AREA.takesRoom).toBe(false);
    const roomy = run(INITIAL_SIDE_AREA, { type: "takeRoom" });
    expect(roomy.takesRoom).toBe(true);
    expect(restoreSideArea(roomy).takesRoom).toBe(true);
    expect(run(roomy, { type: "takeRoom" }).takesRoom).toBe(false);
    // Stored before the toggle existed.
    expect(restoreSideArea(decodeBasePanel(basePanel)).takesRoom).toBe(false);
  });

  it("names the strip's views on request without touching the open view, and remembers it", () => {
    const open = run(INITIAL_SIDE_AREA, { type: "pressStripView", view: "links" });
    expect(open.stripExpanded).toBe(false);
    const named = run(open, { type: "toggleStripLabels" });
    expect(named).toMatchObject({ open: true, view: "links", stripExpanded: true });
    expect(restoreSideArea(named).stripExpanded).toBe(true);
    expect(run(named, { type: "toggleStripLabels" }).stripExpanded).toBe(false);
  });

  it("hides an icon while keeping its view open and accessible", () => {
    const shown = run(INITIAL_SIDE_AREA, { type: "pressStripView", view: "links" });
    const hidden = run(shown, { type: "setHidden", view: "links", hidden: true, strip: true });
    expect(hidden).toMatchObject({ open: true, view: "links", hidden: ["links"] });
    expect(run(hidden, { type: "setHidden", view: "links", hidden: false }).hidden).toEqual([]);
  });

  it("keeps one thread view in the strip without counting Waiting as one", () => {
    const others = ["checklist", "links"] as const;
    expect(canHideView("details", others)).toBe(false);
    expect(canHideView("questions", [...others, "details"])).toBe(true);
  });
  it("lists the thread views, then the views that span threads", () => {
    expect(VIEW_IDS).toEqual([
      "checklist",
      "links",
      "details",
      "inbox",
      "questions",
      "automations",
      "calendar",
      "throughput",
      "work-map",
      "usage",
      "settings",
      "shortcut-reference",
      "tool-settings",
    ]);
  });

  it("renders views compact below the breakpoint or the view's own threshold", () => {
    expect(resolveViewLayout(undefined, { wide: true, width: 280 })).toBe("full");
    expect(resolveViewLayout(undefined, { wide: false, width: 600 })).toBe("compact");
    expect(resolveViewLayout(400, { wide: true, width: 399 })).toBe("compact");
    expect(resolveViewLayout(400, { wide: true, width: 400 })).toBe("full");
  });

  it("keeps 320 px of content beside a wide saved width in a narrow workspace", () => {
    expect(resolveSideAreaWidth(640, 544)).toBe(280);
    expect(resolveSideAreaWidth(640, 924)).toBe(604);
    expect(resolveSideAreaWidth(640, 1280)).toBe(640);
    expect(resolveSideAreaWidth(300, 1024)).toBe(300);
  });

  it("closes on a click outside or a thread switch unless pinned", () => {
    const open = run(INITIAL_SIDE_AREA, { type: "show", view: "links" });
    expect(run(open, { type: "dismiss" })).toMatchObject({ open: false, view: "links" });
    const pinned = run(open, { type: "pin" });
    expect(run(pinned, { type: "dismiss" })).toEqual(pinned);
    expect(run(pinned, { type: "close" }).open).toBe(false);
    expect(run(pinned, { type: "pin" }, { type: "dismiss" }).open).toBe(false);
  });

  it("locks to a thread independently of the pin and returns to following when unlocked", () => {
    const locked = run(
      INITIAL_SIDE_AREA,
      { type: "show", view: "checklist" },
      { type: "lock", thread: threadA },
    );
    expect(resolveSideAreaThread(locked.locked, threadB)).toEqual(threadA);
    expect(locked.pinned).toBe(false);
    expect(run(locked, { type: "dismiss" })).toMatchObject({ open: false, locked: threadA });
    const both = run(locked, { type: "pin" });
    expect(run(both, { type: "dismiss" })).toMatchObject({
      open: true,
      pinned: true,
      locked: threadA,
    });
    const unlocked = run(both, { type: "lock", thread: null });
    expect(resolveSideAreaThread(unlocked.locked, threadB)).toEqual(threadB);
    expect(unlocked.pinned).toBe(true);
  });

  it("toggles Details for the row's thread and takes over a lock on another thread", () => {
    const details = { type: "toggleView", view: "details", thread: threadA } as const;
    const opened = run(INITIAL_SIDE_AREA, { type: "show", view: "calendar" }, details);
    expect(opened).toMatchObject({ open: true, view: "details" });
    expect(run(opened, details).open).toBe(false);
    const lockedElsewhere = run(opened, { type: "lock", thread: threadB }, details);
    expect(lockedElsewhere).toMatchObject({ open: true, view: "details", locked: null });
    const lockedHere = run(opened, { type: "lock", thread: threadA }, details);
    expect(lockedHere.open).toBe(false);
  });

  it("opens a view for a thread, following it when the side area does and locking otherwise", () => {
    const followingA = { route: threadA, selected: threadA };
    const lockedB = run(INITIAL_SIDE_AREA, { type: "lock", thread: threadB });
    const show = (
      thread: typeof threadA,
      context: { route: typeof threadA; selected: typeof threadA },
    ) => ({ type: "show", view: "checklist", thread, context }) as const;
    expect(run(lockedB, show(threadA, followingA))).toMatchObject({
      open: true,
      view: "checklist",
      locked: null,
    });
    // The route shows A while a side chat of it, B, is focused: a view for A locks to A.
    expect(
      run(INITIAL_SIDE_AREA, show(threadA, { route: threadA, selected: threadB })).locked,
    ).toEqual(threadA);
    expect(run(INITIAL_SIDE_AREA, show(threadB, followingA)).locked).toEqual(threadB);
    expect(run(lockedB, { type: "show", view: "inbox" }).locked).toEqual(threadB);
  });

  it("settles a view opened while navigating on arrival, against the thread followed there", () => {
    const opened = run(INITIAL_SIDE_AREA, {
      type: "show",
      view: "links",
      section: "links:artifacts",
      thread: threadB,
      arriving: true,
      context: { route: threadA, selected: threadA },
    });
    expect(opened).toMatchObject({ open: true, arrival: threadB, locked: null });
    const arrived = run(opened, {
      type: "routeChanged",
      context: { route: threadB, selected: threadB },
    });
    expect(arrived).toMatchObject({
      open: true,
      view: "links",
      revealSection: "links:artifacts",
      arrival: null,
      locked: null,
    });
    const intoSideChat = run(opened, {
      type: "routeChanged",
      context: { route: threadB, selected: threadA },
    });
    expect(intoSideChat).toMatchObject({ open: true, arrival: null, locked: threadB });
    const elsewhere = { route: threadA, selected: threadA };
    expect(run(arrived, { type: "routeChanged", context: elsewhere }).open).toBe(false);
    expect(run(opened, { type: "routeChanged", context: elsewhere })).toMatchObject({
      open: false,
      arrival: null,
    });
    // Already there: nothing to wait for, so it settles at once.
    const here = run(INITIAL_SIDE_AREA, {
      type: "show",
      view: "links",
      section: "links:artifacts",
      thread: threadB,
      arriving: true,
      context: { route: threadB, selected: threadA },
    });
    expect(here).toMatchObject({ arrival: null, locked: threadB });
    const pinned = run(INITIAL_SIDE_AREA, { type: "show", view: "links" }, { type: "pin" });
    expect(run(pinned, { type: "routeChanged", context: elsewhere }).open).toBe(true);
    // The start page only hands over to the default place, so leaving it switches no thread.
    const fromStart = run(opened, {
      type: "routeChanged",
      context: elsewhere,
      fromStartPage: true,
    });
    expect(fromStart).toMatchObject({ open: true, arrival: null });
  });

  it("keeps a view a link opened without a thread for the first thread opened, and no longer", () => {
    const routeTo = (thread: typeof threadA) =>
      ({ type: "routeChanged", context: { route: thread, selected: thread } }) as const;
    const linked = run(INITIAL_SIDE_AREA, { type: "show", view: "links", arriving: true });
    const first = run(linked, routeTo(threadA));
    expect(first).toMatchObject({ open: true, view: "links", locked: null, arrival: null });
    expect(run(first, routeTo(threadB)).open).toBe(false);
    // Opened by the reader since, it follows the usual rule.
    const chosen = run(linked, { type: "show", view: "checklist" });
    expect(run(chosen, routeTo(threadA)).open).toBe(false);
  });

  it("keeps Waiting open on arrival without locking it to the thread it was opened for", () => {
    const waiting = (arriving: boolean, route: typeof threadA) =>
      run(INITIAL_SIDE_AREA, {
        type: "show",
        view: "questions",
        thread: threadB,
        arriving,
        context: { route, selected: threadA },
      });
    expect(waiting(false, threadA)).toMatchObject({ open: true, locked: null, arrival: null });
    const opened = waiting(true, threadA);
    expect(opened).toMatchObject({ open: true, arrival: threadB, locked: null });
    const intoSideChat = run(opened, {
      type: "routeChanged",
      context: { route: threadB, selected: threadA },
    });
    expect(intoSideChat).toMatchObject({ open: true, view: "questions", locked: null });
  });

  it("toggles thread views on the last one shown, skipping global views", () => {
    const toggle = { type: "toggleThreadViews", collapsedSections: [] } as const;
    expect(run(INITIAL_SIDE_AREA, toggle)).toMatchObject({ open: true, view: "details" });
    const links = run(INITIAL_SIDE_AREA, { type: "show", view: "links" });
    expect(run(links, toggle).open).toBe(false);
    const usage = run(links, { type: "show", view: "usage" });
    expect(usage.threadView).toBe("links");
    expect(run(usage, toggle)).toMatchObject({ open: true, view: "links" });
    const waiting = run(links, { type: "show", view: "questions" });
    expect(waiting.threadView).toBe("links");
    expect(run(waiting, toggle)).toMatchObject({ open: true, view: "links" });
    expect(run(links, { type: "close" }, toggle)).toMatchObject({ open: true, view: "links" });
  });

  it("maximizes only while open and leaves maximize when closing", () => {
    expect(run(INITIAL_SIDE_AREA, { type: "maximize" })).toEqual(INITIAL_SIDE_AREA);
    const maximized = run(INITIAL_SIDE_AREA, { type: "show", view: "usage" }, { type: "maximize" });
    expect(maximized.maximized).toBe(true);
    expect(run(maximized, { type: "restore" }).maximized).toBe(false);
    expect(run(maximized, { type: "toggle" })).toMatchObject({ open: false, maximized: false });
    expect(run(maximized, { type: "dismiss" })).toMatchObject({ open: false, maximized: false });
  });

  it("restores stored state with a bounded width and without maximize", () => {
    const stored = { open: true, view: "links", width: 900, pinned: true, locked: threadA };
    expect(restoreSideArea({ ...stored, maximized: true })).toEqual({
      ...stored,
      stripVisible: true,
      stripExpanded: false,
      width: 640,
      takesRoom: false,
      maximized: false,
      floating: false,
      toolGroups: INITIAL_SIDE_AREA.toolGroups,
      threadView: "links",
      threadSection: null,
      hidden: [],
      revealSection: null,
      revealDocument: null,
      arrival: null,
      workTab: "work-map:map",
      contextTab: "details:thread",
      arc: null,
    });
    expect(restoreSideArea({ ...stored, view: "usage", threadView: "timeline" })).toMatchObject({
      view: "usage",
      threadView: "details",
    });
    // The removed Status view reopens on the inbox instead of resetting the panel.
    expect(restoreSideArea({ ...stored, view: "status" })).toMatchObject({
      view: "inbox",
      width: 640,
      pinned: true,
    });
    expect(restoreSideArea({ ...stored, view: "context" }).view).toBe("details");
    expect(restoreSideArea({ ...stored, width: 10 }).width).toBe(280);
    expect(restoreSideArea({ ...stored, view: "missing" })).toEqual(INITIAL_SIDE_AREA);
    expect(restoreSideArea({ ...stored, locked: { threadId: 3 } })).toEqual(INITIAL_SIDE_AREA);
    expect(restoreSideArea(null)).toEqual(INITIAL_SIDE_AREA);
  });

  it.each([
    [
      { visible: true, activeTool: null, width: 470 },
      { open: true, view: "details", width: 470 },
    ],
    [
      { visible: true, activeTool: "status", width: 590 },
      { open: true, view: "details", width: 590 },
    ],
    [
      { visible: true, activeTool: "calendar", width: 300 },
      { open: true, view: "calendar", width: 300 },
    ],
    [
      { visible: false, activeTool: "calendar", width: 1000 },
      { open: false, view: "calendar", width: 640 },
    ],
    [
      { visible: false, activeTool: "status", width: 10 },
      { open: false, view: "details", width: 280 },
    ],
    [
      { visible: false, activeTool: null, width: 300 },
      { open: false, view: "details", width: 300 },
    ],
  ])("migrates the tools sidebar's stored %o", (stored, expected) => {
    expect(restoreSideArea(stored)).toEqual({ ...INITIAL_SIDE_AREA, ...expected });
  });

  it("starts fresh from a tools sidebar state it cannot read", () => {
    expect(restoreSideArea({ visible: true, activeTool: "missing", width: 300 })).toEqual(
      INITIAL_SIDE_AREA,
    );
    expect(restoreSideArea({ visible: true, activeTool: null })).toEqual(INITIAL_SIDE_AREA);
    expect(restoreSideArea({ visible: "yes", activeTool: null, width: 300 })).toEqual(
      INITIAL_SIDE_AREA,
    );
  });

  it("gives each part of a thread's details card to that thread's first host, tiles first", () => {
    const tile = { threadRef: threadA, element: "tile", part: "context", host: "tile" } as const;
    const otherTile = { ...tile, threadRef: threadB, element: "other" } as const;
    const panel = { ...tile, element: "panel", host: "panel" } as const;
    const work = { ...panel, element: "work", part: "environment" } as const;
    const lineage = { ...tile, element: "lineage", part: "lineage" } as const;
    expect(resolveDetailsDestinations([tile, otherTile, panel], threadA)).toEqual({
      context: tile,
    });
    expect(resolveDetailsDestinations([otherTile, tile, panel], threadA)).toEqual({
      context: tile,
    });
    expect(resolveDetailsDestinations([tile, otherTile, panel], threadB)).toEqual({
      context: otherTile,
    });
    expect(resolveDetailsDestinations([otherTile, panel, work, lineage], threadA)).toEqual({
      context: panel,
      environment: work,
      lineage,
    });
    expect(resolveDetailsDestinations([otherTile], threadA)).toEqual({});
    expect(resolveDetailsDestinations([tile, panel], null)).toEqual({});
    expect(resolveDetailsDestinations([], threadA)).toEqual({});
  });

  it.each([
    ["todos", { view: "checklist" }],
    ["evidence", null],
    ["artifacts", { view: "links", section: "links:artifacts" }],
    ["links", { view: "links" }],
    ["related", { view: "links", section: "links:threads" }],
    ["timeline", { view: "work-map", section: "work-map:activity" }],
    ["activity:runs", { view: "work-map", section: "work-map:activity" }],
    ["pull-requests", { view: "work-map", section: "work-map:pull-requests" }],
    ["details", { view: "details" }],
    ["environments", { view: "work-map", section: "work-map:map" }],
    ["inspect", { view: "details", section: "details:inspect" }],
    ["automations", { view: "automations" }],
    ["waiting", { view: "questions" }],
    ["thread-record", { view: "details", section: "details:instructions" }],
    ["decisions", { view: "details", section: "details:instructions" }],
    ["inbox", { view: "inbox" }],
    ["calendar", { view: "calendar" }],
    ["status", { view: "inbox" }],
    ["checklist", { view: "checklist" }],
    ["activity", { view: "work-map", section: "work-map:activity" }],
    ["marks", { view: "links", section: "links:links" }],
    ["ticket", { view: "links", section: "links:links" }],
    ["context", { view: "details", section: "details:inspect" }],
    ["threads", null],
    ["toString", null],
    ["status-sources", null],
    [42, null],
    [undefined, null],
  ])("migrates the stored view id %o to %o", (stored, expected) => {
    expect(migrateViewTarget(stored)).toEqual(expected);
    expect(migrateViewId(stored)).toBe(expected?.view ?? null);
  });

  it.each([
    [
      { view: "todos", lastTool: "todos" },
      { open: true, view: "checklist", threadView: "checklist" },
    ],
    [
      { view: "inbox", lastTool: "timeline" },
      { open: true, view: "inbox", threadView: "details", threadSection: null },
    ],
    [
      { view: "related", lastTool: "related" },
      {
        open: true,
        view: "links",
        threadView: "links",
        threadSection: "links:threads",
        revealSection: "links:threads",
      },
    ],
    [
      { view: "threads", lastTool: "inspect" },
      { open: false, view: "details", threadSection: "details:inspect" },
    ],
    [
      { view: "threads", lastTool: "automations" },
      { open: false, view: "details" },
    ],
    [
      { view: "threads", lastTool: "gone" },
      { open: false, view: "details" },
    ],
    [{}, { open: false, view: "details" }],
  ])("opens the left rail's stored %o in the side panel", (rail, expected) => {
    expect(adoptRetiredRail(INITIAL_SIDE_AREA, rail)).toEqual({
      ...INITIAL_SIDE_AREA,
      ...expected,
    });
  });

  it("keeps an open side panel's view when the rail showed another", () => {
    const usage = { ...INITIAL_SIDE_AREA, open: true, view: "usage" } as const;
    expect(adoptRetiredRail(usage, { view: "links", lastTool: "links" })).toEqual({
      ...usage,
      threadView: "links",
    });
  });

  it("names a locked thread from its shell, then its own read, and reports a deletion", () => {
    expect(describeLockedThread({ shellTitle: "Live", detail: null })).toEqual({
      kind: "named",
      title: "Live",
      archived: false,
    });
    expect(
      describeLockedThread({
        shellTitle: null,
        detail: { status: "live", title: "Old work", archived: true },
      }),
    ).toEqual({ kind: "named", title: "Old work", archived: true });
    expect(
      describeLockedThread({
        shellTitle: null,
        detail: { status: "deleted", title: "Gone", archived: false },
      }),
    ).toEqual({ kind: "deleted" });
    expect(
      describeLockedThread({
        shellTitle: null,
        detail: { status: "synchronizing", title: null, archived: false },
      }),
    ).toEqual({ kind: "loading" });
  });
});

it.each([
  ["activity", "work-map:activity"],
  ["pull-requests", "work-map:pull-requests"],
] as const)("restores a pinned %s panel on its Work tab", (view, tab) => {
  const panel = restoreSideArea({
    open: true,
    view,
    width: 300,
    pinned: true,
    locked: null,
    threadView: "activity",
    toolOrder: ["calendar", view, "usage", "work-map"],
    hidden: ["work-map", "pull-requests"],
  });
  expect(panel).toMatchObject({
    open: true,
    pinned: true,
    view: "work-map",
    workTab: tab,
    hidden: [],
  });
  expect(toolOrderOf(panel.toolGroups).slice(0, 3)).toEqual(["calendar", "work-map", "usage"]);
  expect(run(panel, { type: "toggleThreadViews", collapsedSections: [] }).view).toBe("details");
  const switched = run(panel, { type: "selectWorkTab", tab: "work-map:map" });
  expect(restoreSideArea(switched).workTab).toBe("work-map:map");
  expect(
    restoreSideArea({
      open: false,
      view,
      width: 300,
      pinned: false,
      locked: null,
      hidden: ["work-map", "thread-map", "pull-requests", "activity"],
    }).hidden,
  ).toEqual(["work-map"]);
});

describe("Workmap inside Work", () => {
  it("opens a stored Workmap panel as Work on its Workmap tab", () => {
    expect(migrateViewTarget("thread-map")).toEqual({
      view: "work-map",
      section: "work-map:workmap",
    });
    const panel = restoreSideArea({
      open: true,
      view: "thread-map",
      width: 300,
      pinned: true,
      locked: null,
      workTab: "work-map:map",
      toolOrder: ["calendar", "thread-map", "usage", "work-map"],
    });
    expect(panel).toMatchObject({ open: true, pinned: true, view: "work-map" });
    expect(panel.workTab).toBe("work-map:workmap");
    expect(toolOrderOf(panel.toolGroups).slice(0, 3)).toEqual(["calendar", "work-map", "usage"]);
  });

  it.each([
    [["work-map", "thread-map"], ["work-map"]],
    [["work-map"], []],
    [["thread-map"], []],
  ])("keeps Work hidden only when both it and Workmap were: %o", (stored, expected) => {
    const panel = restoreSideArea({
      open: false,
      view: "details",
      width: 300,
      pinned: false,
      locked: null,
      workTab: "work-map:map",
      hidden: stored,
    });
    expect(panel.hidden).toEqual(expected);
    const reloaded = restoreSideArea({
      open: false,
      view: "details",
      width: 300,
      pinned: false,
      locked: null,
      workTab: panel.workTab,
      hidden: storedHiddenViews(panel.hidden),
    });
    expect(reloaded.hidden).toEqual(expected);
  });

  it("selects the Workmap tab for a reveal aimed at an initiative or thread", () => {
    const section = "thread-map:initiative:env:group" as const;
    const shown = run(INITIAL_SIDE_AREA, { type: "show", view: "work-map", section });
    expect(shown).toMatchObject({
      open: true,
      view: "work-map",
      workTab: "work-map:workmap",
      revealSection: section,
    });
    expect(viewFollowsThread("work-map", shown.workTab, null)).toBe(false);
  });
});

describe("Artifacts inside Library", () => {
  const stored = { open: true, width: 300, pinned: true, locked: threadA };

  it("opens a stored Artifacts panel as Library on its documents, keeping the lock", () => {
    const panel = restoreSideArea({
      ...stored,
      view: "artifacts",
      threadView: "artifacts",
      toolOrder: ["calendar", "artifacts", "usage", "links"],
    });
    expect(panel).toMatchObject({
      open: true,
      view: "links",
      revealSection: "links:artifacts",
      threadView: "links",
      locked: threadA,
    });
    expect(toolOrderOf(panel.toolGroups).slice(0, 3)).toEqual(["calendar", "links", "usage"]);
  });

  it("asks the Library for a kind once, and leaves its place alone after", () => {
    const artifacts = run(INITIAL_SIDE_AREA, {
      type: "show",
      view: "links",
      section: "links:artifacts",
    });
    expect(artifacts).toMatchObject({
      view: "links",
      revealSection: "links:artifacts",
      threadSection: null,
    });
    const back = run(
      artifacts,
      { type: "show", view: "calendar" },
      { type: "show", view: "links" },
    );
    expect(back.revealSection).toBeNull();
    // Older builds stored the tab beside the view.
    expect(restoreSideArea({ ...stored, view: "links", libraryView: "links:links" })).toMatchObject(
      { view: "links", revealSection: null },
    );
  });

  it("opens Context on a revealed tab, keeps a picked tab, and reopens on the remembered one", () => {
    const brief = run(INITIAL_SIDE_AREA, {
      type: "show",
      view: "details",
      section: "details:brief",
    });
    expect(brief).toMatchObject({ contextTab: "details:brief", revealSection: "details:brief" });
    expect(
      run(brief, { type: "show", view: "links" }, { type: "show", view: "details" }),
    ).toMatchObject({ contextTab: "details:brief" });
    const picked = run(brief, { type: "selectContextTab", tab: "details:inspect" });
    expect(picked).toMatchObject({
      contextTab: "details:inspect",
      revealSection: null,
      threadSection: null,
    });
    const toggle = { type: "toggleThreadViews", collapsedSections: [] } as const;
    expect(run(picked, toggle, toggle).contextTab).toBe("details:inspect");
    const remembered = { ...run(brief, { type: "close" }), contextTab: "details:thread" as const };
    expect(run(remembered, toggle).contextTab).toBe("details:brief");
    expect(
      restoreSideArea({ ...stored, view: "details", contextTab: "details:brief" }),
    ).toMatchObject({ contextTab: "details:brief" });
    expect(restoreSideArea({ ...stored, view: "inspect" })).toMatchObject({
      view: "details",
      contextTab: "details:inspect",
    });
  });

  it("stores a Library on Artifacts as Artifacts for builds before the merge", () => {
    expect(storedSideAreaView("links", "links:artifacts")).toEqual({ view: "artifacts" });
  });

  it.each([
    [
      ["checklist", "initiative", "links", "details"],
      ["checklist", "details"],
    ],
    [["links", "artifacts"], ["links"]],
    [["links"], []],
    [["artifacts"], []],
  ])("keeps Library hidden only when both it and Artifacts were: %o", (hidden, expected) => {
    const panel = restoreSideArea({ ...stored, view: "details", workTab: "work-map:map", hidden });
    expect(panel.hidden).toEqual(expected);
    const reloaded = restoreSideArea({
      ...stored,
      view: "details",
      workTab: "work-map:map",
      hidden: storedHiddenViews(panel.hidden),
    });
    expect(reloaded.hidden).toEqual(expected);
  });

  it("hides Library from a retired rail only when Links, related threads and Artifacts were", () => {
    expect(adoptRetiredRail(INITIAL_SIDE_AREA, { hidden: ["links", "related"] }).hidden).toEqual(
      [],
    );
    expect(
      adoptRetiredRail(INITIAL_SIDE_AREA, { hidden: ["links", "related", "artifacts"] }).hidden,
    ).toEqual(["links"]);
  });

  it("hides Context from a retired rail when Details and Inspect were, whatever became of Environments", () => {
    expect(adoptRetiredRail(INITIAL_SIDE_AREA, { hidden: ["details"] }).hidden).toEqual([]);
    expect(adoptRetiredRail(INITIAL_SIDE_AREA, { hidden: ["details", "inspect"] }).hidden).toEqual([
      "details",
    ]);
  });
});

it("offers lock controls for thread views, and for Work on a thread tab or under a lock", () => {
  expect(viewFollowsThread("questions", "work-map:activity", threadA)).toBe(false);
  expect(viewFollowsThread("links", "work-map:map", null)).toBe(true);
  expect(viewFollowsThread("work-map", "work-map:map", null)).toBe(true);
  expect(viewFollowsThread("work-map", "work-map:workmap", null)).toBe(false);
  expect(viewFollowsThread("work-map", "work-map:pull-requests", null)).toBe(false);
  expect(viewFollowsThread("work-map", "work-map:activity", null)).toBe(true);
  expect(viewFollowsThread("work-map", "work-map:bitwing", null)).toBe(true);
  expect(viewFollowsThread("work-map", "work-map:pull-requests", threadA)).toBe(true);
  expect(viewFollowsThread("calendar", "work-map:activity", threadA)).toBe(false);
});

it("names Bitwing among the locked Work tabs only where it is offered", () => {
  expect(workLockSubject(true)).toBe("Arc, Environments, Activity and Bitwing");
  expect(workLockSubject(false)).toBe("Arc, Environments and Activity");
});

describe("Initiative and Bitwing inside Work", () => {
  it("leaves both out of the rail, the picker and the default groups", () => {
    expect(VIEW_IDS).not.toContain("initiative");
    expect(VIEW_IDS).not.toContain("bitwing");
    expect(toolOrderOf(defaultToolGroups())).not.toContain("initiative");
    expect(toolOrderOf(defaultToolGroups())).not.toContain("bitwing");
  });

  it.each([
    ["initiative", "work-map:initiative"],
    ["bitwing", "work-map:bitwing"],
  ] as const)("reopens a stored %s panel on its Work tab", (view, workTab) => {
    expect(migrateViewTarget(view)).toEqual({ view: "work-map", section: workTab });
    expect(
      restoreSideArea({ open: true, view, width: 300, pinned: false, locked: threadA }),
    ).toMatchObject({ open: true, view: "work-map", workTab, locked: threadA });
  });

  it("opens an initiative on Work's Initiative tab with its request still revealed", () => {
    const section = "initiative:env:group-1:false" as const;
    const shown = run(INITIAL_SIDE_AREA, { type: "show", view: "work-map", section });
    expect(shown).toMatchObject({
      open: true,
      view: "work-map",
      workTab: "work-map:initiative",
      revealSection: section,
    });
    expect(viewFollowsThread(shown.view, shown.workTab, null)).toBe(true);
  });

  it("forgets a thread views shortcut that remembered Initiative, and keeps other hidden views", () => {
    const restored = restoreSideArea({
      open: false,
      view: "links",
      width: 300,
      pinned: false,
      locked: null,
      threadView: "initiative",
      workTab: "work-map:map",
      hidden: ["initiative", "bitwing", "calendar"],
    });
    expect(restored).toMatchObject({ threadView: "details", hidden: ["calendar"] });
  });

  it("opens a retired rail's Initiative on Work's Initiative tab", () => {
    expect(adoptRetiredRail(INITIAL_SIDE_AREA, { view: "initiative" })).toMatchObject({
      open: true,
      view: "work-map",
      workTab: "work-map:initiative",
    });
  });
});

it("keeps a hidden Work hidden on reload, and restores Work without a stored tab on Map", () => {
  const migrated = restoreSideArea({
    open: true,
    view: "work-map",
    width: 300,
    pinned: true,
    locked: null,
    hidden: ["work-map", "thread-map", "pull-requests", "timeline"],
  });
  expect(migrated).toMatchObject({
    view: "work-map",
    workTab: "work-map:map",
    hidden: ["work-map"],
  });
  const reloaded = restoreSideArea({
    open: migrated.open,
    view: migrated.view,
    width: migrated.width,
    pinned: migrated.pinned,
    locked: migrated.locked,
    hidden: storedHiddenViews(migrated.hidden),
    workTab: migrated.workTab,
  });
  expect(reloaded).toMatchObject({ hidden: ["work-map"], workTab: "work-map:map" });
});

describe("tool groups", () => {
  const group = (id: string, tools: ToolGroup["tools"], label = "", mark = ""): ToolGroup => ({
    id,
    label,
    mark,
    tools,
  });
  const ids = (groups: ReadonlyArray<ToolGroup>) => groups.map((entry) => [...entry.tools]);
  const sample = [
    group("g1", ["inbox", "checklist"]),
    group("g2", ["details", "links"], "This thread", "thr"),
    group("g3", ["calendar"]),
  ];

  const stored = (id: string, tools: ReadonlyArray<string>) => ({
    id,
    label: "",
    mark: "",
    tools,
  });
  const oldFirst = ["inbox", "questions", "work-map", "checklist"];
  const oldUtilities = ["calendar", "automations", "throughput", "usage"];
  const beforeBitwing = stored("g3", [
    "questions",
    "automations",
    "calendar",
    "throughput",
    "work-map",
    "thread-map",
    "usage",
  ]);
  const oldDefaults = {
    "the December 11 nightly rail": [
      stored("g1", ["inbox"]),
      stored("g2", ["checklist", "thread-record", "decisions", "artifacts", "links", "details"]),
      beforeBitwing,
    ],
    "the rail after Initiative arrived and before Bitwing": [
      stored("g1", ["inbox"]),
      stored("g2", [
        "checklist",
        "thread-record",
        "initiative",
        "decisions",
        "artifacts",
        "links",
        "details",
      ]),
      beforeBitwing,
    ],
    "the three-group rail from before Workmap, Decisions and Artifacts merged": [
      stored("g1", ["inbox"]),
      stored("g2", ["checklist", "initiative", "decisions", "artifacts", "links", "details"]),
      stored("g3", [
        "questions",
        "automations",
        "calendar",
        "throughput",
        "work-map",
        "thread-map",
        "bitwing",
        "usage",
      ]),
    ],
    "the two-group rail from before Library took in Artifacts": [
      stored("g1", [...oldFirst, "initiative", "artifacts", "links", "details", "bitwing"]),
      stored("g2", oldUtilities),
    ],
    "the two-group rail from before Initiative and Bitwing became Work tabs": [
      stored("g1", [...oldFirst, "initiative", "links", "details", "bitwing"]),
      stored("g2", oldUtilities),
    ],
    "the two-group rail from after Initiative and Bitwing became Work tabs": [
      stored("g1", [...oldFirst, "links", "details"]),
      stored("g2", oldUtilities),
    ],
  };

  const grouped = [
    group("g1", ["inbox", "questions", "checklist"], "Attention"),
    group("g2", ["work-map", "links", "details"], "Workspace"),
    group("g3", ["calendar", "automations", "throughput", "usage"], "Utilities"),
  ];

  it("starts new rails with Attention, Workspace and Utilities, each tool once", () => {
    const groups = defaultToolGroups();
    expect(groups).toEqual(grouped);
    expect(INITIAL_SIDE_AREA.toolGroups).toEqual(groups);
    expect(restoreToolGroups(undefined, undefined)).toEqual(groups);
    expect(toolOrderOf(groups)).toHaveLength(10);
    expect(new Set(toolOrderOf(groups))).toEqual(
      new Set(toolOrderOf(restoreToolGroups([stored("g1", [])], undefined))),
    );
  });

  it.each(Object.entries(oldDefaults))("moves %s to the new groups", (_name, layout) => {
    expect(restoreToolGroups(layout, toolOrderOf(grouped))).toEqual(grouped);
    expect(restoreSideArea({ ...basePanel, toolGroups: layout, hidden: ["usage"] })).toMatchObject({
      toolGroups: grouped,
      hidden: ["usage"],
    });
  });

  it("keeps an old default that was renamed, marked, reordered, regrouped or flattened", () => {
    const current =
      oldDefaults["the two-group rail from after Initiative and Bitwing became Work tabs"];
    const preFold =
      oldDefaults["the two-group rail from before Initiative and Bitwing became Work tabs"];
    const settled = [
      group("g1", ["inbox", "questions", "work-map", "checklist", "links", "details"]),
      group("g2", ["calendar", "automations", "throughput", "usage"]),
    ];
    const named = [{ ...current[0]!, label: "Mine" }, current[1]!];
    expect(restoreToolGroups(named, undefined)).toEqual([
      { ...settled[0]!, label: "Mine" },
      settled[1],
    ]);
    const marked = [current[0]!, { ...current[1]!, mark: "UT" }];
    expect(restoreToolGroups(marked, undefined)).toEqual([
      settled[0],
      { ...settled[1]!, mark: "UT" },
    ]);
    const reordered = [
      stored("g1", ["questions", "inbox", ...current[0]!.tools.slice(2)]),
      current[1]!,
    ];
    expect(toolOrderOf(restoreToolGroups(reordered, undefined)).slice(0, 2)).toEqual([
      "questions",
      "inbox",
    ]);
    const preFoldReordered = [
      stored("g1", [
        "inbox",
        "questions",
        "work-map",
        "checklist",
        "links",
        "initiative",
        "details",
        "bitwing",
      ]),
      preFold[1]!,
    ];
    expect(restoreToolGroups(preFoldReordered, undefined)).toEqual(settled);
    const extraGroup = [...current, stored("g3", [])];
    expect(restoreToolGroups(extraGroup, undefined)).toEqual([...settled, group("g3", [])]);
    const renumbered = [stored("g2", current[0]!.tools), stored("g1", current[1]!.tools)];
    expect(restoreToolGroups(renumbered, undefined)).toEqual([
      { ...settled[0]!, id: "g2" },
      { ...settled[1]!, id: "g1" },
    ]);
    const flat = [
      stored(
        "g1",
        current.flatMap((entry) => entry.tools),
      ),
    ];
    expect(restoreToolGroups(flat, undefined)).toEqual([group("g1", toolOrderOf(settled))]);
    expect(restoreToolGroups(undefined, flat[0]!.tools)).toEqual([
      group("g1", toolOrderOf(settled)),
    ]);
  });

  it("keeps the new groups once renamed, and resets to them from any layout", () => {
    const renamed = updateToolGroup(defaultToolGroups(), "g2", { label: "Build" });
    expect(restoreToolGroups(renamed, undefined)).toEqual(renamed);
    const custom = run(INITIAL_SIDE_AREA, { type: "arrangeTools", groups: renamed });
    expect(custom.toolGroups).toEqual(renamed);
    expect(run(custom, { type: "arrangeTools", groups: defaultToolGroups() }).toolGroups).toEqual(
      defaultToolGroups(),
    );
    expect(run(custom, { type: "arrangeTools", groups: [] }).toolGroups).toEqual(
      defaultToolGroups(),
    );
  });

  it("drops Initiative and Bitwing from stored groups and leaves Work where it was stored", () => {
    const restored = restoreToolGroups(
      [
        { id: "g1", label: "Mine", mark: "MY", tools: ["bitwing", "inbox", "initiative"] },
        { id: "g2", label: "", mark: "", tools: ["checklist", "work-map", "links", "details"] },
        {
          id: "g3",
          label: "",
          mark: "",
          tools: ["questions", "automations", "calendar", "throughput", "usage"],
        },
      ],
      undefined,
    );
    expect(ids(restored)).toEqual([
      ["inbox"],
      ["checklist", "work-map", "links", "details"],
      ["questions", "automations", "calendar", "throughput", "usage"],
    ]);
    expect(restored[0]).toMatchObject({ label: "Mine", mark: "MY" });
  });

  it("puts Work in Initiative's stored place when Work itself was never stored", () => {
    const restored = restoreToolGroups(
      [{ id: "g1", label: "", mark: "", tools: ["inbox", "initiative", "checklist", "bitwing"] }],
      undefined,
    );
    expect(toolOrderOf(restored).slice(0, 3)).toEqual(["inbox", "work-map", "checklist"]);
    expect(toolOrderOf(restored).filter((id) => id === "work-map")).toHaveLength(1);
  });

  it("restores stored groups, upper-cases marks, drops unknown tools and adds new ones last", () => {
    const groups = restoreToolGroups(
      [
        { id: "g1", label: "Mine", mark: "my group", tools: ["details", "unknown", "inbox"] },
        { id: "g1", label: "", mark: "", tools: ["inbox", "alerts", "usage"] },
        "junk",
      ],
      ["usage"],
    );
    expect(groups.map((entry) => entry.id)).toEqual(["g1", "g2"]);
    expect(groups[0]).toMatchObject({ label: "Mine", mark: "MYG", tools: ["details", "inbox"] });
    expect(groups[1]!.tools.slice(0, 1)).toEqual(["usage"]);
    expect(new Set(toolOrderOf(groups))).toEqual(new Set(toolOrderOf(defaultToolGroups())));
  });

  it("round-trips groups through the stored side panel", () => {
    const state = run(INITIAL_SIDE_AREA, { type: "arrangeTools", groups: sample });
    const stored = { ...basePanel, toolGroups: state.toolGroups, toolOrder: ["usage"] };
    expect(restoreSideArea(stored).toolGroups).toEqual(state.toolGroups);
  });

  it("moves a tool past a heading into the next or previous group", () => {
    expect(ids(moveToolEntry(sample, "checklist", toolGroupEntryId(sample[1]!)))).toEqual([
      ["inbox"],
      ["checklist", "details", "links"],
      ["calendar"],
    ]);
    expect(ids(moveToolEntry(sample, "details", toolGroupEntryId(sample[1]!)))).toEqual([
      ["inbox", "checklist", "details"],
      ["links"],
      ["calendar"],
    ]);
    // Nothing goes above the first heading.
    expect(ids(moveToolEntry(sample, "checklist", toolGroupEntryId(sample[0]!)))).toEqual([
      ["checklist", "inbox"],
      ["details", "links"],
      ["calendar"],
    ]);
  });

  it("moves a whole group when its heading is dragged", () => {
    const moved = moveToolEntry(sample, toolGroupEntryId(sample[2]!), "checklist");
    expect(moved.map((entry) => entry.id)).toEqual(["g3", "g1", "g2"]);
    expect(moved[0]!.tools).toEqual(["calendar"]);
    expect(moveToolEntry(sample, toolGroupEntryId(sample[1]!), "links")).toBe(sample);
  });

  it("steps over only the tools the rail and settings list show", () => {
    const groups = defaultToolGroups();
    const last = groups.at(-1)!.tools.at(-1)!;
    expect(last).toBe("usage");
    expect(stepTool(groups, last, 1)).toBe(groups);
    const crossed = stepTool(groups, groups[0]!.tools.at(-1)!, 1);
    expect(crossed[1]!.tools[0]).toBe(groups[0]!.tools.at(-1));
  });

  it("restores a flat order from before Waiting and Automations with both in their groups", () => {
    const restored = restoreToolGroups(undefined, ["calendar", "inbox", "checklist", "usage"]);
    expect(toolOrderOf(restored)).toEqual(expect.arrayContaining(["questions", "automations"]));
    const groups = defaultToolGroups();
    expect(groups.at(-1)!.tools).not.toContain("questions");
    expect(groups.at(-1)!.tools).toContain("automations");
    expect(groups[0]!.tools).toContain("questions");
  });

  it("steps tools and groups by one place without drag", () => {
    expect(ids(stepTool(sample, "details", -1))).toEqual([
      ["inbox", "checklist", "details"],
      ["links"],
      ["calendar"],
    ]);
    expect(ids(stepTool(sample, "calendar", 1))).toEqual(ids(sample));
    expect(ids(stepTool(sample, "inbox", -1))).toEqual(ids(sample));
    expect(stepToolGroup(sample, "g2", -1).map((entry) => entry.id)).toEqual(["g2", "g1", "g3"]);
    expect(stepToolGroup(sample, "g3", 1)).toBe(sample);
  });

  it("moves a tool to another group, or into a new group of its own", () => {
    expect(ids(moveToolToGroup(sample, "inbox", "g3"))).toEqual([
      ["checklist"],
      ["details", "links"],
      ["calendar", "inbox"],
    ]);
    const added = addToolGroup(sample, "links");
    expect(added.id).toBe("g4");
    expect(ids(added.groups)).toEqual([
      ["inbox", "checklist"],
      ["details"],
      ["calendar"],
      ["links"],
    ]);
  });

  it("edits a label and keeps the mark to three upper-case characters", () => {
    const edited = updateToolGroup(sample, "g3", { label: "Work", mark: "w k s x" });
    expect(edited[2]).toMatchObject({ label: "Work", mark: "WKS" });
  });

  it("deletes a group into the one above, or the one below for the first, never the last one", () => {
    expect(ids(deleteToolGroup(sample, "g2")!.groups)).toEqual([
      ["inbox", "checklist", "details", "links"],
      ["calendar"],
    ]);
    const first = deleteToolGroup(sample, "g1")!;
    expect(first.into.id).toBe("g2");
    expect(ids(first.groups)).toEqual([["inbox", "checklist", "details", "links"], ["calendar"]]);
    expect(deleteToolGroup([group("g1", ["inbox"])], "g1")).toBeNull();
  });

  it("draws breaks between shown groups and nothing for a group with every tool hidden", () => {
    const shown = (id: string) => id !== "details" && id !== "links";
    expect(railItems(sample, shown, false)).toEqual([
      { kind: "tool", id: "inbox" },
      { kind: "tool", id: "checklist" },
      { kind: "break", group: sample[2], line: true, text: null },
      { kind: "tool", id: "calendar" },
    ]);
  });

  it("shows a mark on the line when icons only, and the label as a heading with names", () => {
    const all = () => true;
    expect(railItems(sample, all, false)[2]).toEqual({
      kind: "break",
      group: sample[1],
      line: true,
      text: "thr",
    });
    expect(railItems(sample, all, true)[2]).toEqual({
      kind: "break",
      group: sample[1],
      line: false,
      text: "This thread",
    });
    // A label without a mark leaves a bare line in the icons-only rail.
    const labelled = [group("g1", ["inbox"]), group("g2", ["calendar"], "Plans")];
    expect(railItems(labelled, all, false)[1]).toMatchObject({ line: true, text: null });
    // The first group drawn has no line, only its heading or mark.
    expect(railItems([group("g1", ["inbox"], "Top", "TP")], all, false)[0]).toEqual({
      kind: "break",
      group: group("g1", ["inbox"], "Top", "TP"),
      line: false,
      text: "TP",
    });
  });

  it("counts breaks when fitting the rail and never ends on a break", () => {
    const button = { height: 28, isBreak: false };
    const line = { height: 9, isBreak: true };
    const rows = [button, button, line, button, button];
    // All five rows: 4 * 28 + 9 + 4 * 4 = 137.
    expect(fitToolRail(rows, 137, 4, 28)).toBe(5);
    // One pixel short: the More button takes a slot, and the cut drops the break it would end on.
    expect(fitToolRail(rows, 136, 4, 28)).toBe(2);
    expect(fitToolRail(rows, 92, 4, 28)).toBe(2);
    expect(fitToolRail(rows, 91, 4, 28)).toBe(1);
    expect(fitToolRail(rows, 20, 4, 28)).toBe(0);
  });

  it("keeps the order in the More menu, repeating the label of a group the rail cut", () => {
    const sections = overflowSections(sample, ["links", "calendar"]);
    expect(sections).toEqual([
      { group: sample[1], tools: ["links"] },
      { group: sample[2], tools: ["calendar"] },
    ]);
  });
});
