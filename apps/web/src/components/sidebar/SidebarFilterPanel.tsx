import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { SidebarFilters } from "@weave/contracts/settings";
import { BanIcon, EllipsisIcon, ListFilterIcon } from "lucide-react";
import { type KeyboardEvent, type ReactNode, type RefObject, useRef, useState } from "react";

import { cn, isMacPlatform } from "~/lib/utils";
import { useOrderWhileOpen } from "../../hooks/useOrderWhileOpen";
import { useSavedSidebarFilters } from "../../hooks/useSavedSidebarViews";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxSearchInput,
  ComboboxTrigger,
  useComboboxFilter,
} from "../ui/combobox";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { useSidebar } from "../ui/sidebar";
import {
  type Naming,
  PanelChoice,
  PanelControls,
  PanelPill,
  SaveCopy,
  SavedPills,
  usePanelPin,
} from "./SidebarPanelParts";
import {
  type SidebarFilterChoices,
  type SidebarFilterKindId,
  sidebarFilterMode,
  type SidebarFilterMode,
} from "@weave/client-runtime/state/sidebar-filters";
import { pressedFilterMode } from "./pressedFilterMode";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

type Thread = EnvironmentThreadShell;

interface FilterUse {
  readonly choices: SidebarFilterChoices;
  readonly onToggle: (kind: SidebarFilterKindId, id: string, mode: SidebarFilterMode) => void;
  readonly onListOpenChange: ReturnType<typeof usePanelPin>["onListOpenChange"];
}

interface SidebarFilterValue {
  readonly id: string;
  readonly label: string;
  readonly icon?: ReactNode;
  /** Said to screen readers after the name. */
  readonly description?: string;
  /** The heading it is under in the full list. */
  readonly section?: string;
  /** Shown after the name in the full list, such as which computer it is on. */
  readonly detail?: ReactNode;
  /** What else can be done with it, drawn in the full list only. */
  readonly renderActions?: () => ReactNode;
}

/** One thing the list can be filtered by, such as Projects. */
export interface SidebarFilterKind {
  readonly id: SidebarFilterKindId;
  readonly label: string;
  /** Set where every thread has a value, so filtering by the only one would change nothing. */
  readonly needsChoice?: boolean;
  readonly values: readonly SidebarFilterValue[];
  /** Keys that do what a row's actions do, for the highlighted row of the full list. */
  readonly onRowKeyDown?: (event: KeyboardEvent, id: string) => void;
  /** Reads the values a thread has, to put the ones used last first. */
  readonly readValues: () => (thread: Thread) => readonly string[];
}

const PILLS_SHOWN = 5;
const HIDE_CLICK_LABEL = isMacPlatform(navigator.platform) ? "⌘-click" : "Ctrl+click";
const SHOW_FILTERS = [
  { id: "show", label: "Show" },
  { id: "hide", label: "Hide" },
  { id: "only", label: "Only" },
] as const;

const lastUsed = (thread: Thread) =>
  Date.parse(thread.latestUserAuthoredMessageAt ?? thread.createdAt) || 0;

/** The values used last, as they were when the panel opened, so a click never moves a pill. */
function recentIds({ values, readValues }: SidebarFilterKind, threads: readonly Thread[]) {
  const valuesOf = readValues();
  const used = new Map<string, number>();
  for (const thread of threads) {
    for (const id of valuesOf(thread)) used.set(id, Math.max(used.get(id) ?? 0, lastUsed(thread)));
  }
  return values
    .map(({ id }) => id)
    .toSorted((a, b) => (used.get(b) ?? 0) - (used.get(a) ?? 0))
    .slice(0, PILLS_SHOWN);
}

