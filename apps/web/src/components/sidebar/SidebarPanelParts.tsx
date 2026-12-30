import type { Combobox as ComboboxPrimitive } from "@base-ui/react/combobox";
import type { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import {
  BanIcon,
  EllipsisIcon,
  PencilIcon,
  PinIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import { type MouseEvent, type ReactNode, type RefObject, useRef } from "react";

import { cn } from "~/lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import type { SavedCopies } from "../../hooks/useSavedSidebarViews";
import { HeaderToggle } from "../HeaderToggle";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Toggle, ToggleGroup } from "../ui/toggle-group";

const CLOSE_REASONS: readonly string[] = ["escape-key", "trigger-press"];

/** Whether a panel stays open on a click outside it, remembered on this device. */
export function usePanelPin(panel: "filters" | "options", setOpen: (open: boolean) => void) {
  const [pinned, setPinned] = useLocalStorage(
    `weave:sidebar:${panel}-pinned`,
    false,
    Schema.Boolean,
  );
  const pressedInside = useRef(false);
  const openList = useRef<Element | null>(null);
  const listEscape = useRef<Event | null>(null);
  return {
    pinned,
    togglePin: () => setPinned(!pinned),
    /** For the popup. Presses in the menus and lists it opens reach it too. */
    onPointerDownCapture: () => {
      pressedInside.current = true;
      const release = () => {
        pressedInside.current = false;
      };
      document.addEventListener("pointerdown", release, { capture: true, once: true });
    },
    /** For a list in the panel, which Base UI does not tell the panel about: its button while open. */
    onListOpenChange: (
      button: Element | null,
      { reason, event }: ComboboxPrimitive.Root.ChangeEventDetails,
    ) => {
      openList.current = button;
      if (button === null && reason === "escape-key") listEscape.current = event;
    },
    onOpenChange: (open: boolean, details: PopoverPrimitive.Root.ChangeEventDetails) => {
      const { reason, event } = details;
      // Both hear the same Escape, in either order, and it closes only the list.
      const isForList = openList.current?.isConnected || listEscape.current === event;
      if (reason === "escape-key" && isForList) {
        details.cancel();
        details.allowPropagation();
        return;
      }
      // A drag out of the panel ends in a click outside it. A keyboard's click has no press.
      const isDragOut = pressedInside.current && "detail" in event && event.detail > 0;
      if (
        open ||
        CLOSE_REASONS.includes(reason) ||
        (reason === "outside-press" && !pinned && !isDragOut)
      ) {
        setOpen(open);
      } else {
        // Left uncancelled, the focus leaving would make Base UI ignore the click that moved it.
        details.cancel();
      }
    },
  };
}

/** The pin and the close button of a panel. */
export function PanelControls(props: {
  /** What the panel holds, such as "thread filters". */
  name: string;
  pinned: boolean;
  onTogglePin: () => void;
  onClose: () => void;
  closeRef: RefObject<HTMLButtonElement | null>;
}) {
  const { name, pinned, closeRef } = props;
  return (
    <span className="flex shrink-0 items-center">
      <HeaderToggle
        size="icon-xs"
        label={`${pinned ? "Unpin" : "Pin"} ${name}`}
        hint={
          pinned
            ? "Pinned: stays open when you click elsewhere"
            : "Pin: keep open when you click elsewhere"
        }
        pressed={pinned}
        onClick={props.onTogglePin}
      >
        <PinIcon />
      </HeaderToggle>
      <Button
        ref={closeRef}
        size="icon-xs"
        variant="ghost-muted"
        aria-label={`Close ${name}`}
        onClick={props.onClose}
      >
        <XIcon />
      </Button>
    </span>
  );
}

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
  /** Switched the other way: what it names is left out. */
  leftOut?: boolean;
  changed?: boolean;
  onChange: (shown: boolean, event: MouseEvent) => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.shown || props.leftOut === true}
      aria-description={props.description}
      aria-label={`${props.leftOut ? "Not " : ""}${props.label}${props.changed ? ", changed" : ""}`}
      onClick={(event) => props.onChange(!props.shown, event)}
      className={cn(
        "inline-flex h-6 max-w-full min-w-0 cursor-pointer items-center gap-1 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        props.shown
          ? "border-primary/40 bg-primary/10 text-foreground"
          : props.leftOut
            ? "border-dashed border-foreground/40 text-foreground"
            : "border-border text-muted-foreground hover:text-foreground",
      )}
    >
      {props.leftOut ? <BanIcon aria-hidden className="size-3 shrink-0" /> : null}
      {props.icon}
      <span className={cn("truncate", props.leftOut && "line-through")}>{props.label}</span>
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
  onRename: (from: HTMLElement | null) => void;
  onDelete: () => void;
  focusAfterDelete: RefObject<HTMLElement | null>;
}) {
  const actionsRef = useRef<HTMLButtonElement>(null);
  const chosen = useRef<"rename" | "delete" | null>(null);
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
      {/* Acts once the menu has closed, and then moves the focus itself: to the name field, or on from a copy that goes. */}
      <Menu
        onOpenChangeComplete={(open) => {
          if (open) {
            chosen.current = null;
            return;
          }
          if (chosen.current === "rename") props.onRename(actionsRef.current);
          if (chosen.current === "delete") {
            props.focusAfterDelete.current?.focus();
            props.onDelete();
          }
        }}
      >
        <MenuTrigger
          ref={actionsRef}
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
        <MenuPopup align="start" finalFocus={() => chosen.current === null}>
          <MenuItem
            onClick={() => {
              chosen.current = "rename";
            }}
          >
            <PencilIcon />
            Rename
          </MenuItem>
          <MenuItem
            onClick={() => {
              chosen.current = "delete";
            }}
          >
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
  onName: (name: string) => void;
  noun: string;
  onSave: (name: string) => void;
  onCancel: () => void;
}) {
  const { name } = props;
  return (
    <form
      className="flex items-center gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (name.trim()) props.onSave(name.trim());
      }}
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        // Escape leaves the name first; the next one closes the panel.
        event.stopPropagation();
        props.onCancel();
      }}
    >
      <Input
        autoFocus
        size="sm"
        aria-label={`Name of the ${props.noun}`}
        placeholder={`Name this ${props.noun}`}
        maxLength={40}
        value={name}
        onChange={(event) => props.onName(event.currentTarget.value)}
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

