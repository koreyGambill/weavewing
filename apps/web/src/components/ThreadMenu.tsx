import { useAtomValue } from "@effect/atom-react";
import {
  AlarmClockIcon,
  ArchiveIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  BanIcon,
  BookmarkIcon,
  BotIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  CopyIcon,
  DicesIcon,
  FileDiffIcon,
  FolderIcon,
  FolderPlusIcon,
  FolderTreeIcon,
  GitBranchIcon,
  HashIcon,
  ListFilterIcon,
  type LucideIcon,
  MailIcon,
  MapIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  MessagesSquareIcon,
  MonitorIcon,
  MonitorXIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RefreshCwIcon,
  RepeatIcon,
  SettingsIcon,
  TagIcon,
  TargetIcon,
  TextSearchIcon,
  TimerIcon,
  Trash2Icon,
  UndoIcon,
} from "lucide-react";
import type { ScopedThreadRef } from "@weave/contracts";
import { Fragment, type KeyboardEvent, type MouseEvent, useEffect, useRef } from "react";
import { create } from "zustand";

import { takeContextMenu } from "../contextMenuFallback";
import { shortcutLabelForCommand } from "../keybindings";
import { isMacPlatform } from "../lib/utils";
import { primaryServerKeybindingsAtom } from "../state/server";
import { ThreadLabelDot } from "./sidebar/threadLabelAccent";
import { useThreadLabels } from "./sidebar/useThreadLabels";
import type { ThreadMenuItem } from "./threadActionMenu.logic";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSeparator,
  MenuSub,
  MenuSubPopup,
  MenuSubTrigger,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

const ICONS: Readonly<Record<string, LucideIcon>> = {
  "alarm-clock": AlarmClockIcon,
  archive: ArchiveIcon,
  "arrow-down": ArrowDownIcon,
  "arrow-right": ArrowRightIcon,
  "arrow-up": ArrowUpIcon,
  bookmark: BookmarkIcon,
  bot: BotIcon,
  check: CheckIcon,
  "circle-check": CircleCheckIcon,
  clock: ClockIcon,
  copy: CopyIcon,
  dices: DicesIcon,
  "file-diff": FileDiffIcon,
  folder: FolderIcon,
  "folder-plus": FolderPlusIcon,
  "folder-tree": FolderTreeIcon,
  "git-branch": GitBranchIcon,
  hash: HashIcon,
  "list-filter": ListFilterIcon,
  mail: MailIcon,
  map: MapIcon,
  "message-square": MessageSquareIcon,
  "message-square-plus": MessageSquarePlusIcon,
  "messages-square": MessagesSquareIcon,
  monitor: MonitorIcon,
  "monitor-x": MonitorXIcon,
  pencil: PencilIcon,
  pin: PinIcon,
  "pin-off": PinOffIcon,
  "refresh-cw": RefreshCwIcon,
  repeat: RepeatIcon,
  settings: SettingsIcon,
  tag: TagIcon,
  target: TargetIcon,
  "text-search": TextSearchIcon,
  timer: TimerIcon,
  trash: Trash2Icon,
  undo: UndoIcon,
};

export function ThreadMenuIcon({
  name,
  className,
}: {
  name: string | undefined;
  className?: string;
}) {
  const Icon = name === undefined ? undefined : ICONS[name];
  return Icon ? <Icon aria-hidden className={className} /> : null;
}

export interface ThreadMenuChoice<T extends string> {
  readonly id: T;
  /** The keys held while choosing, which turn "show only" into "hide". */
  readonly event: Pick<globalThis.MouseEvent, "ctrlKey" | "metaKey">;
}

interface OpenMenu {
  readonly items: readonly ThreadMenuItem[];
  readonly position: { readonly x: number; readonly y: number };
  readonly byKeyboard: boolean;
  readonly close: (choice: ThreadMenuChoice<string> | null, restoreFocus?: boolean) => void;
}

const useOpenMenu = create<{ menu: OpenMenu | null }>(() => ({ menu: null }));

function deepActiveElement(): HTMLElement | null {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  return element instanceof HTMLElement ? element : null;
}

