import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2NotificationSource,
  type OrchestrationV2Run,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  type ThreadId,
} from "@weave/contracts";
import { reportLabel } from "@weave/provider-core/server/notification";
import { approvalAction, waitingApprovals } from "@weave/shared/waitingApprovals";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as EventSink from "./EventSink.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

export type DelegatedTaskStall = NonNullable<
  Extract<OrchestrationV2NotificationSource, { readonly kind: "delegated_task" }>["stall"]
>;

export const isRunningRun = (run: Pick<OrchestrationV2Run, "status">) =>
  run.status === "preparing" || run.status === "starting" || run.status === "running";

/**
 * Whether a helper still waits for this very approval, or is still in this very silence. Decided
 * when the message is sent and again when the lead starts reading it.
 */
export const isStallCurrent = Effect.fn("delegatedTaskStall.isStallCurrent")(function* (
  projections: ProjectionStore.ProjectionStoreV2["Service"],
  events: EventSink.EventSinkV2["Service"],
  input: {
    readonly leadThreadId: ThreadId;
    readonly taskId: OrchestrationV2Subagent["id"];
    readonly childThreadId: ThreadId;
    readonly stall: DelegatedTaskStall;
  },
) {
  const { stall, childThreadId } = input;
  const lead = yield* projections.getThreadRecords(input.leadThreadId, ["subagents", "runs"], {
    subagentIds: [input.taskId],
    runStatuses: ["preparing", "starting", "running"],
  });
  const task = lead.subagents.find(({ id }) => id === input.taskId);
  if (
    task === undefined ||
    !isOrchestrationV2WorkActive(task.status) ||
    task.cancelledRunId !== undefined ||
    task.completionDelivery?.state === "disposed"
  )
    return false;
  if (stall.type === "approval") {
    const request = yield* projections.getRuntimeRequest(childThreadId, stall.requestId);
    // A blocking delegate_task wait returns the approval itself.
    const waitedOn =
      task.completionWake === "settled_only" &&
      lead.runs.some((run) => run.id === task.runId && isRunningRun(run));
    return !waitedOn && request !== undefined && waitingApprovals([request]).length > 0;
  }
  const helper = yield* projections.getThreadRecords(childThreadId, ["runs", "subagents"]);
  if (
    !helper.runs.some((run) => run.id === stall.runId && isRunningRun(run)) ||
    // It waits for a helper of its own, whose silence is reported to it.
    helper.subagents.some(
      (own) =>
        own.origin === "app_owned" &&
        own.completionWake === "settled_only" &&
        isOrchestrationV2WorkActive(own.status),
    )
  )
    return false;
  // A provider's own subagents work and ask in threads of their own.
  const threadIds = [
    childThreadId,
    ...helper.subagents.flatMap((own) =>
      own.origin === "provider_native" && own.childThreadId !== null ? [own.childThreadId] : [],
    ),
  ];
  for (const threadId of threadIds) {
    const { runtimeRequests } = yield* projections.getThreadRecords(threadId, ["runtimeRequests"]);
    // An approval or question has a message of its own.
    if (runtimeRequests.some((request) => request.status === "pending")) return false;
    const latest = yield* events.latestSequence({ threadId });
    if (latest <= stall.sequence) continue;
    const activity = yield* events.stream({ threadId, afterSequence: stall.sequence }).pipe(
      Stream.takeUntil((stored) => stored.sequence >= latest),
      Stream.filter((stored) => isHelperActivity(stored.event)),
      Stream.runHead,
    );
    if (Option.isSome(activity)) return false;
  }
  return true;
});

/** A user opening or renaming the thread says nothing about the helper. */
export const isHelperActivity = (event: { readonly type: string }) =>
  !event.type.startsWith("thread.");

const cleaned = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Variation_Selector}<>]+/gu, " ")
    .replace(/\s+/g, " ")
    .replaceAll('"', "'")
    .trim();

/** A task's title as one safe quoted label, led by a space, or nothing. */
export const taskLabel = (task: Pick<OrchestrationV2Subagent, "title" | "prompt">) => {
  const label = reportLabel(cleaned(task.title?.trim() || task.prompt));
  return label === undefined ? "" : ` "${label}"`;
};

/**
 * The program a command starts, in parentheses, and never its arguments, which can hold secrets.
 * Anything but a plain leading word gives nothing.
 */
export function programSuffix(command: string | undefined): string {
  for (const word of command?.trim().split(/\s+/) ?? []) {
    if (/^[A-Za-z_]\w*=[\w./:-]*$/.test(word)) continue;
    const program = /^[\w.~/+-]+$/.test(word) ? (word.split("/").at(-1) ?? "") : "";
    return /^[a-z][a-z0-9._+-]{0,23}$/.test(program) ? ` (${program})` : "";
  }
  return "";
}

/** What an approval would allow, without the command or path it names. */
export function approvalKind(
  item: Extract<OrchestrationV2TurnItem, { readonly type: "approval_request" }> | undefined,
): string {
  if (item === undefined) return "use a tool";
  return item.requestKind === "command"
    ? `run a command${programSuffix(item.prompt)}`
    : (reportLabel(cleaned(approvalAction(item))) ?? "use a tool");
}

/** The kind of the latest thing a turn did, without what it wrote or ran. */
export function lastActionKind(items: ReadonlyArray<OrchestrationV2TurnItem>): string {
  const acted = items
    .filter((item) => item.type !== "user_message" && item.type !== "notification")
    .toSorted((left, right) => right.ordinal - left.ordinal);
  const open = acted.find((item) => isOrchestrationV2WorkActive(item.status));
  const item = open ?? acted[0];
  if (item === undefined) return "the start of its turn";
  const kind =
    item.type === "command_execution"
      ? `a command${programSuffix(item.input)}`
      : item.type.replaceAll("_", " ");
  return `${kind}, ${open === undefined ? "finished" : "still running"}`;
}
