import { SidebarGroupBy } from "@weave/client-runtime/state/sidebar-grouping";
import {
  resolveThreadRowPlacement,
  THREAD_ROW_ITEMS,
  FIXED_THREAD_ROW_ITEMS,
} from "@weave/client-runtime/state/sidebar-row-items";
import type { ClientSettings } from "@weave/contracts";
import * as Schema from "effect/Schema";

import {
  isDefaultSidebarRowLayout,
  sidebarRowDetailsLineEnabled,
} from "../components/sidebar/sidebarRowItems";
import { useLocalStorage } from "./useLocalStorage";
import { useClientSettings } from "./useSettings";

export const SidebarListGroup = Schema.Literals(["arcs", ...SidebarGroupBy.literals]);
export type SidebarListGroup = typeof SidebarListGroup.Type;
export type SidebarDensity = "compact" | "detailed";

/** Every field a row or heading can show, with the density that shows it from the start. */
export const SIDEBAR_FIELDS = [
  { id: "need", label: "What it needs", part: "Row", compact: true, detailed: true },
  { id: "time", label: "Time", part: "Row", compact: true, detailed: true },
  { id: "wrap", label: "Wrap titles", part: "Row", compact: false, detailed: false },
  { id: "small", label: "Smaller titles", part: "Row", compact: false, detailed: false },
  { id: "numbers", label: "Numbers", part: "Row", compact: false, detailed: false },
  { id: "project", label: "Project", part: "Details", compact: false, detailed: true },
  { id: "branch", label: "Branch", part: "Details", compact: false, detailed: true },
  { id: "pullRequests", label: "Pull requests", part: "Details", compact: false, detailed: true },
  { id: "arc", label: "Arc", part: "Details", compact: false, detailed: true },
  { id: "changes", label: "Changes", part: "Details", compact: false, detailed: false },
  { id: "agents", label: "Agents", part: "Details", compact: false, detailed: false },
  { id: "provider", label: "Provider", part: "Details", compact: false, detailed: false },
  { id: "machine", label: "Machine", part: "Details", compact: false, detailed: false },
  { id: "terminal", label: "Terminals", part: "Details", compact: false, detailed: false },
  { id: "automation", label: "Automation", part: "Details", compact: false, detailed: false },
  { id: "labels", label: "Labels", part: "Details", compact: false, detailed: false },
  { id: "summary", label: "How it is going", part: "Arcs", compact: true, detailed: true },
  { id: "symbols", label: "Symbols when closed", part: "Arcs", compact: true, detailed: true },
] as const;
export type SidebarFieldId = (typeof SIDEBAR_FIELDS)[number]["id"];
export type SidebarFields = Readonly<Record<SidebarFieldId, boolean>>;

const Changes = Schema.Record(Schema.String, Schema.Boolean);
const SidebarList = Schema.Struct({
  group: SidebarListGroup,
  density: Schema.Literals(["compact", "detailed"]),
  order: Schema.Literals(["recency", "fixed"]),
  newThreads: Schema.Literals(["top", "bottom"]),
  /** Only what the user changed, so the defaults have one source and Reset is an empty record. */
  changes: Schema.Struct({ compact: Changes, detailed: Changes }),
});
export type SidebarList = typeof SidebarList.Type;

const differing = (
  density: SidebarDensity,
  fields: { readonly [Id in SidebarFieldId]?: boolean | undefined },
) =>
  Object.fromEntries(
    SIDEBAR_FIELDS.flatMap((field) => {
      const value = fields[field.id];
      return value === undefined || value === field[density] ? [] : [[field.id, value]];
    }),
  );

const stored = <T>(key: string, schema: Schema.Codec<T, unknown>, fallback: T): T => {
  const raw = localStorage.getItem(key);
  if (raw === null) return fallback;
  const value = Schema.decodeOption(Schema.fromJsonString(schema))(raw);
  return value._tag === "Some" ? value.value : fallback;
};

const OLD_KEYS = {
  group: "weave:sidebar:group-by",
  order: "weave:sidebar:thread-order",
  numbers: "weave:sidebar:thread-numbers",
  icons: "weave:sidebar:dense-project-icons",
  rows: "weave:sidebar:row-options",
};

