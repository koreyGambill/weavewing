import {
  SIDEBAR_GROUP_BY_LABEL,
  SidebarGroupBy,
} from "@weave/client-runtime/state/sidebar-grouping";
import { ChevronDownIcon, EyeIcon, FolderPlusIcon, RotateCcwIcon } from "lucide-react";
import { type RefObject, useRef, useState } from "react";

import { useSidebarList } from "../../hooks/useSidebarList";
import { useSavedSidebarViews } from "../../hooks/useSavedSidebarViews";
import { Button } from "../ui/button";
import {
  Menu,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { SIDEBAR_FIELDS, type SidebarFieldId } from "./sidebarFields";
import { SidebarLabelHeadings } from "./SidebarLabelHeadings";
import {
  type Naming,
  PanelChoice,
  PanelControls,
  PanelPill,
  SaveCopy,
  SavedPills,
  usePanelPin,
} from "./SidebarPanelParts";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";
import type { SidebarSortScope } from "./sortSidebar.logic";

const MORE_GROUPS = SidebarGroupBy.literals.filter(
  (id): id is Exclude<SidebarGroupBy, "none" | "named"> => id !== "none" && id !== "named",
);
const ORDERS = [
  { id: "recency", label: "Recency", says: "The latest activity comes first, folders too." },
  {
    id: "folders",
    label: "Fixed folders",
    says: "Folders and arcs stay put. Threads follow activity.",
  },
  { id: "fixed", label: "Fixed", says: "Everything stays where you put it." },
] as const;
const SORTS = [
  { scope: "threads", label: "Threads", hint: "Sort once. Folders and arcs stay in place." },
  { scope: "everything", label: "All", hint: "Sort once. Folders and arcs move too." },
] as const;
const PARTS = ["Row", "Details", "When closed"] as const;

/** How the thread list looks, beside the list it changes. */
export function SidebarCustomize(props: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** Gives Fixed a hand order to start from, unless the user already made one. */
  onChooseFixed: () => void;
  /** Keeps every thread where it is as the rule for new threads is chosen. */
  onKeepOrder: () => void;
  /** Sorts the list once, which Fixed then keeps. */
  onSort: (scope: SidebarSortScope) => void;
  /** Absent where the user may not create one. */
  onNewFolder: (() => void) | undefined;
  /** Every label a thread has. */
  labels: readonly string[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { triggerRef, onNewFolder, open, onOpenChange: setOpen } = props;
  const { pinned, togglePin, onOpenChange, onPointerDownCapture } = usePanelPin("options", setOpen);
  const closeRef = useRef<HTMLButtonElement>(null);
  const {
    list,
    fields,
    choose,
    applyView,
    isChanged,
    setField,
    titleSize,
    setTitleSize,
    resetFields,
  } = useSidebarList();
  const saved = useSavedSidebarViews({
    list,
    onApply: (content) => {
      if (content.order === "fixed") props.onChooseFixed();
      applyView(content);
    },
  });
  // The view being renamed, or null while a new one is being named.
  const [naming, setNaming] = useState<Naming>(null);
  const order = list.order === "fixed" && list.threadsByRecency === true ? "folders" : list.order;
  const more = list.group === "arcs" || list.group === "none" ? null : list.group;
  const changed = SIDEBAR_FIELDS.some(({ id }) => isChanged(id));
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        ref={triggerRef}
        render={<SidebarHeaderIconButton label="Thread list options" active={open} />}
      >
        <EyeIcon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup
        side="right"
        align="start"
        sideOffset={12}
        width="lg"
        padding="none"
        aria-label="Thread list options"
        onPointerDownCapture={onPointerDownCapture}
      >
        <SavedPills
          saved={saved}
          noun="view"
          label="Saved views"
          onNaming={setNaming}
          focusRef={closeRef}
        />
        <div className="flex items-start gap-1 py-2 ps-3 pe-1.5">
          <div className="min-w-0 flex-1 space-y-1">
            <PanelChoice
              label="Group"
              value={list.group === "arcs" || list.group === "none" ? list.group : null}
              options={[
                { id: "arcs", label: "Arcs" },
                { id: "none", label: "None" },
              ]}
              onChange={(group) => choose({ group })}
              after={
                <Menu>
                  <MenuTrigger
                    render={
                      <Button size="xs" variant={more === null ? "ghost-muted" : "secondary"} />
                    }
                  >
                    {more === null ? "More" : SIDEBAR_GROUP_BY_LABEL[more]}
                    <ChevronDownIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    <MenuRadioGroup
                      value={more ?? ""}
                      onValueChange={(value) => {
                        const group = MORE_GROUPS.find((id) => id === value);
                        if (group) choose({ group });
                      }}
                    >
                      {MORE_GROUPS.map((id) => (
                        <MenuRadioItem key={id} value={id} closeOnClick>
                          <span className="flex items-center justify-between gap-2">
                            {SIDEBAR_GROUP_BY_LABEL[id]}
                            <MenuRadioItemIndicator />
                          </span>
                        </MenuRadioItem>
                      ))}
                    </MenuRadioGroup>
                  </MenuPopup>
                </Menu>
              }
            />
            {list.group === "label" ? (
              <SidebarLabelHeadings
                labels={props.labels}
                headings={list.labelHeadings ?? []}
                onChange={(labelHeadings) => choose({ labelHeadings })}
              />
            ) : null}
            <div className="flex min-h-8 items-center justify-between gap-2 text-sm">
              Folders
              <span className="flex items-center gap-1">
                <ToggleGroup
                  aria-label="Folders"
                  value={[list.folders ? "show" : "hide"]}
                  onValueChange={([value]) => {
                    if (value) choose({ folders: value === "show" });
                  }}
                >
                  <Toggle value="show">Show</Toggle>
                  <Toggle value="hide">Hide</Toggle>
                </ToggleGroup>
                {onNewFolder ? (
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label="New folder"
                    onClick={() => {
                      setOpen(false);
                      onNewFolder();
                    }}
                  >
                    <FolderPlusIcon />
                  </Button>
                ) : null}
              </span>
            </div>
            <PanelChoice
              label="Density"
              value={list.density}
              options={[
                { id: "compact", label: "Compact" },
                { id: "detailed", label: "Detailed" },
              ]}
              onChange={(density) => choose({ density })}
            />
            <PanelChoice
              label="Order"
              value={order}
              options={ORDERS}
              onChange={(id) => {
                if (id !== "recency") props.onChooseFixed();
                choose({
                  order: id === "recency" ? "recency" : "fixed",
                  threadsByRecency: id === "folders",
                });
              }}
            />
            <p className="text-xs text-muted-foreground">
              {ORDERS.find(({ id }) => id === order)?.says}
            </p>
            {order === "fixed" ? (
              <PanelChoice
                label="New threads"
                value={list.newThreads}
                options={[
                  { id: "top", label: "Top" },
                  { id: "bottom", label: "Bottom" },
                ]}
                onChange={(newThreads) => {
                  props.onKeepOrder();
                  choose({ newThreads });
                }}
              />
            ) : null}
            {order === "fixed" ? (
              <div className="flex min-h-8 items-center justify-between gap-2 text-sm">
                Sort by recency
                <span className="flex items-center gap-1">
                  {SORTS.map(({ scope, label, hint }) => (
                    <Tooltip key={scope}>
                      <TooltipTrigger
                        render={
                          <Button
                            size="xs"
                            variant="outline"
                            aria-label={`Sort ${scope} by recency`}
                            onClick={() => props.onSort(scope)}
                          />
                        }
                      >
                        {label}
                      </TooltipTrigger>
                      <TooltipPopup>{hint}</TooltipPopup>
                    </Tooltip>
                  ))}
                </span>
              </div>
            ) : null}
          </div>
          <PanelControls
            name="thread list options"
            pinned={pinned}
            onTogglePin={togglePin}
            onClose={() => setOpen(false)}
            closeRef={closeRef}
          />
        </div>
        <div className="space-y-2.5 border-t border-border/60 px-3 pt-2 pb-3">
          <div className="flex h-6 items-center justify-between text-sm">
            Fields in {list.density === "compact" ? "Compact" : "Detailed"}
            {changed ? (
              <Button size="xs" variant="ghost-muted" onClick={resetFields}>
                <RotateCcwIcon />
                Reset
              </Button>
            ) : null}
          </div>
          <PanelChoice
            label="Titles"
            value={titleSize}
            options={[
              { id: "normal", label: "Normal" },
              { id: "small", label: "Small" },
              { id: "extraSmall", label: "Extra small" },
            ]}
            onChange={setTitleSize}
          />
          {PARTS.filter((part) => part !== "When closed" || list.group === "arcs").map((part) => (
            <section key={part} aria-label={part} className="flex flex-wrap gap-1">
              <h3 className="w-full text-xs text-muted-foreground">{part}</h3>
              {SIDEBAR_FIELDS.filter((field) => field.part === part).map(({ id, label }) => (
                <PanelPill
                  key={id}
                  label={id === "arc" && list.group === "arcs" ? "Also in" : label}
                  shown={fields[id]}
                  changed={isChanged(id satisfies SidebarFieldId)}
                  onChange={(shown) => setField(id, shown)}
                />
              ))}
            </section>
          ))}
          <SaveCopy
            saved={saved}
            noun="view"
            naming={naming}
            onNaming={setNaming}
            focusRef={closeRef}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
