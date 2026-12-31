import type { EnvironmentThreadShell } from "@weave/client-runtime/state/shell";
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
  readonly detail?: string;
  readonly icon: AppSymbolName;
  readonly destructive?: boolean;
  readonly disabled?: boolean;
  /** Opens more choices inside the sheet instead of acting. */
  readonly page?: ThreadSheetPage;
}

export interface ThreadSheetState {
  /** Whether this connection may change the thread. Without it only looking and copying is left. */
  readonly canOperate: boolean;
  readonly settled: boolean;
  readonly snoozed: boolean;
  readonly pinned: boolean;
  /** Why a snoozed thread came back, until the user has seen it. */
  readonly wakeReason: string | null;
  /** Whether the thread can be snoozed now, which a running turn prevents. */
  readonly canSnoozeNow: boolean;
  readonly newThreadLabel: string | null;
  readonly pullRequest: { readonly label: string; readonly detail: string } | null;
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
  const pullRequest: readonly ThreadSheetAction[] =
    state.pullRequest === null
      ? []
      : [{ id: "pull-requests", icon: PullRequestGlyph.pullRequest, ...state.pullRequest }];
  const copy = opens("copy", "Copy", "doc.on.doc");
  if (!state.canOperate) return { quick: [], lines: [...pullRequest, copy] };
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
      ...(state.wakeReason === null
        ? []
        : [
            {
              id: "dismiss-woke",
              label: "Dismiss wake notice",
              detail: state.wakeReason,
              icon: "bell.slash",
            } as const,
          ]),
      ...pullRequest,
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
      copy,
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

/** What brought a snoozed thread back, for the line that dismisses the notice. */
export function threadWakeReason(
  thread: Pick<EnvironmentThreadShell, "snoozedUntil" | "latestRun">,
  wokeAt: string,
) {
  if (thread.snoozedUntil === wokeAt) return "Its snooze time is over";
  return thread.latestRun?.status === "failed"
    ? "It stopped on an error while snoozed"
    : "It needed you while snoozed";
}
