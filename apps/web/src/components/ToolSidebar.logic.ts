import { ScopedThreadRef } from "@weave/contracts";
import * as Schema from "effect/Schema";

import { arcOfSection, type ArcSection } from "./initiative/arcSection";

/** The views that show one thread, in the picker's order. */
const THREAD_VIEW_IDS = ["checklist", "links", "details"] as const;

/** The views that span threads, in the picker's order. */
const GLOBAL_VIEW_IDS = [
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
] as const;

export type ThreadViewId = (typeof THREAD_VIEW_IDS)[number];
export type GlobalViewId = (typeof GLOBAL_VIEW_IDS)[number];
/** Every view the side area can show. */
export type ViewId = ThreadViewId | GlobalViewId;

/** The view picker's order: thread views, then the views that span threads. */
export const VIEW_IDS: ReadonlyArray<ViewId> = [...THREAD_VIEW_IDS, ...GLOBAL_VIEW_IDS];

// Settings, Tool settings and the shortcut reference have their own controls, not rail slots.
const NOT_IN_RAIL: ReadonlyArray<ViewId> = ["settings", "shortcut-reference", "tool-settings"];

const DEFAULT_TOOL_ORDER: ReadonlyArray<ViewId> = [
  "inbox",
  ...THREAD_VIEW_IDS,
  ...GLOBAL_VIEW_IDS.filter((id) => id !== "inbox" && !NOT_IN_RAIL.includes(id)),
];

/** A run of tools in the side rail, set off by a divider that can carry a label and a mark. */
export interface ToolGroup {
  readonly id: string;
  readonly label: string;
  /** Up to three characters the icons-only rail shows on the group's divider. */
  readonly mark: string;
  readonly tools: ReadonlyArray<ViewId>;
}

export const TOOL_GROUP_MARK_LENGTH = 3;

/** A mark as stored: upper case, no spaces, at most three characters. */
function normalizeGroupMark(mark: string): string {
  return [...mark.replace(/\s+/g, "").toUpperCase()].slice(0, TOOL_GROUP_MARK_LENGTH).join("");
}

const DEFAULT_GROUP_TOOLS: ReadonlyArray<Pick<ToolGroup, "label" | "tools">> = [
  { label: "Attention", tools: ["inbox", "questions", "checklist"] },
  { label: "Workspace", tools: ["work-map", "links", "details"] },
  { label: "Utilities", tools: ["calendar", "automations", "throughput", "usage"] },
];
const DEFAULT_TOOL_GROUPS: ReadonlyArray<ToolGroup> = DEFAULT_GROUP_TOOLS.map(
  ({ label, tools }, index) => ({ id: `g${index + 1}`, label, mark: "", tools }),
);

const unnamedFirst = ["inbox", "questions", "work-map", "checklist"];
const utilityTools = ["calendar", "automations", "throughput", "usage"];

const beforeBitwing = [
  "questions",
  "automations",
  "calendar",
  "throughput",
  "work-map",
  "thread-map",
  "usage",
];

/** Unnamed groups that earlier builds started with, exactly as they stored them. */
const UNTOUCHED_DEFAULTS: ReadonlyArray<ReadonlyArray<ReadonlyArray<string>>> = [
  [
    ["inbox"],
    ["checklist", "thread-record", "decisions", "artifacts", "links", "details"],
    beforeBitwing,
  ],
  [
    ["inbox"],
    ["checklist", "thread-record", "initiative", "decisions", "artifacts", "links", "details"],
    beforeBitwing,
  ],
  // Feed, thread views and the rest, before Workmap, Decisions and Artifacts merged.
  [
    ["inbox"],
    ["checklist", "initiative", "decisions", "artifacts", "links", "details"],
    [
      "questions",
      "automations",
      "calendar",
      "throughput",
      "work-map",
      "thread-map",
      "bitwing",
      "usage",
    ],
  ],
  // One unnamed group above the utilities, before Artifacts joined Library.
  [[...unnamedFirst, "initiative", "artifacts", "links", "details", "bitwing"], utilityTools],
  // The same, before Initiative and Bitwing became Work tabs.
  [[...unnamedFirst, "initiative", "links", "details", "bitwing"], utilityTools],
  // The same, after.
  [[...unnamedFirst, "links", "details"], utilityTools],
];

// Compare before retired tools move, so a custom order never looks like an old default.
function isUntouchedDefault(groups: ReadonlyArray<StoredToolGroup>) {
  if (groups.some((group, i) => group.id !== `g${i + 1}` || group.label || group.mark))
    return false;
  return UNTOUCHED_DEFAULTS.some(
    (layout) =>
      layout.length === groups.length &&
      layout.every((tools, i) => {
        const stored = groups[i]!.tools;
        return tools.length === stored.length && tools.every((id, at) => stored[at] === id);
      }),
  );
}

/** The rail's tools in order, across groups. */
export function toolOrderOf(groups: ReadonlyArray<ToolGroup>): ReadonlyArray<ViewId> {
  return groups.flatMap((group) => group.tools);
}

function nextGroupId(groups: ReadonlyArray<{ readonly id: string }>): string {
  const used = groups.map((group) => Number(/^g(\d+)$/.exec(group.id)?.[1] ?? 0));
  return `g${Math.max(0, ...used) + 1}`;
}

interface StoredToolGroup {
  readonly id: string;
  readonly label: string;
  readonly mark: string;
  readonly tools: ReadonlyArray<unknown>;
}

// Views that became Work tabs after Work had its own rail place, so they never move Work.
const FOLDED_INTO_WORK: ReadonlyArray<unknown> = ["initiative", "bitwing"];

/**
 * Keeps each known tool once, in its first stored place, and appends tools added since the
 * groups were stored to the last group. A merged view's place goes to the view that holds it now,
 * except that Initiative and Bitwing leave Work where it was stored.
 */
