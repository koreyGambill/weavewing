import { useProfiles } from "../../profiles/profiles";
import { MessageSquareDashedIcon, SquarePenIcon } from "lucide-react";
import {
  type ComponentProps,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { useEnvironmentIdentificationMode } from "../../hooks/useSettings";
import {
  resolveEnvironmentIdentificationLabel,
  useEnvironmentStageLabel,
} from "../SidebarStageBackdrop";
import { SidebarMenuButton } from "../ui/sidebar";
import { SidebarSearchField } from "./SidebarSearchField";
import { resolveNewThreadButtons } from "./SidebarThreadHeader.logic";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface SidebarThreadHeaderProps {
  hasProjects: boolean;
  projectScope: ReactNode;
  onNewThread: (event: ReactMouseEvent) => void;
  onNewThreadInProject: () => void;
  /** Grouping, row density and new groups. */
  viewMenu: ReactNode;
  newThreadDisabled: boolean;
  newThreadShortcutLabel: string | null | undefined;
  newThreadInProjectShortcutLabel: string | null | undefined;
  /** Where New thread starts right now, as the default-place resolver names it. */
  defaultPlaceLabel: string | null;
  /** The open thread's or draft's project; null when neither is open. */
  currentProjectLabel: string | null;
  searchInputRef: RefObject<HTMLInputElement | null>;
  searchQuery: string;
  onSearchQueryChange: (value: string) => void;
  onSearchKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => void;
  isSearching: boolean;
  searchResultCount: number;
  activeSearchResultIndex: number;
  onClearSearch: () => void;
}

export function SidebarThreadHeader({
  hasProjects,
  projectScope,
  onNewThread,
  onNewThreadInProject,
  viewMenu,
  newThreadDisabled,
  newThreadShortcutLabel,
  newThreadInProjectShortcutLabel,
  defaultPlaceLabel,
  currentProjectLabel,
  searchInputRef,
  searchQuery,
  onSearchQueryChange,
  onSearchKeyDown,
  isSearching,
  searchResultCount,
  activeSearchResultIndex,
  onClearSearch,
}: SidebarThreadHeaderProps) {
  const listName = useProfiles().open?.name ?? "Threads";
  const stage = useEnvironmentStageLabel();
  const mode = useEnvironmentIdentificationMode();
  const stageLabel = mode === "pill" ? resolveEnvironmentIdentificationLabel(stage) : null;
  const resultsVisible = isSearching && searchResultCount > 0;
  // Shrinking results can remove the active option; never leave aria-activedescendant pointing at it.
  const activeResultExists = resultsVisible && activeSearchResultIndex < searchResultCount;
  const buttons = resolveNewThreadButtons({
    defaultPlaceLabel,
    currentProjectLabel,
    newThreadShortcut: newThreadShortcutLabel,
    newThreadInProjectShortcut: newThreadInProjectShortcutLabel,
  });

  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center">
        <h2 className="h-7 min-w-0 flex-1 truncate pl-2 text-lg leading-7 font-semibold tracking-tight text-sidebar-muted-foreground">
          {stageLabel ? `${listName} (${stageLabel})` : listName}
        </h2>
        <div className="flex shrink-0 items-center">
          <SidebarHeaderIconButton
            label={buttons.defaultPlace.label}
            tooltip={buttons.defaultPlace.tooltip}
            disabled={newThreadDisabled}
            onClick={onNewThread}
          >
            <MessageSquareDashedIcon />
          </SidebarHeaderIconButton>
          <SidebarHeaderIconButton
            label={buttons.currentProject.label}
            tooltip={buttons.currentProject.tooltip}
            disabled={newThreadDisabled}
            onClick={onNewThreadInProject}
          >
            <SquarePenIcon />
          </SidebarHeaderIconButton>
        </div>
      </div>
      <div className="@container/thread-header flex items-center gap-1">
        <SidebarSearchField
          inputRef={searchInputRef}
          // In the narrowest sidebar the placeholder needs the icon's room to read "Search" whole.
          className="@max-[10rem]/thread-header:[&>svg:first-child]:hidden"
          value={searchQuery}
          onValueChange={onSearchQueryChange}
          onKeyDown={onSearchKeyDown}
          aria-label="Search threads"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={resultsVisible}
          aria-controls={resultsVisible ? "sidebar-thread-search-results" : undefined}
          aria-activedescendant={
            activeResultExists
              ? `sidebar-thread-search-result-${activeSearchResultIndex}`
              : undefined
          }
          onClear={onClearSearch}
          clearLabel="Clear thread search"
        />
        {hasProjects ? projectScope : null}
        {hasProjects ? viewMenu : null}
      </div>
    </div>
  );
}

export function SidebarHeaderIconButton({
  label,
  tooltip = label,
  active = false,
  children,
  ...rest
}: {
  label: string;
  tooltip?: ReactNode;
  /** Its panel is open or its choice is in force. */
  active?: boolean;
  children?: ReactNode;
} & Omit<
  ComponentProps<typeof SidebarMenuButton>,
  "children" | "className" | "tooltip" | "isActive" | "aria-label"
>) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <SidebarMenuButton
            size="icon"
            type="button"
            aria-label={label}
            {...rest}
            variant={active ? "pressed" : "default"}
            className="relative size-7 shrink-0"
          />
        }
      >
        {children}
        <span
          aria-hidden
          className="pointer-events-none absolute left-1/2 top-1/2 size-[max(100%,3rem)] -translate-1/2 pointer-fine:hidden"
        />
      </TooltipTrigger>
      <TooltipPopup side="top">{tooltip}</TooltipPopup>
    </Tooltip>
  );
}