/** Every value of a kind, to search. It stays open, so several can be chosen. */
function AllValues({
  kind,
  unlisted,
  choices,
  onToggle,
  onListOpenChange,
}: FilterUse & { kind: SidebarFilterKind; unlisted: number }) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const highlightedId = useRef<string | null>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { contains } = useComboboxFilter();
  const { isMobile } = useSidebar();
  // Pinning a project from its row keeps the rows in place until the list closes.
  const values = useOrderWhileOpen(kind.values, ({ id }) => id, open);
  const text = query.trim();
  const matches = text ? values.filter(({ label }) => contains(label, text)) : values;
  const name = kind.label.toLowerCase();
  const only = choices.only[kind.id];
  return (
    <Combobox
      multiple
      items={values}
      filteredItems={matches}
      autoHighlight
      itemToStringLabel={({ label }) => label}
      isItemEqualToValue={(a, b) => a.id === b.id}
      open={open}
      onOpenChange={(next, details) => {
        onListOpenChange(next ? triggerRef.current : null, details);
        setOpen(next);
        if (!next) setQuery("");
      }}
      inputValue={query}
      onInputValueChange={setQuery}
      onItemHighlighted={(value) => {
        highlightedId.current = value?.id ?? null;
      }}
      value={values.filter(({ id }) => only.includes(id))}
      onValueChange={(next, { event }) => {
        const ids = next.map(({ id }) => id);
        const changed = values.find(({ id }) => ids.includes(id) !== only.includes(id));
        if (!changed) return;
        const isModified = event instanceof MouseEvent || event instanceof KeyboardEvent;
        onToggle(kind.id, changed.id, isModified ? pressedFilterMode(event) : "only");
      }}
    >
      <ComboboxTrigger
        ref={triggerRef}
        aria-label={unlisted > 0 ? `All ${name}, ${unlisted} more` : `All ${name}`}
        render={<Button size="xs" variant="ghost-muted" />}
      >
        {unlisted > 0 ? `+${unlisted}` : <EllipsisIcon />}
      </ComboboxTrigger>
      <ComboboxPopup
        anchor={triggerRef}
        // A phone has no room beside the panel.
        side={isMobile ? "bottom" : "right"}
        align="start"
        className="w-72"
      >
        <ComboboxSearchInput
          aria-label={`Search ${name}`}
          placeholder={`Search ${name}...`}
          onKeyDown={(event) => {
            const id = highlightedId.current;
            if (id !== null && !event.nativeEvent.isComposing) kind.onRowKeyDown?.(event, id);
          }}
        />
        <ComboboxEmpty>No matching {name}.</ComboboxEmpty>
        <ComboboxList>
          {(value: SidebarFilterValue, index: number) => (
            <div key={value.id}>
              {value.section !== undefined && value.section !== matches[index - 1]?.section ? (
                <div className="truncate px-2 pt-1 pb-0.5 text-2xs text-muted-foreground">
                  {value.section}
                </div>
              ) : null}
              <ComboboxItem
                hideIndicator
                selectedFill={false}
                value={value}
                aria-description={value.description}
              >
                {choices.hide[kind.id].includes(value.id) ? (
                  <BanIcon role="img" aria-label="Hidden" className="size-4 shrink-0" />
                ) : (
                  <CheckboxMark checked={only.includes(value.id)} />
                )}
                {value.icon}
                <span className="min-w-0 flex-1 wrap-break-word">{value.label}</span>
                {value.detail}
                {value.renderActions?.()}
              </ComboboxItem>
            </div>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

function KindRow({
  kind,
  threads,
  ...use
}: FilterUse & { kind: SidebarFilterKind; threads: readonly Thread[] }) {
  const [recent] = useState(() => recentIds(kind, threads));
  const modeOf = (id: string) => sidebarFilterMode(use.choices, kind.id, id);
  const pills = kind.values.filter(({ id }) => recent.includes(id) || modeOf(id) !== null);
  const unlisted = kind.values.length - pills.length;
  return (
    <section aria-label={kind.label} className="flex flex-wrap gap-1">
      <h3 className="w-full text-xs text-muted-foreground">{kind.label}</h3>
      {pills.map(({ id, label, icon, description }) => (
        <PanelPill
          key={id}
          label={label}
          icon={icon}
          description={description}
          shown={modeOf(id) === "only"}
          leftOut={modeOf(id) === "hide"}
          onChange={(_, event) => use.onToggle(kind.id, id, pressedFilterMode(event))}
        />
      ))}
      {/* It stays when its last hidden value is chosen, as it has the focus. */}
      {unlisted > 0 ||
      kind.values.length > PILLS_SHOWN ||
      kind.values.some(({ renderActions, detail }) => renderActions || detail) ? (
        <AllValues kind={kind} unlisted={unlisted} {...use} />
      ) : null}
    </section>
  );
}

/** Which threads the list shows, beside it as its options are. */
export function SidebarFilterPanel(props: {
  triggerRef: RefObject<HTMLButtonElement | null>;
  anchorRef: RefObject<HTMLButtonElement | null>;
  /** Names the button, with what is on. */
  label: string;
  icon: ReactNode;
  isFiltered: boolean;
  filters: SidebarFilters;
  onFilters: (filters: SidebarFilters) => void;
  onClear: () => void;
  kinds: readonly SidebarFilterKind[];
  choices: SidebarFilterChoices;
  onToggle: FilterUse["onToggle"];
  threads: readonly Thread[];
  count: { readonly shown: number; readonly total: number };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { count, filters, isFiltered, onFilters, open, onOpenChange: setOpen } = props;
  const { triggerRef, anchorRef, label, icon, kinds, threads, onClear, choices, onToggle } = props;
  const { pinned, togglePin, onOpenChange, onListOpenChange, onPointerDownCapture } = usePanelPin(
    "filters",
    setOpen,
  );
  const closeRef = useRef<HTMLButtonElement>(null);
  const copies = useSavedSidebarFilters({ filters, onApply: onFilters });
  // With every filter taken off one by one, nothing of the saved one is left to update.
  const saved = isFiltered ? copies : { ...copies, applied: null, changed: false };
  const [naming, setNaming] = useState<Naming>(null);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        ref={triggerRef}
        render={
          <SidebarHeaderIconButton
            label={label}
            active={open || isFiltered}
            aria-pressed={isFiltered}
          />
        }
      >
        {icon ?? <ListFilterIcon className="size-4" />}
      </PopoverTrigger>
      <PopoverPopup
        anchor={anchorRef}
        side="right"
        align="start"
        sideOffset={12}
        width="md"
        padding="none"
        aria-label="Filter threads"
        onPointerDownCapture={onPointerDownCapture}
      >
        <SavedPills
          saved={saved}
          noun="filter"
          label="Saved filters"
          onNaming={setNaming}
          focusRef={closeRef}
        />
        <div className="flex min-h-8 items-center gap-1 py-2 ps-3 pe-1.5 text-sm">
          <span
            role="status"
            className={cn(
              "min-w-0 flex-1 truncate tabular-nums",
              !isFiltered && "text-muted-foreground",
            )}
          >
            {isFiltered ? `${count.shown} of ${count.total}` : `All ${count.total}`} open threads
          </span>
          {isFiltered ? (
            <Button
              size="xs"
              variant="ghost-muted"
              onClick={() => {
                onClear();
                // Clear goes away with the filters, and must not take the focus with it.
                closeRef.current?.focus();
              }}
            >
              Clear
            </Button>
          ) : null}
          <PanelControls
            name="thread filters"
            pinned={pinned}
            onTogglePin={togglePin}
            onClose={() => setOpen(false)}
            closeRef={closeRef}
          />
        </div>
        <div className="space-y-2.5 border-t border-border/60 px-3 pt-2 pb-3">
          {kinds
            .filter(
              ({ id, values, needsChoice }) =>
                values.length > (needsChoice ? 1 : 0) ||
                choices.only[id].length + choices.hide[id].length > 0,
            )
            .map((kind) => (
              <KindRow
                key={kind.id}
                kind={kind}
                threads={threads}
                choices={choices}
                onToggle={onToggle}
                onListOpenChange={onListOpenChange}
              />
            ))}
          <p className="text-xs text-muted-foreground">{HIDE_CLICK_LABEL} hides instead.</p>
          <div>
            <PanelChoice
              label="Automations"
              value={filters.automation}
              options={SHOW_FILTERS}
              onChange={(automation) => onFilters({ ...filters, automation })}
            />
            <PanelChoice
              label="Remote agents"
              value={filters.remoteSubagents}
              options={SHOW_FILTERS}
              onChange={(remoteSubagents) => onFilters({ ...filters, remoteSubagents })}
            />
          </div>
          {isFiltered || naming ? (
            <SaveCopy
              saved={saved}
              noun="filter"
              naming={naming}
              onNaming={setNaming}
              focusRef={closeRef}
            />
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
