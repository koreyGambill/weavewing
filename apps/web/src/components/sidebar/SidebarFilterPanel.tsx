import type { EnvironmentThreadShell } from "@weave/client-runtime/state/models";
import type { SidebarFilters } from "@weave/contracts/settings";
import { ListFilterIcon, XIcon } from "lucide-react";
import { type ReactNode, type RefObject, useState } from "react";

import { cn } from "~/lib/utils";
import { NO_SIDEBAR_FILTERS, useSavedSidebarFilters } from "../../hooks/useSavedSidebarViews";
import { Button } from "../ui/button";
import { CheckboxMark } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { type Naming, PanelChoice, PanelPill, SaveCopy, SavedPills } from "./SidebarPanelParts";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

type Thread = EnvironmentThreadShell;

/** One thing the list can be filtered by, such as Projects. */
export interface SidebarFilterKind {
  readonly label: string;
  readonly values: ReadonlyArray<{
    readonly id: string;
    readonly label: string;
    readonly icon?: ReactNode;
    /** Said after the name in the full list, such as which computer it is on. */
    readonly detail?: ReactNode;
    /** What else can be done with it, in the full list only. */
    readonly actions?: ReactNode;
  }>;
  readonly chosen: readonly string[];
  readonly onToggle: (id: string) => void;
  /** The values a thread has, to put the ones used last first. */
  readonly valuesOf: (thread: Thread) => readonly string[];
}

const PILLS_SHOWN = 5;
const SHOW_FILTERS = [
  { id: "show", label: "Show" },
  { id: "hide", label: "Hide" },
  { id: "only", label: "Only" },
] as const;

const lastUsed = (thread: Thread) =>
  Date.parse(thread.latestUserAuthoredMessageAt ?? thread.createdAt) || 0;

/** The values used last, as they were when the panel opened, so a click never moves a pill. */
function recentIds({ values, valuesOf }: SidebarFilterKind, threads: readonly Thread[]) {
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
function AllValues({ kind, hidden }: { kind: SidebarFilterKind; hidden: number }) {
  const [query, setQuery] = useState("");
  const text = query.trim().toLocaleLowerCase();
  const matches = kind.values.filter(({ label }) => label.toLocaleLowerCase().includes(text));
  return (
    <Popover onOpenChange={() => setQuery("")}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label={`All ${kind.label.toLowerCase()}, ${hidden} more`}
            className="h-6 cursor-pointer rounded-md px-1.5 text-xs tabular-nums text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          />
        }
      >
        +{hidden}
      </PopoverTrigger>
      <PopoverPopup side="right" align="start" width="sm" padding="none" aria-label={kind.label}>
        <div className="border-b border-border/60 p-2">
          <Input
            autoFocus
            size="sm"
            aria-label={`Search ${kind.label.toLowerCase()}`}
            placeholder={`Search ${kind.label.toLowerCase()}`}
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </div>
        <div className="max-h-72 overflow-y-auto p-1">
          {matches.map((value) => {
            const chosen = kind.chosen.includes(value.id);
            return (
              <div
                key={value.id}
                className="group/value flex items-center rounded-sm hover:bg-accent"
              >
                <button
                  type="button"
                  aria-pressed={chosen}
                  onClick={() => kind.onToggle(value.id)}
                  className="flex min-h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-1.5 py-0.5 text-start text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                >
                  <CheckboxMark checked={chosen} />
                  {value.icon}
                  <span className="min-w-0 flex-1 truncate">{value.label}</span>
                  {value.detail}
                </button>
                {value.actions}
              </div>
            );
          })}
          {matches.length === 0 ? (
            <p className="px-1.5 py-2 text-xs text-muted-foreground">Nothing matches.</p>
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function KindRow({ kind, threads }: { kind: SidebarFilterKind; threads: readonly Thread[] }) {
  const [recent] = useState(() => recentIds(kind, threads));
  const pills = kind.values.filter(({ id }) => recent.includes(id) || kind.chosen.includes(id));
  const hidden = kind.values.length - pills.length;
  return (
    <section aria-label={kind.label} className="flex flex-wrap gap-1">
      <h3 className="w-full text-xs text-muted-foreground">{kind.label}</h3>
      {pills.map(({ id, label, icon }) => (
        <PanelPill
          key={id}
          label={label}
          icon={icon}
          shown={kind.chosen.includes(id)}
          onChange={() => kind.onToggle(id)}
        />
      ))}
      {hidden > 0 ? <AllValues kind={kind} hidden={hidden} /> : null}
    </section>
  );
}

/** Which threads the list shows, beside it as its options are. */
export function SidebarFilterPanel(props: {
  anchorRef: RefObject<HTMLButtonElement | null>;
  /** Names the button, with what is on. */
  label: string;
  icon: ReactNode;
  isFiltered: boolean;
  filters: SidebarFilters;
  onFilters: (filters: SidebarFilters) => void;
  kinds: readonly SidebarFilterKind[];
  threads: readonly Thread[];
  count: { readonly shown: number; readonly total: number };
}) {
  const { count, filters, isFiltered, onFilters } = props;
  const saved = useSavedSidebarFilters({ filters, onApply: onFilters });
  const [naming, setNaming] = useState<Naming>(null);
  const [open, setOpen] = useState(false);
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
        render={
          <SidebarHeaderIconButton
            label={props.label}
            active={open || isFiltered}
            aria-pressed={isFiltered}
          />
        }
      >
        {props.icon ?? <ListFilterIcon className="size-4" />}
      </PopoverTrigger>
      <PopoverPopup
        anchor={props.anchorRef}
        side="right"
        align="start"
        sideOffset={12}
        width="md"
        padding="none"
        aria-label="Filter threads"
      >
        <SavedPills saved={saved} noun="filter" label="Saved filters" onNaming={setNaming} />
        <div className="flex min-h-8 items-center gap-1 py-2 ps-3 pe-1.5 text-sm">
          <span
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
                saved.leave();
                onFilters(NO_SIDEBAR_FILTERS);
              }}
            >
              Clear
            </Button>
          ) : null}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label="Close thread filters"
            onClick={() => setOpen(false)}
          >
            <XIcon />
          </Button>
        </div>
        <div className="space-y-2.5 border-t border-border/60 px-3 pt-2 pb-3">
          {props.kinds
            .filter(({ values, chosen }) => values.length > 1 || chosen.length > 0)
            .map((kind) => (
              <KindRow key={kind.label} kind={kind} threads={props.threads} />
            ))}
          <div>
            <PanelChoice
              label="Automations"
              value={filters.automation}
              options={SHOW_FILTERS}
              onChange={(automation) => onFilters({ ...filters, automation })}
            />
            <PanelChoice
              label="Remote subagents"
              value={filters.remoteSubagents}
              options={SHOW_FILTERS}
              onChange={(remoteSubagents) => onFilters({ ...filters, remoteSubagents })}
            />
          </div>
          {isFiltered || naming ? (
            <SaveCopy saved={saved} noun="filter" naming={naming} onNaming={setNaming} />
          ) : null}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
