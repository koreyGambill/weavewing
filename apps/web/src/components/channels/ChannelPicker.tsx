import { BellOffIcon, ChevronDownIcon } from "lucide-react";
import { memo, useLayoutEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { WithHint } from "./WithHint";
import { useChannelRowMenu, useMutedText } from "./ChannelMute";
import type { ChannelRow } from "./channelRows";

type PickerProps = {
  rows: readonly ChannelRow[];
  /** Null while all channels show. */
  selected: string | null;
  select: (key: string | null) => void;
  canChange: (entry: ChannelRow["entries"][number]) => boolean;
};

const count = (value: number) => (value > 99 ? "99+" : value);

/** How much is new, in red or amber only where something waits for the user. */
export function ChannelCount({ row }: { row: Pick<ChannelRow, "unread" | "waiting" | "urgent"> }) {
  const { unread, waiting, urgent } = row;
  if (waiting === 0 && unread === 0) return null;
  return (
    <span
      className={cn(
        "shrink-0 text-xs font-semibold tabular-nums",
        waiting === 0
          ? "text-info-foreground"
          : urgent
            ? "text-destructive-foreground"
            : "text-warning-foreground",
      )}
    >
      {count(waiting || unread)}
      <span className="sr-only">{waiting ? " waiting for you" : " unread"}</span>
    </span>
  );
}

function MutedIcon({ row }: { row: ChannelRow }) {
  const text = useMutedText(row.entries[0]!.channel);
  return (
    <Tooltip>
      <TooltipTrigger render={<span className="shrink-0 self-center" />}>
        <BellOffIcon aria-hidden className="size-3" />
        <span className="sr-only">{text}</span>
      </TooltipTrigger>
      <TooltipPopup>{text}</TooltipPopup>
    </Tooltip>
  );
}

const totals = (rows: readonly ChannelRow[]) => ({
  unread: rows.reduce((sum, { unread }) => sum + unread, 0),
  waiting: 0,
  urgent: false,
});

type ItemProps = {
  /** Cut off by the two rows, so nothing should reach it. */
  hidden?: boolean;
  row: ChannelRow;
  active: boolean;
  select: (key: string) => void;
  openMenu: (key: string, event: React.MouseEvent) => void;
};

/** Every message changes the channel list, so an entry draws again only for what it shows. */
const sameItem = (before: ItemProps, after: ItemProps) =>
  before.active === after.active &&
  before.hidden === after.hidden &&
  (["name", "machine", "muted", "unread", "waiting", "urgent"] as const).every(
    (field) => before.row[field] === after.row[field],
  ) &&
  before.row.entries[0]!.channel.mutedUntil === after.row.entries[0]!.channel.mutedUntil;

function useRowMenu(rows: readonly ChannelRow[], canChange: PickerProps["canChange"]) {
  const openMenu = useChannelRowMenu();
  return useStableCallback((key: string, event: React.MouseEvent) => {
    const entries = rows.find((row) => row.key === key)?.entries.filter(canChange) ?? [];
    if (entries.length === 0) return;
    event.preventDefault();
    void openMenu(entries, { x: event.clientX, y: event.clientY });
  });
}

function ChannelLabel({ row }: { row: ChannelRow }) {
  return (
    <>
      {row.alerts ? null : <span className="opacity-60"># </span>}
      {row.name}
      {row.machine ? <span className="font-normal opacity-60"> · {row.machine}</span> : null}
    </>
  );
}

const ListItem = memo(function ListItem({ row, active, select, openMenu }: ItemProps) {
  return (
    <WithHint hint={row.name}>
      <ListRow
        row={row}
        active={active}
        onClick={() => select(row.key)}
        onContextMenu={(event) => openMenu(row.key, event)}
        after={row.muted ? <MutedIcon row={row} /> : null}
      >
        <ChannelLabel row={row} />
      </ListRow>
    </WithHint>
  );
}, sameItem);

const PillItem = memo(function PillItem({ hidden, row, active, select, openMenu }: ItemProps) {
  return (
    <WithHint hint={row.machine ? `${row.name} · ${row.machine}` : row.name}>
      <Pill
        inert={hidden}
        row={row}
        active={active}
        onClick={() => select(row.key)}
        onContextMenu={(event) => openMenu(row.key, event)}
      >
        <ChannelLabel row={row} />
      </Pill>
    </WithHint>
  );
}, sameItem);

/** The channels at the side of a wide page, with whole names on up to three lines. */
export function ChannelList({ rows, selected, select, canChange }: PickerProps) {
  const openMenu = useRowMenu(rows, canChange);
  return (
    <nav
      aria-label="Channels"
      className="hidden min-h-0 w-52 shrink-0 border-r @min-[600px]/side-tool:flex"
    >
      <ScrollArea className="min-h-0 flex-1" scrollFade scrollFadePadding={false}>
        <div className="grid gap-px p-1.5">
          <ListRow row={totals(rows)} active={selected === null} onClick={() => select(null)}>
            All
          </ListRow>
          {rows.map((row) => (
            <ListItem
              key={row.key}
              row={row}
              active={row.key === selected}
              select={select}
              openMenu={openMenu}
            />
          ))}
        </div>
      </ScrollArea>
    </nav>
  );
}

function ListRow({
  row,
  active,
  after,
  children,
  ...button
}: {
  row: Parameters<typeof ChannelCount>[0]["row"] & { muted?: boolean };
  active: boolean;
  after?: React.ReactNode;
} & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        "flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-2 py-0.5 text-start text-sm leading-snug outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:bg-accent aria-pressed:text-foreground",
        row.unread > 0 ? "font-semibold text-foreground" : "text-muted-foreground",
        row.muted && "opacity-70",
      )}
      {...button}
    >
      <span className="line-clamp-3 min-w-0 flex-1 wrap-anywhere">{children}</span>
      {after}
      <ChannelCount row={row} />
    </button>
  );
}