/** The list a user of the older views and switches had, in today's choices. */
function listFromOlderSettings(settings: ClientSettings): SidebarList {
  const customized =
    [OLD_KEYS.group, OLD_KEYS.order, OLD_KEYS.numbers, OLD_KEYS.icons].some(
      (key) => localStorage.getItem(key) !== null,
    ) ||
    !isDefaultSidebarRowLayout(settings) ||
    settings.boringSidebarEnabled ||
    settings.sidebarThreadDenseRows === true ||
    settings.sidebarThreadSmallText ||
    settings.sidebarThreadTitleWrap ||
    settings.sidebarThreadHideLabels;
  const view = settings.sidebarView ?? (customized ? "custom" : "compact");
  if (view !== "custom") {
    const density = view === "compact" ? "compact" : "detailed";
    const old = stored(OLD_KEYS.rows, Changes, {});
    const changes = differing(density, {
      ...(old.need === false ? { need: false } : {}),
      ...(old.time === false ? { time: false } : {}),
      ...(old.project ? { project: true } : {}),
      ...(old.provider ? { provider: true } : {}),
      ...(old.numbers ? { numbers: true } : {}),
      ...(old.wrapTitles ? { wrap: true } : {}),
      ...(old.smallTitles ? { small: true } : {}),
      ...(old.summary === false ? { summary: false } : {}),
      ...(old.symbols === false ? { symbols: false } : {}),
    });
    return {
      group: view === "recent" ? "none" : "arcs",
      density,
      order: view === "recent" || settings.sidebarOrder === "recency" ? "recency" : "fixed",
      newThreads: settings.sidebarOrder === "newest" ? "top" : "bottom",
      changes: { compact: {}, detailed: {}, [density]: changes },
    };
  }
  const density = settings.sidebarThreadDenseRows === true ? "compact" : "detailed";
  const detailsLine = sidebarRowDetailsLineEnabled(settings);
  const items = Object.fromEntries(
    [...FIXED_THREAD_ROW_ITEMS, ...THREAD_ROW_ITEMS].map((item) => {
      const placement = resolveThreadRowPlacement(settings.sidebarRowItems, item);
      return [item.id, placement === "title" || (placement === "details" && detailsLine)];
    }),
  );
  return {
    group: stored(
      OLD_KEYS.group,
      SidebarGroupBy,
      settings.boringSidebarEnabled ? "project" : "named",
    ),
    density,
    order: stored(OLD_KEYS.order, Schema.Literals(["recency", "fixed"]), "fixed"),
    newThreads: "bottom",
    changes: {
      compact: {},
      detailed: {},
      [density]: differing(density, {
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
        numbers: stored(OLD_KEYS.numbers, Schema.Boolean, false),
        wrap: settings.sidebarThreadTitleWrap,
        small: settings.sidebarThreadSmallText,
      }),
    },
  };
}

/** How the thread list is grouped, how dense it is, how it is ordered and what each row shows. */
export function useSidebarList() {
  const settings = useClientSettings();
  const [list, setList] = useLocalStorage(
    "weave:sidebar:list",
    listFromOlderSettings(settings),
    SidebarList,
  );
  const changes = list.changes[list.density];
  const fields = Object.fromEntries(
    SIDEBAR_FIELDS.map((field) => [field.id, changes[field.id] ?? field[list.density]]),
  ) as Record<SidebarFieldId, boolean>;
  return {
    list,
    fields: fields as SidebarFields,
    choose: (next: Partial<Omit<SidebarList, "changes">>) =>
      setList((current) => ({ ...current, ...next })),
    applyView: (view: {
      readonly group: SidebarListGroup;
      readonly density: SidebarDensity;
      readonly order: SidebarList["order"];
      readonly fields: Readonly<Record<string, boolean>>;
    }) =>
      setList((current) => ({
        ...current,
        group: view.group,
        density: view.density,
        order: view.order,
        changes: { ...current.changes, [view.density]: view.fields },
      })),
    isChanged: (id: SidebarFieldId) =>
      fields[id] !== SIDEBAR_FIELDS.find((field) => field.id === id)![list.density],
    setField: (id: SidebarFieldId, shown: boolean) =>
      setList((current) => {
        const { [id]: _, ...others } = current.changes[current.density];
        const starts = SIDEBAR_FIELDS.find((field) => field.id === id)![current.density];
        return {
          ...current,
          changes: {
            ...current.changes,
            [current.density]: shown === starts ? others : { ...others, [id]: shown },
          },
        };
      }),
    resetFields: () =>
      setList((current) => ({
        ...current,
        changes: { ...current.changes, [current.density]: {} },
      })),
  };
}
