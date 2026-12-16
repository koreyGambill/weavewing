import { Tabs } from "@base-ui/react/tabs";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { cn } from "../lib/utils";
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
  const [searchOpen, setSearchOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const searchButton = useRef<HTMLButtonElement>(null);

  const closeSearch = () => {
    setSearchOpen(false);
    searchButton.current?.focus();
  };

  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- Focus the input after the compact strip has made it visible.
  useLayoutEffect(() => {
    if (searchOpen) inputRef.current?.focus();
  }, [searchOpen]);

  return (
    <div
      aria-label={`${name} controls`}
      role="group"
      className="sticky top-0 z-[1] flex min-w-0 items-center gap-1 px-2 py-1 text-xs border-b bg-background"
    >
      <div className={cn("contents", search && searchOpen && "@max-[520px]/side-tool:hidden")}>
        {views}
        {summary ? (
          <div className="min-w-0 truncate @max-[520px]/side-tool:flex-1">{summary}</div>
        ) : null}
      </div>
      {search && (
        <>
          <div
            className={cn("min-w-0 flex-1", !searchOpen && "hidden @min-[520px]/side-tool:block")}
          >
            <SideToolSearchField
              {...search}
              inputRef={inputRef}
              onEmptyEscape={(event) => {
                if (!searchOpen || !searchButton.current?.offsetWidth) return;
                event.stopPropagation();
                closeSearch();
              }}
            />
          </div>
          <div className="ml-auto shrink-0 @min-[520px]/side-tool:hidden">
            <Button
              ref={searchButton}
              variant={search.value && !searchOpen ? "secondary" : "ghost"}
              size="icon-sm"
              aria-label={
                searchOpen ? (search.value ? "Clear search" : "Close search") : search.label
              }
              aria-expanded={searchOpen}
              onClick={() => {
                if (!searchOpen) {
                  setSearchOpen(true);
                } else if (search.value) {
                  search.onChange("");
                  inputRef.current?.focus();
                } else {
                  closeSearch();
                }
              }}
            >
              {searchOpen ? <XIcon /> : <SearchIcon />}
            </Button>
          </div>
        </>
      )}
      {filter}
      <div
        className={cn(
          "hidden shrink-0 items-center gap-1",
          wideActions ? "@min-[640px]/side-tool:flex" : "@min-[400px]/side-tool:flex",
          !search && "ml-auto",
        )}
      >
        {actions}
      </div>
      {overflowActions ? (
        <div
          className={cn(
            "shrink-0",
            wideActions ? "@min-[640px]/side-tool:hidden" : "@min-[400px]/side-tool:hidden",
            wideActions && !search && "ml-auto",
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
}: {
  label: string;
  tabs: ReadonlyArray<{ value: string; label: string; count?: number }>;
  value: string;
  onChange: (value: string) => void;
}) {
  const selected = tabs.find((tab) => tab.value === value);
  return (
    <>
      <Tabs.List
        aria-label={label}
        className="hidden shrink-0 items-center gap-0.5 @min-[500px]/side-tool:flex"
      >
        {tabs.map((tab) => (
          <Tabs.Tab
            key={tab.value}
            value={tab.value}
            className="flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-1 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-active:bg-accent data-active:text-foreground pointer-coarse:min-h-8"
          >
            {tab.label}
            {tab.count === undefined ? null : (
              <span className="tabular-nums opacity-75">{tab.count}</span>
            )}
          </Tabs.Tab>
        ))}
      </Tabs.List>
      <div className="mr-auto min-w-0 @min-[500px]/side-tool:hidden">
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

function SideToolSearchField({
  label,
  value,
  onChange,
  inputRef,
  onEmptyEscape,
}: SideToolSearchProps & {
  inputRef: React.RefObject<HTMLInputElement | null>;
  onEmptyEscape: (event: React.KeyboardEvent<HTMLInputElement>) => void;
}) {
  return (
    <InputGroup>
      <InputGroupAddon>
        <SearchIcon />
      </InputGroupAddon>
      <InputGroupInput
        ref={inputRef}
        aria-label={label}
        type="search"
        size="compact"
        placeholder="Search"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          if (value) {
            event.stopPropagation();
            onChange("");
          } else {
            onEmptyEscape(event);
          }
        }}
      />
      {value ? (
        <InputGroupAddon align="inline-end" className="@max-[520px]/side-tool:hidden">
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
        </InputGroupAddon>
      ) : null}
    </InputGroup>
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
            variant="outline"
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
