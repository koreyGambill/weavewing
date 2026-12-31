import { createContext, type ReactNode, use } from "react";

import {
  NO_FILTER_VALUES,
  type SidebarFilterChoices,
  type SidebarFilterKindId,
  sidebarFilterMode,
  type SidebarFilterMode,
} from "@weave/client-runtime/state/sidebar-filters";

type ToggleSidebarFilter = (
  kind: SidebarFilterKindId,
  id: string,
  mode: SidebarFilterMode,
  /** What was pressed. Its row keeps its place on screen while the list changes around it. */
  from?: Element | null,
) => void;

const SidebarFilterContext = createContext<{
  readonly choices: SidebarFilterChoices;
  readonly toggleSidebarFilter: ToggleSidebarFilter;
}>({
  choices: { only: NO_FILTER_VALUES, hide: NO_FILTER_VALUES },
  toggleSidebarFilter: () => undefined,
});

export function SidebarFilterProvider(props: {
  readonly choices: SidebarFilterChoices;
  readonly toggleSidebarFilter: ToggleSidebarFilter;
  readonly children: ReactNode;
}) {
  const { toggleSidebarFilter } = props;
  // The list works its choices out again on each render, and every row reads them here.
  const signature = JSON.stringify(props.choices);
  return (
    <FilterChoices signature={signature} toggleSidebarFilter={toggleSidebarFilter}>
      {props.children}
    </FilterChoices>
  );
}

function FilterChoices(props: {
  readonly signature: string;
  readonly toggleSidebarFilter: ToggleSidebarFilter;
  readonly children: ReactNode;
}) {
  const { signature, toggleSidebarFilter } = props;
  const choices = JSON.parse(signature) as SidebarFilterChoices;
  return (
    <SidebarFilterContext value={{ choices, toggleSidebarFilter }}>
      {props.children}
    </SidebarFilterContext>
  );
}

/** How the list is filtered by one value, and what a press on its symbol does. */
export function useSidebarFilter(kind: SidebarFilterKindId, id: string) {
  const { choices, toggleSidebarFilter } = use(SidebarFilterContext);
  return {
    mode: sidebarFilterMode(choices, kind, id),
    toggle: (mode: SidebarFilterMode, from?: Element | null) =>
      toggleSidebarFilter(kind, id, mode, from),
  };
}