/**
 * Opens a thread's menu at the pointer and answers with what was chosen, or null. It is drawn here
 * on desktop as well, because a native menu cannot hold a row of symbols.
 */
export function showThreadMenu<T extends string>(
  items: readonly ThreadMenuItem<T>[],
  position: { readonly x: number; readonly y: number },
): Promise<ThreadMenuChoice<T> | null> {
  return new Promise((resolve) => {
    const opener = deepActiveElement();
    // Text fields always match :focus-visible, so they say nothing about how the menu opened.
    const byKeyboard =
      opener?.matches(":focus-visible") === true &&
      !opener.matches('input, textarea, select, [contenteditable="true"]');
    const close: OpenMenu["close"] = (choice, restoreFocus = true) => {
      if (useOpenMenu.getState().menu !== menu) return;
      release();
      useOpenMenu.setState({ menu: null });
      // Before the answer, so an action that moves the focus, such as Rename, has the last word.
      if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
      resolve(choice as ThreadMenuChoice<T> | null);
    };
    const release = takeContextMenu((restoreFocus) => close(null, restoreFocus));
    const menu: OpenMenu = { items, position, byKeyboard, close };
    useOpenMenu.setState({ menu });
  });
}

export function ThreadMenuHost() {
  const menu = useOpenMenu((state) => state.menu);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- answers an open menu's caller when the host unmounts
  useEffect(() => () => useOpenMenu.getState().menu?.close(null, false), []);
  return menu ? <ThreadMenu key={`${menu.position.x}:${menu.position.y}`} menu={menu} /> : null;
}

type Choose = (item: ThreadMenuItem, event: MouseEvent) => void;

function ThreadMenu({ menu }: { menu: OpenMenu }) {
  const { items, position, byKeyboard, close } = menu;
  const contentRef = useRef<HTMLDivElement>(null);
  const symbols = items.filter((item) => item.inRow);
  const lines = items.filter((item) => !item.inRow);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- listens on the window while the menu is open
  useEffect(() => {
    const onScroll = (event: Event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (!target?.closest('[data-slot="menu-positioner"]')) close(null, false);
    };
    // A click in an embedded page takes the window's focus and reaches nothing else here.
    const onBlur = () => close(null, false);
    // The list also scrolls by itself while threads change, so only the user's own scrolling counts.
    window.addEventListener("wheel", onScroll, { capture: true, passive: true });
    window.addEventListener("touchmove", onScroll, { capture: true, passive: true });
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("wheel", onScroll, { capture: true });
      window.removeEventListener("touchmove", onScroll, { capture: true });
      window.removeEventListener("blur", onBlur);
    };
  }, [close]);
  // oxlint-disable-next-line weave/no-unreasoned-state-sync -- moves the focus to the first symbol once the menu has drawn itself
  useEffect(() => {
    if (!byKeyboard) return;
    const frame = requestAnimationFrame(() => menuItems(contentRef.current)[0]?.focus());
    return () => cancelAnimationFrame(frame);
  }, [byKeyboard]);

  const choose: Choose = (item, event) =>
    close({ id: item.id, event: { ctrlKey: event.ctrlKey, metaKey: event.metaKey } });

  return (
    <Menu
      open
      modal={false}
      onOpenChange={(open, { reason }) => {
        // The item's own click has answered already.
        if (!open && reason !== "item-press") close(null, reason !== "outside-press");
      }}
    >
      <MenuPopup
        aria-label="Thread actions"
        align="start"
        anchor={{
          getBoundingClientRect: () => new DOMRect(position.x, position.y, 0, 0),
        }}
        collisionAvoidance={{ side: "shift", align: "shift" }}
        sideOffset={0}
        finalFocus={false}
        className="w-60"
        onContextMenu={(event) => event.preventDefault()}
      >
        {/* Before the items, as Snooze would open on the right arrow. */}
        <div ref={contentRef} onKeyDownCapture={moveBetweenSymbolsAndLines}>
          <div
            role="group"
            aria-label="Common actions"
            data-thread-menu-row
            className="flex items-center justify-between px-0.5 py-0.5"
          >
            {symbols.map((item) => (
              <SymbolItem key={item.id} item={item} choose={choose} />
            ))}
          </div>
          <MenuSeparator />
          <Lines items={lines} choose={choose} />
        </div>
      </MenuPopup>
    </Menu>
  );
}

