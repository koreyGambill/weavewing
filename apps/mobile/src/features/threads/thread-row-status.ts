import { threadWorkStatus, type WorkStatus } from "@weave/client-runtime/work-status";
import type { ThreadActivity } from "@weave/client-runtime/thread-activity";
import { HELD_BY_RESTART_TEXT } from "@weave/client-runtime/waiting-attention";
import type { Group } from "@weave/contracts";

import type { ThreadListV2Status } from "./threadListV2";

interface StatusLabel {
  // Null when the mark and timer carry the status on their own.
  readonly label: string | null;
  readonly status: WorkStatus;
  /** Drawn instead of the status's own symbol, where what the thread needs has one. */
  readonly mark?: WorkStatus;
  readonly className: string;
}
const STATUS_LABEL_BY_STATUS: Partial<Record<ThreadListV2Status, StatusLabel>> = {
  approval: { label: "Approval", status: "needs you", className: "text-warning-foreground" },
  input: { label: "Input", status: "needs you", className: "text-warning-foreground" },
  "not-sent": {
    label: HELD_BY_RESTART_TEXT["not-sent"],
    status: "needs you",
    className: "text-warning-foreground",
  },
  "maybe-received": {
    label: HELD_BY_RESTART_TEXT["maybe-received"],
    status: "needs you",
    className: "text-warning-foreground",
  },
  working: { label: null, status: "working", className: "text-adaptive-sky-600-400" },
  waiting: { label: null, status: "waiting", className: "text-foreground-muted" },
  failed: {
    label: "Failed",
    status: "needs you",
    mark: "broken",
    className: "text-danger-foreground",
  },
  limited: { label: "Limited", status: "needs you", className: "text-warning-foreground" },
};
const HALTED_LABEL = {
  blocked: { label: "Blocked", status: "blocked", className: "text-danger-foreground" },
  paused: { label: "Paused", status: "paused", className: "text-foreground-muted" },
} as const satisfies Partial<Record<WorkStatus, StatusLabel>>;
const UNKNOWN_LABEL: StatusLabel = {
  label: "State unknown",
  status: "open",
  className: "text-foreground-muted",
};
const NEW_REPLY_LABEL: StatusLabel = {
  label: "New reply",
  status: "new reply",
  className: "text-adaptive-emerald-700-300",
};

export function threadRowStatusPresentation(
  status: ThreadListV2Status,
  activeGoal: boolean,
  isUnread: boolean,
  /** What a waiting thread waits on; the icon alone carries it visually. */
  waitDetail: string | null = null,
  /** The open goals the thread works on. */
  goals: ReadonlyArray<Pick<Group, "status">> = [],
  /** What it and its helpers do, when its computer can say. */
  activity?: ThreadActivity,
) {
  const own = STATUS_LABEL_BY_STATUS[status] ?? (isUnread ? NEW_REPLY_LABEL : undefined);
  const standing = threadWorkStatus({
    needsYou: own?.status === "needs you",
    activity: own?.status === "working" || own?.status === "waiting" ? own.status : activity,
    finished: own?.status === "new reply",
    goals,
  });
  const marker: StatusLabel | undefined =
    standing === "blocked" || standing === "paused"
      ? HALTED_LABEL[standing]
      : standing === "open"
        ? UNKNOWN_LABEL
        : own;
  if (!marker) return undefined;
  const label = marker.status === "working" && activeGoal ? "Goal" : marker.label;
  return {
    ...marker,
    label,
    accessibilityLabel:
      label ?? (marker.status === "waiting" ? (waitDetail ?? "Waiting") : "Working"),
  };
}