function settleToolGroups(groups: ReadonlyArray<StoredToolGroup>): ReadonlyArray<ToolGroup> {
  const known = new Set<unknown>(DEFAULT_TOOL_ORDER);
  const workStored = groups.some((group) => group.tools.includes("work-map"));
  const placed = new Set<ViewId>();
  const settled: ToolGroup[] = [];
  for (const group of groups) {
    const tools: ViewId[] = [];
    for (const stored of group.tools) {
      const id = migrateViewId(stored);
      if (id === null || !known.has(id) || placed.has(id)) continue;
      if (workStored && FOLDED_INTO_WORK.includes(stored)) continue;
      placed.add(id);
      tools.push(id);
    }
    const taken = settled.some((entry) => entry.id === group.id);
    settled.push({
      id: group.id && !taken ? group.id : nextGroupId([...settled, ...groups]),
      label: group.label,
      mark: normalizeGroupMark(group.mark),
      tools,
    });
  }
  const last = settled.pop() ?? { id: "g1", label: "", mark: "", tools: [] };
  const missing = DEFAULT_TOOL_ORDER.filter((id) => !placed.has(id));
  return [...settled, { ...last, tools: [...last.tools, ...missing] }];
}

function storedString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * The stored groups, unless they are a default an earlier build started with; else a stored flat
 * order, from before groups, as one unnamed group; else the groups a new install starts with.
 */
export function restoreToolGroups(groups: unknown, order: unknown): ReadonlyArray<ToolGroup> {
  if (Array.isArray(groups)) {
    const stored = groups.flatMap((entry: unknown): StoredToolGroup[] => {
      if (typeof entry !== "object" || entry === null) return [];
      const record = entry as { readonly [key: string]: unknown };
      return [
        {
          id: storedString(record.id),
          label: storedString(record.label),
          mark: storedString(record.mark),
          tools: Array.isArray(record.tools) ? record.tools : [],
        },
      ];
    });
    if (stored.length > 0)
      return isUntouchedDefault(stored) ? DEFAULT_TOOL_GROUPS : settleToolGroups(stored);
  }
  if (Array.isArray(order)) {
    const flat = [{ id: "g1", label: "", mark: "", tools: order }];
    return settleToolGroups(flat);
  }
  return DEFAULT_TOOL_GROUPS;
}

/** The groups a new install starts with. */
export function defaultToolGroups(): ReadonlyArray<ToolGroup> {
  return DEFAULT_TOOL_GROUPS;
}

/** One row of the settings list: a group's heading or one of its tools. */
export type ToolArrangementEntry =
  | { readonly kind: "group"; readonly id: string; readonly group: ToolGroup }
  | { readonly kind: "tool"; readonly id: ViewId; readonly group: ToolGroup };

export function toolGroupEntryId(group: Pick<ToolGroup, "id">) {
  return `group:${group.id}`;
}

/** Each group's heading followed by its tools, the order the settings list sorts. */
export function toolArrangement(groups: ReadonlyArray<ToolGroup>): ToolArrangementEntry[] {
  return groups.flatMap((group): ToolArrangementEntry[] => [
    { kind: "group", id: toolGroupEntryId(group), group },
    ...group.tools.map((id): ToolArrangementEntry => ({ kind: "tool", id, group })),
  ]);
}

/**
 * Moves the settings entry `active` to where `over` is. A tool lands in the group it is dropped
 * into, so moving past a heading joins the next or previous group; a heading moves its whole
 * group to the place of the group `over` belongs to.
 */
export function moveToolEntry(
  groups: ReadonlyArray<ToolGroup>,
  active: string,
  over: string,
): ReadonlyArray<ToolGroup> {
  const entries = toolArrangement(groups);
  const from = entries.findIndex((entry) => entry.id === active);
  const target = entries.findIndex((entry) => entry.id === over);
  if (from < 0 || target < 0 || from === target) return groups;
  const moving = entries[from]!;
  if (moving.kind === "group") {
    const fromGroup = groups.indexOf(moving.group);
    const toGroup = groups.indexOf(entries[target]!.group);
    return fromGroup === toGroup ? groups : arrayMove(groups, fromGroup, toGroup);
  }
  // Nothing sits above the first heading.
  const to = Math.max(1, target);
  if (to === from) return groups;
  const rebuilt: { group: ToolGroup; tools: ViewId[] }[] = [];
  for (const entry of arrayMove(entries, from, to)) {
    if (entry.kind === "group") rebuilt.push({ group: entry.group, tools: [] });
    else rebuilt.at(-1)?.tools.push(entry.id);
  }
  return rebuilt.map(({ group, tools }) => ({ ...group, tools }));
}

/** Moves a tool one row up or down, crossing into the neighbouring group at a heading. */
export function stepTool(
  groups: ReadonlyArray<ToolGroup>,
  view: ViewId,
  step: -1 | 1,
): ReadonlyArray<ToolGroup> {
  const entries = toolArrangement(groups);
  const over = entries[entries.findIndex((entry) => entry.id === view) + step];
  return over ? moveToolEntry(groups, view, over.id) : groups;
}

/** Moves a group one place up or down, with its tools. */
export function stepToolGroup(
  groups: ReadonlyArray<ToolGroup>,
  id: string,
  step: -1 | 1,
): ReadonlyArray<ToolGroup> {
  const from = groups.findIndex((group) => group.id === id);
  const to = from + step;
  return from < 0 || to < 0 || to >= groups.length ? groups : arrayMove(groups, from, to);
}

/** Moves a tool to the end of another group. */
export function moveToolToGroup(
  groups: ReadonlyArray<ToolGroup>,
  view: ViewId,
  id: string,
): ReadonlyArray<ToolGroup> {
  if (!groups.some((group) => group.id === id)) return groups;
  return groups.map((group) => {
    const tools = group.tools.filter((tool) => tool !== view);
    return group.id === id ? { ...group, tools: [...tools, view] } : { ...group, tools };
  });
}

/** Adds an empty group at the end, or one holding `view`, and returns it with its new id. */
export function addToolGroup(groups: ReadonlyArray<ToolGroup>, view?: ViewId) {
  const id = nextGroupId(groups);
  const rest = groups.map((group) => ({
    ...group,
    tools: group.tools.filter((tool) => tool !== view),
  }));
  return {
    id,
    groups: [...rest, { id, label: "", mark: "", tools: view ? [view] : [] }],
  };
}

export function updateToolGroup(
  groups: ReadonlyArray<ToolGroup>,
  id: string,
  patch: { readonly label?: string; readonly mark?: string },
): ReadonlyArray<ToolGroup> {
  return groups.map((group) =>
    group.id === id
      ? {
          ...group,
          ...(patch.label === undefined ? {} : { label: patch.label }),
          ...(patch.mark === undefined ? {} : { mark: normalizeGroupMark(patch.mark) }),
        }
      : group,
  );
}

