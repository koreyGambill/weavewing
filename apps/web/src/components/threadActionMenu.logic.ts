import type { ContextMenuItem } from "@weave/contracts";
import type { SnoozePreset } from "@weave/client-runtime/state/thread-settled";

export type ThreadActionMenuId =
  | "find"
  | "changes"
  | "todos"
  | "automations"
  | "open-in-workmap"
  | "side-chat"
  | "new-thread-on-branch"
  | "filter-by-project"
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
  | "group"
  | `group:${string}`
  | "group-none"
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
  readonly projectFilter: {
    readonly label: string;
    readonly isActive: boolean;
  } | null;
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
  /** Whether this connection can change a thread's working folder. */
  readonly canChangeFolder?: boolean;
  /** The sidebar's own groups, offered for an active thread; they live on this device. */
  readonly groups?: {
    readonly options: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    readonly current: string | null;
    /** Ungrouped's header name, or "Ungrouped" when it has no header. */
    readonly ungroupedName: string;
  } | null;
  /** Set when Active keeps a manual order that Move up and down can change. */
  readonly order?: {
    readonly canMoveUp: boolean;
    readonly canMoveDown: boolean;
  } | null;
}

/** Local navigation, read markers, and copying remain available to read-only clients. */
export function threadActionRequiresOperate(action: ThreadActionMenuId): boolean {
  if (action.startsWith("group")) return false;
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

export function buildThreadActionMenuItems(
  state: ThreadActionMenuState,
): ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> {
  const items: ReadonlyArray<ContextMenuItem<ThreadActionMenuId>> = [
    ...(state.canFind
      ? [{ id: "find" as const, label: "Find in thread", icon: "text-search" }]
      : []),
    ...(state.canOpenChanges ? [{ id: "changes" as const, label: "Changes" }] : []),
    ...(state.showThreadTools
      ? [
          { id: "todos" as const, label: "Marks" },
          { id: "automations" as const, label: "Automations" },
        ]
      : []),
    ...(state.canOpenInWorkmap
      ? [{ id: "open-in-workmap" as const, label: "Open in Workmap" }]
      : []),
    ...(state.canOperate && state.canOpenSideChat
      ? [{ id: "side-chat" as const, label: "New side chat" }]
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
    ...(state.supports.pinning
      ? [
          state.isPinned
            ? { id: "unpin" as const, label: "Unpin thread", icon: "pin-off" }
            : { id: "pin" as const, label: "Pin thread", icon: "pin" },
        ]
      : []),
    ...(state.supports.settlement
      ? [
          state.isSettled
            ? { id: "unsettle" as const, label: "Un-settle thread", icon: "circle-check" }
            : { id: "settle" as const, label: "Settle thread", icon: "circle-check" },
        ]
      : []),
    ...(state.canSettleDelegates
      ? [
          {
            id: "settle-delegates" as const,
            label: "Settle finished delegates",
            icon: "circle-check",
          },
        ]
      : []),
    ...(state.supports.snooze
      ? [
          state.isSnoozed
            ? { id: "unsnooze" as const, label: "Wake thread", icon: "clock" }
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
    ...(state.groups
      ? [
          {
            id: "group" as const,
            label: "Move to thread folder",
            icon: "folder-tree",
            separatorBefore: true,
            children: [
              ...state.groups.options.map((group) => ({
                id: `group:${group.id}` as const,
                label: group.name,
                checked: state.groups?.current === group.id,
              })),
              {
                id: "group-none" as const,
                label: state.groups.ungroupedName,
                checked: state.groups.current === null,
              },
              {
                id: "group-new" as const,
                label: "New thread folder…",
                icon: "folder-plus",
                separatorBefore: true,
              },
            ],
          },
        ]
      : []),
    ...(state.order
      ? [
          {
            id: "move-up" as const,
            label: "Move up",
            separatorBefore: !state.groups,
            disabled: !state.order.canMoveUp,
          },
          { id: "move-down" as const, label: "Move down", disabled: !state.order.canMoveDown },
        ]
      : []),
    { id: "rename", label: "Rename thread", icon: "pencil", separatorBefore: true },
    { id: "edit-labels", label: "Edit labels…" },
    { id: "reroll-glyph", label: "Reroll glyph", icon: "refresh-cw" },
    ...(state.supports.titleRegeneration
      ? [
          {
            id: "regenerate-title" as const,
            label: state.isRegeneratingTitle ? "Regenerating…" : "Regenerate title",
            icon: "refresh-cw",
            disabled: state.isRegeneratingTitle,
          },
        ]
      : []),
    { id: "mark-unread", label: "Mark unread", icon: "mail-open" },
    ...(state.projectFilter
      ? [
          {
            id: "filter-by-project" as const,
            label: state.projectFilter.isActive
              ? "Show all projects"
              : `Filter by ${state.projectFilter.label}`,
            icon: "folder-tree",
          },
        ]
      : []),
    ...(state.canChangeFolder
      ? [
          {
            id: "change-folder" as const,
            label: "Change folder…",
            icon: "folder-plus",
            disabled: state.isRunning,
          },
        ]
      : []),
    ...(state.supports.autoSettleOptOut
      ? [
          {
            id: "auto-settle" as const,
            label: "Auto-settle behavior",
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
    {
      id: "copy",
      label: "Copy",
      icon: "copy",
      separatorBefore: true,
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
    {
      id: "archive",
      label: "Archive thread",
      icon: "archive",
      disabled: state.isRunning,
      separatorBefore: true,
    },
    {
      id: "delete",
      label: "Delete",
      destructive: true,
      icon: "trash",
    },
  ];
  return state.canOperate
    ? items
    : items.map((item) =>
        threadActionRequiresOperate(item.id)
          ? {
              ...item,
              disabled: true,
              ...(item.children
                ? { children: item.children.map((child) => ({ ...child, disabled: true })) }
                : {}),
            }
          : item,
      );
}
