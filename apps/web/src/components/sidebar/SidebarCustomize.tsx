import {
  SIDEBAR_GROUP_BY_LABEL,
  SidebarGroupBy,
} from "@weave/client-runtime/state/sidebar-grouping";
import * as Schema from "effect/Schema";
import { ChevronDownIcon, EyeIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { type ReactNode, type RefObject, useState } from "react";

import { cn } from "~/lib/utils";
import { SIDEBAR_FIELDS, type SidebarFieldId, useSidebarList } from "../../hooks/useSidebarList";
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
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const isSidebarGroupBy = Schema.is(SidebarGroupBy);
const MORE_GROUPS = SidebarGroupBy.literals.filter((id) => id !== "none");
const PARTS = ["Row", "Details", "Arcs"] as const;

function Choice<Id extends string>(props: {
  label: string;
  value: Id | null;
  options: ReadonlyArray<{ readonly id: Id; readonly label: string }>;
  onChange: (id: Id) => void;
  after?: ReactNode;
}) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-2 text-sm">
      {props.label}
      <span className="flex items-center gap-1">
        <ToggleGroup
          aria-label={props.label}
          value={props.value === null ? [] : [props.value]}
          onValueChange={(values) => {
            const next = props.options.find(({ id }) => id === values[0]);
            if (next) props.onChange(next.id);
          }}
        >
          {props.options.map(({ id, label }) => (
            <Toggle key={id} value={id}>
              {label}
            </Toggle>
          ))}
        </ToggleGroup>
        {props.after}
      </span>
    </div>
  );
}

function FieldToggle(props: {
  label: string;
  shown: boolean;
  changed: boolean;
  onChange: (shown: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.shown}
      aria-label={`${props.label}${props.changed ? ", changed" : ""}`}
      onClick={() => props.onChange(!props.shown)}
      className={cn(
        "inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.shown
          ? "border-primary/40 bg-primary/10 text-foreground"
          : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {props.label}
      {props.changed ? <span aria-hidden className="size-1 rounded-full bg-primary" /> : null}
    </button>
  );
}

/**
 * How the thread list looks, beside the list it changes. It stays open while the list is used, so
 * each change can be judged on the real threads.
 */
export function SidebarCustomize(props: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** Keeps every thread where it is as Fixed, or its rule for new threads, is chosen. */
  onKeepOrder: () => void;
  onNewGroup: (() => void) | null;
}) {
  const { triggerRef } = props;
  const { list, fields, choose, isChanged, setField, resetFields } = useSidebarList();
  const [open, setOpen] = useState(false);
  const more = list.group === "arcs" || list.group === "none" ? null : list.group;
  const changed = SIDEBAR_FIELDS.some(({ id }) => isChanged(id));
  return (
    <Popover
      open={open}
      onOpenChange={(next, details) => {
        if (next || details.reason === "escape-key" || details.reason === "trigger-press") {
          setOpen(next);
        }
      }}
    >
      <PopoverTrigger
        ref={triggerRef}
        render={<SidebarHeaderIconButton label="Thread list options" />}
      >
        <EyeIcon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup
        side="right"
        align="start"
        sideOffset={12}
        width="md"
        padding="none"
        aria-label="Thread list options"
      >
        <div className="flex items-start gap-1 py-2 ps-3 pe-1.5">
          <div className="min-w-0 flex-1 space-y-1">
            <Choice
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
                        if (isSidebarGroupBy(value)) choose({ group: value });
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
            <Choice
              label="Density"
              value={list.density}
              options={[
                { id: "compact", label: "Compact" },
                { id: "detailed", label: "Detailed" },
              ]}
              onChange={(density) => choose({ density })}
            />
            <Choice
              label="Order"
              value={list.order}
              options={[
                { id: "recency", label: "Recency" },
                { id: "fixed", label: "Fixed" },
              ]}
              onChange={(order) => {
                if (order === "fixed") props.onKeepOrder();
                choose({ order });
              }}
            />
            {list.order === "fixed" ? (
              <Choice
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
          </div>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Close thread list options"
            onClick={() => setOpen(false)}
          >
            <XIcon />
          </Button>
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
          {PARTS.filter((part) => part !== "Arcs" || list.group === "arcs").map((part) => (
            <section key={part} aria-label={part} className="flex flex-wrap gap-1">
              <h3 className="w-full text-xs text-muted-foreground">{part}</h3>
              {SIDEBAR_FIELDS.filter((field) => field.part === part).map(({ id, label }) => (
                <FieldToggle
                  key={id}
                  label={label}
                  shown={fields[id]}
                  changed={isChanged(id satisfies SidebarFieldId)}
                  onChange={(shown) => setField(id, shown)}
                />
              ))}
            </section>
          ))}
          {props.onNewGroup ? (
            <Button size="xs" variant="ghost-muted" onClick={props.onNewGroup}>
              <PlusIcon />
              New group
            </Button>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
