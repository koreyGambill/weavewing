import {
  BellIcon,
  BellOffIcon,
  CheckIcon,
  ChevronDownIcon,
  EllipsisIcon,
  HashIcon,
  PlusIcon,
} from "lucide-react";

import type { ChannelEntry } from "../../state/channels";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useChannelRowMenu, useMutedText } from "./ChannelMute";

export const ALERTS_VIEW = "alerts";

export function channelViewKey(entry: ChannelEntry) {
  return entry.channel.kind === "alerts" ? ALERTS_VIEW : entry.key;
}

export function ChannelName({
  entries,
  qualified = false,
  icon = false,
}: {
  entries: readonly ChannelEntry[];
  qualified?: boolean;
  icon?: boolean;
}) {
  const first = entries[0]!;
  const combined = first.channel.kind === "alerts";
  const label = qualified && !combined ? first.label : first.channel.name;
  const muted = entries.every(({ channel }) => channel.settings.unreadDot === "muted");
  const mutedText = useMutedText(first.channel);
  let unread = 0;
  let urgent = 0;
  let alerts = 0;
  let pending = 0;
  for (const { channel } of entries) {
    if (channel.settings.unreadDot !== "muted")
      unread += channel.unreadCount + (channel.unreadAnswers?.count ?? 0);
    urgent += channel.unacknowledgedAlerts?.urgent ?? 0;
    alerts += channel.unacknowledgedAlerts?.important ?? 0;
    if (channel.settings.mustAcknowledge) pending += channel.unacknowledgedCount;
  }
  alerts += urgent;
  const count = alerts || pending;
  const noun = alerts ? "alert" : "post";
  const Icon = combined ? BellIcon : HashIcon;
  return (
    <>
      {icon ? <Icon aria-hidden /> : null}
      <span
        className={`min-w-0 flex-1 text-start wrap-anywhere whitespace-normal ${unread ? "font-semibold" : ""}`}
      >
        {label}
      </span>
      {muted ? (
        <Tooltip>
          <TooltipTrigger render={<span className="shrink-0" />}>
            <BellOffIcon aria-hidden className="size-3 text-muted-foreground" />
            <span className="sr-only">{mutedText}</span>
          </TooltipTrigger>
          <TooltipPopup>{mutedText}</TooltipPopup>
        </Tooltip>
      ) : null}
      {unread > 0 ? (
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {unread}
          <span className="sr-only"> unread</span>
        </span>
      ) : null}
      {count > 0 ? (
        <span
          className={`shrink-0 tabular-nums ${urgent ? "text-destructive-foreground" : "text-warning-foreground"}`}
        >
          <span aria-hidden>{count}</span>
          <span className="sr-only">
            {count} unacknowledged {noun}
            {count === 1 ? "" : "s"}
          </span>
        </span>
      ) : null}
    </>
  );
}

function CreateChannelButton({ onClick }: { onClick: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-sm-pill"
            variant="outline"
            aria-label="Create channel"
            onClick={onClick}
          />
        }
      >
        <PlusIcon aria-hidden />
      </TooltipTrigger>
      <TooltipPopup>Create channel</TooltipPopup>
    </Tooltip>
  );
}

/** The same channel groups power the compact picker, expanded sidebar, and channel rail. */
export function channelGroups(entries: readonly ChannelEntry[]) {
  const alerts: ChannelEntry[] = [];
  const custom = new Map<ChannelEntry["environmentId"], ChannelEntry[]>();
  for (const entry of entries) {
    if (entry.channel.kind === "alerts") alerts.push(entry);
    else {
      const group = custom.get(entry.environmentId);
      if (group) group.push(entry);
      else custom.set(entry.environmentId, [entry]);
    }
  }
  return [
    ...(alerts.length ? [{ key: ALERTS_VIEW, label: null, rows: [alerts] }] : []),
    ...Array.from(custom, ([key, items]) => ({
      key,
      label: items[0]!.machineLabel,
      rows: items.map((item) => [item]),
    })),
  ];
}

