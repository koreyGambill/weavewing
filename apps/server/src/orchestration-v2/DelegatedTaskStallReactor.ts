import {
  CommandId,
  isOrchestrationV2WorkActive,
  isProviderNativeSubagentThread,
  MessageId,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2AppThread,
  type OrchestrationV2Subagent,
  ProviderRequestKind,
  type RunId,
  type ThreadId,
} from "@weave/contracts";
import { blockQuote } from "@weave/provider-core/server/quotedText";
import {
  subagentEndedWithoutResult,
  subagentResultForRun,
} from "@weave/provider-core/server/subagentProjection";
import { backgroundWorkHoldsCompletion } from "@weave/shared/orchestrationV2PendingBackgroundWork";
import { approvalAction, waitingApprovals } from "@weave/shared/waitingApprovals";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Schedule from "effect/Schedule";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import {
  type DelegatedTaskStall,
  HELD_REPORT_LIMIT_MS,
  interimReportMessageId,
  isHelperActivity,
  isRunningRun,
  stallText,
  taskLabel,
  waitsForUser,
} from "./delegatedTaskStall.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import { delegatedTaskIdForRun } from "./DelegatedTaskQuestionReactor.ts";
import { isActiveRun } from "./CommandPolicy.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { actingFor, theServer } from "../profiles/callerHome.ts";

/** Long enough for a user who is looking at the approval to answer it first. */
const APPROVAL_WAIT_MS = 30_000;
/** A foreground command may run ten minutes without an event, and healthy ones rarely run longer. */
const SILENCE_MS = 15 * 60_000;
const INTERIM_INLINE_BYTES = 16_000;
const RETRY_MS = 30_000;
const MAX_ATTEMPTS = 5;
const MAX_CONCURRENT = 3;

interface Watch {
  readonly threadId: ThreadId;
  readonly runId: RunId | undefined;
  readonly stall: DelegatedTaskStall | { readonly type: "held"; readonly runId: RunId };
  /** What it waits to do, or what was recorded last, by kind only: the rest can hold secrets. */
  action: string;
  since: DateTime.Utc;
  /** On the monotonic clock; infinite once handled. */
  dueAt: number;
  attempts: number;
}

const isApprovalKind = Schema.is(ProviderRequestKind);

const monotonicMs = Effect.map(Clock.monotonicTimeNanos, (nanos) => Number(nanos / 1_000_000n));

/** Tells a lead once when a helper waits for an approval or its running turn has gone silent. */
export class DelegatedTaskStallReactor extends Context.Service<
  DelegatedTaskStallReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly observe: (stored: OrchestrationV2StoredEvent) => Effect.Effect<void>;
    /** Tells the leads what is due now; what fails is due again later. */
    readonly tellDue: Effect.Effect<void>;
  }
