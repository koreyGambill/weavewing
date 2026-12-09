import { Tabs } from "@base-ui/react/tabs";
import { CheckIcon, CopyIcon, SearchIcon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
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
}: {
  name: string;
  views?: ReactNode;
  summary?: ReactNode;
  search: ReactNode;
  filter: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className="sticky top-0 z-[1] overflow-x-auto border-b bg-background">
      <div className="flex min-w-max items-center gap-1.5 px-2 py-1 text-xs">
        <h3 className="shrink-0 font-semibold">{name}</h3>
        {views}
        {summary}
        <div className="min-w-20 flex-1">{search}</div>
        {filter}
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
      </div>
    </div>
  );
}

/** Keyboard-navigable tabs for a strip inside a Base UI Tabs root. */
export function SideToolTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: ReadonlyArray<{ value: string; label: string; count: number }>;
}) {
  return (
    <Tabs.List aria-label={label} className="flex shrink-0 items-center gap-0.5">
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
  );
}

/** Search within a tool. Escape clears the query before it can close the host. */
export function SideToolSearch({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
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

/** Compact, semantic columns with space to scroll on narrow hosts. */
export function SideToolTable({
  label,
  headings,
  children,
}: {
  label: string;
  headings: Readonly<Record<string, ReactNode>>;
  children: ReactNode;
}) {
  return (
    <div className="overflow-x-auto">
      <table
        aria-label={label}
        className="w-full min-w-100 text-left text-xs [&_td]:px-2 [&_td]:py-1 [&_td]:align-middle [&_th]:px-2 [&_th]:py-1.5 [&_tr]:border-b [&_tbody_tr]:hover:bg-muted/40"
      >
        <thead className="whitespace-nowrap text-muted-foreground">
          <tr>
            {Object.entries(headings).map(([key, heading]) => (
              <th scope="col" className="font-medium" key={key}>
                {heading}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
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
  return Number.isNaN(date.getTime()) ? "" : dateFormatters[utc ? "utc" : "local"].format(date);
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