/**
 * Removes a group and hands its tools to the group above, or to the one below for the first
 * group. The last group cannot be removed, since every tool needs one.
 */
export function deleteToolGroup(
  groups: ReadonlyArray<ToolGroup>,
  id: string,
): { readonly groups: ReadonlyArray<ToolGroup>; readonly into: ToolGroup } | null {
  const index = groups.findIndex((group) => group.id === id);
  if (index < 0 || groups.length < 2) return null;
  const removed = groups[index]!;
  const intoIndex = index > 0 ? index - 1 : 1;
  const target = groups[intoIndex]!;
  const into = {
    ...target,
    tools: index > 0 ? [...target.tools, ...removed.tools] : [...removed.tools, ...target.tools],
  };
  return {
    into,
    groups: groups.flatMap((group, at) =>
      at === index ? [] : at === intoIndex ? [into] : [group],
    ),
  };
}

function arrayMove<T>(items: ReadonlyArray<T>, from: number, to: number): T[] {
  const moved = [...items];
  moved.splice(to, 0, ...moved.splice(from, 1));
  return moved;
}

/** A rail row: a tool button, or the break that opens a group. */
export type RailItem =
  | { readonly kind: "tool"; readonly id: ViewId }
  | {
      readonly kind: "break";
      readonly group: ToolGroup;
      /** Whether the divider line shows; the first group drawn has none. */
      readonly line: boolean;
      /** The heading or mark drawn on the break, if any. */
      readonly text: string | null;
    };

/**
 * The text a group's break shows: its label as a heading with names shown, else its mark.
 * Without a mark, the icons-only rail shows a bare divider with the label as its tooltip.
 */
function breakText(group: ToolGroup, expanded: boolean): string | null {
  return (expanded ? group.label : group.mark) || null;
}

/**
 * The rail's rows: each group's shown tools, after a break. A group with no shown tools draws
 * nothing, and the first group drawn gets a break only when it has a heading or mark to show.
 */
export function railItems(
  groups: ReadonlyArray<ToolGroup>,
  shown: (id: ViewId) => boolean,
  expanded: boolean,
): RailItem[] {
  const items: RailItem[] = [];
  for (const group of groups) {
    const tools = group.tools.filter(shown);
    if (tools.length === 0) continue;
    const text = breakText(group, expanded);
    const line = items.length > 0 && !(expanded && text !== null);
    if (line || text !== null) items.push({ kind: "break", group, line, text });
    for (const id of tools) items.push({ kind: "tool", id });
  }
  return items;
}

/** Rail heights of each kind of break, matching the classes that draw them. */
const RAIL_BREAK_HEIGHT = { line: 9, mark: 13, label: 20 } as const;

export function railBreakHeight(item: Extract<RailItem, { kind: "break" }>, expanded: boolean) {
  if (item.text === null) return RAIL_BREAK_HEIGHT.line;
  return expanded ? RAIL_BREAK_HEIGHT.label : RAIL_BREAK_HEIGHT.mark;
}

/**
 * How many of the rail's leading rows fit in `available` pixels with `gap` between rows. When
 * some do not fit, room is kept for the More button, and the shown rows never end on a break.
 */
export function fitToolRail(
  rows: ReadonlyArray<{ readonly height: number; readonly isBreak: boolean }>,
  available: number,
  gap: number,
  moreHeight: number,
): number {
  let used = -gap;
  let fit = 0;
  for (const row of rows) {
    if (used + gap + row.height > available) break;
    used += gap + row.height;
    fit += 1;
  }
  if (fit < rows.length) {
    while (fit > 0 && used + gap + moreHeight > available) {
      fit -= 1;
      used -= rows[fit]!.height + gap;
    }
  }
  while (fit > 0 && fit < rows.length && rows[fit - 1]!.isBreak) fit -= 1;
  return fit;
}

/** A section of the More menu: one group's tools that did not fit, under its label if any. */
export interface OverflowSection {
  readonly group: ToolGroup;
  readonly tools: ReadonlyArray<ViewId>;
}

/**
 * The More menu's sections, in rail order. When the rail cuts a group, the menu repeats that
 * group's label over the tools that did not fit.
 */
export function overflowSections(
  groups: ReadonlyArray<ToolGroup>,
  overflow: ReadonlyArray<ViewId>,
): OverflowSection[] {
  return groups.flatMap((group) => {
    const tools = group.tools.filter((id) => overflow.includes(id));
    return tools.length > 0 ? [{ group, tools }] : [];
  });
}

/** Each view's name, for hosts that label a view without rendering it. */
export const VIEW_TITLES: { readonly [Id in ViewId]: string } = {
  checklist: "Marks",
  questions: "Collaboration",
  links: "Library",
  details: "Context",
  inbox: "Feed",
  automations: "Automations",
  calendar: "Calendar",
  throughput: "Throughput",
  "work-map": "Work",
  usage: "Usage",
  settings: "Settings",
  "shortcut-reference": "Shortcut reference",
  "tool-settings": "Tool settings",
};

function isViewId(value: string): value is ViewId {
  return VIEW_IDS.some((id) => id === value);
}

function isThreadViewId(id: string): id is ThreadViewId {
  return THREAD_VIEW_IDS.some((entry) => entry === id);
}

export function isGlobalViewId(id: ViewId): id is GlobalViewId {
  return GLOBAL_VIEW_IDS.some((entry) => entry === id);
}

/** Global views other than Work never show one thread, so a thread can't lock them. */
export function viewSpansThreads(view: ViewId): boolean {
  return isGlobalViewId(view) && view !== "work-map";
}

export type ViewLayout = "compact" | "full";

/** Hosts below the side area's breakpoint, or narrower than a view's `compactBelowPx`, get compact. */
export function resolveViewLayout(
  compactBelowPx: number | undefined,
  host: { readonly wide: boolean; readonly width: number },
): ViewLayout {
  return !host.wide || (compactBelowPx !== undefined && host.width < compactBelowPx)
    ? "compact"
    : "full";
}