/** The copy being named: one by its id, a new one as null, and what had the focus before. */
export type Naming = {
  readonly id: string | null;
  readonly from: HTMLElement | null;
  /** What was typed, which outlives the panel closing. */
  readonly draft?: string;
} | null;

/** Saved copies as pills along the top of a panel. */
export function SavedPills(props: {
  saved: SavedCopies;
  noun: string;
  label: string;
  onNaming: (naming: Naming) => void;
  focusRef: RefObject<HTMLElement | null>;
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
          onRename={(from) => props.onNaming({ id, from })}
          onDelete={() => saved.remove(id)}
          focusAfterDelete={props.focusRef}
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
  /** Takes the focus where the control that had it goes away. */
  focusRef: RefObject<HTMLElement | null>;
}) {
  const { saved, noun, naming, onNaming, focusRef } = props;
  if (naming) {
    const finish = () => {
      (naming.from?.isConnected ? naming.from : focusRef.current)?.focus();
      onNaming(null);
    };
    return (
      <CopyName
        key={naming.id ?? "new"}
        noun={noun}
        name={naming.draft ?? saved.views.find(({ id }) => id === naming.id)?.name ?? ""}
        onName={(draft) => onNaming({ ...naming, draft })}
        onCancel={finish}
        onSave={(name) => {
          if (naming.id === null) saved.save(name);
          else saved.rename(naming.id, name);
          finish();
        }}
      />
    );
  }
  if (saved.applied && saved.changed) {
    return (
      <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
        <span className="max-w-full grow truncate">{saved.applied.name}</span>
        <Button
          size="xs"
          variant="outline"
          aria-label={`Update ${saved.applied.name}`}
          onClick={() => {
            saved.update();
            focusRef.current?.focus();
          }}
        >
          Update
        </Button>
        <Button size="xs" variant="ghost-muted" onClick={() => onNaming({ id: null, from: null })}>
          Save as new
        </Button>
      </div>
    );
  }
  return saved.applied ? null : (
    <Button size="xs" variant="ghost-muted" onClick={() => onNaming({ id: null, from: null })}>
      <PlusIcon />
      Save {noun}
    </Button>
  );
}
