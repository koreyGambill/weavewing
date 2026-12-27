import {
  type ChatAttachment,
  isCompactionCommandMessage,
  OrchestrationV2DispatchCommandError,
  type OrchestrationV2ProviderCapabilities,
} from "@weave/contracts";
import { copySorted } from "@weave/shared/Array";
import { joinsMessages, resumeReleases } from "@weave/shared/queuedRunOrder";

import * as Schema from "effect/Schema";

import type { ThreadStructure, ThreadStructureVisibleTurnItem } from "./models.ts";
import {
  type AtomCommandResult,
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "./runtime.ts";
import { nonUserMessageOrigin } from "../userMessage.ts";
import { sendWaitsForProviderSwitch } from "./threadRequests.ts";

const isDispatchCommandError = Schema.is(OrchestrationV2DispatchCommandError);

type Projection = ThreadStructure;
type Run = Projection["runs"][number];
type Message = Projection["messages"][number];
type ProviderSession = Projection["providerSessions"][number];

export const ACTIVE_RUN_STATUSES: ReadonlySet<Run["status"]> = new Set<Run["status"]>([
  "preparing",
  "starting",
  "running",
  "waiting",
]);
const MERGE_BACK_RUN_STATUSES = new Set<Run["status"]>(["waiting", "completed"]);
const FORKABLE_RUN_STATUSES = new Set<Run["status"]>([
  "waiting",
  "completed",
  "failed",
  "interrupted",
  "cancelled",
]);
const MERGE_BACK_BLOCKING_RUN_STATUSES = new Set<Run["status"]>([
  "preparing",
  "starting",
  "running",
]);

export interface QueuedThreadRun {
  readonly run: Run;
  readonly text: string;
  readonly attachments: ReadonlyArray<ChatAttachment>;
  readonly messageId: Message["id"];
  readonly context?: Message["context"];
  /** Carries the attribution a sent message shows: automation or agent sender. */
  readonly message?: Message;
  /** Every message that waits here, in order. A restart can hold several that went out as one. */
  readonly messages: ReadonlyArray<Message>;
  /** Delivers a Bring back when it starts, so it cannot steer into the current turn. */
  readonly bringsBack: boolean;
  /** Picks another provider than the active run, so it starts only when that run ends. */
  readonly switchesProvider: boolean;
}

export interface ThreadQueueWorkflowState {
  readonly activeRun: Run | null;
  readonly queuedRuns: ReadonlyArray<QueuedThreadRun>;
  /** Resume would let something out. A message that only its own Send now releases does not count. */
  readonly isHeld: boolean;
  readonly canPromoteToSteer: boolean;
  /** The active run is a compaction, so promoting a queued message stops it instead of steering. */
  readonly promoteSkipsCompaction: boolean;
  readonly canSendNow: boolean;
}

/** What a message held by a restart says about itself; null for any other hold. */
export function restartHoldText(run: Pick<Run, "queueHeld" | "heldByRestart">): string | null {
  if (run.queueHeld !== true || run.heldByRestart === undefined) return null;
  return run.heldByRestart === "not-sent"
    ? "Weavewing restarted before this was sent."
    : "Weavewing restarted while sending this. The agent may have received it.";
}

/** Why a held message cannot go back to the composer, which holds one draft and no sent files. */
export function takeBackBlockedReason(
  queued: Pick<QueuedThreadRun, "messages" | "attachments">,
  composerBlockedReason: string | null = null,
): string | null {
  const joined = queued.messages.length > 1;
  if (queued.messages.some((message) => nonUserMessageOrigin(message) !== null))
    return joined
      ? "One of these messages isn't yours. You can send or remove them, but not take them back."
      : "This message isn't yours. You can send or remove it, but not take it back.";
  if (queued.attachments.length === 0) return composerBlockedReason;
  return joined
    ? "Messages with files can be sent or removed, but not taken back."
    : "A message with files can be sent, edited or removed, but not taken back.";
}

/** Why a waiting message cannot be edited: another agent's words would still read as its own. */
export function editBlockedByQueue({
  run,
  message,
}: Pick<QueuedThreadRun, "run"> & {
  readonly message?: QueuedThreadRun["message"] | undefined;
}): string | null {
  if (joinsMessages(run)) return "Messages that wait together can't be edited";
  return message?.createdBy === "agent" && message.scheduledTaskId === undefined
    ? "This message isn't yours, so it can't be edited"
    : null;
}

/** Everything one waiting entry holds, as one text. Another sender's words carry the name. */
function joinQueuedMessages(messages: ReadonlyArray<Message>) {
  const records = new Map(
    messages.flatMap((message) =>
      (message.context?.records ?? []).map((record) => [record.contextId, record] as const),
    ),
  );
  const context = messages.find((message) => message.context !== undefined)?.context;
  return {
    text: messages
      .map((message) => {
        const origin = nonUserMessageOrigin(message);
        if (origin === null) return message.text;
        return `${"title" in origin ? origin.title : "Weavewing"}: ${message.text}`;
      })
      .join("\n\n"),
    attachments: messages.flatMap((message) => message.attachments),
    ...(context === undefined ? {} : { context: { ...context, records: [...records.values()] } }),
  };
}

/** What to tell the user when the server refused to send or remove a waiting message; else null. */
export function queuedMessageFailure(result: AtomCommandResult<unknown, unknown>): string | null {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return null;
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : "Try again.";
}

/** True once the server said no. After a lost connection the message may be gone all the same. */
export function refusedByServer(result: AtomCommandResult<unknown, unknown>): boolean {
  return result._tag === "Failure" && isDispatchCommandError(squashAtomCommandFailure(result));
}

export function resolveActiveThreadRun(projection: Pick<Projection, "runs">): Run | null {
  return projection.runs.findLast((run) => ACTIVE_RUN_STATUSES.has(run.status)) ?? null;
}

/**
 * A successfully finished provider turn remains in `waiting` while its
 * checkpoint is captured. Keep that newest turn available for merge-back
 * instead of falling through to an older fully checkpointed run.
 */
export function resolveLatestMergeBackRun(projection: Pick<Projection, "runs">): Run | null {
  const latestProviderFinishedRun = projection.runs.reduce<Run | null>(
    (latest, run) =>
      MERGE_BACK_RUN_STATUSES.has(run.status) && (latest === null || run.ordinal > latest.ordinal)
        ? run
        : latest,
    null,
  );
  if (latestProviderFinishedRun === null) return null;

  const hasNewerActiveRun = projection.runs.some(
    (run) =>
      run.ordinal > latestProviderFinishedRun.ordinal &&
      MERGE_BACK_BLOCKING_RUN_STATUSES.has(run.status),
  );
  return hasNewerActiveRun ? null : latestProviderFinishedRun;
}

type ContextTransfer = Projection["contextTransfers"][number];

export type BringBackStatus =
  | "queued"
  | "sending"
  | "delivered"
  | "skipped"
  | "failed"
  | "rolled_back";

export interface BringBackRecord {
  readonly transferId: ContextTransfer["id"];
  readonly status: BringBackStatus;
  readonly scope: "additional" | "all";
  /** The side chat's newest turn the request covers, fixed when it was requested. */
  readonly throughRunId: Run["id"] | null;
  readonly throughOrdinal: number | null;
  readonly parentRunId: Run["id"] | null;
  readonly parentMessageId: Message["id"] | null;
  readonly requestedAt: ContextTransfer["createdAt"];
  readonly deliveredAt: ContextTransfer["consumedAt"];
  readonly error: string | null;
}

export interface BringBackState {
  /** Oldest first. */
  readonly records: ReadonlyArray<BringBackRecord>;
  /** The newest side chat turn the parent's surviving conversation holds; 0 when none. */
  readonly includedThroughOrdinal: number;
  /** Like `includedThroughOrdinal`, also counting requests still queued. */
  readonly requestedThroughOrdinal: number;
  /** A finished side chat turn that no Bring back covers yet. */
  readonly hasNew: boolean;
}

const ACTIVE_OR_QUEUED_RUN_STATUSES = new Set<Run["status"]>([...ACTIVE_RUN_STATUSES, "queued"]);

function bringBackStatus(transfer: ContextTransfer, run: Run | undefined): BringBackStatus {
  switch (transfer.status) {
    case "consumed":
      if (run?.status === "rolled_back") return "rolled_back";
      return run !== undefined && ACTIVE_RUN_STATUSES.has(run.status) ? "sending" : "delivered";
    case "superseded":
      return "skipped";
    case "pending":
      // Merge-backs stored before they queued their own turn wait for the next message.
      return run === undefined || ACTIVE_OR_QUEUED_RUN_STATUSES.has(run.status)
        ? "queued"
        : "failed";
    default:
      return "failed";
  }
}

/** The Bring backs from one side chat or fork into its parent, read from the parent's records. */
export function deriveBringBacks(
  parent: Pick<Projection, "contextTransfers" | "runs">,
  source: Pick<Projection, "thread" | "runs">,
): BringBackState {
  const sourceOrdinals = new Map(source.runs.map((run) => [run.id, run.ordinal]));
  const records = parent.contextTransfers
    .filter(
      (transfer) => transfer.type === "merge_back" && transfer.sourceThreadId === source.thread.id,
    )
    .map((transfer): BringBackRecord => {
      const run = parent.runs.find((candidate) => candidate.id === transfer.targetRunId);
      const throughRunId = transfer.sourcePoint.runId ?? null;
      return {
        transferId: transfer.id,
        status: bringBackStatus(transfer, run),
        scope: transfer.mergeBackScope ?? "all",
        throughRunId,
        throughOrdinal: throughRunId === null ? null : (sourceOrdinals.get(throughRunId) ?? null),
        parentRunId: transfer.targetRunId,
        parentMessageId: run?.userMessageId ?? null,
        requestedAt: transfer.createdAt,
        deliveredAt: transfer.consumedAt,
        error: transfer.error,
      };
    });
  // Matches the server: an unbound merge-back from older versions does not block a new one.
  const throughOf = (statuses: ReadonlySet<BringBackStatus>) =>
    records.reduce(
      (through, record) =>
        statuses.has(record.status) && (record.status !== "queued" || record.parentRunId !== null)
          ? Math.max(through, record.throughOrdinal ?? 0)
          : through,
      0,
    );
  const includedThroughOrdinal = throughOf(new Set(["delivered", "sending"]));
  const requestedThroughOrdinal = throughOf(new Set(["delivered", "sending", "queued"]));
  const latestFinished = resolveLatestMergeBackRun(source);
  return {
    records,
    includedThroughOrdinal,
    requestedThroughOrdinal,
    hasNew: latestFinished !== null && latestFinished.ordinal > requestedThroughOrdinal,
  };
}

export function resolveThreadProviderSession(projection: Projection): ProviderSession | null {
  const activeRun = resolveActiveThreadRun(projection);
  const providerThreadId = activeRun?.providerThreadId ?? projection.thread.activeProviderThreadId;
  const activeProviderThread =
    providerThreadId === null
      ? null
      : (projection.providerThreads.find((thread) => thread.id === providerThreadId) ?? null);
  const attachedProviderThread =
    activeProviderThread ??
    projection.providerThreads.find(
      (thread) => thread.appThreadId === projection.thread.id && thread.providerSessionId !== null,
    ) ??
    null;
  const sessionId = attachedProviderThread?.providerSessionId ?? null;
  if (sessionId !== null) {
    return projection.providerSessions.find((session) => session.id === sessionId) ?? null;
  }
  return (
    projection.providerSessions.findLast(
      (session) => session.status !== "stopped" && session.status !== "error",
    ) ?? null
  );
}

export function threadAnswerToolSession(projection: Projection | null | undefined) {
  const session = projection == null ? null : resolveThreadProviderSession(projection);
  return session?.status === "stopped" || session?.status === "error" ? null : session;
}

export function threadSteersDuringCompaction(projection: Projection | null | undefined): boolean {
  if (projection == null) return false;
  return (
    resolveThreadProviderSession(projection)?.capabilities.turns.activeSteeringDuringCompaction ===
    true
  );
}

export function threadSupportsActiveSteering(
  projection: Projection | null | undefined,
): boolean | undefined {
  if (
    projection == null ||
    !Array.isArray(projection.providerThreads) ||
    !Array.isArray(projection.providerSessions)
  ) {
    return undefined;
  }
  return resolveThreadProviderSession(projection)?.capabilities.turns.supportsActiveSteering;
}

export function threadSupportsProviderHandoff(projection: Projection | null | undefined): boolean {
  if (projection == null) return false;
  const session = resolveThreadProviderSession(projection);
  if (session !== null) {
    return session.capabilities.sessions.supportsProviderSwitchingViaHandoff;
  }
  if (resolveActiveThreadRun(projection) !== null) return false;
  if (projection.thread.historyOrigin === "v1_import" || projection.runs.length === 0) return true;

  // Detaching a stopped session removes it from the projection. The server still
  // hands off from saved app history, which needs the source provider thread but
  // not its native ref.
  return projection.providerThreads.some(
    (thread) =>
      thread.id === projection.thread.activeProviderThreadId &&
      thread.appThreadId === projection.thread.id &&
      thread.providerInstanceId === projection.thread.modelSelection.instanceId,
  );
}

export function getUserQueuedThreadRuns(
  projection: Pick<Projection, "runs" | "messages">,
): ReadonlyArray<Run> {
  const automaticCompletionMessageIds = new Set(
    projection.messages
      .filter(
        (message) =>
          message.delegatedCompletion !== undefined || message.notification !== undefined,
      )
      .map((message) => message.id),
  );
  return projection.runs.filter(
    (run) => run.status === "queued" && !automaticCompletionMessageIds.has(run.userMessageId),
  );
}

export function deriveThreadQueueWorkflowState(projection: Projection): ThreadQueueWorkflowState {
  const activeRun = resolveActiveThreadRun(projection);
  const session = resolveThreadProviderSession(projection);
  const capabilities = session?.capabilities.turns;
  const activeMessage = projection.messages.find(
    (message) => message.id === activeRun?.userMessageId,
  );
  const promoteSkipsCompaction =
    activeMessage !== undefined && isCompactionCommandMessage(activeMessage);
  const hasSteerableProviderTurn =
    activeRun?.status === "running" &&
    activeRun.activeAttemptId !== null &&
    projection.providerTurns.some(
      (turn) => turn.runAttemptId === activeRun.activeAttemptId && turn.status === "running",
    );
  const queuedRuns = copySorted(
    getUserQueuedThreadRuns(projection),
    (left, right) =>
      (left.queuePosition ?? left.ordinal) - (right.queuePosition ?? right.ordinal) ||
      left.ordinal - right.ordinal,
  ).map((run) => {
    const messages = (run.inputMessageIds ?? [run.userMessageId]).flatMap(
      (id) => projection.messages.find((candidate) => candidate.id === id) ?? [],
    );
    const message = messages.find((candidate) => candidate.id === run.userMessageId);
    return {
      run,
      text: message?.text ?? "Queued message",
      attachments: message?.attachments ?? [],
      messageId: run.userMessageId,
      ...(message?.context ? { context: message.context } : {}),
      ...(message ? { message } : {}),
      messages,
      ...(messages.length > 1 ? joinQueuedMessages(messages) : {}),
      bringsBack: projection.contextTransfers.some(
        (transfer) =>
          transfer.type === "merge_back" &&
          transfer.targetRunId === run.id &&
          transfer.status === "pending",
      ),
      switchesProvider: sendWaitsForProviderSwitch({ activeRun, selection: run.modelSelection }),
    };
  });

  return {
    activeRun,
    queuedRuns,
    isHeld: projection.runs.some(resumeReleases),
    canSendNow:
      activeRun === null &&
      projection.thread.archivedAt == null &&
      projection.thread.deletedAt == null,
    canPromoteToSteer:
      promoteSkipsCompaction ||
      ((activeRun?.status === "preparing" || activeRun?.status === "starting") &&
        (capabilities === undefined ||
          capabilities.supportsActiveSteering ||
          capabilities.supportsSteeringByInterruptRestart)) ||
      (hasSteerableProviderTurn &&
        (capabilities?.supportsActiveSteering === true ||
          capabilities?.supportsSteeringByInterruptRestart === true)),
    promoteSkipsCompaction,
  };
}

export function canForkProjectedAssistantItem(input: {
  readonly projectedItem: ThreadStructureVisibleTurnItem;
  readonly runStatus?: Run["status"] | undefined;
  readonly capabilities?: OrchestrationV2ProviderCapabilities | undefined;
}): boolean {
  const item = input.projectedItem.item;
  if (item.type !== "assistant_message" || item.runId === null || item.status !== "completed") {
    return false;
  }
  if (input.runStatus !== undefined && !FORKABLE_RUN_STATUSES.has(input.runStatus)) return false;
  if (input.capabilities === undefined) {
    // Historical and inherited rows may outlive their provider-session record.
    // Keep the portable server-side fallback available when capability evidence
    // is absent; a known incapable provider is rejected below.
    return true;
  }
  const capabilities = input.capabilities;
  const canForkNatively =
    capabilities.threads.canForkThread &&
    capabilities.threads.canForkFromTurn &&
    capabilities.identity.nativeThreadIds === "strong";
  return canForkNatively || capabilities.context.supportsFullThreadHandoff;
}

export function resolveLatestForkableAssistantItem(
  projection: Pick<Projection, "visibleTurnItems" | "runs">,
) {
  const runsById = new Map(projection.runs.map((run) => [run.id, run]));
  return projection.visibleTurnItems.findLast((projectedItem) =>
    canForkProjectedAssistantItem({
      projectedItem,
      runStatus:
        projectedItem.item.runId === null
          ? undefined
          : runsById.get(projectedItem.item.runId)?.status,
    }),
  );
}

export function canDetachThreadProviderSession(projection: Projection): boolean {
  const session = resolveThreadProviderSession(projection);
  return session !== null && session.status !== "stopped" && session.status !== "error";
}
