import type { ContextMenuItem, KeybindingCommand, ScopedThreadRef } from "@weave/contracts";
import type { SnoozePreset } from "@weave/client-runtime/state/thread-settled";

import type { SidebarFilterKindId, SidebarFilterMode } from "./sidebar/sidebarFilters";

export type ThreadActionMenuId =
  | "find"
  | "changes"
  | "todos"
  | "automations"
  | "open-in-workmap"
  | "side-chat"
  | "new-thread-on-branch"
  | "filter"
  | `filter:${string}`
  | "change-folder"
  | "project-settings"
  | "pin"
  | "unpin"
  | "settle"
  | "unsettle"
  | "settle-delegates"
  | "auto-settle"
  | "auto-settle:enabled"
  | "auto-settle:disabled"
  | "snooze"
  | `snooze:${string}`
  | "unsnooze"
  | "group-add"
  | "group-new"
  | "move-up"
  | "move-down"
  | "reroll-glyph"
  | "edit-labels"
  | "rename"
  | "regenerate-title"
  | "mark-unread"
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "copy-thread"
  | "copy-thread-id"
  | "handoff-thread"
  | "archive"
  | "delete";

/** An entry of the thread menu: a line, or a symbol in the row above the lines. */
export interface ThreadMenuItem<T extends string = string> extends Omit<
  ContextMenuItem<T>,
  "children"
> {
  readonly inRow?: boolean;
  /** The command whose shortcut the symbol's tooltip names. */
  readonly command?: KeybindingCommand;
  /** Set on Labels: the thread whose labels the symbol opens to choose from. */
  readonly labelsOf?: ScopedThreadRef;
  /** Set on a filter value: how the list is filtered by it, or null while it is not. */
  readonly filterMode?: SidebarFilterMode | null;
  readonly children?: readonly ThreadMenuItem<T>[];
}

/** One value a thread has that the list can be filtered by, such as its project. */
export interface ThreadFilterValue {
  readonly kind: SidebarFilterKindId;
  readonly id: string;
  readonly label: string;
  readonly mode: SidebarFilterMode | null;
}

const FILTER_KINDS: Record<SidebarFilterKindId, { readonly label: string; readonly icon: string }> =
  {
    project: { label: "Project", icon: "folder" },
    computer: { label: "Computer", icon: "monitor" },
    provider: { label: "Provider", icon: "bot" },
    label: { label: "Label", icon: "tag" },
    arc: { label: "Arc", icon: "target" },
  };
const FILTER_ORDER: readonly SidebarFilterKindId[] = [
  "project",
  "computer",
  "provider",
  "label",
  "arc",
];

export const threadFilterItemId = ({ kind, id }: Pick<ThreadFilterValue, "kind" | "id">) =>
  `filter:${kind}:${id}` as const;

export type DraftActionMenuId =
  | "copy"
  | "copy-path"
  | "copy-branch"
  | "project-settings"
  | "discard";

export function buildDraftActionMenuItems(options: {
  readonly hasPath: boolean;
  readonly hasBranch: boolean;
  readonly hasProject: boolean;
}): ReadonlyArray<ContextMenuItem<DraftActionMenuId>> {
  return [
    {
      id: "copy",
      label: "Copy",
      icon: "copy",
      disabled: !options.hasPath && !options.hasBranch,
      children: [
        ...(options.hasPath ? [{ id: "copy-path" as const, label: "Path", icon: "folder" }] : []),
        ...(options.hasBranch
          ? [{ id: "copy-branch" as const, label: "Branch", icon: "git-branch" }]
          : []),
      ],
    },
    ...(options.hasProject
      ? [{ id: "project-settings" as const, label: "Project settings", icon: "settings" }]
      : []),
    {
      id: "discard",
      label: "Discard draft",
      icon: "trash",
      destructive: true,
      separatorBefore: true,
    },
  ];
}