/**
 * Work's tabs in their order. `work-map:map` is Environments, named for when it was Work's map.
 * Initiative and Bitwing were views of their own before Work took them in.
 */
export const WORK_TABS = [
  "work-map:workmap",
  "work-map:initiative",
  "work-map:map",
  "work-map:activity",
  "work-map:pull-requests",
  "work-map:bitwing",
] as const;
export type WorkTab = (typeof WORK_TABS)[number];

/** The tab Work opens on without a remembered or requested one, as before Workmap joined it. */
export const DEFAULT_WORK_TAB: WorkTab = "work-map:map";

/** Library's tabs in their order. Library keeps the Links view's id, so Links is `links:links`. */
export const LIBRARY_TABS = ["links:everything", "links:links", "links:artifacts"] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];

export const DEFAULT_LIBRARY_TAB: LibraryTab = "links:everything";
/** What a tile saved without a tab showed, when Library was only its links. */
export const SAVED_LIBRARY_TILE_TAB: LibraryTab = "links:links";

/** Context's tabs in their order, named for the sections they replaced so reveals still land. */
const CONTEXT_TABS = [
  "details:thread",
  "details:brief",
  "details:instructions",
  "details:inspect",
  "details:tools",
] as const;
export type ContextTab = (typeof CONTEXT_TABS)[number];

export const DEFAULT_CONTEXT_TAB: ContextTab = "details:thread";

/** A tab of a view that opens one tile per tab. */
export type ViewTab = WorkTab | LibraryTab;

const PersistedSideArea = Schema.Struct({
  open: Schema.Boolean,
  view: Schema.String,
  selectedView: Schema.optionalKey(Schema.String),
  width: Schema.Finite,
  pinned: Schema.Boolean,
  takesRoom: Schema.optionalKey(Schema.Boolean),
  locked: Schema.NullOr(ScopedThreadRef),
  threadView: Schema.optionalKey(Schema.String),
  stripVisible: Schema.optionalKey(Schema.Boolean),
  stripExpanded: Schema.optionalKey(Schema.Boolean),
  workTab: Schema.optionalKey(Schema.String),
  /** For older builds, whose Library always stored a tab, picked or not. */
  libraryTab: Schema.optionalKey(Schema.String),
  libraryView: Schema.optionalKey(Schema.String),
  contextTab: Schema.optionalKey(Schema.String),
  arc: Schema.optionalKey(Schema.NullOr(Schema.String)),
  hidden: Schema.optionalKey(Schema.Unknown),
  toolOrder: Schema.optionalKey(Schema.Unknown),
  toolGroups: Schema.optionalKey(Schema.Unknown),
});

/** The tools sidebar's stored shape before it became the side area. */
const LegacyToolSidebar = Schema.Struct({
  visible: Schema.Boolean,
  activeTool: Schema.NullOr(Schema.Literals(["calendar", "status"])),
  width: Schema.Finite,
});

export interface SideAreaState {
  readonly open: boolean;
  readonly stripVisible: boolean;
  /** The strip shows each view's name beside its icon. */
  readonly stripExpanded: boolean;
  readonly view: ViewId;
  readonly width: number;
  /** Stays open through thread switches and outside clicks; the content still follows. */
  readonly pinned: boolean;
  /** Docked beside the content, which narrows to keep clear of it, instead of covering it. */
  readonly takesRoom: boolean;
  readonly hidden: ReadonlyArray<ViewId>;
  /** The rail's tools, in order, in the groups its dividers set off. */
  readonly toolGroups: ReadonlyArray<ToolGroup>;
  /** Holds thread views on this thread instead of the selected one. */
  readonly locked: ScopedThreadRef | null;
  readonly maximized: boolean;
  readonly floating: boolean;
  /** The last thread view shown, which the thread views shortcut opens. */
  readonly threadView: ThreadViewId;
  /** A destination the last thread view shortcut should reopen. */
  readonly threadSection: ViewSectionId | null;
  readonly workTab: WorkTab;
  readonly libraryTab: LibraryTab;
  readonly contextTab: ContextTab;
  /** The arc or goal Work's Arc tab shows, kept while other tabs and views show. */
  readonly arc: ArcSection | null;
  /** A section waiting to scroll into view. */
  readonly revealSection: ViewSectionId | null;
  /** A thread a view was opened for while navigating to it; arriving there keeps it open. */
  readonly arrival: ScopedThreadRef | null;
}

export const INITIAL_SIDE_AREA: SideAreaState = {
  open: false,
  stripVisible: true,
  stripExpanded: false,
  view: "details",
  width: 300,
  pinned: false,
  takesRoom: false,
  hidden: [],
  toolGroups: DEFAULT_TOOL_GROUPS,
  locked: null,
  maximized: false,
  floating: false,
  threadView: "details",
  threadSection: null,
  workTab: DEFAULT_WORK_TAB,
  libraryTab: DEFAULT_LIBRARY_TAB,
  contextTab: DEFAULT_CONTEXT_TAB,
  arc: null,
  revealSection: null,
  arrival: null,
};

/** The route's thread and the thread the side area follows there, such as a focused side chat. */
export interface SideAreaContext {
  readonly route: ScopedThreadRef | null;
  readonly selected: ScopedThreadRef | null;
}

