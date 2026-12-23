import type { SidebarList, SidebarSavedViews, SidebarViewContent } from "@weave/contracts/settings";

import { SIDEBAR_FIELDS } from "../components/sidebar/sidebarFields";
import { randomUUID } from "../lib/utils";
import { useClientSettings } from "./useSettings";
import { updateSidebarSetting } from "./useSidebarList";

export type SidebarFilters = SidebarViewContent["filters"];

const NO_VIEWS: SidebarSavedViews = { views: [], appliedId: null };

const setSaved = (change: (current: SidebarSavedViews) => SidebarSavedViews) =>
  updateSidebarSetting("sidebarSavedViews", (current) => change(current ?? NO_VIEWS));

const contentOf = (list: SidebarList, filters: SidebarFilters): SidebarViewContent => ({
  group: list.group,
  folders: list.folders,
  density: list.density,
  order: list.order,
  fields: list.changes[list.density],
  filters,
});

const signature = ({ group, folders, density, order, fields, filters }: SidebarViewContent) =>
  JSON.stringify([
    group,
    folders,
    density,
    order,
    SIDEBAR_FIELDS.map((field) => fields[field.id] ?? field[density]),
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
  readonly onApply: (content: SidebarViewContent) => void;
}) {
  const { views, appliedId } =
    useClientSettings((settings) => settings.sidebarSavedViews) ?? NO_VIEWS;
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
