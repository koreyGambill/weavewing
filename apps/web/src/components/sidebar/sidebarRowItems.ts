import { THREAD_ROW_ITEMS } from "@t3tools/client-runtime/state/thread-row-items";
import type { ClientSettings } from "@t3tools/contracts";

export const SIDEBAR_ROW_PLACEMENTS = [
  { id: "title", label: "Title line" },
  { id: "details", label: "Details line" },
  { id: "hidden", label: "Hidden" },
] as const;

export type SidebarRowPlacement = (typeof SIDEBAR_ROW_PLACEMENTS)[number]["id"];

// Ids are stored in client settings, so never rename one.
export const SIDEBAR_ROW_ITEMS = [
  { id: "pullRequests", label: "Pull requests", defaultPlacement: "details" },
  { id: "agents", label: "Agents working", defaultPlacement: "details" },
  { id: "changes", label: "Changes", defaultPlacement: "details" },
  { id: "branch", label: "Branch and worktree", defaultPlacement: "details" },
  { id: "terminal", label: "Running terminals", defaultPlacement: "title" },
  { id: "provider", label: "Provider", defaultPlacement: "title" },
  { id: "machine", label: "Machine", defaultPlacement: "title" },
  { id: "automation", label: "Automation", defaultPlacement: "title" },
  { id: "waiting", label: "Waiting on you", defaultPlacement: "title" },
] as const satisfies ReadonlyArray<{
  id: string;
  label: string;
  defaultPlacement: SidebarRowPlacement;
}>;

export const SIDEBAR_FIXED_ROW_ITEMS = [
  { id: "glyph", label: THREAD_ROW_ITEMS.glyph.label, defaultPlacement: "title" },
  { id: "project", label: THREAD_ROW_ITEMS.project.label, defaultPlacement: "title" },
  { id: "activityTime", label: THREAD_ROW_ITEMS.activityTime.label, defaultPlacement: "title" },
] as const;

type SidebarFixedRowItem = (typeof SIDEBAR_FIXED_ROW_ITEMS)[number];

export type SidebarRowItem = (typeof SIDEBAR_ROW_ITEMS)[number];
export type SidebarRowItemId = SidebarRowItem["id"];

type SidebarRowSettings = Pick<
  ClientSettings,
  "sidebarRowItems" | "sidebarRowItemOrder" | "sidebarRowDetailsLine" | "boringSidebarMultilineRows"
>;

export interface SidebarRowLayout {
  /** Items on the title line, in the chosen order. */
  readonly title: ReadonlyArray<SidebarRowItemId>;
  /** Items on the details line, in the chosen order; empty while the details line is off. */
  readonly details: ReadonlyArray<SidebarRowItemId>;
}

const PLACEMENT_IDS = new Set<string>(SIDEBAR_ROW_PLACEMENTS.map((placement) => placement.id));
const ITEM_BY_ID = new Map<string, SidebarRowItem>(
  SIDEBAR_ROW_ITEMS.map((item) => [item.id, item]),
);

export function sidebarRowDetailsLineEnabled(settings: SidebarRowSettings): boolean {
  return settings.sidebarRowDetailsLine ?? settings.boringSidebarMultilineRows;
}

export function resolveSidebarRowPlacement(
  settings: Pick<ClientSettings, "sidebarRowItems">,
  item: SidebarRowItem | SidebarFixedRowItem,
): SidebarRowPlacement {
  const stored = settings.sidebarRowItems[item.id];
  return stored !== undefined && PLACEMENT_IDS.has(stored)
    ? (stored as SidebarRowPlacement)
    : item.defaultPlacement;
}

/** Every item in the chosen order: stored ids first, then items the order does not name yet. */
export function orderedSidebarRowItems(
  settings: Pick<ClientSettings, "sidebarRowItemOrder">,
): ReadonlyArray<SidebarRowItem> {
  const ordered: SidebarRowItem[] = [];
  const seen = new Set<string>();
  for (const id of settings.sidebarRowItemOrder) {
    const item = ITEM_BY_ID.get(id);
    if (item === undefined || seen.has(id)) continue;
    seen.add(id);
    ordered.push(item);
  }
  for (const item of SIDEBAR_ROW_ITEMS) {
    if (!seen.has(item.id)) ordered.push(item);
  }
  return ordered;
}

export function resolveSidebarRowLayout(settings: SidebarRowSettings): SidebarRowLayout {
  const detailsLine = sidebarRowDetailsLineEnabled(settings);
  const title: SidebarRowItemId[] = [];
  const details: SidebarRowItemId[] = [];
  for (const item of orderedSidebarRowItems(settings)) {
    const placement = resolveSidebarRowPlacement(settings, item);
    if (placement === "title") title.push(item.id);
    else if (placement === "details" && detailsLine) details.push(item.id);
  }
  return { title, details };
}

/** Stores only placements that differ from the default, so a later default change reaches everyone else. */
export function setSidebarRowPlacement(
  settings: Pick<ClientSettings, "sidebarRowItems">,
  item: SidebarRowItem | SidebarFixedRowItem,
  placement: SidebarRowPlacement,
): ClientSettings["sidebarRowItems"] {
  const { [item.id]: _previous, ...rest } = settings.sidebarRowItems;
  return placement === item.defaultPlacement ? rest : { ...rest, [item.id]: placement };
}

/** Moves one item by `steps` places, clamped to the list's ends. */
export function moveSidebarRowItem(
  settings: Pick<ClientSettings, "sidebarRowItemOrder">,
  id: SidebarRowItemId,
  steps: number,
): ClientSettings["sidebarRowItemOrder"] {
  const ids: string[] = orderedSidebarRowItems(settings).map((item) => item.id);
  const from = ids.indexOf(id);
  const to = Math.min(Math.max(from + steps, 0), ids.length - 1);
  ids.splice(from, 1);
  ids.splice(to, 0, id);
  const isDefault = ids.every((itemId, position) => SIDEBAR_ROW_ITEMS[position]?.id === itemId);
  return isDefault ? [] : ids;
}

export function isDefaultSidebarRowLayout(settings: SidebarRowSettings): boolean {
  return (
    settings.sidebarRowDetailsLine === null &&
    [...SIDEBAR_ROW_ITEMS, ...SIDEBAR_FIXED_ROW_ITEMS].every(
      (item) => resolveSidebarRowPlacement(settings, item) === item.defaultPlacement,
    ) &&
    orderedSidebarRowItems(settings).every((item, index) => SIDEBAR_ROW_ITEMS[index] === item)
  );
}

export const RESET_SIDEBAR_ROW_LAYOUT = {
  sidebarRowDetailsLine: null,
  sidebarRowItems: {},
  sidebarRowItemOrder: [],
} satisfies Partial<ClientSettings>;
