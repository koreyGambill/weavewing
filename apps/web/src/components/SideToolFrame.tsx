import { Tabs } from "@base-ui/react/tabs";
import {
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  EllipsisIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState, type ReactNode, type RefObject } from "react";
import { cn } from "../lib/utils";
import { CheckedLabel } from "./ToolFilterMenuTrigger";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./ui/input-group";
import { Button } from "./ui/button";
import { Empty, EmptyDescription, EmptyMedia } from "./ui/empty";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { Toggle } from "./ui/toggle";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** A tool's own strip, in reading order. The tool host supplies window controls. */
export function SideToolStrip({
  name,
  views,
  summary,
  search,
  filter,
  actions,
  overflowActions,
}: {
  name: string;
  views?: ReactNode;
  summary?: ReactNode;
  search: ReactNode;
  filter: ReactNode;
  actions: ReactNode;
  overflowActions: ReactNode;
}) {
  return (
    <div
      aria-label={`${name} controls`}
      role="group"
      className="sticky top-0 z-[1] flex min-w-0 items-center gap-1 px-2 py-1 text-xs border-b bg-background"
    >
      {views}
      {summary ? (
        <div className="min-w-0 truncate @max-[520px]/side-tool:flex-1">{summary}</div>
      ) : null}
      {search}
      {filter}
      <div className="hidden shrink-0 items-center gap-1 @min-[400px]/side-tool:flex">
        {actions}
      </div>
      <div className="shrink-0 @min-[400px]/side-tool:hidden">
        <Menu>
          <MenuTrigger
            render={<Button variant="ghost" size="icon-sm" aria-label={`${name} actions`} />}
          >
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">{overflowActions}</MenuPopup>
        </Menu>
      </div>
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
  tabs: ReadonlyArray<{ value: string; label: string; count: number }>;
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
            {tab.label} <span className="tabular-nums opacity-75">{tab.count}</span>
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
                aria-label={`${label}: ${selected?.label} ${selected?.count}`}
              />
            }
          >
            <span className="truncate">
              {selected?.label} {selected?.count}
            </span>
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            <MenuRadioGroup value={value} onValueChange={(next) => onChange(String(next))}>
              {tabs.map((tab) => (
                <MenuRadioItem key={tab.value} value={tab.value} closeOnClick>
                  <CheckedLabel>
                    {tab.label} {tab.count}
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

interface SideToolSearchProps {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

/** An inline search field that opens from an icon in compact tool hosts. */
export function SideToolSearch(props: SideToolSearchProps) {
  const compactRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <div className="hidden min-w-0 flex-1 @min-[520px]/side-tool:block">
        <SideToolSearchField {...props} />
      </div>
      <div className="ml-auto shrink-0 @min-[520px]/side-tool:hidden">
        <Popover>
          <PopoverTrigger
            render={
              <Button
                variant={props.value ? "secondary" : "ghost"}
                size="icon-sm"
                aria-label={props.label}
              />
            }
          >
            <SearchIcon />
          </PopoverTrigger>
          <PopoverPopup
            aria-label={props.label}
            initialFocus={compactRef}
            width="sm"
            align="end"
            padding="compact"
          >
            <SideToolSearchField {...props} focusRef={compactRef} />
          </PopoverPopup>
        </Popover>
      </div>
    </>
  );
}

function SideToolSearchField({
  label,
  value,
  onChange,
  focusRef,
}: SideToolSearchProps & {
  focusRef?: RefObject<HTMLInputElement | null>;
}) {
  const fieldRef = useRef<HTMLInputElement>(null);
  const inputRef = focusRef ?? fieldRef;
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
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            onChange("");
          }
        }}
      />
      {value ? (
        <InputGroupAddon align="inline-end">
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
        "w-full table-fixed text-left text-xs [&_td]:px-2 [&_td]:py-1 [&_td]:align-middle [&_th]:px-2 [&_th]:py-1.5 [&_tr]:border-b [&_tbody_tr]:hover:bg-muted/40",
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
export function SideToolEmpty({ icon, children }: { icon?: ReactNode; children: ReactNode }) {
  return (
    <Empty size="compact">
      {icon ? <EmptyMedia variant="icon">{icon}</EmptyMedia> : null}
      <EmptyDescription>{children}</EmptyDescription>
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
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size={size}
            aria-label={label}
            onClick={onCopy}
            disabled={disabled}
          />
        }
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </TooltipTrigger>
      <TooltipPopup>{copied ? "Copied" : tooltip}</TooltipPopup>
    </Tooltip>
  );
}