type BrowserProps = {
  entries: readonly ChannelEntry[];
  selected: readonly ChannelEntry[];
  select: (key: string) => void;
  create?: (() => void) | undefined;
  /** Whether this device may change the channel. */
  canChange: (entry: ChannelEntry) => boolean;
};

export function ChannelBrowserSidebar({
  entries,
  selected,
  select,
  create,
  canChange,
}: BrowserProps) {
  const openMenu = useChannelRowMenu();
  const selectedKey = channelViewKey(selected[0]!);
  return (
    <nav
      aria-label="Channel list"
      className="hidden min-h-0 w-52 shrink-0 flex-col border-r @min-[520px]/side-tool:flex"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 py-2">
        <span className="text-sm font-semibold">Channels</span>
        {create ? <CreateChannelButton onClick={create} /> : null}
      </div>
      <ScrollArea
        className="min-h-0 flex-1"
        scrollFade
        scrollFadePadding={false}
        viewportTabIndex={-1}
      >
        <div className="grid gap-2 px-1 pb-2">
          {channelGroups(entries).map((group) => (
            <div key={group.key} className="grid grid-cols-[minmax(0,1fr)]">
              {group.label ? (
                <div className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground wrap-anywhere">
                  {group.label}
                </div>
              ) : null}
              {group.rows.map((row) => {
                const key = channelViewKey(row[0]!);
                const changeable = row.filter(canChange);
                return (
                  <div
                    key={key}
                    className="group/channel grid grid-cols-[minmax(0,1fr)_auto] items-center"
                    onContextMenu={(event) => {
                      if (changeable.length === 0) return;
                      event.preventDefault();
                      void openMenu(changeable, { x: event.clientX, y: event.clientY });
                    }}
                  >
                    <Button
                      size="sm-multiline"
                      variant="ghost-toggle"
                      aria-pressed={key === selectedKey}
                      onClick={() => select(key)}
                    >
                      <ChannelName entries={row} icon />
                    </Button>
                    {changeable.length > 0 ? (
                      // Its lane stays, so showing it moves nothing.
                      <div className="opacity-0 group-focus-within/channel:opacity-100 group-hover/channel:opacity-100 pointer-coarse:opacity-100">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`More for ${row[0]!.channel.name}`}
                          aria-haspopup="menu"
                          // Tab walks from channel to channel; the menu key opens this from the row.
                          tabIndex={-1}
                          onClick={(event) => {
                            const { left, bottom } = event.currentTarget.getBoundingClientRect();
                            void openMenu(changeable, { x: left, y: bottom });
                          }}
                        >
                          <EllipsisIcon aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </ScrollArea>
    </nav>
  );
}

export function ChannelBrowserHeader({ entries, selected, select, create }: BrowserProps) {
  const selectedKey = channelViewKey(selected[0]!);
  return (
    <div className="flex shrink-0 items-center justify-between gap-2 border-b px-2 py-1 @min-[520px]/side-tool:hidden">
      <div className="flex min-w-0">
        <Menu>
          <MenuTrigger
            render={
              <Button variant="outline" size="sm-multiline" className="max-w-full min-w-0 shrink" />
            }
          >
            <span className="sr-only">Switch channel: </span>
            <ChannelName entries={selected} qualified icon />
            <ChevronDownIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="start" className="w-80">
            {channelGroups(entries).map((group) => (
              <MenuGroup key={group.key}>
                {group.label ? (
                  <MenuGroupLabel className="wrap-anywhere">{group.label}</MenuGroupLabel>
                ) : null}
                {group.rows.map((row) => {
                  const key = channelViewKey(row[0]!);
                  return (
                    <MenuItem
                      key={key}
                      aria-current={key === selectedKey ? "true" : undefined}
                      onClick={() => select(key)}
                    >
                      <ChannelName entries={row} icon />
                      {key === selectedKey ? <CheckIcon aria-hidden /> : null}
                    </MenuItem>
                  );
                })}
              </MenuGroup>
            ))}
          </MenuPopup>
        </Menu>
      </div>
      {create ? <CreateChannelButton onClick={create} /> : null}
    </div>
  );
}
