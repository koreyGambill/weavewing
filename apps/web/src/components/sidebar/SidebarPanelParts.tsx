import { EllipsisIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "~/lib/utils";
import type { SavedCopies } from "../../hooks/useSavedSidebarViews";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

/** A labelled row of choices, of which one holds. */
export function PanelChoice<Id extends string>(props: {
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

/** A pill that switches on and off at a click. */
export function PanelPill(props: {
  label: string;
  icon?: ReactNode;
  description?: string | undefined;
  shown: boolean;
  changed?: boolean;
  onChange: (shown: boolean) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.shown}
      aria-description={props.description}
      aria-label={`${props.label}${props.changed ? ", changed" : ""}`}
      onClick={() => props.onChange(!props.shown)}
      className={cn(
        "inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.shown
          ? "border-primary/40 bg-primary/10 text-foreground"
          : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {props.icon}
      <span className="truncate">{props.label}</span>
      {props.changed ? (
        <span aria-hidden className="size-1 shrink-0 rounded-full bg-primary" />
      ) : null}
    </button>
  );
}

function SavedPill(props: {
  name: string;
  /** What it is a copy of. */
  noun: string;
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
              aria-label={`${props.name} ${props.noun} actions`}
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
            Delete {props.noun}
          </MenuItem>
        </MenuPopup>
      </Menu>
    </span>
  );
}

function CopyName(props: {
  name: string;
  noun: string;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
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
        aria-label={`Name of the ${props.noun}`}
        placeholder={`Name this ${props.noun}`}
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

/** The copy being named: one by its id, a new one as null. */
export type Naming = { readonly id: string | null } | null;

/** Saved copies as pills along the top of a panel. */
export function SavedPills(props: {
  saved: SavedCopies;
  noun: string;
  label: string;
  onNaming: (naming: Naming) => void;
}) {
  const { saved } = props;
  if (saved.views.length === 0) return null;
  return (
    <div
      role="group"
      aria-label={props.label}
      className="flex flex-wrap gap-1 border-b border-border/60 px-3 py-2"
    >
      {saved.views.map(({ id, name }) => (
        <SavedPill
          key={id}
          name={name}
          noun={props.noun}
          applied={saved.applied?.id === id}
          changed={saved.applied?.id === id && saved.changed}
          onApply={() => saved.apply(id)}
          onRename={() => props.onNaming({ id })}
          onDelete={() => saved.remove(id)}
        />
      ))}
    </div>
  );
}

/** Saves the current choices: as a new copy, or into the one they started from. */
export function SaveCopy(props: {
  saved: SavedCopies;
  noun: string;
  naming: Naming;
  onNaming: (naming: Naming) => void;
}) {
  const { saved, noun, naming, onNaming } = props;
  if (naming) {
    return (
      <CopyName
        key={naming.id ?? "new"}
        noun={noun}
        name={saved.views.find(({ id }) => id === naming.id)?.name ?? ""}
        onCancel={() => onNaming(null)}
        onSave={(name) => {
          if (naming.id === null) saved.save(name);
          else saved.rename(naming.id, name);
          onNaming(null);
        }}
      />
    );
  }
  if (saved.applied && saved.changed) {
    return (
      <div className="flex items-center gap-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">{saved.applied.name} has changes</span>
        <Button size="xs" variant="outline" onClick={saved.update}>
          Update
        </Button>
        <Button size="xs" variant="ghost-muted" onClick={() => onNaming({ id: null })}>
          Save as new
        </Button>
      </div>
    );
  }
  return saved.applied ? null : (
    <Button size="xs" variant="ghost-muted" onClick={() => onNaming({ id: null })}>
      <PlusIcon />
      Save {noun}
    </Button>
  );
}