/** The channels above a narrow page. Two rows of them show until the reader opens the rest. */
export function ChannelPills({ rows, selected, select, canChange }: PickerProps) {
  const [open, setOpen] = useState(false);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(() => new Set());
  const [arranged, setArranged] = useState<readonly string[]>([]);
  const openMenu = useRowMenu(rows, canChange);
  const list = useRef<HTMLDivElement>(null);
  const wanted = (row: ChannelRow) => row.unread > 0 || row.waiting > 0 || row.key === selected;
  const position = (row: ChannelRow) => {
    const index = arranged.indexOf(row.key);
    return index === -1 ? Infinity : index;
  };
  const shown = [...rows].sort((a, b) => position(a) - position(b) || 0);
  // News and the selected channel come before channels without news, in the two rows and behind
  // them. As long as they all have room there, no pill moves.
  if (!open && shown.some((row) => hidden.has(row.key) && wanted(row))) {
    // The selected one comes before other news, so that it is always there.
    const rank = (row: ChannelRow) =>
      row.alerts ? 0 : row.key === selected && hidden.has(row.key) ? 1 : wanted(row) ? 2 : 3;
    const next = [...shown].sort((a, b) => rank(a) - rank(b)).map(({ key }) => key);
    if (next.join() !== shown.map(({ key }) => key).join()) setArranged(next);
  }
  const order = shown.map(({ key }) => key).join();
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- only the laid out pills tell which of them the two rows have room for
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    const update = () => {
      const pills = [...node.children] as HTMLElement[];
      const secondRow = [...new Set(pills.map(({ offsetTop }) => offsetTop))][1] ?? Infinity;
      // "All" stands before the channels.
      const next = order.split(",").filter((_, index) => pills[index + 1]!.offsetTop > secondRow);
      setHidden((current) =>
        current.size === next.length && next.every((key) => current.has(key))
          ? current
          : new Set(next),
      );
    };
    update();
    return observeResize([node, ...node.children], update);
  }, [list, order]);
  const news = rows.filter(
    (row) => hidden.has(row.key) && (row.unread > 0 || row.waiting > 0),
  ).length;
  return (
    <div className="flex min-w-0 items-start gap-1 @min-[600px]/side-tool:hidden">
      <div
        ref={list}
        role="group"
        aria-label="Channels"
        className={cn(
          "relative flex min-w-0 flex-1 flex-wrap gap-1.5",
          open ? "max-h-56 overflow-y-auto" : "max-h-[3.875rem] overflow-hidden",
        )}
      >
        <Pill row={totals(rows)} active={selected === null} onClick={() => select(null)}>
          All
        </Pill>
        {shown.map((row) => (
          <PillItem
            key={row.key}
            hidden={!open && hidden.has(row.key)}
            row={row}
            active={row.key === selected}
            select={select}
            openMenu={openMenu}
          />
        ))}
      </div>
      {hidden.size > 0 || open ? (
        <button
          type="button"
          aria-expanded={open}
          aria-label={
            open || news === 0
              ? undefined
              : `${hidden.size} more channels, ${news} with new messages`
          }
          // Beside the second row, open or not, so the same spot closes it again.
          className={cn(
            "mt-8.5 inline-flex h-7 shrink-0 cursor-pointer items-center gap-0.5 rounded-full px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
            news > 0 && !open && "font-semibold text-info-foreground",
          )}
          onClick={() => setOpen(!open)}
        >
          {open ? "Less" : `${hidden.size} more${news > 0 ? ` · ${news} new` : ""}`}
          <ChevronDownIcon aria-hidden className={cn("size-3.5", open && "rotate-180")} />
        </button>
      ) : null}
    </div>
  );
}

function Pill({
  row,
  active,
  children,
  ...button
}: {
  row: Parameters<typeof ChannelCount>[0]["row"] & { muted?: boolean };
  active: boolean;
} & React.ComponentProps<"button">) {
  return (
    <button
      type="button"
      aria-pressed={active}
      className={cn(
        "group inline-flex h-7 max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset aria-pressed:border-foreground aria-pressed:bg-foreground aria-pressed:text-background aria-pressed:**:text-background",
        row.unread > 0
          ? "font-semibold text-foreground"
          : "text-muted-foreground hover:text-foreground",
        row.muted && "opacity-70",
      )}
      {...button}
    >
      <span className="max-w-48 truncate">{children}</span>
      <ChannelCount row={row} />
    </button>
  );
}