>()("weave/orchestration-v2/DelegatedTaskStallReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const commandOutput = yield* CommandOutputHub.CommandOutputHub;
  // In memory only: a server stop ends every turn and approval these describe.
  const watches = new Map<string, Watch>();
  /** Threads of a provider's own subagents, whose events are their helper's activity too. */
  const nativeOwners = new Map<ThreadId, ThreadId>();
  const changed = yield* Queue.sliding<void>(1);
  const slots = yield* Semaphore.make(MAX_CONCURRENT);

  // Activity only moves a watch later, so the timer needs a nudge just for a new or handled one.
  const setWatch = (key: string, watch: Omit<Watch, "attempts">) => {
    const waiting = (watches.get(key)?.dueAt ?? Infinity) !== Infinity;
    watches.set(key, { ...watch, attempts: 0 });
    return waiting ? Effect.void : Effect.asVoid(Queue.offer(changed, undefined));
  };

  const recordedKind = (event: OrchestrationV2StoredEvent["event"]) => {
    if (event.type !== "turn-item.updated") return undefined;
    const { type, status } = event.payload;
    if (type === "user_message" || type === "notification") return undefined;
    const kind = type === "command_execution" ? "command" : type.replaceAll("_", " ");
    return `${kind} (${isOrchestrationV2WorkActive(status) ? "still running" : "finished"})`;
  };

  // Runs for every domain event and reads nothing, so it cannot fail.
  const observe: DelegatedTaskStallReactor["Service"]["observe"] = Effect.fnUntraced(function* ({
    event,
    sequence,
  }) {
    const now = yield* monotonicMs;
    const threadId = nativeOwners.get(event.threadId) ?? event.threadId;
    const key = `silence:${threadId}`;
    const previous = watches.get(key);
    let runId = previous?.runId;
    if (
      (event.type === "run.created" || event.type === "run.updated") &&
      event.threadId === threadId
    ) {
      if (isRunningRun(event.payload)) runId = event.payload.id;
      else if (runId === event.payload.id) {
        runId = undefined;
        watches.delete(key);
        for (const [native, owner] of nativeOwners)
          if (owner === threadId) nativeOwners.delete(native);
      }
    }
    if (runId !== undefined && isHelperActivity(event)) {
      yield* setWatch(key, {
        threadId,
        runId,
        stall: { type: "silence", runId, sequence },
        action:
          recordedKind(event) ??
          (previous?.runId === runId ? previous.action : "the start of its turn"),
        since: event.occurredAt,
        dueAt: now + SILENCE_MS,
      });
      if (
        event.type === "subagent.updated" &&
        event.payload.origin === "provider_native" &&
        event.payload.childThreadId !== null
      )
        nativeOwners.set(event.payload.childThreadId, threadId);
    }
    if (
      event.type === "run.updated" &&
      event.payload.status === "completed" &&
      !watches.has(`held:${event.payload.id}`)
    )
      yield* setWatch(`held:${event.payload.id}`, {
        threadId: event.threadId,
        runId: event.payload.id,
        stall: { type: "held", runId: event.payload.id },
        action: "",
        since: event.occurredAt,
        dueAt: now + HELD_REPORT_LIMIT_MS,
      });
    // Nothing else looks at a held report when the helper's newer turn starts to wait for the user.
    if (
      (event.type === "run.updated" && event.payload.status === "waiting") ||
      (event.type === "runtime-request.updated" && waitsForUser(event.payload))
    ) {
      for (const watch of watches.values())
        if (watch.stall.type === "held" && watch.threadId === event.threadId) watch.dueAt = now;
      yield* Queue.offer(changed, undefined);
    }
    if (event.type !== "runtime-request.updated") return;
    const requestKey = `approval:${event.payload.id}`;
    const request = event.payload;
    if (waitingApprovals([request]).length === 0 || !isApprovalKind(request.kind))
      watches.delete(requestKey);
    else if (!watches.has(requestKey))
      yield* setWatch(requestKey, {
        threadId: event.threadId,
        runId: event.runId,
        stall: { type: "approval", requestId: event.payload.id },
        action: approvalAction({ requestKind: request.kind }),
        since: event.occurredAt,
        dueAt: now + APPROVAL_WAIT_MS,
      });
  });

  const findsLead = theServer("finds the lead of a helper, for whom all else is read");
  const settlesHelper = theServer("a report is written only where helper and lead share a profile");
  /** Reads and writes for the lead, whose task ends once the user has moved the helper away. */
  const forLead =
    (threadId: ThreadId, helperId: ThreadId) =>
    <A, E extends { readonly _tag: string }, R>(news: Effect.Effect<A, E, R>) =>
      news.pipe(
        actingFor({ threadId }),
        Effect.catchIf(
          (error) => error._tag === "ProjectionStoreThreadNotFoundError",
          () =>
            engine
              .recoverDelegatedTask(helperId)
              .pipe(actingFor(settlesHelper), Effect.as(undefined)),
        ),
      );

  /** What a stalled task's group holds back. A result counts as read once `task_status` has answered. */
  const heldGroupText = Effect.fn("DelegatedTaskStallReactor.heldGroupText")(function* (
    leadThreadId: ThreadId,
    task: OrchestrationV2Subagent,
  ) {
    if (task.completionGroup === undefined || task.runId === null) return "";
    const { subagents } = yield* projections.getThreadRecords(leadThreadId, ["subagents"], {
      subagentRunIds: [task.runId],
    });
    const others = subagents.filter(
      (other) =>
        other.id !== task.id &&
        other.origin === "app_owned" &&
        other.completionGroup === task.completionGroup,
    );
    const running = others.some(({ status }) => isOrchestrationV2WorkActive(status));
    const finished = others.filter(
      ({ status, completionDelivery }) =>
        !isOrchestrationV2WorkActive(status) && completionDelivery?.state === "pending",
    );
    if (!running && finished.length === 0) return "";
    const names = finished.map((other) => `${taskLabel(other)} (taskId ${other.id})`.trim());
    return [
      " Its group reports only once all its tasks end.",
      names.length === 0
        ? ""
        : ` Already finished: ${names.join(", ")}. Read each result now with task_status. Once it has answered, the group's report may leave that result out.`,
      running ? " Results of the group's other tasks wait too once they finish." : "",
    ].join("");
  });

  /**
   * Delivers a report that nothing holds back any more, else sends one that is due as an interim
   * report, while its final one follows as usual. Returns the time left for one not due yet.
   */
  const tellInterim = Effect.fn("DelegatedTaskStallReactor.tellInterim")(function* (
    watch: Watch,
    runId: RunId,
  ) {
    const { lineage, forkedFrom } = yield* projections
      .getThread(watch.threadId)
      .pipe(actingFor(findsLead));
    const leadThreadId = lineage.parentThreadId;
    if (lineage.relationshipToParent !== "subagent" || leadThreadId === null) return;
    yield* engine.recoverDelegatedTask(watch.threadId).pipe(actingFor(settlesHelper));
    return yield* tellInterimTo(leadThreadId, forkedFrom, watch, runId).pipe(
      forLead(leadThreadId, watch.threadId),
    );
  });

  const tellInterimTo = Effect.fn("DelegatedTaskStallReactor.tellInterimTo")(function* (
    leadThreadId: ThreadId,
    forkedFrom: OrchestrationV2AppThread["forkedFrom"],
    watch: Watch,
    runId: RunId,
  ) {
    const helper = yield* projections.getThreadRecords(watch.threadId, ["runs", "providerThreads"]);
    const run = helper.runs.find(({ id }) => id === runId);
    const taskId = delegatedTaskIdForRun({ forkedFrom }, helper.runs, runId);
    if (run === undefined || run.completedAt === null || taskId === undefined) return;
    const newer = helper.runs.filter(({ ordinal }) => ordinal > run.ordinal);
    if (
      !newer.some(isActiveRun) &&
      !helper.providerThreads.some((thread) =>
        backgroundWorkHoldsCompletion(thread.pendingBackgroundTasks ?? []),
      )
    )
      return;
    const left =
      HELD_REPORT_LIMIT_MS -
      ((yield* Clock.currentTimeMillis) - DateTime.toEpochMillis(run.completedAt));
    if (left > 0) return left;
    const messageId = interimReportMessageId(runId);
    const lead = yield* projections.getThreadRecords(leadThreadId, ["subagents", "messages"], {
      subagentIds: [taskId],
      // A newer report of the task that has gone out replaces this one.
      messageIds: [
        messageId,
        ...newer.flatMap((next) =>
          next.delegatedTaskId === run.delegatedTaskId ? [interimReportMessageId(next.id)] : [],
        ),
      ],
    });
    const task = lead.subagents.find(({ id }) => id === taskId);
    if (
      task === undefined ||
      task.result !== null ||
      task.cancelledRunId !== undefined ||
      task.completionDelivery?.state === "disposed" ||
      lead.messages.length > 0 ||
      lead.thread.settledOverride === "settled" ||
      lead.thread.settledAt !== null ||
      lead.thread.archivedAt !== null ||
      lead.thread.deletedAt !== null
    )
      return;
    const written = yield* projections.getThreadRecords(watch.threadId, ["messages", "turnItems"], {
      messageRoles: ["assistant"],
      messageRunIds: [runId],
      turnItemRunIds: [runId],
      turnItemTypes: ["assistant_message"],
    });
    const { text } = subagentResultForRun({ ...written, providerTurns: [] }, run);
    if (subagentEndedWithoutResult("completed", text)) return;
    const name = `Delegated task${taskLabel(task)}`;
    yield* engine.dispatch({
      type: "message.dispatch",
      origin: { kind: "system", event: "subagent interim report" },
      commandId: CommandId.make(`server:${messageId}:${watch.attempts}`),
      threadId: leadThreadId,
      messageId,
      text: `${name} (taskId ${taskId}) wrote this at ${DateTime.formatIso(run.completedAt)} and still works or waits for a job. It is an interim report; the final one follows.\n\n${
        Buffer.byteLength(text) <= INTERIM_INLINE_BYTES
          ? blockQuote(text)
          : `It is long: read it with weave_thread_read, threadId ${watch.threadId}.`
      }`,
      notification: {
        source: { kind: "subagent", childThreadId: watch.threadId },
        outcome: "updated",
        summary: `${name} sent an interim report`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      wordsOf: { by: "subagent interim report", threadId: watch.threadId },
    });
  });

  const tell = Effect.fn("DelegatedTaskStallReactor.tell")(function* (key: string, watch: Watch) {
    watch.attempts += 1;
    const { stall } = watch;
    if (stall.type === "held") {
      const left = yield* tellInterim(watch, stall.runId);
      if (left === undefined) watches.delete(key);
      else yield* setWatch(key, { ...watch, dueAt: (yield* monotonicMs) + left });
      return;
    }
    const helper = yield* Effect.gen(function* () {
      let found = yield* projections.getThread(watch.threadId);
      while (isProviderNativeSubagentThread(found) && found.lineage.parentThreadId !== null)
        found = yield* projections.getThread(found.lineage.parentThreadId);
      return found;
    }).pipe(actingFor(findsLead));
    const leadThreadId = helper.lineage.parentThreadId;
    if (helper.lineage.relationshipToParent !== "subagent" || leadThreadId === null) return;
    yield* tellStall(leadThreadId, helper, key, watch, stall).pipe(
      forLead(leadThreadId, helper.id),
    );
  });

  const tellStall = Effect.fn("DelegatedTaskStallReactor.tellStall")(function* (
    leadThreadId: ThreadId,
    helper: OrchestrationV2AppThread,
    key: string,
    watch: Watch,
    stall: DelegatedTaskStall,
  ) {
    const { runs } = yield* projections.getThreadRecords(helper.id, ["runs"], {
      runStatuses: ["preparing", "starting", "running"],
    });
    const taskId = delegatedTaskIdForRun(helper, runs, watch.runId);
    if (taskId === undefined) return;
    const messageId = MessageId.make(
      `message:delegated-task-stall:${key}${stall.type === "silence" ? `:${stall.sequence}` : ""}`,
    );
    const lead = yield* projections.getThreadRecords(leadThreadId, ["subagents", "messages"], {
      subagentIds: [taskId],
      messageIds: [messageId],
    });
    const task = lead.subagents.find(({ id }) => id === taskId);
    if (
      task === undefined ||
      // An attempt that seemed to fail had been recorded.
      lead.messages.some(({ id }) => id === messageId)
    )
      return;
    const held = yield* heldGroupText(leadThreadId, task);
    const name = `Delegated task${taskLabel(task)}`;
    const text = `${stallText({
      name,
      taskId,
      type: stall.type,
      threadId: watch.threadId,
      action: watch.action,
      since: `${DateTime.formatIso(watch.since).slice(11, 16)} UTC`,
    })}${held}`;
    // Sending checks that the stall is still current, and so does the start of a queued message.
    yield* engine.dispatch({
      type: "message.dispatch",
      origin: { kind: "system", event: `subagent ${stall.type}` },
      // A rejected command id stays rejected, so each attempt has its own.
      commandId: CommandId.make(`server:${messageId}:${watch.attempts}`),
      threadId: leadThreadId,
      messageId,
      text,
      notification: {
        source: {
          kind: "delegated_task",
          taskIds: [taskId],
          childThreadId: watch.threadId,
          stall,
        },
        outcome: "updated",
        summary: `${name} ${stall.type === "approval" ? "waits for your approval" : "has gone silent"}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
      wordsOf: { by: "subagent stall", threadId: watch.threadId },
    });
  });

  /** Live output is no event, so a silence that is due first asks when a command last printed. */
  const heardPrinting = Effect.fnUntraced(function* (watch: Watch, now: number) {
    if (watch.stall.type !== "silence") return;
    const natives = [...nativeOwners.keys()].filter(
      (id) => nativeOwners.get(id) === watch.threadId,
    );
    const at = yield* commandOutput.lastPrintedAt([watch.threadId, ...natives]);
    if (at <= DateTime.toEpochMillis(watch.since)) return;
    watch.since = DateTime.makeUnsafe(at);
    watch.action = "command output";
    const dueAt = now + SILENCE_MS - ((yield* Clock.currentTimeMillis) - at);
    if (dueAt > now) watch.dueAt = dueAt;
  });

  const tellDue = Effect.gen(function* () {
    const now = yield* monotonicMs;
    const due = [...watches].filter(([, watch]) => watch.dueAt <= now);
    for (const [, watch] of due) watch.dueAt = Infinity;
    yield* Effect.forEach(due, ([, watch]) => heardPrinting(watch, now), { discard: true });
    yield* Effect.forEach(
      due.filter(([, watch]) => watch.dueAt === Infinity),
      ([key, watch]) =>
        slots.withPermit(tell(key, watch)).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              const givesUp = watch.attempts >= MAX_ATTEMPTS;
              yield* Effect.logWarning("telling a lead about a stalled delegated task failed", {
                threadId: watch.threadId,
                attempts: watch.attempts,
                givesUp,
                cause,
              });
              if (givesUp) return;
              watch.dueAt = (yield* monotonicMs) + RETRY_MS;
              yield* Queue.offer(changed, undefined);
            }),
          ),
        ),
      { concurrency: "unbounded", discard: true },
    );
  });

  /** A restart drops the watches, so reports that were held before it get theirs back. */
  const watchHeldReports = Effect.gen(function* () {
    for (const threadId of yield* projections.getRecoveryThreadIds("subagent-results")) {
      const { runs } = yield* projections.getThreadRecords(threadId, ["runs"], {
        runStatuses: ["completed"],
      });
      for (const run of runs) {
        const key = `held:${run.id}`;
        if (run.completedAt === null || watches.has(key)) continue;
        const age = (yield* Clock.currentTimeMillis) - DateTime.toEpochMillis(run.completedAt);
        yield* setWatch(key, {
          threadId,
          runId: run.id,
          stall: { type: "held", runId: run.id },
          action: "",
          since: run.completedAt,
          dueAt: (yield* monotonicMs) + Math.max(0, HELD_REPORT_LIMIT_MS - age),
        });
      }
    }
  });

  const watchesHelpers = theServer("notes which helpers have been silent, without their words");
  const start: DelegatedTaskStallReactor["Service"]["start"] = Effect.fn(
    "DelegatedTaskStallReactor.start",
  )(function* () {
    yield* forkParked(
      watchHeldReports.pipe(
        actingFor(watchesHelpers),
        Effect.catchCause((cause) =>
          Effect.logWarning("finding reports held before a restart failed", { cause }),
        ),
      ),
    );
    let cursor: number | undefined;
    yield* forkParked(
      Effect.gen(function* () {
        cursor ??= yield* engine.latestDomainEventSequence;
        yield* engine.streamDomainEventsFrom({ afterSequence: cursor }).pipe(
          Stream.runForEach((stored) =>
            Effect.andThen(
              observe(stored).pipe(actingFor(watchesHelpers)),
              Effect.sync(() => (cursor = stored.sequence)),
            ),
          ),
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("delegated task stall event stream stopped; resuming it", { cause }),
        ),
        Effect.repeat(Schedule.spaced("5 seconds")),
      ),
    );
    yield* forkParked(
      Effect.gen(function* () {
        const next = Math.min(...[...watches.values()].map(({ dueAt }) => dueAt));
        const wait = Math.max(0, next - (yield* monotonicMs));
        const nudge = Queue.take(changed);
        yield* wait === Infinity ? nudge : Effect.timeoutOption(nudge, wait);
        // Forked, so a lead whose dispatch lock is busy delays only its own message.
        yield* Effect.forkChild(tellDue.pipe(actingFor(watchesHelpers)), {
          startImmediately: true,
        });
      }).pipe(Effect.forever),
    );
  });

  return { start, observe, tellDue } satisfies DelegatedTaskStallReactor["Service"];
});

export const layer = Layer.effect(DelegatedTaskStallReactor, make);
