import type { Group } from "@weave/contracts";
import { CornerDownRightIcon, WaypointsIcon } from "lucide-react";

import { cn } from "~/lib/utils";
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

type Arc = Pick<Group, "id" | "name" | "status">;

/** Drawn as the menu opens, so it offers what holds then. */
function MainArcs({
  arcs,
  mainId,
  canBeMain,
  onChoose,
}: {
  arcs: readonly Arc[];
  mainId: string;
  canBeMain: (arcId: string) => boolean;
  onChoose: (arcId: string) => void;
}) {
  const choices = arcs.filter(({ id }) => canBeMain(id));
  if (choices.length < 2) return null;
  return (
    <>
      <MenuGroup>
        <MenuGroupLabel>Main arc</MenuGroupLabel>
        <MenuRadioGroup
          value={mainId}
          onValueChange={(value) => {
            const arc = choices.find(({ id }) => id === value);
            if (arc) onChoose(arc.id);
          }}
        >
          {choices.map((arc) => (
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
    </>
  );
}

/** A row's other arcs: which they are, or how many, and a menu to list the thread under one. */
export function SidebarArcChoice({
  arcs,
  homeId,
  threadTitle,
  named,
  canBeMain,
  onOpenChange,
  onChoose,
  onGoTo,
}: {
  arcs: readonly Arc[];
  homeId: string;
  threadTitle: string;
  /** Says "Also in" with the first arc's name, instead of a count. */
  named: boolean;
  /** False for an arc outside the folder the thread is in, which cannot list its row. */
  canBeMain: (arcId: string) => boolean;
  onOpenChange: (open: boolean) => void;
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
      className={named ? "flex min-w-0 flex-1 basis-20" : "flex shrink-0"}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <Menu onOpenChange={onOpenChange}>
        <MenuTrigger
          render={
            <button
              type="button"
              aria-label={label}
              className={cn(
                "flex min-w-0 cursor-pointer items-center rounded-sm text-xs tabular-nums text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                named
                  ? "h-4 gap-1 hover:underline"
                  : "h-5 gap-0.5 px-0.5 hover:bg-sidebar-row-active",
              )}
            />
          }
        >
          {named ? (
            <>
              <span className="truncate">Also in {others[0]!.name}</span>
              {others.length > 1 ? <span className="shrink-0">+{others.length - 1}</span> : null}
            </>
          ) : (
            <>
              <WaypointsIcon aria-hidden className="size-3" />
              {others.length}
            </>
          )}
        </MenuTrigger>
        <MenuPopup align="start" className="max-w-80">
          <MainArcs arcs={open} mainId={homeId} canBeMain={canBeMain} onChoose={onChoose} />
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
