import {
  isOrchestrationV2WorkActive,
  MessageId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2NotificationSource,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2Subagent,
  type RunId,
  type ThreadId,
} from "@weave/contracts";
import { reportLabel } from "@weave/provider-core/server/notification";
import { waitingApprovals } from "@weave/shared/waitingApprovals";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import type * as EventSink from "./EventSink.ts";
import type * as ProjectionStore from "./ProjectionStore.ts";

export type DelegatedTaskStall = NonNullable<
  Extract<OrchestrationV2NotificationSource, { readonly kind: "delegated_task" }>["stall"]
>;

/** A report that a job or a newer turn holds back this long goes to the lead as it is. */
export const HELD_REPORT_LIMIT_MS = 15 * 60_000;

/** Whether a request waits for the user, which can take any time. Codex keeps such a run `running`. */
export const waitsForUser = (request: OrchestrationV2RuntimeRequest) =>
  (request.kind === "user_input" && request.status === "pending") ||
  waitingApprovals([request]).length > 0;

/** The message that gave a lead the report of `runId` while background work still held it back. */
export const interimReportMessageId = (runId: RunId) =>
  MessageId.make(`message:delegated-task-interim:${runId}`);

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
  const helper = yield* projections.getThreadRecords(childThreadId, ["runs", "subagents"], {
    runIds: [stall.runId],
    omitSettledSubagents: true,
  });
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
    const { runtimeRequests } = yield* projections.getThreadRecords(threadId, ["runtimeRequests"], {
      runtimeRequestStatuses: ["pending"],
    });
    // An approval or question has a message of its own.
    if (runtimeRequests.length > 0) return false;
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

const HELPER_EVENTS = /^(run|plan|subagent|runtime-request)\./;
const BOOKKEEPING_ITEMS = /^(user_message|notification|checkpoint)$/;
/**
 * Whether the helper itself did or said something. The rest is bookkeeping: Codex counts tokens
 * about once a minute while a command runs, and a user may open or rename the thread.
 */
export const isHelperActivity = (event: OrchestrationV2DomainEvent) =>
  event.type === "turn-item.updated"
    ? !BOOKKEEPING_ITEMS.test(event.payload.type)
    : HELPER_EVENTS.test(event.type);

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

/** What a lead reads about a helper that waits for the user or has gone silent. */
export const stallText = (stall: {
  /** The task as a sentence names it, such as `Delegated task "Clear old exports"`. */
  readonly name: string;
  readonly taskId: string;
  readonly type: DelegatedTaskStall["type"];
  /** Where the request is open, or where nothing happens. */
  readonly threadId: string;
  /** What it waits to do, or what was recorded last. */
  readonly action: string;
  readonly since: string;
}): string =>
  stall.type === "approval"
    ? `${stall.name} (taskId ${stall.taskId}) has waited since ${stall.since} for the user to let it ${stall.action}. The request is open in thread ${stall.threadId}. Only the user can answer it; you cannot. Until they do, do not carry out the same action yourself or through another helper. Tell the user it is waiting. The app already shows them the request, so do not mark a goal as needing them for it. The task continues on its own once they answer, and you get no message about the answer.`
    : `${stall.name} (taskId ${stall.taskId}) is still running, but nothing has happened in it since ${stall.since}. The last thing recorded: ${stall.action}. It may be in a long command or stuck: read thread ${stall.threadId} with weave_thread_read before you decide to leave it or to stop it with task_cancel.`;
