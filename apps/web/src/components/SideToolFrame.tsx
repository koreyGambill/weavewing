import { Tabs } from "@base-ui/react/tabs";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import {
  NESTED_TAB_CLASS,
  NESTED_TAB_COUNT_CLASS,
  NESTED_TAB_LIST_CLASS,
  VIEW_TAB_CLASS,
  VIEW_TAB_LIST_CLASS,
} from "../views/viewTabs";
import { CheckedLabel } from "./ToolFilterMenuTrigger";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { ArtifactSort, LinkSort } from "./threadToolFilters.logic";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyMedia } from "./ui/empty";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Toggle } from "./ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** Time zone shared by side tools, with the saved Links and Artifacts sorting preferences. */
export const useSideToolPreferences = create(
  persist<{
    utc: boolean;
    sort: LinkSort;
    artifactSort: ArtifactSort;
    setUtc: (utc: boolean) => void;
    setSort: (sort: LinkSort) => void;
    setArtifactSort: (artifactSort: ArtifactSort) => void;
  }>(
    (set) => ({
      utc: false,
      sort: "newest",
      artifactSort: "attention",
      setUtc: (utc) => set({ utc }),
      setSort: (sort) => set({ sort }),
      setArtifactSort: (artifactSort) => set({ artifactSort }),
    }),
    // Preserve the time zone and sort choices from the Marks panel.
    { name: "weave-workspace-mark-columns" },
  ),
);

/** A tool's own strip, in reading order. The tool host supplies window controls. */
export function SideToolStrip({
  name,
  views,
  summary,
  search,
  filter,
  actions,
  overflowActions,
  wideActions = false,
  restoreOverflowFocus = true,
}: {
  name: string;
  views?: ReactNode;
  summary?: ReactNode;
  search: SideToolSearchProps | null;
  filter: ReactNode;
  actions: ReactNode;
  overflowActions: ReactNode;
  /** Keeps `actions` in the overflow menu until the host is 640px wide, for a strip with many tabs. */
  wideActions?: boolean;
  restoreOverflowFocus?: boolean;
}) {
  return (
    <div
      aria-label={`${name} controls`}
      role="group"
      className="sticky top-0 z-[1] flex min-w-0 items-center gap-1 px-2 py-1 text-xs border-b bg-background"
    >
      {views}
      {summary ? <div className="min-w-0 truncate">{summary}</div> : null}
      {search && <SideToolSearch {...search} />}
      {!search && filter ? (
        <div className="ml-auto flex min-w-0 items-center gap-1">{filter}</div>
      ) : (
        filter
      )}
      <div
        className={cn(
          "hidden shrink-0 items-center gap-1",
          wideActions ? "@min-[640px]/side-tool:flex" : "@min-[400px]/side-tool:flex",
          !search && !filter && "ml-auto",
        )}
      >
        {actions}
      </div>
      {overflowActions ? (
        <div
          className={cn(
            "shrink-0",
            wideActions ? "@min-[640px]/side-tool:hidden" : "@min-[400px]/side-tool:hidden",
            wideActions && !search && !filter && "ml-auto",
          )}
        >
          <Menu>
            <MenuTrigger
              render={<Button variant="ghost" size="icon-sm" aria-label={`${name} actions`} />}
            >
              <EllipsisIcon />
            </MenuTrigger>
            <MenuPopup align="end" finalFocus={restoreOverflowFocus ? undefined : false}>
              {overflowActions}
            </MenuPopup>
          </Menu>
        </div>
      ) : null}
    </div>
  );
}

