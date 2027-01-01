import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
import { EllipsisIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactElement } from "react";

import { useThreadSelectionStore } from "../../threadSelectionStore";
import { ThreadMenuChoices, ThreadMenuIcon } from "../ThreadMenu";
import type { ThreadMenuItem } from "../threadActionMenu.logic";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

/** What can be done with the selected threads right now. */
export interface SidebarSelectionMenu {
  readonly items: readonly ThreadMenuItem[];
  readonly choose: (choice: string) => Promise<void>;
}

type Listed = ReadonlyMap<string, Pick<EnvironmentThreadShell, "settledOverride">>;

const useSelectedCount = (listed: Listed) =>
  useThreadSelectionStore(
    ({ selectedThreadKeys }) => [...selectedThreadKeys].filter((key) => listed.has(key)).length,
  );

const button = (label: string) => (
  <Button size="icon-xs" variant="ghost-muted" aria-label={label} className="shrink-0" />
);

function Named({ name, children }: { name: string; children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger render={children} />
      <TooltipPopup side="top">{name}</TooltipPopup>
    </Tooltip>
  );
}

/** A symbol that opens its choices. They are read when it opens, as the threads keep changing. */
function Choices({
  id,
  name,
  icon,
  readMenu,
}: {
  id: string;
  name: string;
  icon: string;
  readMenu: () => SidebarSelectionMenu | null;
}) {
  const [menu, setMenu] = useState<SidebarSelectionMenu | null>(null);
  const item = menu?.items.find((candidate) => candidate.id === id);
  return (
    <Menu
      open={item !== undefined}
      onOpenChange={(open) => setMenu(open ? readMenu() : null)}
      modal={false}
    >
      <Named name={name}>
        <MenuTrigger render={button(name)}>
          <ThreadMenuIcon name={icon} />
        </MenuTrigger>
      </Named>
      <MenuPopup side="top" align="start" className="w-60">
        {item ? (
          <MenuGroup>
            <MenuGroupLabel>{item.label}</MenuGroupLabel>
            <ThreadMenuChoices item={item} choose={(choice) => void menu?.choose(choice.id)} />
          </MenuGroup>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** Lets the last row scroll out from under the bar, without moving any row. */
export function SidebarSelectionRoom({ listed }: { listed: Listed }) {
  return useSelectedCount(listed) > 0 ? (
    <div aria-hidden className="pointer-events-none absolute inset-x-0 -bottom-11 h-px" />
  ) : null;
}

/** How many threads are selected and what to do with them, floating over the end of the list. */
export function SidebarSelectionBar({
  listed,
  readMenu,
  openMenu,
}: {
  listed: Listed;
  readMenu: () => SidebarSelectionMenu | null;
  /** Opens the same menu as a right-click on one of them. */
  openMenu: (position: { x: number; y: number }) => void;
}) {
  const count = useSelectedCount(listed);
  const clearSelection = useThreadSelectionStore((state) => state.clearSelection);
  const canSettle = useThreadSelectionStore(({ selectedThreadKeys }) =>
    [...selectedThreadKeys].some((key) => {
      const thread = listed.get(key);
      return thread !== undefined && thread.settledOverride !== "settled";
    }),
  );
  const isShown = count > 0;
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens for Escape wherever the focus is while threads are selected
  useEffect(() => {
    if (!isShown) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      // An open menu or dialog is on top, so it closes first.
      if (document.querySelector('[role="menu"][data-open], [role="dialog"][data-open]')) return;
      event.preventDefault();
      event.stopPropagation();
      clearSelection();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [clearSelection, isShown]);
  if (!isShown) return null;
  return (
    <div className="@container relative z-10 h-0">
      <div
        role="toolbar"
        aria-label="Selected threads"
        // The tooltip of a focused button would take the key for itself.
        onKeyDownCapture={(event) => {
          if (event.key !== "Escape" || !event.currentTarget.contains(event.target as Node)) return;
          event.preventDefault();
          event.stopPropagation();
          clearSelection();
        }}
        className="absolute inset-x-1.5 bottom-1.5 flex h-8 items-center rounded-lg border bg-popover px-1 text-popover-foreground text-xs shadow-lg/10"
      >
        <Tooltip>
          <TooltipTrigger
            render={
              <span
                aria-live="polite"
                className="me-auto min-w-0 truncate ps-1 leading-8 tabular-nums"
              />
            }
          >
            {count}
            {/* A narrow list has room for the number only. */}
            <span className="sr-only @[12rem]:not-sr-only"> selected</span>
          </TooltipTrigger>
          <TooltipPopup side="top">{count} selected</TooltipPopup>
        </Tooltip>
        {/* Gives its room to the number in a narrow list; the rest of the menu has it too. */}
        <span className="contents @max-[12rem]:hidden">
          <Choices id="edit-labels" name="Labels" icon="tag" readMenu={readMenu} />
        </span>
        <Named name="Settle">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Settle"
            disabled={!canSettle}
            onClick={() => void readMenu()?.choose("settle")}
          >
            <ThreadMenuIcon name="check" />
          </Button>
        </Named>
        <Choices id="snooze" name="Snooze" icon="clock" readMenu={readMenu} />
        <Named name="More actions">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="More actions"
            onClick={(event) => {
              const { left, top } = event.currentTarget.getBoundingClientRect();
              openMenu({ x: left, y: top });
            }}
          >
            <EllipsisIcon />
          </Button>
        </Named>
        <Named name="Clear selection (Esc)">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Clear selection"
            onClick={clearSelection}
          >
            <XIcon />
          </Button>
        </Named>
      </div>
    </div>
  );
}
