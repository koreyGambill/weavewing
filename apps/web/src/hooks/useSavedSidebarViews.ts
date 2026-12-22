import * as Schema from "effect/Schema";

import {
  SidebarAutomationThreadFilter,
  SidebarRemoteSubagentFilter,
} from "../components/Sidebar.logic";
import { randomUUID } from "../lib/utils";
import { useLocalStorage } from "./useLocalStorage";
import { SIDEBAR_FIELDS, type SidebarList, SidebarListGroup } from "./useSidebarList";

const SidebarFilters = Schema.Struct({
  projects: Schema.Array(Schema.String),
  computers: Schema.Array(Schema.String),
  automation: SidebarAutomationThreadFilter,
  remoteSubagents: SidebarRemoteSubagentFilter,
  label: Schema.NullOr(Schema.String),
  arc: Schema.NullOr(Schema.String),
});
export type SidebarFilters = typeof SidebarFilters.Type;

/** What a view remembers. The hand order, and where it puts new threads, belong to every view. */
const ViewContent = Schema.Struct({
  group: SidebarListGroup,
  density: Schema.Literals(["compact", "detailed"]),
  order: Schema.Literals(["recency", "fixed"]),
  /** Changes from the density's own defaults. */
  fields: Schema.Record(Schema.String, Schema.Boolean),
  filters: SidebarFilters,
});
type ViewContent = typeof ViewContent.Type;

const SavedViews = Schema.Struct({
  views: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, content: ViewContent }),
  ),
  /** The view last applied, which later changes are measured against. */
  appliedId: Schema.NullOr(Schema.String),
});
const NO_VIEWS: typeof SavedViews.Type = { views: [], appliedId: null };

const contentOf = (list: SidebarList, filters: SidebarFilters): ViewContent => ({
  group: list.group,
  density: list.density,
  order: list.order,
  fields: list.changes[list.density],
  filters,
});

const signature = ({ group, density, order, fields, filters }: ViewContent) =>
  JSON.stringify([
    group,
    density,
    order,
    SIDEBAR_FIELDS.map(({ id }) => fields[id] ?? null),
    filters.projects.toSorted(),
    filters.computers.toSorted(),
    filters.automation,
    filters.remoteSubagents,
    filters.label,
    filters.arc,
  ]);

/** Named copies of the list's choices, fields and filters. Nothing changes one but the user. */
export function useSavedSidebarViews(input: {
  readonly list: SidebarList;
  readonly filters: SidebarFilters;
  readonly onApply: (content: ViewContent) => void;
}) {
  const [{ views, appliedId }, setSaved] = useLocalStorage(
    "weave:sidebar:saved-views",
    NO_VIEWS,
    SavedViews,
  );
  const now = contentOf(input.list, input.filters);
  const applied = views.find(({ id }) => id === appliedId) ?? null;
  return {
    views,
    applied,
    changed: applied !== null && signature(applied.content) !== signature(now),
    apply: (id: string) => {
      const view = views.find((candidate) => candidate.id === id);
      if (!view) return;
      setSaved((current) => ({ ...current, appliedId: id }));
      input.onApply(view.content);
    },
    save: (name: string) => {
      const id = randomUUID();
      setSaved((current) => ({
        views: [...current.views, { id, name, content: now }],
        appliedId: id,
      }));
    },
    update: () =>
      setSaved((current) => ({
        ...current,
        views: current.views.map((view) =>
          view.id === current.appliedId ? { ...view, content: now } : view,
        ),
      })),
    rename: (id: string, name: string) =>
      setSaved((current) => ({
        ...current,
        views: current.views.map((view) => (view.id === id ? { ...view, name } : view)),
      })),
    remove: (id: string) =>
      setSaved((current) => ({
        views: current.views.filter((view) => view.id !== id),
        appliedId: current.appliedId === id ? null : current.appliedId,
      })),
  };
}