export type SideAreaAction =
  | { type: "selectWorkTab"; tab: WorkTab }
  | { type: "selectLibraryTab"; tab: LibraryTab }
  | { type: "selectContextTab"; tab: ContextTab }
  /** Shows an arc, a goal or the list alone in the Arc tab, without opening anything. */
  | { type: "selectArc"; arc: ArcSection | null }
  | { type: "toggle" }
  | { type: "toggleStrip" }
  | { type: "toggleStripLabels" }
  | { type: "pressStripView"; view: ViewId }
  /**
   * Opens on `view`. A request with `thread` follows that thread when it is already selected
   * and locks the panel to it otherwise.
   */
  | {
      type: "show";
      view: ViewId;
      section?: ViewSectionId;
      thread?: ScopedThreadRef;
      /** Set while navigating to `thread`, so arriving there keeps the view open. */
      arriving?: boolean;
      /** Where the request was made: the route's thread and the thread the panel follows there. */
      context?: SideAreaContext;
      /** The view keeps its thread scope: it moves here from a tile or its page, or stays open. */
      keepScope?: true;
    }
  /**
   * The route moved to another thread: closes unless pinned, an awaited arrival, or a move off the
   * start page, which only hands over to the default place.
   */
  | { type: "routeChanged"; context: SideAreaContext; fromStartPage?: boolean }
  /** Opens on the last thread view, or closes when a thread view is showing. */
  | { type: "toggleThreadViews"; collapsedSections: ReadonlyArray<ViewSectionId> }
  /** Opens on `view` for `thread`, or closes when it already shows that. */
  | { type: "toggleView"; view: ViewId; thread: ScopedThreadRef }
  | { type: "close" }
  /** An outside click, Escape outside the side area or a thread switch: closes unless pinned. */
  | { type: "dismiss" }
  | { type: "setHidden"; view: ViewId; hidden: boolean; strip?: true }
  | { type: "arrangeTools"; groups: ReadonlyArray<ToolGroup> }
  | { type: "pin" }
  | { type: "takeRoom" }
  | { type: "lock"; thread: ScopedThreadRef | null }
  | { type: "float" }
  | { type: "maximize" }
  | { type: "restore" }
  | { type: "resize"; width: number };

/** At and above this width the side area sits beside content; below it, it is a full sheet. */
export const SIDE_AREA_WIDE_MEDIA_QUERY = "(min-width: 981px)";

export const SIDE_AREA_MIN_WIDTH = 280;
export const SIDE_AREA_MAX_WIDTH = 640;
// The content keeps at least this much visible beside a side area at its stored width.
const SIDE_AREA_CONTENT_RESERVE = 320;

function clampSideAreaWidth(width: number) {
  return Number.isFinite(width)
    ? Math.min(SIDE_AREA_MAX_WIDTH, Math.max(SIDE_AREA_MIN_WIDTH, width))
    : INITIAL_SIDE_AREA.width;
}

export function resolveSideAreaWidth(width: number, availableWidth: number) {
  return Math.min(width, Math.max(SIDE_AREA_MIN_WIDTH, availableWidth - SIDE_AREA_CONTENT_RESERVE));
}

const decodePersistedSideArea = Schema.decodeUnknownOption(PersistedSideArea);
const decodeLegacyToolSidebar = Schema.decodeUnknownOption(LegacyToolSidebar);

/** Reads stored state, including the tools sidebar's older shape; anything else starts fresh. */
export function restoreSideArea(value: unknown): SideAreaState {
  const current = decodePersistedSideArea(value);
  if (current._tag === "Some") {
    const { open, width, pinned, locked } = current.value;
    const shown =
      migrateViewTarget(current.value.selectedView) ?? migrateViewTarget(current.value.view);
    if (shown === null && current.value.view !== "quick-help") return INITIAL_SIDE_AREA;
    const view = shown?.view ?? INITIAL_SIDE_AREA.view;
    const remembered = migrateViewTarget(current.value.threadView);
    const last =
      remembered && isThreadViewId(remembered.view)
        ? remembered
        : remembered?.view === "work-map"
          ? null
          : shown;
    return {
      open: open && shown !== null,
      stripVisible: current.value.stripVisible ?? INITIAL_SIDE_AREA.stripVisible,
      stripExpanded: current.value.stripExpanded ?? INITIAL_SIDE_AREA.stripExpanded,
      view,
      width: clampSideAreaWidth(width),
      pinned,
      takesRoom: current.value.takesRoom ?? INITIAL_SIDE_AREA.takesRoom,
      locked,
      maximized: false,
      floating: false,
      arrival: null,
      hidden: restoreMergedHidden(
        current.value.hidden,
        current.value.workTab === undefined
          ? restoreWorkHidden(current.value.hidden)
          : restoreHiddenViews(current.value.hidden),
      ),
      workTab:
        workTabOfSection(shown?.section) ??
        workTab(current.value.workTab) ??
        INITIAL_SIDE_AREA.workTab,
      libraryTab:
        libraryTabOfSection(shown?.section) ??
        libraryTab(current.value.libraryView) ??
        INITIAL_SIDE_AREA.libraryTab,
      contextTab:
        contextTab(shown?.section) ??
        contextTab(current.value.contextTab) ??
        INITIAL_SIDE_AREA.contextTab,
      toolGroups: restoreToolGroups(current.value.toolGroups, current.value.toolOrder),
      arc: arcOfSection(current.value.arc),
      revealSection: shown?.section ?? null,
      threadView: last && isThreadViewId(last.view) ? last.view : INITIAL_SIDE_AREA.threadView,
      threadSection: last && isThreadViewId(last.view) ? (last.section ?? null) : null,
    };
  }
  const legacy = decodeLegacyToolSidebar(value);
  if (legacy._tag === "Some") {
    const { visible, activeTool, width } = legacy.value;
    return {
      ...INITIAL_SIDE_AREA,
      open: visible,
      view: activeTool === "calendar" ? "calendar" : INITIAL_SIDE_AREA.view,
      width: clampSideAreaWidth(width),
    };
  }
  return INITIAL_SIDE_AREA;
}

/** Where each retired view went: the view that holds it now and, for a merged one, its section. */
const RETIRED_VIEWS: Partial<
  Record<string, { readonly view: ViewId; readonly section?: ViewSectionId }>
> = {
  todos: { view: "checklist" },
  related: { view: "links", section: "links:threads" },
  activity: { view: "work-map", section: "work-map:activity" },
  timeline: { view: "work-map", section: "work-map:activity" },
  "activity:runs": { view: "work-map", section: "work-map:activity" },
  "pull-requests": { view: "work-map", section: "work-map:pull-requests" },
  environments: { view: "work-map", section: "work-map:map" },
  inspect: { view: "details", section: "details:inspect" },
  // The retired right panel's views.
  marks: { view: "links", section: "links:links" },
  ticket: { view: "links", section: "links:links" },
  context: { view: "details", section: "details:inspect" },
  // Status sources were removed; their alerts landed in the inbox.
  status: { view: "inbox" },
  // Alerts merged into the Inbox as a tab; Waiting on you became the Waiting tool.
  alerts: { view: "inbox" },
  waiting: { view: "questions" },
  "thread-map": { view: "work-map", section: "work-map:workmap" },
  // Artifacts became Library's second tab, beside Links.
  artifacts: { view: "links", section: "links:artifacts" },
  // Library's Everything tile, which was never a view of its own.
  "library-everything": { view: "links", section: "links:everything" },
  // Decisions, which had taken in the thread record, became Context's Overrides tab.
  decisions: { view: "details", section: "details:instructions" },
  "thread-record": { view: "details", section: "details:instructions" },
  // Initiative and Bitwing became Work tabs.
  initiative: { view: "work-map", section: "work-map:initiative" },
  bitwing: { view: "work-map", section: "work-map:bitwing" },
};

