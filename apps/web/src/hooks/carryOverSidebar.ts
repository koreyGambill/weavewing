import { SidebarGroupBy } from "@weave/client-runtime/state/sidebar-grouping";
import {
  FIXED_THREAD_ROW_ITEMS,
  resolveThreadRowPlacement,
  THREAD_ROW_ITEMS,
} from "@weave/client-runtime/state/sidebar-row-items";
import { type ClientSettings, SidebarList, SidebarSavedViews } from "@weave/contracts/settings";
import * as Schema from "effect/Schema";

import {
  DEFAULT_SIDEBAR_LIST,
  SIDEBAR_FIELDS,
  type SidebarFieldId,
} from "../components/sidebar/sidebarFields";
import {
  isDefaultSidebarRowLayout,
  sidebarRowDetailsLineEnabled,
} from "../components/sidebar/sidebarRowItems";
import { SidebarThreadGroups } from "../components/sidebar/sidebarThreadGroups.logic";
import { getLocalStorageItem } from "./useLocalStorage";

export const LEGACY_THREAD_GROUPS_KEY = "weave:sidebar:thread-groups:v1";
const GROUP_BY_KEY = "weave:sidebar:group-by";
const DENSE_ROWS_KEY = "weave:sidebar:dense-rows";
const ORDER_KEY = "weave:sidebar:thread-order";
const NUMBERS_KEY = "weave:sidebar:thread-numbers";
const Ids = Schema.Array(Schema.String);

function kept<T, E>(key: string, schema: Schema.Codec<T, E>): T | undefined {
  try {
    return getLocalStorageItem(key, schema) ?? undefined;
  } catch {
    // An unreadable old choice must not block loading the settings.
    return undefined;
  }
}

/** The list a user of the older sidebar switches had; undefined if they never changed one. */
function listFromOlderSwitches(
  settings: ClientSettings,
  handOrdered: boolean,
): SidebarList | undefined {
  const group = kept(GROUP_BY_KEY, SidebarGroupBy);
  const order = kept(ORDER_KEY, Schema.Literals(["recency", "fixed"]));
  const numbers = kept(NUMBERS_KEY, Schema.Boolean);
  // Wrapped titles always won over dense rows.
  const dense =
    !settings.sidebarThreadTitleWrap &&
    (settings.sidebarThreadDenseRows ?? kept(DENSE_ROWS_KEY, Schema.Boolean) ?? false);
  const customized =
    group !== undefined ||
    order !== undefined ||
    numbers !== undefined ||
    !isDefaultSidebarRowLayout(settings) ||
    settings.boringSidebarEnabled ||
    dense ||
    settings.sidebarThreadSmallText ||
    settings.sidebarThreadTitleWrap ||
    settings.sidebarThreadHideLabels;
  // Fixed was the old default, so dragging threads into an order saved no choice of it.
  if (!customized) return handOrdered ? { ...DEFAULT_SIDEBAR_LIST, order: "fixed" } : undefined;

  const list = group ?? (settings.boringSidebarEnabled ? "project" : "named");
  const density = dense ? "compact" : "detailed";
  const detailsLine = sidebarRowDetailsLineEnabled(settings);
  const items = Object.fromEntries(
    [...FIXED_THREAD_ROW_ITEMS, ...THREAD_ROW_ITEMS].map((item) => {
      const placement = resolveThreadRowPlacement(settings.sidebarRowItems, item);
      return [item.id, placement === "title" || (placement === "details" && detailsLine)];
    }),
  );
  const shown: { readonly [Id in SidebarFieldId]?: boolean | undefined } = {
    need: items.waiting,
    time: items.activityTime,
    project: items.project,
    branch: items.branch,
    pullRequests: items.pullRequests,
    changes: items.changes,
    agents: items.agents,
    provider: items.provider,
    machine: items.machine,
    terminal: items.terminal,
    automation: items.automation,
    labels: !settings.sidebarThreadHideLabels,
    numbers: numbers ?? false,
    wrap: settings.sidebarThreadTitleWrap,
    small: settings.sidebarThreadSmallText,
  };
  const changes = Object.fromEntries(
    SIDEBAR_FIELDS.flatMap((field) => {
      const value = shown[field.id];
      return value === undefined || value === field[density] ? [] : [[field.id, value]];
    }),
  );
  return {
    group: list === "named" ? "none" : list,
    // Only these two showed the user's folders.
    folders: list === "named" || list === "project",
    density,
    order: order ?? "fixed",
    newThreads: "bottom",
    changes: { compact: {}, detailed: {}, [density]: changes },
  };
}

/** Fills the sidebar settings a client has never saved from browser storage and older switches. */
export function carryOverSidebar(settings: ClientSettings): ClientSettings {
  const groups =
    kept("weave:sidebar:group-presentation:v1", SidebarThreadGroups) ??
    kept(LEGACY_THREAD_GROUPS_KEY, SidebarThreadGroups);
  const carried = {
    sidebarList:
      settings.sidebarList ??
      kept("weave:sidebar:list", SidebarList) ??
      listFromOlderSwitches(settings, (groups?.fixedUngroupedOrder.length ?? 0) > 0),
    sidebarSavedViews:
      settings.sidebarSavedViews ?? kept("weave:sidebar:saved-views", SidebarSavedViews),
    sidebarThreadOrder: settings.sidebarThreadOrder ?? groups?.fixedUngroupedOrder,
    sidebarArcOrder: settings.sidebarArcOrder ?? kept("weave:sidebar:arc-order", Ids),
    sidebarClosedArcs:
      settings.sidebarClosedArcs ??
      kept("weave:sidebar:arcs-collapsed", Ids) ??
      groups?.groups.filter(({ collapsed }) => collapsed).map(({ id }) => id),
    sidebarArcHomes:
      settings.sidebarArcHomes ??
      kept("weave:sidebar:arc-choices", Schema.Record(Schema.String, Schema.String)),
  };
  const found = Object.entries(carried).filter(([, value]) => value !== undefined);
  return { ...settings, ...Object.fromEntries(found) };
}