const menuItems = (root: HTMLElement | null) => [
  ...(root?.querySelectorAll<HTMLElement>('[role^="menuitem"]:not([data-disabled])') ?? []),
];

/**
 * Left and Right go along the symbols, Up and Down go past the row as one step. The menu itself
 * knows one column only, in which Up from the first line would land on Delete.
 */
function moveBetweenSymbolsAndLines(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const focused = event.target;
  // Keys pressed in a submenu arrive here too, though it is drawn elsewhere.
  if (!(focused instanceof HTMLElement) || !event.currentTarget.contains(focused)) return;
  const all = menuItems(event.currentTarget);
  const symbols = all.filter((item) => item.closest("[data-thread-menu-row]"));
  const lines = all.filter((item) => !symbols.includes(item));
  const symbol = symbols.indexOf(focused);
  let target: HTMLElement | undefined;
  if (symbol >= 0) {
    if (event.key === "ArrowRight") target = symbols[(symbol + 1) % symbols.length];
    else if (event.key === "ArrowLeft") target = symbols.at(symbol - 1);
    else if (event.key === "ArrowDown") target = lines[0];
    else if (event.key === "ArrowUp") target = lines.at(-1);
  } else if (
    (event.key === "ArrowUp" && focused === lines[0]) ||
    (event.key === "ArrowDown" && focused === lines.at(-1))
  )
    target = symbols[0];
  if (!target) return;
  event.preventDefault();
  event.stopPropagation();
  target.focus();
}

// As strong as the lines' text, where a line's own icon is weaker.
const SYMBOL_STRENGTH = "text-foreground opacity-100";

function SymbolItem({ item, choose }: { item: ThreadMenuItem; choose: Choose }) {
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const shortcut = item.command ? shortcutLabelForCommand(keybindings, item.command) : null;
  const naming = {
    "aria-label": item.label,
    title: shortcut ? `${item.label} (${shortcut})` : item.label,
    label: item.label,
    disabled: item.disabled,
  };
  const { children, labelsOf } = item;
  if (children || labelsOf)
    return (
      <MenuSub>
        <MenuSubTrigger variant="icon" openOnHover={false} {...naming}>
          <ThreadMenuIcon name={item.icon} className={SYMBOL_STRENGTH} />
        </MenuSubTrigger>
        <MenuSubPopup side="bottom" sideOffset={4} className={labelsOf ? "w-60" : undefined}>
          <ThreadMenuChoices item={item} choose={choose} />
        </MenuSubPopup>
      </MenuSub>
    );
  const button = (
    <MenuItem variant="icon" onClick={(event) => choose(item, event)} {...naming}>
      <ThreadMenuIcon
        name={item.icon}
        className={item.destructive ? "text-destructive-foreground opacity-100" : SYMBOL_STRENGTH}
      />
    </MenuItem>
  );
  // Apart from the others and red, because it is one careless click away.
  return item.destructive ? <div className="border-s ps-2">{button}</div> : button;
}

/** What a symbol opens: the labels of its threads, or its own lines. */
export function ThreadMenuChoices({ item, choose }: { item: ThreadMenuItem; choose: Choose }) {
  return item.labelsOf ? (
    <ThreadLabelItems threadRefs={item.labelsOf} onNew={(event) => choose(item, event)} />
  ) : (
    <Lines items={item.children ?? []} choose={choose} />
  );
}