export function workTab(value: unknown): WorkTab | undefined {
  return WORK_TABS.find((tab) => tab === value);
}

/**
 * The Work tab a section belongs to: a tab itself, Workmap for a target on the map, or Initiative
 * for an initiative it opens.
 */
function workTabOfSection(section: ViewSectionId | null | undefined): WorkTab | undefined {
  if (section?.startsWith("thread-map:")) return "work-map:workmap";
  if (section?.startsWith("initiative:")) return "work-map:initiative";
  return workTab(section);
}

export function libraryTab(value: unknown): LibraryTab | undefined {
  return LIBRARY_TABS.find((tab) => tab === value);
}

/** The Library tab a section belongs to: a tab itself, or Links for its own filters. */
function libraryTabOfSection(section: ViewSectionId | null | undefined): LibraryTab | undefined {
  return libraryTab(section) ?? (section?.startsWith("links:") ? "links:links" : undefined);
}

export function contextTab(value: unknown): ContextTab | undefined {
  return CONTEXT_TABS.find((tab) => tab === value);
}

/** The tab `section` selects in `view`, for the views that open one tile per tab. */
export function viewTabOf(view: ViewId, section: ViewSectionId | null | undefined) {
  if (view === "work-map") return workTabOfSection(section);
  if (view === "links") return libraryTabOfSection(section);
  return undefined;
}

/** The tab the side panel shows in `view`, for the views that open one tile per tab. */
export function sideAreaTab(
  state: Pick<SideAreaState, "workTab" | "libraryTab">,
  view: ViewId,
): ViewTab | undefined {
  if (view === "work-map") return state.workTab;
  if (view === "links") return state.libraryTab;
  return undefined;
}

/** A section of a merged view, named `<view>:<section>`. */
export type ViewSectionId =
  | `initiative:${string}`
  | `thread-map:${string}`
  | "checklist:answers"
  | "links:links"
  | "links:threads"
  | "links:artifacts"
  | "links:everything"
  | WorkTab
  | "details:thread"
  | "details:brief"
  | "details:instructions"
  | "details:inspect"
  | "details:tools";

/**
 * The current view for a view id stored by any earlier version: the left rail's views, the
 * retired right panel's and the side panel's own, with the section that now holds a merged one.
 * Null for anything else.
 */
export function migrateViewTarget(
  value: unknown,
): { readonly view: ViewId; readonly section?: ViewSectionId } | null {
  if (typeof value !== "string") return null;
  const retired = Object.hasOwn(RETIRED_VIEWS, value) ? RETIRED_VIEWS[value] : undefined;
  const tab = workTab(value);
  return (
    retired ?? (tab ? { view: "work-map", section: tab } : isViewId(value) ? { view: value } : null)
  );
}

/**
 * The id to store for a view. Where a view uses a legacy id, `migrateViewTarget` maps it back.
 */
export function storedViewId(view: ViewId, section: ViewSectionId | null = null): string {
  if (section) {
    const legacy = Object.entries(RETIRED_VIEWS).find(
      ([, target]) => target?.view === view && target.section === section,
    );
    if (legacy) return legacy[0];
  }
  switch (view) {
    case "checklist":
      return "todos";
    default:
      return view;
  }
}

/** Older builds open Inbox for views introduced after their panel IDs. */
export function storedSideAreaView(view: ViewId, section: ViewSectionId | null) {
  if (view === "throughput" || view === "work-map") {
    return { view: "inbox", selectedView: view };
  }
  // Questions came after older builds, which would reset the whole panel on an unknown id, so it
  // is stored behind a thread view they recognize; this build reads the real id from selectedView.
  if (view === "questions") return { view: storedViewId("checklist"), selectedView: view };
  return { view: storedViewId(view, section) };
}

/** The current view for a view id stored by any earlier version, or null; see `migrateViewTarget`. */
export function migrateViewId(value: unknown): ViewId | null {
  return migrateViewTarget(value)?.view ?? null;
}

/** Hiding the final thread view would leave the picker without a thread destination. */
export function canHideView(view: ViewId, hidden: ReadonlyArray<ViewId>): boolean {
  return (
    view !== "tool-settings" &&
    (isGlobalViewId(view) || THREAD_VIEW_IDS.some((id) => id !== view && !hidden.includes(id)))
  );
}

function restoreHiddenViews(value: unknown): ReadonlyArray<ViewId> {
  if (!Array.isArray(value)) return [];
  return VIEW_IDS.filter((id) => id !== "tool-settings" && value.includes(id));
}

function keepOneThreadView(hidden: ReadonlyArray<ViewId>): ReadonlyArray<ViewId> {
  return THREAD_VIEW_IDS.every((id) => hidden.includes(id))
    ? hidden.filter((id) => id !== THREAD_VIEW_IDS[0])
    : hidden;
}

function wasWorkHidden(ids: ReadonlySet<unknown>): boolean {
  return (
    ids.has("work-map") && ids.has("pull-requests") && (ids.has("activity") || ids.has("timeline"))
  );
}

function restoreWorkHidden(value: unknown): ReadonlyArray<ViewId> {
  if (!Array.isArray(value)) return [];
  return restoreHiddenViews(
    wasWorkHidden(new Set(value)) ? value : value.filter((id) => id !== "work-map"),
  );
}

/** Each view that absorbed another, with the absorbed view's stored id. */
const ABSORBED_VIEWS = [
  { view: "work-map", absorbed: "thread-map" },
  { view: "links", absorbed: "artifacts" },
] as const;

