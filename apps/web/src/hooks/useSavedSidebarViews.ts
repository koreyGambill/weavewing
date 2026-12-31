import type {
  SidebarFilters,
  SidebarList,
  SidebarSavedFilters,
  SidebarSavedViews,
  SidebarViewContent,
} from "@weave/contracts/settings";

import { SIDEBAR_FIELDS } from "../components/sidebar/sidebarFields";
import { filterChoicesOf } from "@weave/client-runtime/state/sidebar-filters";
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

const filtersSignature = (filters: SidebarFilters) => {
  const { only, hide } = filterChoicesOf(filters);
  return JSON.stringify([
    [only, hide].map(({ project, computer, provider, label, arc }) =>
      [project, computer, provider, label, arc].map((ids) => ids.toSorted()),
    ),
    filters.automation,
    filters.remoteSubagents,
  ]);
};

const viewSignature = (view: SidebarViewContent) => {
  const { group, folders, density, order, fields, labelHeadings = [] } = view;
  const threadsByRecency = order === "fixed" && view.threadsByRecency === true;
  return JSON.stringify([
    group,
    folders,
    density,
    order,
    threadsByRecency,
    SIDEBAR_FIELDS.map((field) => fields[field.id] ?? field[density]),
    group === "label" ? labelHeadings : [],
  ]);
};

const setViews = (change: (current: SidebarSavedViews) => SidebarSavedViews) =>
  updateSidebarSetting("sidebarSavedViews", (current) => change(current ?? NONE));

export function useSavedSidebarViews(input: {
  readonly list: SidebarList;
  readonly onApply: (content: SidebarViewContent) => void;
}) {
  const { list, onApply } = input;
  return savedCopies<SidebarViewContent>({
    saved: useClientSettings((settings) => settings.sidebarSavedViews) ?? NONE,
    setSaved: setViews,
    now: {
      group: list.group,
      folders: list.folders,
      density: list.density,
      order: list.order,
      threadsByRecency: list.threadsByRecency === true,
      labelHeadings: list.labelHeadings,
      fields: list.changes[list.density],
    },
    signature: viewSignature,
    onApply,
  });
}

const setFilters = (change: (current: SidebarSavedFilters) => SidebarSavedFilters) =>
  updateSidebarSetting("sidebarSavedFilters", (current) => change(current ?? NONE));

/** Lets go of the saved filter last applied, so later choices are not taken for changes to it. */
export const leaveSavedSidebarFilter = () =>
  setFilters((current) => ({ ...current, appliedId: null }));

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
