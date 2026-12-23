import type {
  SidebarFilters,
  SidebarList,
  SidebarSavedFilters,
  SidebarSavedViews,
  SidebarViewContent,
} from "@weave/contracts/settings";

import { SIDEBAR_FIELDS } from "../components/sidebar/sidebarFields";
import { randomUUID } from "../lib/utils";
import { useClientSettings } from "./useSettings";
import { updateSidebarSetting } from "./useSidebarList";

export const NO_SIDEBAR_FILTERS: SidebarFilters = {
  projects: [],
  computers: [],
  automation: "show",
  remoteSubagents: "hide",
  label: null,
  arc: null,
};

interface Copies<Content> {
  readonly views: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly content: Content;
  }>;
  /** The copy last applied, which later changes are measured against. */
  readonly appliedId: string | null;
}
const NONE = { views: [], appliedId: null };

/** Named copies of what the user chose. Nothing changes one but the user. */
function savedCopies<Content>(input: {
  readonly saved: Copies<Content>;
  readonly setSaved: (change: (current: Copies<Content>) => Copies<Content>) => void;
  readonly now: Content;
  readonly signature: (content: Content) => string;
  readonly onApply: (content: Content) => void;
}) {
  const { now, setSaved, signature } = input;
  const { views, appliedId } = input.saved;
  const applied = views.find(({ id }) => id === appliedId) ?? null;
  return {
    views: views.map(({ id, name }) => ({ id, name })),
    applied: applied && { id: applied.id, name: applied.name },
    changed: applied !== null && signature(applied.content) !== signature(now),
    apply: (id: string) => {
      const view = views.find((candidate) => candidate.id === id);
      if (!view) return;
      setSaved((current) => ({ ...current, appliedId: id }));
      input.onApply(view.content);
    },
    /** Leaves the copy last applied, so changes are no longer measured against it. */
    leave: () => setSaved((current) => ({ ...current, appliedId: null })),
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
export type SavedCopies = ReturnType<typeof savedCopies>;

const filtersSignature = (filters: SidebarFilters) =>
  JSON.stringify([
    filters.projects.toSorted(),
    filters.computers.toSorted(),
    filters.automation,
    filters.remoteSubagents,
    filters.label,
    filters.arc,
  ]);

const viewSignature = ({ group, folders, density, order, fields, filters }: SidebarViewContent) =>
  JSON.stringify([
    group,
    folders,
    density,
    order,
    SIDEBAR_FIELDS.map((field) => fields[field.id] ?? field[density]),
    filtersSignature(filters),
  ]);

const setViews = (change: (current: SidebarSavedViews) => SidebarSavedViews) =>
  updateSidebarSetting("sidebarSavedViews", (current) => change(current ?? NONE));

export function useSavedSidebarViews(input: {
  readonly list: SidebarList;
  readonly filters: SidebarFilters;
  readonly onApply: (content: SidebarViewContent) => void;
}) {
  const { list, filters, onApply } = input;
  return savedCopies<SidebarViewContent>({
    saved: useClientSettings((settings) => settings.sidebarSavedViews) ?? NONE,
    setSaved: setViews,
    now: {
      group: list.group,
      folders: list.folders,
      density: list.density,
      order: list.order,
      fields: list.changes[list.density],
      filters,
    },
    signature: viewSignature,
    onApply,
  });
}

const setFilters = (change: (current: SidebarSavedFilters) => SidebarSavedFilters) =>
  updateSidebarSetting("sidebarSavedFilters", (current) => change(current ?? NONE));

export function useSavedSidebarFilters(input: {
  readonly filters: SidebarFilters;
  readonly onApply: (filters: SidebarFilters) => void;
}) {
  return savedCopies<SidebarFilters>({
    saved: useClientSettings((settings) => settings.sidebarSavedFilters) ?? NONE,
    setSaved: setFilters,
    now: input.filters,
    signature: filtersSignature,
    onApply: input.onApply,
  });
}