/** Work absorbed Workmap and Library absorbed Artifacts, so each stays hidden only when both were. */
function restoreMergedHidden(
  stored: unknown,
  hidden: ReadonlyArray<ViewId>,
): ReadonlyArray<ViewId> {
  const storedIds: ReadonlyArray<unknown> = Array.isArray(stored) ? stored : [];
  return keepOneThreadView(
    hidden.filter((id) =>
      ABSORBED_VIEWS.every(({ view, absorbed }) => id !== view || storedIds.includes(absorbed)),
    ),
  );
}

/**
 * The hidden views to store. A hidden merged view also names the view it absorbed, which tells
 * this build it was hidden after the merge and keeps the absorbed view hidden in older builds.
 */
export function storedHiddenViews(hidden: ReadonlyArray<ViewId>): ReadonlyArray<string> {
  return [
    ...hidden,
    ...ABSORBED_VIEWS.filter(({ view }) => hidden.includes(view)).map(({ absorbed }) => absorbed),
  ];
}

function migrateRailHidden(value: unknown): ReadonlyArray<ViewId> {
  if (!Array.isArray(value)) return [];
  const old = new Set(value);
  const mapped = new Set(value.map(migrateViewId));
  // An alias counts for its old view, and each member of a merged view must have been hidden.
  if (
    !(old.has("links") || old.has("marks") || old.has("ticket")) ||
    !old.has("related") ||
    !old.has("artifacts")
  ) {
    mapped.delete("links");
  }
  if (!old.has("details") || !(old.has("inspect") || old.has("context"))) {
    mapped.delete("details");
  }
  if (!wasWorkHidden(old)) mapped.delete("work-map");
  return keepOneThreadView(restoreHiddenViews([...mapped]));
}

/** The left rail's stored selection: the view it showed and the last tool it remembered. */
export interface RetiredRailSelection {
  readonly view?: unknown;
  readonly lastTool?: unknown;
  readonly hidden?: unknown;
}

/**
 * Carries the left rail's stored selection into a side area restored from an older version: a
 * view the rail showed opens here unless the side area was already open, and its last thread view
 * becomes the one the thread views shortcut opens.
 */
export function adoptRetiredRail(state: SideAreaState, rail: RetiredRailSelection): SideAreaState {
  const shown = migrateViewTarget(rail.view);
  const last =
    shown && (isThreadViewId(shown.view) || shown.section === "work-map:activity")
      ? shown
      : migrateViewTarget(rail.lastTool);
  const remembered =
    last && isThreadViewId(last.view)
      ? { threadView: last.view, threadSection: last.section ?? null }
      : last?.section === "work-map:activity"
        ? { threadView: INITIAL_SIDE_AREA.threadView, threadSection: null }
        : {};
  const hidden = migrateRailHidden(rail.hidden);
  if (shown === null || state.open) return { ...state, ...remembered, hidden };
  return {
    ...state,
    ...remembered,
    hidden,
    open: true,
    view: shown.view,
    revealSection: shown.section ?? null,
    workTab: workTabOfSection(shown.section) ?? state.workTab,
    libraryTab: libraryTabOfSection(shown.section) ?? state.libraryTab,
    contextTab: contextTab(shown.section) ?? state.contextTab,
  };
}

function sameThread(a: ScopedThreadRef | null, b: ScopedThreadRef | null) {
  return a?.environmentId === b?.environmentId && a?.threadId === b?.threadId;
}

/**
 * The lock that shows `thread`: none when the side area already follows it, otherwise `thread`
 * itself, so the header names the thread a view was opened for.
 */
function targetFor(thread: ScopedThreadRef, selected: ScopedThreadRef | null) {
  return sameThread(selected, thread) ? null : thread;
}

function withView(
  state: SideAreaState,
  view: ViewId,
  section: ViewSectionId | null = null,
): SideAreaState {
  return {
    ...state,
    view,
    floating: state.view === view && state.floating,
    revealSection: section,
    arc: arcOfSection(section) ?? state.arc,
    workTab: view === "work-map" ? (workTabOfSection(section) ?? state.workTab) : state.workTab,
    libraryTab:
      view === "links" ? (libraryTabOfSection(section) ?? state.libraryTab) : state.libraryTab,
    contextTab: view === "details" ? (contextTab(section) ?? state.contextTab) : state.contextTab,
    ...(isThreadViewId(view) ? { threadView: view, threadSection: section } : {}),
  };
}

