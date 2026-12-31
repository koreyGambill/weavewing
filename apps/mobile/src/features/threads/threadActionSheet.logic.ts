import type { AppSymbolName } from "../../components/ui/AppSymbol";
import { PullRequestGlyph } from "../pull-requests/pullRequestGlyphs";

export type ThreadSheetPage = "labels" | "snooze" | "folder" | "arrange" | "auto-settle" | "copy";

export type ThreadSheetActionId =
  | ThreadSheetPage
  | "settle"
  | "unsettle"
  | "unsnooze"
  | "mark-unread"
  | "rename"
  | "delete"
  | "pull-requests"
  | "dismiss-woke"
  | "new-thread-on-branch"
  | "regenerate-title"
  | "pin"
  | "unpin"
  | "settle-delegates"
  | "archive";

export interface ThreadSheetAction {
  readonly id: ThreadSheetActionId;
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  /** Opens more choices inside the sheet instead of acting. */
  readonly page?: ThreadSheetPage;
}

export interface ThreadSheetState {
  readonly settled: boolean;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  readonly woke: boolean;
  /** Whether the thread can be snoozed now, which a running turn prevents. */
  readonly canSnoozeNow: boolean;
  readonly newThreadLabel: string | null;
  readonly pullRequestsLabel: string | null;
  readonly regeneratingTitle: boolean;
  readonly canSettleDelegates: boolean;
  readonly canFile: boolean;
  readonly canArrange: boolean;
  readonly supports: {
    readonly settlement: boolean;
    readonly snooze: boolean;
    readonly pinning: boolean;
    readonly autoSettleOptOut: boolean;
    readonly titleRegeneration: boolean;
  };
}

const opens = (page: ThreadSheetPage, label: string, icon: AppSymbolName): ThreadSheetAction => ({
  id: page,
  label,
  icon,
  page,
});

/** Everything the sheet offers: the buttons on top for what is done most, then every other action. */
export function threadSheetActions(state: ThreadSheetState): {
  readonly quick: readonly ThreadSheetAction[];
  readonly lines: readonly ThreadSheetAction[];
} {
  const { supports } = state;
  // Snoozed and settled threads have no place among the pinned and active ones.
  const listed = !state.snoozed && !state.settled;
  return {
    quick: [
      opens("labels", "Labels", "tag"),
      ...(supports.settlement && !state.snoozed
        ? [
            state.settled
              ? ({ id: "unsettle", label: "Un-settle", icon: "arrow.uturn.backward" } as const)
              : ({ id: "settle", label: "Settle", icon: "checkmark" } as const),
          ]
        : []),
      ...(state.snoozed
        ? [{ id: "unsnooze", label: "Wake", icon: "bell" } as const]
        : supports.snooze && !state.settled
          ? [{ ...opens("snooze", "Snooze", "clock"), disabled: !state.canSnoozeNow }]
          : []),
      { id: "mark-unread", label: "Unread", icon: "envelope.badge" },
      { id: "rename", label: "Rename", icon: "pencil" },
      { id: "delete", label: "Delete", icon: "trash", destructive: true },
    ],
    lines: [
      ...(state.woke
        ? [{ id: "dismiss-woke", label: "Dismiss Woke notification", icon: "bell.slash" } as const]
        : []),
      ...(state.pullRequestsLabel === null
        ? []
        : [
            {
              id: "pull-requests",
              label: state.pullRequestsLabel,
              icon: PullRequestGlyph.pullRequest,
            } as const,
          ]),
      ...(state.newThreadLabel === null
        ? []
        : [
            {
              id: "new-thread-on-branch",
              label: state.newThreadLabel,
              icon: "square.and.pencil",
            } as const,
          ]),
      ...(state.canFile && listed ? [opens("folder", "Move to folder", "folder")] : []),
      ...(supports.titleRegeneration
        ? [
            {
              id: "regenerate-title",
              label: state.regeneratingTitle ? "Writing a new title…" : "New title",
              icon: "arrow.clockwise",
              disabled: state.regeneratingTitle,
            } as const,
          ]
        : []),
      ...(state.canArrange && !state.snoozed
        ? [opens("arrange", "Arrange", "line.3.horizontal")]
        : []),
      ...(supports.autoSettleOptOut ? [opens("auto-settle", "Auto-settle", "timer")] : []),
      ...(state.canSettleDelegates
        ? [
            {
              id: "settle-delegates",
              label: "Settle finished helpers",
              icon: "checkmark.circle",
            } as const,
          ]
        : []),
      opens("copy", "Copy", "doc.on.doc"),
      ...(supports.pinning && !state.snoozed
        ? [
            state.pinned
              ? ({ id: "unpin", label: "Unpin", icon: "pin.slash" } as const)
              : ({ id: "pin", label: "Pin", icon: "pin" } as const),
          ]
        : []),
      { id: "archive", label: "Archive", icon: "archivebox" },
    ],
  };
}
