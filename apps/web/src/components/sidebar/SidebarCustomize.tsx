import {
  SIDEBAR_GROUP_BY_LABEL,
  SidebarGroupBy,
} from "@weave/client-runtime/state/sidebar-grouping";
import {
  ChevronDownIcon,
  EllipsisIcon,
  EyeIcon,
  FolderPlusIcon,
  PencilIcon,
  PlusIcon,
  RotateCcwIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { type ReactNode, type RefObject, useState } from "react";

import { cn } from "~/lib/utils";
import { useSidebarList, useSidebarLook } from "../../hooks/useSidebarList";
import { type SidebarFilters, useSavedSidebarViews } from "../../hooks/useSavedSidebarViews";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRadioItemIndicator,
  MenuTrigger,
} from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SIDEBAR_FIELDS, type SidebarFieldId } from "./sidebarFields";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

const MORE_GROUPS = SidebarGroupBy.literals.filter(
  (id): id is Exclude<SidebarGroupBy, "none" | "named"> => id !== "none" && id !== "named",
);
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

function SavedView(props: {
  name: string;
  applied: boolean;
  changed: boolean;
  onApply: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 max-w-full items-center rounded-md border text-xs",
        props.applied ? "border-primary/40 bg-primary/10" : "border-border",
      )}
    >
      <button
        type="button"
        aria-pressed={props.applied}
        aria-label={`${props.name}${props.changed ? ", changed" : ""}`}
        onClick={props.onApply}
        className="flex h-full min-w-0 cursor-pointer items-center gap-1 rounded-s-md ps-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="truncate">{props.name}</span>
        {props.changed ? (
          <span aria-hidden className="size-1 shrink-0 rounded-full bg-primary" />
        ) : null}
      </button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-micro"
              variant="ghost-muted"
              aria-label={`${props.name} view actions`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="start">
          <MenuItem onClick={props.onRename}>
            <PencilIcon />
            Rename
          </MenuItem>
          <MenuItem onClick={props.onDelete}>
            <Trash2Icon />
            Delete view
          </MenuItem>
        </MenuPopup>
      </Menu>
    </span>
  );
}

function ViewName(props: { name: string; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(props.name);
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) props.onSave(name.trim());
      }}
    >
      <Input
        autoFocus
        size="sm"
        aria-label="View name"
        placeholder="Name this view"
        maxLength={40}
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          // Escape leaves the name first; the next one closes the panel.
          event.stopPropagation();
          props.onCancel();
        }}
      />
      <Button type="submit" size="xs" disabled={!name.trim()}>
        Save
      </Button>
      <Button size="xs" variant="ghost-muted" onClick={props.onCancel}>
        Cancel
      </Button>
    </form>
  );
}

/**
 * How the thread list looks, beside the list it changes. It stays open while the list is used, so
 * each change can be judged on the real threads.
 */
export function SidebarCustomize(props: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  filters: SidebarFilters;
  onFilters: (filters: SidebarFilters) => void;
  /** Gives Fixed a hand order to start from, unless the user already made one. */
  onChooseFixed: () => void;
  /** Keeps every thread where it is as the rule for new threads is chosen. */
  onKeepOrder: () => void;
  hasFolders: boolean;
  /** Absent where the user may not create one. */
  onNewFolder: (() => void) | undefined;
}) {
  const { triggerRef, onNewFolder } = props;
  const { list, fields, choose, applyView, isChanged, setField, resetFields } = useSidebarList();
  const saved = useSavedSidebarViews({
    list,
    filters: props.filters,
    onApply: (content) => {
      if (content.order === "fixed") props.onChooseFixed();
      applyView(content);
      props.onFilters(content.filters);
    },
  });
  // The view being renamed, or null while a new one is being named.
  const [naming, setNaming] = useState<{ readonly id: string | null } | null>(null);
  const [open, setOpen] = useState(false);
  const [look, setLook] = useSidebarLook();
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
        render={<SidebarHeaderIconButton label="Thread list options" active={open} />}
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
        {saved.views.length > 0 ? (
          <div
            role="group"
            aria-label="Saved views"
            className="flex flex-wrap gap-1 border-b border-border/60 px-3 py-2"
          >
            {saved.views.map(({ id, name }) => (
              <SavedView
                key={id}
                name={name}
                applied={saved.applied?.id === id}
                changed={saved.applied?.id === id && saved.changed}
                onApply={() => saved.apply(id)}
                onRename={() => setNaming({ id })}
                onDelete={() => saved.remove(id)}
              />
            ))}
          </div>
        ) : null}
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
            <div className="flex min-h-8 items-center justify-between gap-2 text-sm">
              Folders
              <span className="flex items-center gap-1">
                {props.hasFolders ? (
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
                ) : null}
                {onNewFolder ? (
                  <Button
                    size={props.hasFolders ? "icon-xs" : "xs"}
                    variant="ghost-muted"
                    aria-label="New folder"
                    onClick={() => {
                      setOpen(false);
                      onNewFolder();
                    }}
                  >
                    <FolderPlusIcon />
                    {props.hasFolders ? null : "New folder"}
                  </Button>
                ) : null}
              </span>
            </div>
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
                if (order === "fixed") props.onChooseFixed();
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
                  label={id === "arc" && list.group === "arcs" ? "Also in" : label}
                  shown={fields[id]}
                  changed={isChanged(id satisfies SidebarFieldId)}
                  onChange={(shown) => setField(id, shown)}
                />
              ))}
            </section>
          ))}
          {naming ? (
            <ViewName
              key={naming.id ?? "new"}
              name={saved.views.find(({ id }) => id === naming.id)?.name ?? ""}
              onCancel={() => setNaming(null)}
              onSave={(name) => {
                if (naming.id === null) saved.save(name);
                else saved.rename(naming.id, name);
                setNaming(null);
              }}
            />
          ) : saved.applied && saved.changed ? (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate">{saved.applied.name} has changes</span>
              <Button size="xs" variant="outline" onClick={saved.update}>
                Update
              </Button>
              <Button size="xs" variant="ghost-muted" onClick={() => setNaming({ id: null })}>
                Save as new
              </Button>
            </div>
          ) : saved.applied ? null : (
            <Button size="xs" variant="ghost-muted" onClick={() => setNaming({ id: null })}>
              <PlusIcon />
              Save view
            </Button>
          )}
          {/* Temporary, until one look is chosen. */}
          <Choice
            label="Look"
            value={look}
            options={[
              { id: "flat", label: "Flat" },
              { id: "soft", label: "Soft" },
            ]}
            onChange={setLook}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