export function transitionSideArea(state: SideAreaState, action: SideAreaAction): SideAreaState {
  switch (action.type) {
    case "selectWorkTab":
      return { ...state, workTab: action.tab, revealSection: null };
    case "selectArc":
      return { ...state, arc: action.arc, revealSection: null };
    case "selectLibraryTab":
      return {
        ...state,
        libraryTab: action.tab,
        revealSection: null,
        ...(state.threadView === "links" ? { threadSection: null } : {}),
      };
    case "selectContextTab":
      return {
        ...state,
        contextTab: action.tab,
        revealSection: null,
        ...(state.threadView === "details" ? { threadSection: null } : {}),
      };
    case "toggleStrip":
      return {
        ...state,
        stripVisible: !state.stripVisible,
        open: false,
        maximized: false,
        floating: false,
      };
    case "toggleStripLabels":
      return { ...state, stripExpanded: !state.stripExpanded };
    case "pressStripView":
      return state.open && state.view === action.view
        ? { ...state, stripVisible: true, open: false, maximized: false, floating: false }
        : { ...withView(state, action.view), stripVisible: true, open: true };
    case "toggle":
      return { ...state, open: !state.open, maximized: false, floating: false };
    case "show": {
      const opened = { ...withView(state, action.view, action.section), open: true };
      const { thread, context } = action;
      if (thread === undefined) return opened;
      // Navigating there: the target is settled on arrival, against the thread followed there.
      if (action.arriving && !sameThread(context?.route ?? null, thread)) {
        return { ...opened, arrival: thread };
      }
      if (viewSpansThreads(action.view)) return { ...opened, arrival: null };
      return { ...opened, locked: targetFor(thread, context?.selected ?? null), arrival: null };
    }
    case "routeChanged": {
      const { arrival } = state;
      if (arrival !== null && sameThread(arrival, action.context.route)) {
        return viewSpansThreads(state.view)
          ? { ...state, arrival: null }
          : { ...state, locked: targetFor(arrival, action.context.selected), arrival: null };
      }
      const left = { ...state, arrival: null };
      return state.pinned || state.floating || action.fromStartPage
        ? left
        : { ...left, open: false, maximized: false, floating: false };
    }
    case "toggleThreadViews":
      return state.open && isThreadViewId(state.view)
        ? { ...state, open: false, maximized: false, floating: false }
        : {
            ...state,
            open: true,
            view: state.threadView,
            floating: false,
            contextTab:
              state.threadView === "details"
                ? (contextTab(state.threadSection) ?? state.contextTab)
                : state.contextTab,
            revealSection:
              state.threadSection && !action.collapsedSections.includes(state.threadSection)
                ? state.threadSection
                : null,
          };
    case "toggleView":
      if (
        state.open &&
        state.view === action.view &&
        (state.locked === null || sameThread(state.locked, action.thread))
      ) {
        return { ...state, open: false, maximized: false, floating: false };
      }
      return {
        ...withView(state, action.view),
        open: true,
        locked: sameThread(state.locked, action.thread) ? state.locked : null,
      };
    case "close":
      return { ...state, open: false, maximized: false, floating: false };
    case "dismiss":
      return state.pinned || state.floating
        ? state
        : { ...state, open: false, maximized: false, floating: false };
    case "setHidden": {
      const { view, hidden } = action;
      if (!hidden) return { ...state, hidden: state.hidden.filter((id) => id !== view) };
      if (state.hidden.includes(view) || !canHideView(view, state.hidden)) return state;
      const nextHidden = [...state.hidden, view];
      if (action.strip) return { ...state, hidden: nextHidden };
      const fallback = THREAD_VIEW_IDS.find((id) => !nextHidden.includes(id)) ?? THREAD_VIEW_IDS[0];
      if (view === state.view) return { ...withView(state, fallback), hidden: nextHidden };
      return {
        ...state,
        hidden: nextHidden,
        ...(view === state.threadView ? { threadView: fallback, threadSection: null } : {}),
      };
    }
    case "arrangeTools":
      return {
        ...state,
        toolGroups: action.groups.length ? settleToolGroups(action.groups) : DEFAULT_TOOL_GROUPS,
      };
    case "pin":
      return { ...state, pinned: !state.pinned };
    case "takeRoom":
      return { ...state, takesRoom: !state.takesRoom };
    case "lock":
      return { ...state, locked: action.thread };
    case "float":
      return state.open ? { ...state, floating: !state.floating, maximized: false } : state;
    case "maximize":
      return state.open ? { ...state, maximized: !state.maximized, floating: false } : state;
    case "restore":
      return { ...state, maximized: false };
    case "resize":
      return { ...state, width: clampSideAreaWidth(action.width) };
  }
}

/**
 * The Work tabs a lock holds, named where the lock bar shows on another tab; Bitwing is named only
 * where the connection offers it.
 */
export function workLockSubject(bitwing: boolean): string {
  return bitwing ? "Arc, Environments, Activity and Bitwing" : "Arc, Environments and Activity";
}

/** Work's tabs that show one thread beside their own content, so a lock holds them. */
export function workTabFollowsThread(tab: WorkTab): boolean {
  return (
    tab === "work-map:initiative" ||
    tab === "work-map:map" ||
    tab === "work-map:activity" ||
    tab === "work-map:bitwing"
  );
}

/**
 * Whether a side area view shows one thread, so its lock controls apply: every thread view, and
 * Work while a tab that follows a thread is selected or a lock already holds it.
 */
export function viewFollowsThread(
  view: string,
  workTab: WorkTab,
  locked: ScopedThreadRef | null,
): boolean {
  if (isThreadViewId(view)) return true;
  return view === "work-map" && (workTabFollowsThread(workTab) || locked !== null);
}

/** The thread the side area's thread views show: the locked one, else the selected one. */
export function resolveSideAreaThread(
  locked: ScopedThreadRef | null,
  selected: ScopedThreadRef | null,
): ScopedThreadRef | null {
  return locked ?? selected;
}

/**
 * The parts of the conversation's details card, each moved into the view that holds it: the
 * workspace, branch and changes into Work's Environments tab, related threads into its Activity
 * tab, and the rest into Context.
 */
export const DETAILS_PARTS = ["environment", "lineage", "context"] as const;
export type DetailsPart = (typeof DETAILS_PARTS)[number];

/** The hosts that can show a part of the details card. */
export type DetailsHostKind = "tile" | "panel";

/** A host showing a view that holds a details part, and the element that part can move into. */
export interface DetailsDestination<Element> {
  readonly threadRef: ScopedThreadRef;
  readonly element: Element;
  readonly part: DetailsPart;
  readonly host: DetailsHostKind;
}

export type DetailsDestinations<Element> = {
  readonly [Part in DetailsPart]?: DetailsDestination<Element>;
};

/**
 * Where each part of `thread`'s details card renders: the first host showing that part for the
 * thread. Every conversation on screen resolves its own, so a focused thread tile leaves the other
 * threads' parts in place. `hosts` is in priority order; other hosts point to it.
 */
export function resolveDetailsDestinations<Element>(
  hosts: ReadonlyArray<DetailsDestination<Element>>,
  thread: ScopedThreadRef | null,
): DetailsDestinations<Element> {
  const destinations: { [Part in DetailsPart]?: DetailsDestination<Element> } = {};
  for (const host of hosts) {
    if (sameThread(host.threadRef, thread)) destinations[host.part] ??= host;
  }
  return destinations;
}

export type LockedThreadState =
  | { readonly kind: "named"; readonly title: string; readonly archived: boolean }
  | { readonly kind: "deleted" }
  | { readonly kind: "loading" };

/** What the side area says about its locked thread, from its shell or else its own detail read. */
export function describeLockedThread(input: {
  readonly shellTitle: string | null;
  readonly detail: {
    readonly status: string;
    readonly title: string | null;
    readonly archived: boolean;
  } | null;
}): LockedThreadState {
  if (input.shellTitle !== null) return { kind: "named", title: input.shellTitle, archived: false };
  if (input.detail?.status === "deleted") return { kind: "deleted" };
  if (input.detail?.title) {
    return { kind: "named", title: input.detail.title, archived: input.detail.archived };
  }
  return { kind: "loading" };
}