/** Keyboard-navigable tabs with a compact selector when the host runs out of space. */
export function SideToolTabs({
  label,
  tabs,
  value,
  onChange,
  primary = false,
}: {
  label: string;
  tabs: ReadonlyArray<{ value: string; label: string; count?: number }>;
  value: string;
  onChange: (value: string) => void;
  /** Primary tabs wrap and stay visible down to the minimum side panel width. */
  primary?: boolean;
}) {
  const selected = tabs.find((tab) => tab.value === value);
  return (
    <>
      <Tabs.List
        aria-label={label}
        className={
          primary
            ? cn(VIEW_TAB_LIST_CLASS, "hidden min-w-0 @min-[280px]/side-tool:flex")
            : cn(NESTED_TAB_LIST_CLASS, "hidden shrink-0 @min-[500px]/side-tool:flex")
        }
      >
        {tabs.map((tab) => (
          <Tabs.Tab
            key={tab.value}
            value={tab.value}
            className={primary ? VIEW_TAB_CLASS : NESTED_TAB_CLASS}
          >
            {tab.label}
            {tab.count === undefined ? null : (
              <span className={NESTED_TAB_COUNT_CLASS}>{tab.count}</span>
            )}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <div
        className={cn(
          "mr-auto min-w-0",
          primary ? "@min-[280px]/side-tool:hidden" : "@min-[500px]/side-tool:hidden",
        )}
      >
        <Menu>
          <MenuTrigger
            render={
              <Button
                variant="outline"
                size="sm"
                aria-label={`${label}: ${[selected?.label, selected?.count].filter((part) => part !== undefined).join(" ")}`}
              />
            }
          >
            <span className="truncate">
              {selected?.label}
              {selected?.count === undefined ? null : ` ${selected.count}`}
            </span>
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuRadioGroup value={value} onValueChange={(next) => onChange(String(next))}>
              {tabs.map((tab) => (
                <MenuRadioItem key={tab.value} value={tab.value} closeOnClick>
                  <CheckedLabel>
                    {tab.label}
                    {tab.count === undefined ? null : ` ${tab.count}`}
                  </CheckedLabel>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuPopup>
        </Menu>
      </div>
    </>
  );
}

export interface SideToolSearchProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

const SEARCH_MAX_WIDTH = 240;
const SEARCH_MIN_INLINE_WIDTH = 120;

/**
 * Search that fills its row's free room up to a cap. Without enough room it stays a fixed
 * magnifier that opens the field over the controls to its left, so nothing in the row moves.
 * Its row must be a positioned flex container, since the overlay's reach is measured from the
 * row's start.
 */
export function SideToolSearch({ label, value, onChange }: SideToolSearchProps) {
  const slotRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lensRef = useRef<HTMLButtonElement>(null);
  const fieldId = useId();
  const [room, setRoom] = useState({ inline: true, reach: SEARCH_MAX_WIDTH });
  const [open, setOpen] = useState(false);
  const overlay = !room.inline && open;

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- The strip's free room decides between an inline field and a magnifier.
  useLayoutEffect(() => {
    const slot = slotRef.current;
    const strip = slot?.parentElement;
    if (!slot || !strip) return;
    // Layout offsets, since the panel's open animation transforms its bounding boxes.
    const measure = () => {
      const start = parseFloat(getComputedStyle(strip).paddingLeft);
      const next = {
        inline: slot.offsetWidth >= SEARCH_MIN_INLINE_WIDTH,
        reach: Math.min(SEARCH_MAX_WIDTH, slot.offsetLeft + slot.offsetWidth - start),
      };
      if (next.inline) setOpen(false);
      setRoom((previous) =>
        previous.inline === next.inline && previous.reach === next.reach ? previous : next,
      );
    };
    measure();
    return observeResize([slot, strip], measure);
  }, []);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Focus the field once the overlay has rendered it.
  useLayoutEffect(() => {
    if (overlay) inputRef.current?.focus();
  }, [overlay]);

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- A press outside the open overlay dismisses it.
  useEffect(() => {
    if (!overlay) return;
    const dismiss = (event: PointerEvent) => {
      if (!slotRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss, true);
    return () => document.removeEventListener("pointerdown", dismiss, true);
  }, [overlay]);

  const close = () => {
    setOpen(false);
    lensRef.current?.focus();
  };

  const lensLabel = room.inline
    ? label
    : overlay
      ? "Close search"
      : value
        ? `${label}: “${value}”`
        : label;

  return (
    <div
      ref={slotRef}
      className="relative ml-auto h-8 min-w-8 max-w-60 flex-1 basis-0 sm:h-7 sm:min-w-7"
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (overlay && next && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      {room.inline || overlay ? (
        <div
          id={fieldId}
          className={cn(
            "absolute top-1/2 right-0 -translate-y-1/2",
            room.inline ? "w-full" : "z-10 rounded-md bg-popover shadow-lg/10",
          )}
          style={overlay ? { width: room.reach } : undefined}
        >
          <InputGroup>
            <InputGroupInput
              ref={inputRef}
              aria-label={label}
              type="search"
              size="compact"
              placeholder="Search"
              value={value}
              onChange={(event) => onChange(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (overlay && (event.key === "Escape" || event.key === "Enter")) {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                } else if (event.key === "Escape" && value) {
                  event.stopPropagation();
                  onChange("");
                }
              }}
            />
            <InputGroupAddon align="inline-end">
              {value ? (
                <Button
                  variant="ghost"
                  aria-label="Clear search"
                  size="icon-micro"
                  onClick={() => {
                    inputRef.current?.focus();
                    onChange("");
                  }}
                >
                  <XIcon />
                </Button>
              ) : null}
              {/* Room for the magnifier, which sits over the field's end. */}
              <span aria-hidden className="w-8 shrink-0 sm:w-7" />
            </InputGroupAddon>
          </InputGroup>
        </div>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={lensRef}
              variant={!room.inline && !overlay && value ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={lensLabel}
              aria-controls={room.inline || overlay ? fieldId : undefined}
              aria-expanded={room.inline ? undefined : overlay}
              tabIndex={room.inline ? -1 : undefined}
              className="absolute top-1/2 right-0 z-[11] -translate-y-1/2"
              onClick={() => {
                if (room.inline) inputRef.current?.focus();
                else if (overlay) close();
                else setOpen(true);
              }}
            />
          }
        >
          <SearchIcon />
          {!room.inline && !overlay && value ? (
            <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-info" />
          ) : null}
        </TooltipTrigger>
        <TooltipPopup>{lensLabel}</TooltipPopup>
      </Tooltip>
    </div>
  );
}

/** Compact, semantic columns sized by each tool to fit its host. */
export function SideToolTable({
  label,
  headings,
  className,
  children,
}: {
  label: string;
  headings: Readonly<Record<string, ReactNode>>;
  className?: string;
  children: ReactNode;
}) {
  return (
    <table
      aria-label={label}
      className={cn(
        "w-full table-auto text-left text-xs [&_td]:px-2 [&_td]:py-1 [&_td]:align-middle [&_th]:px-2 [&_th]:py-1.5 [&_tr]:border-b [&_tbody_tr]:hover:bg-muted/40",
        className,
      )}
    >
      <thead className="whitespace-nowrap text-muted-foreground">
        <tr>
          {Object.entries(headings).map(([key, heading]) => (
            <th scope="col" className="font-medium" data-column={key} key={key}>
              {heading}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

/** The compact message for an empty, loading, or unavailable tool list. */
export function SideToolEmpty({
  icon,
  action,
  children,
}: {
  icon?: ReactNode;
  /** A next step, such as clearing filters, shown beneath the message. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <Empty size="compact">
      {icon ? <EmptyMedia variant="icon">{icon}</EmptyMedia> : null}
      <EmptyDescription>{children}</EmptyDescription>
      {action}
    </Empty>
  );
}

const dateFormatters = {
  local: new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }),
  utc: new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: "UTC",
  }),
};

const dayFormatters = {
  local: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short" }),
  utc: new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }),
};

/** Formats a date divider in the same day and month style as a post timestamp. */
export function formatSideToolDay(date: Date, utc: boolean): string {
  return Number.isNaN(date.getTime()) ? "" : dayFormatters[utc ? "utc" : "local"].format(date);
}

/** The heading of a day in a list, with a key that is equal for two times of one day. */
export function sideToolDayHeading(at: string, now: number, utc: boolean) {
  const date = new Date(at);
  const dayKey = (value: Date) => (utc ? value.toISOString().slice(0, 10) : value.toDateString());
  const day = formatSideToolDay(date, utc);
  const key = day ? dayKey(date) : "";
  const near =
    key === dayKey(new Date(now))
      ? "Today"
      : key === dayKey(new Date(now - 24 * 60 * 60_000))
        ? "Yesterday"
        : null;
  return { label: near ? `${near}, ${day}` : day, key };
}

/** The same date and clock format in either time zone. */
export function formatSideToolTime(value: string | number, utc: boolean): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ""
    : dateFormatters[utc ? "utc" : "local"].format(date).replace(",", "");
}

/** A timestamp with its exact instant available on hover. */
export function SideToolTime({ value, utc }: { value: string | number; utc: boolean }) {
  const label = formatSideToolTime(value, utc);
  if (!label) return "–";
  const dateTime = new Date(value).toISOString();
  return (
    <Tooltip>
      <TooltipTrigger
        render={<time dateTime={dateTime} className="whitespace-nowrap tabular-nums" />}
      >
        {label}
      </TooltipTrigger>
      <TooltipPopup>{dateTime}</TooltipPopup>
    </Tooltip>
  );
}

/** Switches every timestamp in the tool between local time and UTC. */
export function SideToolUtcToggle({
  utc,
  onChange,
}: {
  utc: boolean;
  onChange: (utc: boolean) => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Toggle
            size="compact"
            variant="ghost"
            aria-label="Show times in UTC"
            pressed={utc}
            onPressedChange={onChange}
          />
        }
      >
        UTC
      </TooltipTrigger>
      <TooltipPopup>{utc ? "Show local time" : "Show UTC"}</TooltipPopup>
    </Tooltip>
  );
}

/** Copies values and only shows copied feedback on the control that triggered it. */
export function useSideToolCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  const { copyToClipboard, isCopied } = useCopyToClipboard<string>({
    target: "link",
    onCopy: setCopied,
    onError: (error) =>
      toastManager.add(
        stackedThreadToast({ type: "error", title: "Could not copy", description: error.message }),
      ),
  });
  return {
    copy: (value: string, key = value) => copyToClipboard(value, key),
    isCopied: (key: string) => isCopied && copied === key,
  };
}

/** A copy action with a label for assistive technology and feedback after copying. */
export function SideToolCopyButton({
  label,
  tooltip = label,
  size = "icon-sm",
  copied,
  onCopy,
  disabled,
}: {
  label: string;
  tooltip?: string;
  size?: "icon-sm" | "icon-tiny";
  copied: boolean;
  onCopy: () => void;
  disabled?: boolean;
}) {
  const icon = copied ? <CheckIcon /> : <CopyIcon />;
  return (
    <Tooltip>
      {disabled ? (
        // A disabled button takes no pointer events, so the wrapper carries the hint.
        <TooltipTrigger render={<span className="inline-flex" />}>
          <Button variant="ghost" size={size} aria-label={label} disabled>
            {icon}
          </Button>
        </TooltipTrigger>
      ) : (
        <TooltipTrigger
          render={<Button variant="ghost" size={size} aria-label={label} onClick={onCopy} />}
        >
          {icon}
        </TooltipTrigger>
      )}
      <TooltipPopup>{copied ? "Copied" : tooltip}</TooltipPopup>
    </Tooltip>
  );
}