export interface ThreadActionMenuState {
  readonly canOperate: boolean;
  readonly canHandoffThread?: boolean;
  /** Set when the thread can have delegates and this connection may settle them. */
  readonly canSettleDelegates?: boolean;
  readonly canFind?: boolean;
  readonly canOpenChanges?: boolean;
  readonly showThreadTools?: boolean;
  /** Set when the thread can appear on the Workmap: not archived and not a side chat. */
  readonly canOpenInWorkmap?: boolean;
  readonly canOpenSideChat?: boolean;
  readonly branch: string | null;
  /** The thread's values to filter the list by; empty where no list is beside the menu. */
  readonly filters: readonly ThreadFilterValue[];
  readonly isPinned: boolean;
  readonly isSettled: boolean;
  readonly autoSettleEnabled: boolean;
  readonly isSnoozed: boolean;
  readonly canSnoozeNow: boolean;
  readonly isRegeneratingTitle: boolean;
  /** Archive rejects attached providers, so disable it while running. */
  readonly isRunning: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly autoSettleOptOut: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly titleRegeneration: boolean;
  };
  readonly snoozePresets: ReadonlyArray<SnoozePreset>;
  /** The thread whose labels can be chosen from this menu. */
  readonly labelsOf?: ScopedThreadRef;
  /** Whether this connection can change a thread's working folder. */
  readonly canChangeFolder?: boolean;
  /** Set when Active keeps a manual order that Move up and down can change. */
  readonly order?: {
    readonly canMoveUp: boolean;
    readonly canMoveDown: boolean;
  } | null;
}

/** Entries only the thread list has, because they come from its arcs, labels and computers. */
export interface ThreadMenuExtras<T extends string> {
  readonly agentLabels?: ThreadMenuItem<T> | undefined;
  /** What "Arc or folder" opens. */
  readonly groups?: readonly ThreadMenuItem<T | ThreadActionMenuId>[] | undefined;
  readonly removeEnvironment?: ThreadMenuItem<T> | undefined;
}

/** Local navigation, read markers, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  if (action.startsWith("group") || action.startsWith("filter")) return false;
  return ![
    "handoff-thread",
    "move-up",
    "move-down",
    "find",
    "changes",
    "todos",
    "automations",
    "open-in-workmap",
    "new-thread-on-branch",
    "project-settings",
    "mark-unread",
    "copy",
    "copy-path",
    "copy-branch",
    "copy-thread",
    "copy-thread-id",
  ].includes(action);
}

/** Starts a group of lines below the one before it. */
const below = <T extends string>(lines: readonly ThreadMenuItem<T>[]): ThreadMenuItem<T>[] =>
  lines.map((line, index) => (index === 0 ? { ...line, separatorBefore: true } : line));

const readOnly = (item: ThreadMenuItem<ThreadActionMenuId>): ThreadMenuItem<ThreadActionMenuId> =>
  threadActionRequiresOperate(item.id)
    ? {
        ...item,
        disabled: true,
        ...(item.children
          ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
          : {}),
      }
    : item;

/** The symbols of the row at the top, for what is done most. */
function rowItems(state: ThreadActionMenuState): ThreadMenuItem<ThreadActionMenuId>[] {
  const { supports } = state;
  const symbols: ThreadMenuItem<ThreadActionMenuId>[] = [
    ...(state.labelsOf
      ? [
          {
            id: "edit-labels" as const,
            label: "Labels",
            icon: "tag",
            labelsOf: state.labelsOf,
          },
        ]
      : []),
    ...(supports.settlement
      ? [
          state.isSettled
            ? {
                id: "unsettle" as const,
                label: "Un-settle",
                icon: "undo",
                command: "thread.settle" as const,
              }
            : {
                id: "settle" as const,
                label: "Settle",
                icon: "check",
                command: "thread.settle" as const,
              },
        ]
      : []),
    ...(supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: "Wake", icon: "alarm-clock" }
            : {
                id: "snooze" as const,
                label: "Snooze",
                icon: "clock",
                disabled: !state.canSnoozeNow,
                children: [
                  ...state.snoozePresets.map((preset) => ({
                    id: `snooze:${preset.id}` as const,
                    label: preset.label,
                    detail: preset.whenLabel,
                  })),
                  {
                    id: "snooze:custom" as const,
                    label: "Custom…",
                    separatorBefore: state.snoozePresets.length > 0,
                  },
                ],
              },
        ]
      : []),
    { id: "mark-unread", label: "Mark unread", icon: "mail" },
    { id: "rename", label: "Rename", icon: "pencil" },
    { id: "delete", label: "Delete", icon: "trash", destructive: true },
  ];
  return symbols.map((item) => ({ ...item, inRow: true }));
}

