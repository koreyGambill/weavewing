import type {
  OrchestrationV2HandoffCarry,
  OrchestrationV2Subagent,
  OrchestrationV2TurnItem,
} from "@weave/contracts";
import * as DateTime from "effect/DateTime";

const ACTIVE_SUBAGENT_STATUSES = new Set<OrchestrationV2Subagent["status"]>([
  "pending",
  "running",
  "waiting",
]);

/** Claude can reuse resumed agent ids. Active agents supersede outcomes; settled agents must start after notification. */
export function subagentResumedSince(
  agent: Pick<OrchestrationV2Subagent, "status" | "startedAt">,
  notifiedAt: string,
): boolean {
  if (ACTIVE_SUBAGENT_STATUSES.has(agent.status)) return true;
  if (agent.startedAt === null) return false;
  const notifiedAtMillis = Date.parse(notifiedAt);
  return (
    !Number.isNaN(notifiedAtMillis) && DateTime.toEpochMillis(agent.startedAt) > notifiedAtMillis
  );
}

const STATUS_VISUALS: Record<
  OrchestrationV2TurnItem["status"],
  { dotClass: string; label: string }
> = {
  pending: { dotClass: "bg-info", label: "Queued" },
  running: { dotClass: "bg-info", label: "Running" },
  waiting: { dotClass: "bg-info", label: "Waiting" },
  idle: { dotClass: "bg-muted-foreground/50", label: "Idle · resumable" },
  completed: { dotClass: "bg-success", label: "Completed" },
  failed: { dotClass: "bg-destructive", label: "Failed" },
  cancelled: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
  interrupted: { dotClass: "bg-muted-foreground/60", label: "Stopped" },
};

export function subagentStatusVisual(
  status: OrchestrationV2TurnItem["status"],
  child: {
    readonly hasPendingUserInput: boolean;
    readonly hasPendingApprovals: boolean;
    /** What the child thread waits on, such as "Waiting on subagent". */
    readonly waitLabel?: string | null | undefined;
  } | null = null,
) {
  if (ACTIVE_SUBAGENT_STATUSES.has(status)) {
    if (child?.hasPendingUserInput) return { dotClass: "bg-info", label: "Input requested" };
    if (child?.hasPendingApprovals) return { dotClass: "bg-info", label: "Approval requested" };
    if (status === "waiting" && child?.waitLabel) {
      return { ...STATUS_VISUALS.waiting, label: child.waitLabel };
    }
  }
  return STATUS_VISUALS[status];
}

/** The exact numbers behind a handoff row's rounded carry line, one per tooltip line. */
export function handoffCarryCounts(carry: OrchestrationV2HandoffCarry): ReadonlyArray<string> {
  const count = (value: number) => value.toLocaleString("en-US");
  const lines = [
    `${count(carry.coveredItems)} ${carry.coveredItems === 1 ? "item" : "items"} in the conversation`,
  ];
  if (carry.omittedItems !== undefined) {
    lines.push(
      `${count(carry.coveredItems - carry.omittedItems)} handed off, ${count(carry.omittedItems)} left out`,
    );
    if ((carry.omittedToolItems ?? 0) > 0) {
      lines.push(`${count(carry.omittedToolItems ?? 0)} of those left out are tool results`);
    }
  }
  if (carry.recentTokens !== undefined) {
    lines.push(`Limit of ${count(carry.recentTokens)} recent tokens`);
  }
  if (carry.estimatedTokens !== undefined) {
    lines.push(`About ${count(carry.estimatedTokens)} tokens handed off`);
  }
  return lines;
}
