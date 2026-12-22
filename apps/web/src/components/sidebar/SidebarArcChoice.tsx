import type { Group } from "@weave/contracts";
import { CornerDownRightIcon, WaypointsIcon } from "lucide-react";

import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";

/** A row's other arcs: how many, where they are, and which one lists the thread. */
export function SidebarArcChoice({
  arcs,
  homeId,
  threadTitle,
  onChoose,
  onGoTo,
}: {
  arcs: readonly Pick<Group, "id" | "name" | "status">[];
  homeId: string;
  threadTitle: string;
  onChoose: (arcId: string) => void;
  onGoTo: (arcId: string) => void;
}) {
  const open = arcs.filter(({ status }) => status !== "dropped");
  const others = open.filter(({ id }) => id !== homeId);
  if (others.length === 0) return null;
  const label = `${threadTitle} is also in ${others.length} other ${others.length === 1 ? "arc" : "arcs"}`;
  return (
    // The row under the menu opens the thread, drags and has its own menu.
    <span
      className="flex shrink-0"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <Menu>
        <MenuTrigger
          render={
            <button
              type="button"
              aria-label={label}
              className="flex h-5 cursor-pointer items-center gap-0.5 rounded-sm px-0.5 text-xs tabular-nums text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-active hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <WaypointsIcon aria-hidden className="size-3" />
          {others.length}
        </MenuTrigger>
        <MenuPopup align="start" className="max-w-80">
          <MenuGroup>
            <MenuGroupLabel>List under</MenuGroupLabel>
            <MenuRadioGroup
              value={homeId}
              onValueChange={(value) => {
                const arc = open.find(({ id }) => id === value);
                if (arc) onChoose(arc.id);
              }}
            >
              {open.map((arc) => (
                <MenuRadioItem key={arc.id} value={arc.id} closeOnClick>
                  <span className="flex items-center justify-between gap-2">
                    {arc.name}
                    <MenuRadioItemIndicator />
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuGroup>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>Go to</MenuGroupLabel>
            {others.map((arc) => (
              <MenuItem key={arc.id} onClick={() => onGoTo(arc.id)}>
                <CornerDownRightIcon />
                {arc.name}
              </MenuItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </span>
  );
}