/** The one source of what a thread's menu offers: the row of symbols, then every other action. */
export function buildThreadActionMenuItems<Extra extends string = never>(
  state: ThreadActionMenuState,
  extras: ThreadMenuExtras<Extra> = {},
): ReadonlyArray<ThreadMenuItem<ThreadActionMenuId | Extra>> {
  const allowed = (items: readonly ThreadMenuItem<ThreadActionMenuId>[]) =>
    state.canOperate ? items : items.map(readOnly);
  const filters = FILTER_ORDER.flatMap((kind) =>
    state.filters.filter((value) => value.kind === kind),
  );
  const open: ThreadMenuItem<ThreadActionMenuId>[] = [
    ...(state.canFind
      ? [{ id: "find" as const, label: "Find in thread", icon: "text-search" }]
      : []),
    ...(state.canOpenChanges
      ? [{ id: "changes" as const, label: "Changes", icon: "file-diff" }]
      : []),
    ...(state.showThreadTools
      ? [
          { id: "todos" as const, label: "Marks", icon: "bookmark" },
          { id: "automations" as const, label: "Automations", icon: "repeat" },
        ]
      : []),
    ...(state.canOperate && state.canOpenSideChat
      ? [{ id: "side-chat" as const, label: "New side chat", icon: "messages-square" }]
      : []),
    ...(state.branch
      ? [
          {
            id: "new-thread-on-branch" as const,
            label: `New thread on ${state.branch}`,
            icon: "message-square-plus",
          },
        ]
      : []),
    ...(state.canOpenInWorkmap
      ? [{ id: "open-in-workmap" as const, label: "Open in Workmap", icon: "map" }]
      : []),
    ...(filters.length > 0
      ? [
          {
            id: "filter" as const,
            label: "Filter by",
            icon: "list-filter",
            children: filters.map((value) => ({
              id: threadFilterItemId(value),
              label: FILTER_KINDS[value.kind].label,
              icon: FILTER_KINDS[value.kind].icon,
              detail: value.label,
              filterMode: value.mode,
            })),
          },
        ]
      : []),
  ];
  const names: ThreadMenuItem<ThreadActionMenuId>[] = [
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: state.isRegeneratingTitle ? "Writing a new title…" : "New title",
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    { id: "reroll-glyph", label: "New symbol", icon: "dices" },
    ...(state.order
      ? [
          {
            id: "move-up" as const,
            label: "Move up",
            icon: "arrow-up",
            disabled: !state.order.canMoveUp,
          },
          {
            id: "move-down" as const,
            label: "Move down",
            icon: "arrow-down",
            disabled: !state.order.canMoveDown,
          },
        ]
      : []),
  ];
  const work: ThreadMenuItem<ThreadActionMenuId>[] = [
    ...(state.canChangeFolder
      ? [
          {
            id: "change-folder" as const,
            label: "Change working folder…",
            icon: "folder",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canHandoffThread
      ? [
          {
            id: "handoff-thread" as const,
            label: "Continue on another machine…",
            icon: "arrow-right",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.canSettleDelegates
      ? [
          {
            id: "settle-delegates" as const,
            label: "Settle finished helpers",
            icon: "circle-check",
          },
        ]
      : []),
    ...(state.supports.autoSettleOptOut
      ? [
          {
            id: "auto-settle" as const,
            label: "Auto-settle",
            icon: "timer",
            children: [
              {
                id: "auto-settle:enabled" as const,
                label: "Follow settings",
                checked: state.autoSettleEnabled,
              },
              {
                id: "auto-settle:disabled" as const,
                label: "Never",
                checked: !state.autoSettleEnabled,
              },
            ],
          },
        ]
      : []),
  ];
  const last: ThreadMenuItem<ThreadActionMenuId>[] = [
    {
      id: "copy",
      label: "Copy",
      icon: "copy",
      children: [
        { id: "copy-path", label: "Path", icon: "folder" },
        ...(state.branch
          ? [{ id: "copy-branch" as const, label: "Branch", icon: "git-branch" }]
          : []),
        { id: "copy-thread", label: "Thread", icon: "message-square" },
        { id: "copy-thread-id", label: "Thread ID", icon: "hash" },
      ],
    },
    { id: "project-settings", label: "Project settings", icon: "settings" },
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: "Unpin", icon: "pin-off" }
            : { id: "pin" as const, label: "Pin", icon: "pin" },
        ]
      : []),
    { id: "archive", label: "Archive", icon: "archive", disabled: state.isRunning },
  ];
  return [
    ...allowed(rowItems(state)),
    ...allowed(open),
    ...below<ThreadActionMenuId | Extra>([
      ...(extras.agentLabels ? [extras.agentLabels] : []),
      ...(extras.groups
        ? [
            {
              id: "group-add" as const,
              label: "Arc or folder",
              icon: "folder-tree",
              children: extras.groups,
            },
          ]
        : []),
      ...allowed(names),
    ]),
    ...below<ThreadActionMenuId | Extra>([
      ...allowed(work),
      ...(extras.removeEnvironment ? [extras.removeEnvironment] : []),
    ]),
    ...below<ThreadActionMenuId | Extra>(allowed(last)),
  ];
}