/** Each click sets or removes a label, and the menu stays open for the next one. */
function ThreadLabelItems({
  threadRefs,
  onNew,
}: {
  threadRefs: readonly ScopedThreadRef[];
  onNew: (event: MouseEvent) => void;
}) {
  const { labels, canEdit, setLabel } = useThreadLabels(threadRefs);
  return (
    <>
      <MenuItem disabled={!canEdit} onClick={onNew}>
        <PlusIcon aria-hidden />
        <MenuItemLabel>New label…</MenuItemLabel>
      </MenuItem>
      {labels.length > 0 ? <MenuSeparator /> : null}
      {labels.map(({ label, isAttached, isMixed, agent }) => (
        <MenuCheckboxItem
          key={label}
          checked={isAttached}
          closeOnClick={false}
          disabled={!canEdit}
          aria-description={isMixed ? "On some of them" : agent && `Added by ${agent.by}`}
          onCheckedChange={(checked) => void setLabel(label, checked)}
        >
          <span className="flex min-w-0 items-center gap-2">
            <ThreadLabelDot label={label} />
            <MenuItemLabel title={label.length > 24 ? label : undefined}>{label}</MenuItemLabel>
            {isMixed ? (
              <span aria-hidden className="ms-auto text-muted-foreground text-xs">
                Some
              </span>
            ) : null}
            {agent ? (
              <Tooltip>
                <TooltipTrigger
                  render={<span aria-hidden data-agent-label={label} className="ms-auto" />}
                >
                  <BotIcon className="text-muted-foreground" />
                </TooltipTrigger>
                <TooltipPopup>Set by {agent.by}</TooltipPopup>
              </Tooltip>
            ) : null}
          </span>
        </MenuCheckboxItem>
      ))}
    </>
  );
}

const HIDE_CLICK = isMacPlatform(navigator.platform) ? "⌘-click" : "Ctrl+click";

function Lines({ items, choose }: { items: readonly ThreadMenuItem[]; choose: Choose }) {
  const first = items[0];
  return (
    <>
      {items.map((item) => (
        <Fragment key={item.id}>
          {item.separatorBefore && item !== first ? <MenuSeparator /> : null}
          <Line item={item} choose={choose} />
        </Fragment>
      ))}
      {items.some((item) => item.filterMode !== undefined) ? (
        <>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>{HIDE_CLICK} hides them instead</MenuGroupLabel>
          </MenuGroup>
        </>
      ) : null}
    </>
  );
}

function Line({ item, choose }: { item: ThreadMenuItem; choose: Choose }) {
  if (item.header)
    return (
      <MenuGroup>
        <MenuGroupLabel>{item.label}</MenuGroupLabel>
      </MenuGroup>
    );
  if (item.children)
    return (
      <MenuSub>
        <MenuSubTrigger disabled={item.disabled}>
          <ThreadMenuIcon name={item.icon} />
          <MenuItemLabel>{item.label}</MenuItemLabel>
        </MenuSubTrigger>
        <MenuSubPopup className={item.id === "filter" ? "w-64" : "max-w-72"}>
          <Lines items={item.children} choose={choose} />
        </MenuSubPopup>
      </MenuSub>
    );
  if (item.checked !== undefined)
    return (
      <MenuCheckboxItem
        checked={item.checked}
        closeOnClick
        disabled={item.disabled}
        onClick={(event) => choose(item, event)}
      >
        <MenuItemLabel>{item.label}</MenuItemLabel>
      </MenuCheckboxItem>
    );
  const { filterMode } = item;
  const shown = filterMode === "only" ? "shown only" : filterMode === "hide" ? "hidden" : null;
  return (
    <MenuItem
      disabled={item.disabled}
      onClick={(event) => choose(item, event)}
      aria-label={
        item.detail ? [item.label, item.detail, shown].filter(Boolean).join(", ") : undefined
      }
    >
      <ThreadMenuIcon name={item.icon} />
      {/* A branch name can outgrow the menu. */}
      <MenuItemLabel title={item.label.length > 28 ? item.label : undefined}>
        {item.label}
      </MenuItemLabel>
      {item.detail ? (
        <MenuItemDetail truncate={filterMode !== undefined}>{item.detail}</MenuItemDetail>
      ) : null}
      {filterMode === "only" ? <CheckIcon aria-hidden className="size-3.5" /> : null}
      {filterMode === "hide" ? <BanIcon aria-hidden className="size-3.5" /> : null}
    </MenuItem>
  );
}
