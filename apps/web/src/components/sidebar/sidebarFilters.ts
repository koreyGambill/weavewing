import type { SidebarFilters } from "@weave/contracts/settings";
import * as Schema from "effect/Schema";

import { isMacPlatform } from "~/lib/utils";

export type SidebarFilterMode = "only" | "hide";
export type SidebarFilterKindId = "project" | "computer" | "provider" | "label" | "arc";

/** Computer values that stand for the machine the app runs on, and for every other one. */
export const THIS_COMPUTER = "this-computer";
export const OTHER_COMPUTERS = "other-computers";
export const COMPUTER_LOCALITIES: readonly string[] = [THIS_COMPUTER, OTHER_COMPUTERS];

type FilterValues = Readonly<Record<SidebarFilterKindId, readonly string[]>>;
/** The values the list is held to, and those it leaves out. A value is in one of them at most. */
export interface SidebarFilterChoices {
  readonly only: FilterValues;
  readonly hide: FilterValues;
}

export const NO_FILTER_VALUES: FilterValues = {
  project: [],
  computer: [],
  provider: [],
  label: [],
  arc: [],
};

const Ids = Schema.Array(Schema.String);
/** Labels and arcs were stored as one name or null before several could be on. */
export const StoredFilterIds = Schema.Union([Schema.NullOr(Schema.String), Ids]);
export const storedFilterIds = (stored: typeof StoredFilterIds.Type): readonly string[] =>
  stored === null ? [] : typeof stored === "string" ? [stored] : stored;

export const HiddenFilterValues = Schema.Struct({
  project: Ids,
  computer: Ids,
  provider: Ids,
  label: Ids,
});
export const NOTHING_HIDDEN: typeof HiddenFilterValues.Type = {
  project: [],
  computer: [],
  provider: [],
  label: [],
};

/** What a press on a value asks for: only it, or with Ctrl (Cmd on a Mac) everything but it. */
export const pressedFilterMode = (
  event: Pick<MouseEvent, "ctrlKey" | "metaKey">,
): SidebarFilterMode =>
  (isMacPlatform(navigator.platform) ? event.metaKey : event.ctrlKey) ? "hide" : "only";

export const sidebarFilterMode = (
  { only, hide }: SidebarFilterChoices,
  kind: SidebarFilterKindId,
  id: string,
): SidebarFilterMode | null =>
  hide[kind].includes(id) ? "hide" : only[kind].includes(id) ? "only" : null;

/** Turns a value on in a mode, or off where it is in that mode already. Arcs are never left out. */
export function toggleFilterChoice(
  choices: SidebarFilterChoices,
  kind: SidebarFilterKindId,
  id: string,
  asked: SidebarFilterMode,
): SidebarFilterChoices {
  const mode = kind === "arc" ? "only" : asked;
  const isOn = sidebarFilterMode(choices, kind, id) === mode;
  const values = (each: SidebarFilterMode) => {
    const others = choices[each][kind].filter((candidate) => candidate !== id);
    return { ...choices[each], [kind]: !isOn && each === mode ? [...others, id] : others };
  };
  return { only: values("only"), hide: values("hide") };
}

/** Whether something with these values of one kind passes. Leaving a value out wins. */
export const passesFilter = (
  only: readonly string[],
  hide: readonly string[],
  values: readonly string[],
) =>
  !values.some((value) => hide.includes(value)) &&
  (only.length === 0 || values.some((value) => only.includes(value)));

/** The values a computer is filtered by: itself, and where it is while that is known. */
export const computerFilterValues = (environmentId: string, onThisComputer: boolean | null) =>
  onThisComputer === null
    ? [environmentId]
    : [environmentId, onThisComputer ? THIS_COMPUTER : OTHER_COMPUTERS];

/** Saved filters from before several labels, providers and values to leave out existed lack those. */
export const filterChoicesOf = (filters: SidebarFilters): SidebarFilterChoices => ({
  only: {
    project: filters.projects,
    computer: filters.computers,
    provider: filters.providers ?? [],
    label: filters.labels ?? storedFilterIds(filters.label),
    arc: filters.arcs ?? storedFilterIds(filters.arc),
  },
  hide: { ...NO_FILTER_VALUES, ...filters.hidden },
});

const single = (ids: readonly string[]) => (ids.length === 1 ? ids[0]! : null);

export const filtersOf = (
  { only, hide }: SidebarFilterChoices,
  show: Pick<SidebarFilters, "automation" | "remoteSubagents">,
): SidebarFilters => ({
  ...show,
  projects: only.project,
  computers: only.computer,
  providers: only.provider,
  labels: only.label,
  arcs: only.arc,
  // Read by versions that know one label and one arc.
  label: single(only.label),
  arc: single(only.arc),
  hidden: {
    project: hide.project,
    computer: hide.computer,
    provider: hide.provider,
    label: hide.label,
  },
});
