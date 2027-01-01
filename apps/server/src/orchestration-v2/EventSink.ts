import { replaceCurrentReviewGuide } from "../persistence/PullRequestReviewGuides.ts";
import {
  CommandId,
  EventId,
  type GroupCommandResult,
  GroupError,
  type GroupId,
  MessageId,
  type OrchestrationV2Run,
  OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Subagent,
  type OrchestrationV2TurnItem,
  OrchestrationV2StoredEvent,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  type RuntimeMode,
  type ServerSettingsError,
  RuntimeRequestId,
  NodeId,
  ProjectId,
  ThreadId,
  type TurnItemId,
} from "@weave/contracts";
import { hasThreadAttachmentOwnerConflict } from "@weave/shared/attachmentIds";
import * as ProviderCommitBatch from "./ProviderCommitBatch.ts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Semaphore from "effect/Semaphore";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";

import { replayAndBufferProjectedLiveEvents } from "./LiveStreamBudget.ts";
import type { UnsequencedProjectEvent } from "../persistence/OrchestrationEventStore.ts";
import { settleThreadHomes } from "../profiles/homes.ts";
import { moveCount, requireUnmoved, ThreadsMovedError } from "../profiles/moves.ts";
import * as ThreadRecord from "../threadRecord/ThreadRecord.ts";
import { projectStoredEventForWire } from "./WireProjection.ts";
import { makeRunOutcomeRecorder, type RunOutcome } from "./RunMetrics.ts";

import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventStore from "./EventStore.ts";
import { consumeApprovedProviderSwitch } from "./PendingProviderSwitch.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import { ServerEnvironmentIdentity } from "../environment/ServerEnvironment.ts";
import { isGoalLookThread } from "./groups/goalLookThread.ts";
import {
  isLookAwaited,
  recordThreadGroupChanges,
  type GroupCreationMembership,
} from "./groups/GroupStore.ts";

export class EventSinkWriteError extends Schema.TaggedError<EventSinkWriteError>()(
  "EventSinkWriteError",
  {
    eventCount: Schema.Number,
    commandId: Schema.optional(CommandId),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `Failed to write ${this.eventCount} orchestration V2 event(s).`;
  }
}

export class EventSinkStreamError extends Schema.TaggedError<EventSinkStreamError>()(
  "EventSinkStreamError",
  {
    threadId: Schema.optional(ThreadId),
    afterSequence: Schema.optional(Schema.Number),
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.threadId === undefined
      ? "Failed to stream orchestration V2 events."
      : `Failed to stream orchestration V2 events for thread ${this.threadId}.`;
  }
}

/** A command planned against a run that left the needed status before the command committed. */
export class EventSinkRunNotRunningError extends Schema.TaggedError<EventSinkRunNotRunningError>()(
  "EventSinkRunNotRunningError",
  {
    commandId: CommandId,
    runId: RunId,
  },
) {
  override get message(): string {
    return `Run ${this.runId} moved on before command ${this.commandId} committed.`;
  }
}

export class EventSinkThreadChangedError extends Schema.TaggedError<EventSinkThreadChangedError>()(
  "EventSinkThreadChangedError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return `Thread ${this.threadId} changed before command ${this.commandId} committed.`;
  }
}

export class EventSinkGoalLookOverError extends Schema.TaggedError<EventSinkGoalLookOverError>()(
  "EventSinkGoalLookOverError",
  { commandId: CommandId, threadId: ThreadId },
) {
  override get message(): string {
    return "Nobody waits for this look at a goal any more.";
  }
}

export class EventSinkProviderSwitchStaleError extends Schema.TaggedError<EventSinkProviderSwitchStaleError>()(
  "EventSinkProviderSwitchStaleError",
  { commandId: CommandId },
) {
  override get message(): string {
    return "The provider switch reservation is no longer current. Preview the switch again.";
  }
}

export class EventSinkThreadIdConflictError extends Schema.TaggedError<EventSinkThreadIdConflictError>()(
  "EventSinkThreadIdConflictError",
  { threadId: ThreadId },
) {
  override get message(): string {
    return "This thread ID matches another thread's attachment owner. Use a different thread ID.";
  }
}

/** A thread was put into a project that is gone, or whose threads are being counted and deleted. */
export class EventSinkProjectDeletedError extends Schema.TaggedError<EventSinkProjectDeletedError>()(
  "EventSinkProjectDeletedError",
  { projectId: ProjectId, isOver: Schema.Boolean },
) {
  override get message(): string {
    return `This project ${this.isOver ? "was" : "is being"} deleted. Choose another project.`;
  }
}

const isGroupError = Schema.is(GroupError);
const isThreadsMovedError = Schema.is(ThreadsMovedError);
const isEventSinkWriteError = Schema.is(EventSinkWriteError);
const isEventSinkThreadIdConflictError = Schema.is(EventSinkThreadIdConflictError);
const isEventSinkProjectDeletedError = Schema.is(EventSinkProjectDeletedError);
const isEventSinkProviderSwitchStaleError = Schema.is(EventSinkProviderSwitchStaleError);
const isEventSinkRunNotRunningError = Schema.is(EventSinkRunNotRunningError);
const isEventSinkThreadChangedError = Schema.is(EventSinkThreadChangedError);

export const EventSinkV2Error = Schema.Union([
  EventSinkWriteError,
  EventSinkStreamError,
  EventSinkThreadIdConflictError,
  EventSinkProjectDeletedError,
]);
export type EventSinkV2Error = typeof EventSinkV2Error.Type;

interface ProviderBatchPublication {
  readonly publish: Array<Effect.Effect<void>>;
  readonly projection: ProjectionStore.ProviderBatchProjection;
  /** The projection high-water mark, recorded once before the batch commits. */
  projectedSequence: number | undefined;
  eventCount: number;
}
const CurrentProviderBatch = Context.Reference<ProviderBatchPublication | undefined>(
  "weave/orchestration-v2/EventSink/CurrentProviderBatch",
  { defaultValue: () => undefined },
);
// Projecting `provider-thread.updated` also rewrites its app thread's row.
const projectedThreadIds = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  events.flatMap((event) =>
    event.type === "provider-thread.updated" && event.payload.appThreadId !== null
      ? [event.threadId, event.payload.appThreadId]
      : [event.threadId],
  );

const createdThreadIds = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
  events.flatMap((event) => (event.type === "thread.created" ? [event.payload.id] : []));
const decodeThreadIds = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

export interface EventSinkV2Shape {
  /** Items that are not provider snapshots, such as a consumer's own control items, never batch. */
  readonly consumeProviderEvents: <A extends { readonly type: string }, E, R, E2, R2>(
    source: Stream.Stream<A, E, R>,
    process: (event: A) => Effect.Effect<void, E2, R2>,
    after: Effect.Effect<boolean, E2, R2>,
    canBatch: Effect.Effect<boolean, never, R2> | ((event: A) => Effect.Effect<boolean, never, R2>),
  ) => Effect.Effect<
    void,
    E | E2 | ProviderCommitBatch.CommitBatchError | Schema.SchemaError,
    R | R2
  >;

  /** Normalize and persist an ordered group against one transaction; publish after its commit. */
  readonly withProviderBatch: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | EventSinkV2Error, R>;

  readonly write: (input: {
    /** Return no events if another thread owns this native session at commit time. */
    readonly unlessNativeThreadOwned?: Pick<
      OrchestrationV2ProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    /** Return no events unless this holds at commit time. */
    readonly onlyIf?: Effect.Effect<boolean>;
    readonly guardStaleRequestClosures?: boolean;
    /** The V1 importer restores threads that already existed before the ownership check. */
    readonly preserveLegacyThreadIds?: boolean;
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, EventSinkV2Error>;
  readonly writeWithEffects: (input: {
    /**
     * Rebuilds each run.updated from the stored row with only its delegatedCompletion replaced.
     * The batch must not also change that run's lifecycle.
     */
    readonly updateDelegatedCompletionOnly?: boolean;
    readonly unlessNativeThreadOwned?: Pick<
      OrchestrationV2ProviderThread,
      "driver" | "providerInstanceId" | "appThreadId" | "nativeThreadRef"
    >;
    readonly onlyIf?: Effect.Effect<boolean>;
    readonly guardStaleRequestClosures?: boolean;
    readonly commandId?: CommandId;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>;
  }) => Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>, EventSinkV2Error>;
  readonly writeIfRunCurrent: (input: {
    readonly guardStaleRequestClosures?: boolean;
    readonly commandId?: CommandId;
    readonly threadId: ThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedStatus: OrchestrationV2Run["status"];
    /** Also refuse, reporting it, when the thread's runtime mode is no longer this one. */
    readonly expectedThreadRuntimeMode?: RuntimeMode;
    /** Also refuse, reporting it, when a thread changed its profile since this count of moves. */
    readonly begunAt?: number;
    /** Also refuse while this run interrupt request is stored without its result. */
    readonly unlessInterruptRequested?: {
      readonly requestId: OrchestrationV2TurnItem["id"];
      readonly resultId: OrchestrationV2TurnItem["id"];
    };
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects?: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly runtimeModeChanged?: true;
      readonly threadsMoved?: true;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the expected attempt and ordinal still own the provider thread, protecting newer attempts. */
  readonly writeIfProviderThreadOwner: (input: {
    readonly guardStaleRequestClosures?: boolean;
    readonly commandId?: CommandId;
    readonly providerThreadId: ProviderThreadId;
    readonly runId: RunId;
    readonly activeAttemptId: RunAttemptId;
    readonly expectedLastRunOrdinal: number;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the full provider row equals expected; some writers do not advance updatedAt. */
  readonly writeIfProviderThreadUnchanged: (input: {
    readonly expected: OrchestrationV2ProviderThread;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the stored turn item still equals expected. */
  readonly writeIfTurnItemUnchanged: (input: {
    readonly expected: OrchestrationV2TurnItem;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  /** Commits only if the stored subagent still equals expected. */
  readonly writeIfSubagentUnchanged: (input: {
    readonly expected: OrchestrationV2Subagent;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
  }) => Effect.Effect<
    {
      readonly committed: boolean;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
    },
    EventSinkV2Error
  >;
  readonly commitCommand: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly replyRequest?: {
      readonly messageId: MessageId;
      readonly senderThreadId: ThreadId;
      readonly targetThreadId: ThreadId;
    };
    readonly acceptedAt: DateTime.Utc;
    /** The count of moves the command was planned with. Another one now writes nothing. */
    readonly begunAt?: number | undefined;
    /** Compare and write guides in the same transaction as absorption and the digest. */
    readonly commentGuideRevisions?: ReadonlyArray<Parameters<typeof replaceCurrentReviewGuide>[0]>;
    readonly pendingProviderSwitchPlanId?: string;
    readonly groupSource?: GroupCreationMembership;
    readonly events: ReadonlyArray<OrchestrationV2DomainEvent>;
    readonly effects: ReadonlyArray<EffectOutbox.PendingOrchestrationEffectV2>;
    readonly cancelUnsettledEffects?: {
      readonly effectTypes: ReadonlyArray<EffectOutbox.OrchestrationEffectRequestV2["type"]>;
      readonly reason: string;
    };
    /** Like writeWithEffects' updateDelegatedCompletionOnly, for this run's run.updated only. */
    readonly updateDelegatedCompletionOnlyRunId?: RunId;
    /** Fails with EventSinkRunNotRunningError, writing nothing, unless these runs are still running. */
    readonly requireRunsRunning?: ReadonlyArray<RunId>;
    /** The same for runs whose workspace must still be in preparation. */
    readonly requireRunsPreparing?: ReadonlyArray<RunId>;
    /** Fails with EventSinkThreadChangedError, writing nothing, once the thread has a later event. */
    readonly expectedThreadSequence?: number;
  }) => Effect.Effect<
    {
      readonly receipt: CommandReceiptStore.CommandReceiptV2;
      readonly storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>;
      readonly committed: boolean;
      readonly cancelledEffectCount: number;
    },
    | EventSinkV2Error
    | EventSinkRunNotRunningError
    | EventSinkThreadChangedError
    | EventSinkGoalLookOverError
    | EventSinkProviderSwitchStaleError
    | ThreadsMovedError
    | GroupError
  >;
  readonly commitRejectedCommand: (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly commandType: string;
    readonly rejectedAt: DateTime.Utc;
    readonly error: string;
  }) => Effect.Effect<CommandReceiptStore.CommandReceiptV2, EventSinkV2Error>;
  readonly commitProjectCommand: (input: {
    readonly commandId: CommandId;
    readonly projectId: ProjectId;
    readonly commandType: string;
    readonly acceptedAt: DateTime.Utc;
    readonly event: UnsequencedProjectEvent;
    readonly writeDefaults?: Effect.Effect<void, ServerSettingsError>;
  }) => Effect.Effect<
    { readonly receipt: CommandReceiptStore.ProjectCommandReceiptV2; readonly committed: boolean },
    EventSinkV2Error
  >;
  /**
   * Keeps new threads out of the project meanwhile, so that what `deletion` reads stays all there
   * is. Only helpers that a provider reports can still come.
   */
  readonly whileDeletingProject: <A, E, R>(
    projectId: ProjectId,
    deletion: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | SqlError.SqlError, R>;
  /** Serialize group commands with thread creation and publish only after commit. */
  readonly commitGroupChange: <E>(
    transaction: Effect.Effect<GroupCommandResult & { readonly committed: boolean }, E>,
  ) => Effect.Effect<GroupCommandResult, E | SqlError.SqlError>;
  readonly subscribeGroupChanges: ReturnType<typeof PubSub.subscribe<void>>;
  readonly commitRejectedProjectCommand: (input: {
    readonly commandId: CommandId;
    readonly projectId: ProjectId;
    readonly commandType: string;
    readonly rejectedAt: DateTime.Utc;
    readonly error: string;
  }) => Effect.Effect<CommandReceiptStore.ProjectCommandReceiptV2, EventSinkV2Error>;
  readonly stream: (input?: {
    readonly threadId?: ThreadId;
    readonly afterSequence?: number;
    readonly eventType?: OrchestrationV2DomainEvent["type"];
    /** Bound RPC subscribers; internal workers must not drop their subscription under load. */
    readonly bounded?: boolean;
  }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
  readonly latestSequence: (input?: {
    readonly threadId?: ThreadId;
  }) => Effect.Effect<number, EventSinkV2Error>;
  readonly readByCommandId: (input: {
    readonly commandId: CommandId;
  }) => Stream.Stream<OrchestrationV2StoredEvent, EventSinkV2Error>;
}

export class EventSinkV2 extends Context.Service<EventSinkV2, EventSinkV2Shape>()(
  "weave/orchestration-v2/EventSink/EventSinkV2",
) {}

const layerBase: Layer.Layer<
  EventSinkV2,
  never,
  | CommandReceiptStore.CommandReceiptStoreV2
  | EffectOutbox.EffectOutboxV2
  | EventStore.EventStoreV2
  | ProjectionStore.ProjectionStoreV2
  | ProjectStore.ProjectStoreV2
  | SqlClient.SqlClient
  | TurnItemPositionStore.TurnItemPositionStoreV2
> = Layer.effect(
  EventSinkV2,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    // The environment identity enables scoped group updates on thread creation and deletion.
    const identity = yield* Effect.serviceOption(ServerEnvironmentIdentity);
    const environmentId = Option.isSome(identity)
      ? yield* identity.value.getEnvironmentId
      : undefined;
    const commandReceipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
    const effectOutbox = yield* EffectOutbox.EffectOutboxV2;
    const eventStore = yield* EventStore.EventStoreV2;
    const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    const turnItemPositions = yield* TurnItemPositionStore.TurnItemPositionStoreV2;
    const threadRecord = yield* ThreadRecord.ThreadRecord;
    const liveEvents = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
    const groupChanges = yield* PubSub.sliding<void>(1);
    const liveEventsByType = new Map<
      OrchestrationV2DomainEvent["type"],
      PubSub.PubSub<OrchestrationV2StoredEvent>
    >();
    const publishLiveEvents =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2StoredEvent>) {
        yield* PubSub.publishAll(liveEvents, events);
        for (const [type, pubsub] of liveEventsByType) {
          yield* PubSub.publishAll(
            pubsub,
            events.filter((stored) => stored.event.type === type),
          );
        }
      });
    const runOutcomes = makeRunOutcomeRecorder((threadId) =>
      // One payload row; unlike the shell, it still resolves a deleted child thread.
      projectionStore
        .getThread(threadId)
        .pipe(Effect.map((thread) => thread.lineage.relationshipToParent === "subagent")),
    );
    // Recorded before publication, so an interrupted publish cannot lose a committed outcome.
    const publishGroupChange = PubSub.publish(groupChanges, undefined).pipe(Effect.asVoid);
    const publishStoredEvents = (
      events: ReadonlyArray<OrchestrationV2StoredEvent>,
      projection: { readonly outcomes: ReadonlyArray<RunOutcome>; readonly groupChanged: boolean },
    ) =>
      runOutcomes
        .record(projection.outcomes)
        .pipe(
          Effect.andThen(eventStore.publishCommitted(events)),
          Effect.andThen(publishLiveEvents(events)),
          Effect.andThen(projection.groupChanged ? publishGroupChange : Effect.void),
        );

    // Serialize commit and publish; reordered publication makes clients drop earlier sequences.
    const publishLane = yield* Semaphore.make(1);
    const commitThenPublishNow = <A, E, R>(
      transaction: Effect.Effect<A, E, R>,
      publish: (committed: A) => Effect.Effect<void>,
    ) =>
      Effect.uninterruptibleMask((restore) => {
        let holdsLane = false;
        const takeLane = publishLane.take(1).pipe(
          Effect.andThen(
            Effect.sync(() => {
              holdsLane = true;
            }),
          ),
          Effect.uninterruptible,
        );
        // Cancellation may roll back the transaction's work. Once it commits,
        // every subscriber must hear about it before this writer can exit.
        // Otherwise a failed child run can leave its parent's task running.
        return sql
          .withTransaction(Effect.tap(restore(transaction), () => takeLane))
          .pipe(
            Effect.tap(publish),
            Effect.ensuring(
              Effect.suspend(() => (holdsLane ? publishLane.release(1) : Effect.void)),
            ),
          );
      });

    // A user can answer, or Stop can interrupt, after a provider or terminal cleanup read a
    // request as open. Recheck inside the write transaction: a provider closure only closes what
    // is still open, so it erases neither the answer nor the earlier interruption.
    const guardStaleRequestClosures =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (events: ReadonlyArray<OrchestrationV2DomainEvent>) {
        const isOpen = (status: string) =>
          status === "idle" || status === "pending" || status === "running" || status === "waiting";
        const isClosure = (status: string) => status === "cancelled" || status === "failed";
        const staleRequests = new Set<RuntimeRequestId>();
        const staleNodes = new Set<NodeId>();
        const staleItems = new Set<TurnItemId>();
        for (const event of events) {
          if (
            event.type === "runtime-request.updated" &&
            (event.payload.status === "cancelled" || event.payload.status === "expired")
          ) {
            const current = yield* projectionStore.getRuntimeRequest(
              event.threadId,
              event.payload.id,
            );
            const userInputStale =
              event.payload.kind === "user_input" &&
              event.payload.status === "cancelled" &&
              (current?.kind !== "user_input" ||
                current.providerTurnId !== event.payload.providerTurnId ||
                current.responseCapability.type === "message");
            if (userInputStale || (current !== undefined && current.status !== "pending")) {
              staleRequests.add(event.payload.id);
              staleNodes.add(event.payload.nodeId);
            }
          } else if (
            event.type === "node.updated" &&
            isClosure(event.payload.status) &&
            event.payload.runtimeRequestId !== null
          ) {
            const { nodes } = yield* projectionStore.getThreadRecords(event.threadId, ["nodes"], {
              nodeIds: [event.payload.id],
            });
            const current = nodes.find((node) => node.id === event.payload.id);
            if (current !== undefined && !isOpen(current.status)) staleNodes.add(current.id);
          } else if (
            event.type === "turn-item.updated" &&
            isClosure(event.payload.status) &&
            (event.payload.type === "approval_request" ||
              event.payload.type === "user_input_request")
          ) {
            const current = yield* projectionStore.getTurnItem({
              threadId: event.threadId,
              itemId: event.payload.id,
            });
            if (current !== null && !isOpen(current.status)) staleItems.add(current.id);
          } else if (
            event.type === "turn-item.updated" &&
            event.payload.type === "approval_request" &&
            event.payload.status === "completed"
          ) {
            // Some providers report every answered request as completed, a refused one too.
            const current = yield* projectionStore.getTurnItem({
              threadId: event.threadId,
              itemId: event.payload.id,
            });
            if (current?.type === "approval_request" && current.declinedByUser === true)
              staleItems.add(current.id);
          }
        }
        return events.filter((event) => {
          switch (event.type) {
            case "runtime-request.updated":
              return (
                (event.payload.status !== "cancelled" && event.payload.status !== "expired") ||
                !staleRequests.has(event.payload.id)
              );
            case "node.updated":
              return !isClosure(event.payload.status) || !staleNodes.has(event.payload.id);
            case "turn-item.updated":
              return (
                (event.payload.type !== "user_input_request" &&
                  event.payload.type !== "approval_request") ||
                !(
                  staleItems.has(event.payload.id) ||
                  (isClosure(event.payload.status) && staleRequests.has(event.payload.requestId))
                )
              );
            default:
              return true;
          }
        });
      });

    const normalizeEvents = (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
      startedIn?: GroupId,
    ) => {
      const runOrdinals = new Map(
        events.flatMap((event) =>
          event.type === "run.created" || event.type === "run.updated"
            ? [[event.payload.id, event.payload.ordinal] as const]
            : [],
        ),
      );
      const positioned = Effect.forEach(
        events,
        (event): Effect.Effect<OrchestrationV2DomainEvent, unknown> =>
          event.type === "turn-item.updated"
            ? turnItemPositions
                .normalize(
                  event.payload,
                  event.payload.runId === null ? undefined : runOrdinals.get(event.payload.runId),
                )
                .pipe(Effect.map((payload) => ({ ...event, payload })))
            : Effect.succeed(event),
        { concurrency: 1 },
      );
      return positioned.pipe(
        Effect.flatMap((settled) => settleThreadHomes(sql, settled, startedIn)),
      );
    };

    // The enclosing write or commit span already traces this projection bookkeeping.
    const recordProjectedSequence = Effect.fnUntraced(function* (sequence: number) {
      const now = DateTime.formatIso(yield* DateTime.now);
      yield* sql`
        INSERT INTO orchestration_v2_projection_metadata (
          projection_name,
          schema_version,
          last_sequence,
          updated_at
        )
        VALUES (
          'thread-projections',
          ${ProjectionStore.ORCHESTRATION_V2_PROJECTION_SCHEMA_VERSION},
          ${sequence},
          ${now}
        )
        ON CONFLICT(projection_name)
        DO UPDATE SET
          schema_version = excluded.schema_version,
          last_sequence = excluded.last_sequence,
          updated_at = excluded.updated_at
      `;
    });

    const checkNewThreadIds = Effect.fn("orchestrationV2.EventSink.checkNewThreadIds")(function* (
      created: ReadonlyArray<ThreadId>,
    ) {
      if (created.length === 0) return;
      // Tombstones and threads still awaiting V1 import reserve their attachment namespaces too.
      const [row] = yield* sql<{ readonly thread_ids: string }>`
        SELECT json_group_array(thread_id) AS thread_ids FROM (
          SELECT thread_id FROM orchestration_v2_projection_threads
          UNION ALL
          SELECT thread_id FROM projection_threads
        )
      `;
      const existingIds = new Set(yield* decodeThreadIds(row?.thread_ids));
      for (const threadId of created) {
        if (hasThreadAttachmentOwnerConflict(threadId, existingIds)) {
          return yield* new EventSinkThreadIdConflictError({ threadId });
        }
        existingIds.add(threadId);
      }
    });

    const beingDeleted = new Set<ProjectId>();
    const requireProjectOpen = Effect.fn("orchestrationV2.EventSink.requireProjectOpen")(function* (
      event: OrchestrationV2DomainEvent,
    ) {
      if (event.type !== "thread.created" && event.type !== "thread.metadata-updated") return;
      const { id, projectId, creationSource, lineage } = event.payload;
      // The provider runs it already, and refusing the report would fail the turn that started it.
      if (creationSource === "provider" && lineage.relationshipToParent === "subagent") return;
      const [entry] = yield* sql<{ readonly is_deleted: number | null }>`
        SELECT (
          SELECT deleted_at IS NOT NULL FROM projection_projects WHERE project_id = ${projectId}
        ) AS is_deleted
        WHERE NOT EXISTS (
          SELECT 1 FROM orchestration_v2_projection_threads
          WHERE thread_id = ${id} AND project_id = ${projectId}
        )
      `;
      if (entry === undefined) return;
      const isOver = entry.is_deleted === 1;
      if (isOver || beingDeleted.has(projectId))
        return yield* new EventSinkProjectDeletedError({ projectId, isOver });
    });

    const applyStoredEvents =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (
        storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
        groupSource?: GroupCreationMembership,
        /** Threads from before, which may belong to a project that is long gone. */
        isLegacyImport = false,
      ) {
        let groupChanged = false;
        for (const { event } of storedEvents) {
          if (!isLegacyImport) yield* requireProjectOpen(event);
          yield* projectionStore.apply(event);
          if (event.type === "context-transfer.created" && event.payload.type === "fork") {
            yield* threadRecord.snapshotFork(event.payload);
          }
          const localEnvironmentId = environmentId ?? groupSource?.environmentId;
          if (
            localEnvironmentId !== undefined &&
            (event.type === "thread.created" || event.type === "thread.deleted")
          ) {
            const changed = yield* recordThreadGroupChanges(
              sql,
              event,
              localEnvironmentId,
              event.type === "thread.created" ? groupSource : undefined,
            );
            groupChanged ||= changed;
          }
        }
        const sequence = storedEvents.at(-1)?.sequence;
        if (sequence !== undefined) {
          const batch = yield* CurrentProviderBatch;
          if (batch !== undefined) batch.projectedSequence = sequence;
          else yield* recordProjectedSequence(sequence);
        }
        // Read lineage here, on the connection this transaction holds; see makeRunOutcomeRecorder.
        return { outcomes: yield* runOutcomes.prepare(storedEvents), groupChanged };
      });

    // The enclosing write or commit span already traces this per-event projection merge.
    const updateDelegatedCompletionOnly = Effect.fnUntraced(function* (
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
      includesRun: (runId: RunId) => boolean,
    ) {
      return yield* Effect.forEach(events, (event) =>
        Effect.gen(function* () {
          if (event.type !== "run.updated" || !includesRun(event.payload.id)) return event;
          const { runs } = yield* projectionStore.getThreadRecords(event.threadId, ["runs"], {
            runIds: [event.payload.id],
          });
          const current = runs[0];
          return current === undefined
            ? event
            : {
                ...event,
                payload: { ...current, delegatedCompletion: event.payload.delegatedCompletion },
              };
        }),
      );
    });

    /**
     * A steer its provider declined moves to the run that starts with it. Taking it off the list of
     * the run it leaves here, in the transaction that moves it, keeps an end of that run which
     * commits at the same time.
     */
    const leaveFormerRuns = Effect.fnUntraced(function* (
      commandId: CommandId,
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) {
      const former = new Map<
        RunId,
        OrchestrationV2DomainEvent & { readonly type: "run.updated" }
      >();
      for (const event of events) {
        if (event.type !== "message.updated" || event.payload.role !== "user") continue;
        const { id: messageId, runId } = event.payload;
        const [stored] = yield* sql<{ readonly run_id: string | null }>`
          SELECT run_id FROM orchestration_v2_projection_messages
          WHERE message_id = ${messageId} AND thread_id = ${event.threadId}
        `;
        if (runId === null || stored?.run_id == null || stored.run_id === runId) continue;
        const formerId = RunId.make(stored.run_id);
        const run =
          former.get(formerId)?.payload ??
          (yield* projectionStore.getThreadRecords(event.threadId, ["runs"], {
            runIds: [formerId],
          })).runs[0];
        if (
          run === undefined ||
          run.userMessageId === messageId ||
          !run.inputMessageIds?.includes(messageId)
        )
          continue;
        former.set(formerId, {
          id: EventId.make(`event:${commandId}:left-run:${messageId}`),
          type: "run.updated",
          threadId: event.threadId,
          runId: formerId,
          providerInstanceId: run.providerInstanceId,
          occurredAt: event.occurredAt,
          payload: {
            ...run,
            inputMessageIds: run.inputMessageIds.filter((id) => id !== messageId),
          },
        });
      }
      return former.size === 0 ? events : [...former.values(), ...events];
    });

    const writeEffect = Effect.fn("orchestrationV2.EventSink.write")(function* (
      input: Parameters<EventSinkV2Shape["writeWithEffects"]>[0] & {
        readonly preserveLegacyThreadIds?: boolean;
      },
    ) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.command_id": input.commandId ?? null,
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.thread_id": input.events[0]?.threadId ?? null,
      });

      const batch = yield* CurrentProviderBatch;
      if (batch !== undefined) batch.eventCount += input.events.length;
      const { committed } = yield* commitThenPublish(
        projectedThreadIds(input.events),
        Effect.gen(function* () {
          if (input.onlyIf !== undefined && !(yield* input.onlyIf)) {
            return { committed: [], projection: { outcomes: [], groupChanged: false } };
          }
          if (input.preserveLegacyThreadIds !== true) {
            yield* checkNewThreadIds(createdThreadIds(input.events));
          }
          // Check ownership in the same transaction that claims the native session.
          const imported = input.unlessNativeThreadOwned;
          if (imported?.nativeThreadRef != null) {
            const owners = yield* sql`
              SELECT provider_thread_id
              FROM orchestration_v2_projection_provider_threads
              WHERE driver = ${imported.driver}
                AND provider_instance_id = ${imported.providerInstanceId}
                AND thread_id IS NOT ${imported.appThreadId}
                AND json_extract(payload_json, '$.nativeThreadRef.nativeId') = ${imported.nativeThreadRef.nativeId}
              LIMIT 1
            `;
            if (owners.length > 0)
              return { committed: [], projection: { outcomes: [], groupChanged: false } };
          }
          // Checkpoint capture can finish after a cohort writer reads its parent run.
          // Merge in this transaction so the event log and projection keep that completion.
          const events = input.updateDelegatedCompletionOnly
            ? yield* updateDelegatedCompletionOnly(input.events, () => true)
            : input.events;
          const normalized = yield* normalizeEvents(
            input.guardStaleRequestClosures === true
              ? yield* guardStaleRequestClosures(events)
              : events,
          );
          const committed = yield* eventStore.append({
            ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
            events: normalized,
          });
          const projection = yield* applyStoredEvents(
            committed,
            undefined,
            input.preserveLegacyThreadIds,
          );
          yield* effectOutbox.enqueue(input.effects);
          return { committed, projection };
        }).pipe(Effect.withTracerEnabled(false)),
        ({ committed, projection }) =>
          Effect.gen(function* () {
            if (input.effects.length > 0) {
              yield* effectOutbox.notifyAvailable(input.effects.length);
            }
            yield* publishStoredEvents(committed, projection);
          }),
      );
      return committed;
    });

    const writeIfRunCurrentEffect = Effect.fn("orchestrationV2.EventSink.writeIfRunCurrent")(
      function* (input: Parameters<EventSinkV2Shape["writeIfRunCurrent"]>[0]) {
        yield* Effect.annotateCurrentSpan({
          "orchestration_v2.command_id": input.commandId ?? null,
          "orchestration_v2.event_count": input.events.length,
          "orchestration_v2.run_id": input.runId,
          "orchestration_v2.thread_id": input.threadId,
        });

        return yield* commitThenPublish(
          [input.threadId, ...projectedThreadIds(input.events)],
          Effect.gen(function* () {
            const rows = yield* sql<{
              readonly status: string;
              readonly active_attempt_id: string | null;
            }>`
            SELECT
              status,
              json_extract(payload_json, '$.activeAttemptId') AS active_attempt_id
            FROM orchestration_v2_projection_runs
            WHERE run_id = ${input.runId}
              AND thread_id = ${input.threadId}
            LIMIT 1
          `;
            const current = rows[0];
            if (
              current === undefined ||
              current.status !== input.expectedStatus ||
              current.active_attempt_id !== input.activeAttemptId
            ) {
              return {
                committed: false as const,
                storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
              };
            }
            if (input.expectedThreadRuntimeMode !== undefined) {
              const thread = yield* sql<{ readonly runtime_mode: string }>`
                SELECT runtime_mode FROM orchestration_v2_projection_threads
                WHERE thread_id = ${input.threadId}
              `;
              if (thread[0]?.runtime_mode !== input.expectedThreadRuntimeMode) {
                return {
                  committed: false as const,
                  runtimeModeChanged: true as const,
                  storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
                };
              }
            }
            if (input.begunAt !== undefined && (yield* moveCount(sql)) !== input.begunAt)
              return {
                committed: false as const,
                threadsMoved: true as const,
                storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
              };
            // The last moment at which the end of a check still keeps its agent from starting.
            if (
              isGoalLookThread(input.threadId) &&
              input.events.some(
                (event) => event.type === "run.updated" && event.payload.status === "running",
              ) &&
              input.expectedStatus === "starting" &&
              !(yield* isLookAwaited(sql, input.threadId))
            )
              return {
                committed: false as const,
                storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
              };
            if (input.unlessInterruptRequested !== undefined) {
              const { requestId, resultId } = input.unlessInterruptRequested;
              const pending = yield* sql<{ readonly pending: number }>`
                SELECT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${input.threadId} AND turn_item_id = ${requestId}
                ) AND NOT EXISTS (
                  SELECT 1 FROM orchestration_v2_projection_turn_items
                  WHERE thread_id = ${input.threadId} AND turn_item_id = ${resultId}
                ) AS pending
              `;
              if (pending[0]?.pending === 1) {
                return {
                  committed: false as const,
                  storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
                };
              }
            }

            const normalized = yield* normalizeEvents(
              input.guardStaleRequestClosures === true
                ? yield* guardStaleRequestClosures(input.events)
                : input.events,
            );
            const storedEvents = yield* eventStore.append({
              ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
              events: normalized,
            });
            const projection = yield* applyStoredEvents(storedEvents);
            yield* effectOutbox.enqueue(input.effects ?? []);
            return { committed: true as const, storedEvents, projection };
          }),
          (result) =>
            Effect.gen(function* () {
              if (!result.committed) return;
              if (input.effects !== undefined && input.effects.length > 0) {
                yield* effectOutbox.notifyAvailable(input.effects.length);
              }
              yield* publishStoredEvents(result.storedEvents, result.projection);
            }),
        );
      },
    );

    const writeIfProviderThreadOwnerEffect = Effect.fn(
      "orchestrationV2.EventSink.writeIfProviderThreadOwner",
    )(function* (input: Parameters<EventSinkV2Shape["writeIfProviderThreadOwner"]>[0]) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.command_id": input.commandId ?? null,
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.provider_thread_id": input.providerThreadId,
        "orchestration_v2.run_id": input.runId,
        "orchestration_v2.active_attempt_id": input.activeAttemptId,
        "orchestration_v2.expected_last_run_ordinal": input.expectedLastRunOrdinal,
      });

      return yield* commitThenPublish(
        projectedThreadIds(input.events),
        Effect.gen(function* () {
          const rows = yield* sql<{
            readonly active_attempt_id: string | null;
            readonly last_run_ordinal: number | null;
          }>`
            SELECT
              json_extract(r.payload_json, '$.activeAttemptId') AS active_attempt_id,
              p.last_run_ordinal
            FROM orchestration_v2_projection_provider_threads p
            JOIN orchestration_v2_projection_runs r
              ON r.run_id = ${input.runId}
             AND r.thread_id = p.thread_id
            WHERE p.provider_thread_id = ${input.providerThreadId}
            LIMIT 1
          `;
          const current = rows[0];
          if (
            current === undefined ||
            current.active_attempt_id !== input.activeAttemptId ||
            current.last_run_ordinal !== input.expectedLastRunOrdinal
          ) {
            return {
              committed: false as const,
              storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
            };
          }

          const normalized = yield* normalizeEvents(
            input.guardStaleRequestClosures === true
              ? yield* guardStaleRequestClosures(input.events)
              : input.events,
          );
          const storedEvents = yield* eventStore.append({
            ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
            events: normalized,
          });
          const projection = yield* applyStoredEvents(storedEvents);
          return { committed: true as const, storedEvents, projection };
        }),
        (result) =>
          result.committed
            ? publishStoredEvents(result.storedEvents, result.projection)
            : Effect.void,
      );
    });

    // Appends the events only if the stored payload still matches, in one transaction.
    const writeIfStoredPayloadMatches = <E>(
      readStoredPayload: Effect.Effect<ReadonlyArray<{ readonly payload_json: string }>, E>,
      expectedJson: string,
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) =>
      commitThenPublish(
        projectedThreadIds(events),
        Effect.gen(function* () {
          const rows = yield* readStoredPayload;
          if (rows[0]?.payload_json !== expectedJson) {
            return {
              committed: false as const,
              storedEvents: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
            };
          }

          const normalized = yield* normalizeEvents(events);
          const storedEvents = yield* eventStore.append({ events: normalized });
          const projection = yield* applyStoredEvents(storedEvents);
          return { committed: true as const, storedEvents, projection };
        }),
        (result) =>
          result.committed
            ? publishStoredEvents(result.storedEvents, result.projection)
            : Effect.void,
      );

    const writeIfProviderThreadUnchangedEffect = Effect.fn(
      "orchestrationV2.EventSink.writeIfProviderThreadUnchanged",
    )(function* (input: Parameters<EventSinkV2Shape["writeIfProviderThreadUnchanged"]>[0]) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.provider_thread_id": input.expected.id,
      });
      const expectedJson = yield* ProjectionStore.encodeProviderThreadPayload(input.expected);
      return yield* writeIfStoredPayloadMatches(
        sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_provider_threads
          WHERE provider_thread_id = ${input.expected.id}
          LIMIT 1
        `,
        expectedJson,
        input.events,
      );
    });

    const writeIfTurnItemUnchangedEffect = Effect.fn(
      "orchestrationV2.EventSink.writeIfTurnItemUnchanged",
    )(function* (input: Parameters<EventSinkV2Shape["writeIfTurnItemUnchanged"]>[0]) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.turn_item_id": input.expected.id,
      });
      const expectedJson = yield* ProjectionStore.encodeTurnItemPayload(input.expected);
      return yield* writeIfStoredPayloadMatches(
        sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_turn_items
          WHERE turn_item_id = ${input.expected.id}
          LIMIT 1
        `,
        expectedJson,
        input.events,
      );
    });

    const writeIfSubagentUnchangedEffect = Effect.fn(
      "orchestrationV2.EventSink.writeIfSubagentUnchanged",
    )(function* (input: Parameters<EventSinkV2Shape["writeIfSubagentUnchanged"]>[0]) {
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.event_count": input.events.length,
        "orchestration_v2.subagent_id": input.expected.id,
      });
      const expectedJson = yield* ProjectionStore.encodeSubagentPayload(input.expected);
      return yield* writeIfStoredPayloadMatches(
        sql<{ readonly payload_json: string }>`
          SELECT payload_json
          FROM orchestration_v2_projection_subagents
          WHERE subagent_id = ${input.expected.id}
          LIMIT 1
        `,
        expectedJson,
        input.events,
      );
    });

    const existingCommandResult =
      /* This helper runs for individual orchestration events; the enclosing operation owns the span. */
      Effect.fnUntraced(function* (commandId: CommandId) {
        const existing = yield* commandReceipts.getByCommandId(commandId);
        if (Option.isNone(existing)) {
          return yield* Effect.die(
            new Error(`Command receipt ${commandId} disappeared during its transaction.`),
          );
        }
        const storedEvents = yield* eventStore.readByCommandId({ commandId }).pipe(
          Stream.runCollect,
          Effect.map((events): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(events)),
        );
        return { receipt: existing.value, storedEvents };
      });

    const commitCommandEffect = Effect.fn("orchestrationV2.EventSink.commitCommand")(function* (
      input: Parameters<EventSinkV2Shape["commitCommand"]>[0],
    ) {
      const result = yield* commitThenPublish(
        [input.threadId, ...projectedThreadIds(input.events)],
        Effect.gen(function* () {
          // Before the receipt, because a repeated command is told what became of the thread.
          yield* requireUnmoved(sql, input.begunAt);
          const reserved = yield* commandReceipts.insertIfAbsent({
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.acceptedAt,
            resultSequence: 0,
            status: "accepted",
            error: null,
          });
          if (!reserved) {
            const existing = yield* existingCommandResult(input.commandId);
            return { ...existing, committed: false as const, cancelledEffectIds: [] };
          }
          yield* checkNewThreadIds(createdThreadIds(input.events));

          if (
            input.expectedThreadSequence !== undefined &&
            (yield* eventStore.latestSequence({ threadId: input.threadId })) !==
              input.expectedThreadSequence
          ) {
            return yield* new EventSinkThreadChangedError(input);
          }

          for (const [runId, status] of [
            ...(input.requireRunsRunning ?? []).map((id) => [id, "running"] as const),
            ...(input.requireRunsPreparing ?? []).map((id) => [id, "preparing"] as const),
          ]) {
            const rows = yield* sql<{ readonly status: string }>`
              SELECT status FROM orchestration_v2_projection_runs
              WHERE run_id = ${runId} AND thread_id = ${input.threadId}
            `;
            if (rows[0]?.status !== status) {
              return yield* new EventSinkRunNotRunningError({ commandId: input.commandId, runId });
            }
          }

          // The user or an agent can stop the check or reopen the goal while a look is prepared.
          if (
            input.commandType === "message.dispatch" &&
            isGoalLookThread(input.threadId) &&
            !(yield* isLookAwaited(sql, input.threadId))
          )
            return yield* new EventSinkGoalLookOverError(input);

          // Planning does not lock the source. Once deletion commits, maintenance
          // can remove its checkpoints, so a new fork must not revive that history.
          if (input.commandType === "thread.fork") {
            for (const event of input.events) {
              if (event.type !== "thread.created" || event.payload.forkedFrom?.type !== "run")
                continue;
              const sourceId = event.payload.forkedFrom.threadId;
              const source = yield* sql`
                SELECT 1 FROM orchestration_v2_projection_threads
                WHERE thread_id = ${sourceId} AND deleted_at IS NULL
              `;
              if (source.length === 0) {
                const receipt: CommandReceiptStore.CommandReceiptV2 = {
                  commandId: input.commandId,
                  threadId: input.threadId,
                  commandType: input.commandType,
                  acceptedAt: input.acceptedAt,
                  resultSequence: yield* eventStore.latestSequence({ threadId: input.threadId }),
                  status: "rejected",
                  error: "Cannot fork a missing or deleted thread.",
                };
                yield* commandReceipts.upsert(receipt);
                return {
                  receipt,
                  storedEvents: [],
                  committed: false as const,
                  cancelledEffectIds: [],
                };
              }
            }
          }

          if (input.pendingProviderSwitchPlanId !== undefined) {
            const finished = yield* consumeApprovedProviderSwitch({
              threadId: input.threadId,
              planId: input.pendingProviderSwitchPlanId,
            }).pipe(Effect.provideService(SqlClient.SqlClient, sql));
            if (!finished) {
              return yield* new EventSinkProviderSwitchStaleError({ commandId: input.commandId });
            }
          }

          for (const revision of input.commentGuideRevisions ?? []) {
            const replaced = yield* replaceCurrentReviewGuide(revision).pipe(
              Effect.provideService(SqlClient.SqlClient, sql),
            );
            if (!replaced) {
              return yield* new EventSinkWriteError({
                commandId: input.commandId,
                eventCount: input.events.length,
                cause: new Error("The review guide changed during the comment rebuild."),
              });
            }
          }

          const runId = input.updateDelegatedCompletionOnlyRunId;
          const planned = yield* leaveFormerRuns(input.commandId, input.events);
          const normalized = yield* normalizeEvents(
            runId === undefined
              ? planned
              : yield* updateDelegatedCompletionOnly(planned, (id) => id === runId),
            input.groupSource === undefined
              ? undefined
              : "groupId" in input.groupSource
                ? input.groupSource.groupId
                : "goalId" in input.groupSource
                  ? input.groupSource.goalId
                  : undefined,
          );
          const storedEvents = yield* eventStore.append({
            commandId: input.commandId,
            events: normalized,
          });
          // A Stop that changes nothing can still queue the stop of its delegated tasks.
          const sequence =
            storedEvents.at(-1)?.sequence ??
            (input.effects.length === 0
              ? undefined
              : yield* eventStore.latestSequence({ threadId: input.threadId }));
          if (sequence === undefined) {
            return yield* Effect.die(
              new Error(`Command ${input.commandId} produced no orchestration events.`),
            );
          }
          const projection = yield* applyStoredEvents(storedEvents, input.groupSource);
          yield* effectOutbox.enqueue(input.effects);
          const receipt: CommandReceiptStore.CommandReceiptV2 = {
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.acceptedAt,
            resultSequence: sequence,
            status: "accepted",
            error: null,
          };
          if (input.replyRequest !== undefined) {
            const request = input.replyRequest;
            yield* sql`
              INSERT INTO thread_reply_requests (message_id, sender_thread_id, target_thread_id, created_at)
              VALUES (${request.messageId}, ${request.senderThreadId}, ${request.targetThreadId}, ${DateTime.formatIso(input.acceptedAt)})
              ON CONFLICT (message_id) DO NOTHING
            `;
          }
          yield* commandReceipts.upsert(receipt);
          const cancelledEffectIds =
            input.cancelUnsettledEffects === undefined
              ? []
              : yield* effectOutbox.cancelUnsettled({
                  threadId: input.threadId,
                  ...input.cancelUnsettledEffects,
                });
          return {
            receipt,
            storedEvents,
            projection,
            committed: true as const,
            cancelledEffectIds,
          };
        }),
        (result) =>
          Effect.gen(function* () {
            yield* effectOutbox.signalCancellations(result.cancelledEffectIds);
            if (result.committed && input.effects.length > 0) {
              yield* effectOutbox.notifyAvailable(input.effects.length);
            }
            if (result.committed)
              yield* publishStoredEvents(result.storedEvents, result.projection);
          }),
      );
      return {
        receipt: result.receipt,
        storedEvents: result.storedEvents,
        committed: result.committed,
        cancelledEffectCount: result.cancelledEffectIds.length,
      };
    });

    const commitRejectedCommandEffect = Effect.fn(
      "orchestrationV2.EventSink.commitRejectedCommand",
    )(function* (input: Parameters<EventSinkV2Shape["commitRejectedCommand"]>[0]) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const sequence = yield* eventStore.latestSequence({ threadId: input.threadId });
          const receipt: CommandReceiptStore.CommandReceiptV2 = {
            commandId: input.commandId,
            threadId: input.threadId,
            commandType: input.commandType,
            acceptedAt: input.rejectedAt,
            resultSequence: sequence,
            status: "rejected",
            error: input.error,
          };
          const inserted = yield* commandReceipts.insertIfAbsent(receipt);
          if (inserted) {
            return receipt;
          }
          const existing = yield* commandReceipts.getByCommandId(input.commandId);
          return Option.getOrElse(existing, () => receipt);
        }),
      );
    });

    const existingProjectReceipt = (commandId: CommandId) =>
      commandReceipts.getProjectByCommandId(commandId).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () =>
              Effect.fail(`Command ${commandId} was already used by a thread command.` as const),
            onSome: Effect.succeed,
          }),
        ),
      );

    const commitProjectCommandEffect = Effect.fn("orchestrationV2.EventSink.commitProjectCommand")(
      function* (input: Parameters<EventSinkV2Shape["commitProjectCommand"]>[0]) {
        const result = yield* commitThenPublish(
          [],
          Effect.gen(function* () {
            const reserved: CommandReceiptStore.ProjectCommandReceiptV2 = {
              commandId: input.commandId,
              projectId: input.projectId,
              commandType: input.commandType,
              acceptedAt: input.acceptedAt,
              resultSequence: 0,
              status: "accepted",
              error: null,
            };
            if (!(yield* commandReceipts.insertIfAbsent(reserved))) {
              return { receipt: yield* existingProjectReceipt(input.commandId), event: undefined };
            }
            const event = yield* eventStore.appendProjectEvent(input.event);
            yield* projectStore.apply(event);
            const receipt = { ...reserved, resultSequence: event.sequence };
            yield* commandReceipts.upsert(receipt);
            // Keep the reservation through the file write so a concurrent command ID collision cannot leave stray defaults.
            yield* input.writeDefaults ?? Effect.void;
            return { receipt, event };
          }),
          (result) =>
            result.event === undefined ? Effect.void : eventStore.publishCommitted([result.event]),
        );
        return { receipt: result.receipt, committed: result.event !== undefined };
      },
    );

    const commitRejectedProjectCommandEffect = Effect.fn(
      "orchestrationV2.EventSink.commitRejectedProjectCommand",
    )(function* (input: Parameters<EventSinkV2Shape["commitRejectedProjectCommand"]>[0]) {
      return yield* sql.withTransaction(
        Effect.gen(function* () {
          const receipt: CommandReceiptStore.ProjectCommandReceiptV2 = {
            commandId: input.commandId,
            projectId: input.projectId,
            commandType: input.commandType,
            acceptedAt: input.rejectedAt,
            resultSequence: yield* eventStore.latestApplicationSequence,
            status: "rejected",
            error: input.error,
          };
          return (yield* commandReceipts.insertIfAbsent(receipt))
            ? receipt
            : yield* existingProjectReceipt(input.commandId);
        }),
      );
    });

    const catchUp = (input: {
      readonly afterSequence: number;
      readonly throughSequence: number;
      readonly threadId?: ThreadId;
      readonly eventType?: OrchestrationV2DomainEvent["type"];
    }): Stream.Stream<OrchestrationV2StoredEvent, unknown> => {
      const pageSize = 256;
      const loop = (afterSequence: number): Stream.Stream<OrchestrationV2StoredEvent, unknown> =>
        Stream.unwrap(
          eventStore
            .read({
              afterSequence,
              throughSequence: input.throughSequence,
              ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
              ...(input.eventType === undefined ? {} : { eventType: input.eventType }),
              limit: pageSize,
            })
            .pipe(
              Stream.runCollect,
              Effect.map((chunk) => Array.from(chunk)),
              Effect.map((events) => {
                if (events.length === 0) {
                  return Stream.empty;
                }
                const current = Stream.fromIterable(events);
                const last = events.at(-1)?.sequence ?? input.throughSequence;
                return events.length < pageSize || last >= input.throughSequence
                  ? current
                  : Stream.concat(current, loop(last));
              }),
            ),
        );
      return loop(input.afterSequence);
    };

    const stream = (input?: Parameters<EventSinkV2Shape["stream"]>[0]) => {
      const afterSequence = input?.afterSequence ?? 0;
      const matches = (stored: OrchestrationV2StoredEvent) =>
        (input?.threadId === undefined || stored.event.threadId === input.threadId) &&
        (input?.eventType === undefined || stored.event.type === input.eventType);
      const replay = (throughSequence: number) =>
        catchUp({
          afterSequence,
          throughSequence,
          ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
          ...(input?.eventType === undefined ? {} : { eventType: input.eventType }),
        }).pipe(Stream.filter(matches));
      return Stream.unwrap(
        Effect.gen(function* () {
          let pubsub = liveEvents;
          if (input?.eventType !== undefined) {
            const existing = liveEventsByType.get(input.eventType);
            if (existing !== undefined) {
              pubsub = existing;
            } else {
              const created = yield* PubSub.unbounded<OrchestrationV2StoredEvent>();
              pubsub = liveEventsByType.get(input.eventType) ?? created;
              liveEventsByType.set(input.eventType, pubsub);
            }
          }
          if (input?.bounded === true) {
            return replayAndBufferProjectedLiveEvents({
              subscribe: PubSub.subscribe(pubsub),
              latestSequence: eventStore.latestSequence(),
              afterSequence,
              filter: matches,
              replay,
              project: projectStoredEventForWire,
            });
          }
          const subscription = yield* PubSub.subscribe(pubsub);
          const highWater = yield* eventStore.latestSequence();
          const live = Stream.fromSubscription(subscription).pipe(
            Stream.filter((stored) => stored.sequence > Math.max(highWater, afterSequence)),
            Stream.filter(matches),
          );
          return Stream.concat(replay(highWater), live);
        }),
      );
    };

    // Waits only for queued provider snapshots of `threadIds`, the threads this write touches.
    const commitThenPublish = <A, E, R>(
      threadIds: ReadonlyArray<ThreadId>,
      transaction: Effect.Effect<A, E, R>,
      publish: (committed: A) => Effect.Effect<void>,
    ) =>
      Effect.flatMap(CurrentProviderBatch, (batch) =>
        batch === undefined
          ? Effect.flatMap(Effect.serviceOption(sql.transactionService), (existing) =>
              Option.isSome(existing)
                ? commitThenPublishNow(transaction, publish)
                : coordinator.barrier(commitThenPublishNow(transaction, publish), threadIds),
            )
          : transaction.pipe(
              Effect.tap((committed) =>
                Effect.sync(() => {
                  batch.publish.push(publish(committed));
                }),
              ),
            ),
      );

    const withProviderBatch: EventSinkV2Shape["withProviderBatch"] = Effect.fn(
      "orchestrationV2.EventSink.providerBatch",
    )(function* <A, E, R>(effect: Effect.Effect<A, E, R>) {
      if ((yield* CurrentProviderBatch) !== undefined) return yield* effect;
      const batch: ProviderBatchPublication = {
        publish: [],
        eventCount: 0,
        projection: { nodeReads: new Map(), threadTouches: new Map() },
        projectedSequence: undefined,
      };
      let started = false;
      const result = yield* commitThenPublishNow(
        Effect.sync(() => {
          started = true;
        }).pipe(
          Effect.andThen(
            effect.pipe(
              Effect.provideService(CurrentProviderBatch, batch),
              Effect.provideService(ProjectionStore.ProviderBatchProjectionState, batch.projection),
              Effect.tap(() =>
                ProjectionStore.writeThreadTouches(sql, batch.projection.threadTouches).pipe(
                  Effect.andThen(
                    batch.projectedSequence === undefined
                      ? Effect.void
                      : recordProjectedSequence(batch.projectedSequence),
                  ),
                ),
              ),
            ),
          ),
        ),
        () => Effect.forEach(batch.publish, (publish) => publish, { discard: true }),
      ).pipe(
        // Normalization mutates run-local state, so only retry before its transaction body starts.
        Effect.retry({
          while: (cause) =>
            !started && SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError",
          times: 2,
        }),
        Effect.mapError((cause) =>
          SqlError.isSqlError(cause)
            ? new EventSinkWriteError({ eventCount: batch.eventCount, cause })
            : cause,
        ),
      );
      yield* Effect.annotateCurrentSpan({
        "orchestration_v2.event_count": batch.eventCount,
        "orchestration_v2.batch_writes": batch.publish.length,
      });
      return result;
    });

    const coordinator = yield* ProviderCommitBatch.make(
      (work) =>
        withProviderBatch(work).pipe(
          Effect.mapError((cause) =>
            ProviderCommitBatch.isCommitBatchError(cause)
              ? cause
              : new ProviderCommitBatch.CommitBatchError({ cause }),
          ),
        ),
      yield* ProviderCommitBatch.enabled,
      // Each snapshot owns a savepoint and its deferred publications within the shared commit.
      Effect.fnUntraced(function* (
        work: Effect.Effect<void, ProviderCommitBatch.CommitBatchError>,
      ) {
        const batch = yield* CurrentProviderBatch;
        const publicationCount = batch?.publish.length ?? 0;
        const eventCount = batch?.eventCount ?? 0;
        const projectedSequence = batch?.projectedSequence;
        const threadTouches = new Map(batch?.projection.threadTouches);
        return yield* sql.withTransaction(work).pipe(
          Effect.onError(() =>
            Effect.sync(() => {
              if (batch !== undefined) {
                batch.publish.length = publicationCount;
                batch.eventCount = eventCount;
                batch.projectedSequence = projectedSequence;
                batch.projection.nodeReads.clear();
                batch.projection.threadTouches.clear();
                for (const [threadId, updatedAt] of threadTouches)
                  batch.projection.threadTouches.set(threadId, updatedAt);
              }
            }),
          ),
          Effect.mapError((cause) =>
            ProviderCommitBatch.isCommitBatchError(cause)
              ? cause
              : new ProviderCommitBatch.CommitBatchError({ cause }),
          ),
        );
      }),
    );

    return EventSinkV2.of({
      consumeProviderEvents: coordinator.consume,
      withProviderBatch,
      whileDeletingProject: (projectId, deletion) =>
        Effect.acquireUseRelease(
          Effect.sync(() => beingDeleted.add(projectId)),
          // Reads have their own connection, so a thread that passed the check before the mark but
          // is not committed yet would be missed. Writes take turns, and this one waits for it.
          () => Effect.andThen(sql.withTransaction(Effect.void), deletion),
          () => Effect.sync(() => beingDeleted.delete(projectId)),
        ),
      write: (input) =>
        writeEffect({ ...input, effects: [] }).pipe(
          Effect.mapError((cause) =>
            isEventSinkThreadIdConflictError(cause) || isEventSinkProjectDeletedError(cause)
              ? cause
              : new EventSinkWriteError({
                  eventCount: input.events.length,
                  ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                  cause,
                }),
          ),
        ),
      writeWithEffects: (input) =>
        writeEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                eventCount: input.events.length,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                cause,
              }),
          ),
        ),
      writeIfRunCurrent: (input) =>
        writeIfRunCurrentEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                eventCount: input.events.length,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                cause,
              }),
          ),
        ),
      writeIfProviderThreadOwner: (input) =>
        writeIfProviderThreadOwnerEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                eventCount: input.events.length,
                ...(input.commandId === undefined ? {} : { commandId: input.commandId }),
                cause,
              }),
          ),
        ),
      writeIfProviderThreadUnchanged: (input) =>
        writeIfProviderThreadUnchangedEffect(input).pipe(
          Effect.mapError(
            (cause) => new EventSinkWriteError({ eventCount: input.events.length, cause }),
          ),
        ),
      writeIfTurnItemUnchanged: (input) =>
        writeIfTurnItemUnchangedEffect(input).pipe(
          Effect.mapError(
            (cause) => new EventSinkWriteError({ eventCount: input.events.length, cause }),
          ),
        ),
      writeIfSubagentUnchanged: (input) =>
        writeIfSubagentUnchangedEffect(input).pipe(
          Effect.mapError(
            (cause) => new EventSinkWriteError({ eventCount: input.events.length, cause }),
          ),
        ),
      commitCommand: (input) =>
        commitCommandEffect(input).pipe(
          Effect.mapError((cause) =>
            isEventSinkWriteError(cause) ||
            isEventSinkThreadIdConflictError(cause) ||
            isEventSinkProjectDeletedError(cause) ||
            isEventSinkRunNotRunningError(cause) ||
            isEventSinkThreadChangedError(cause) ||
            isEventSinkProviderSwitchStaleError(cause) ||
            isThreadsMovedError(cause) ||
            isGroupError(cause)
              ? cause
              : new EventSinkWriteError({
                  commandId: input.commandId,
                  eventCount: input.events.length,
                  cause,
                }),
          ),
        ),
      commitRejectedCommand: (input) =>
        commitRejectedCommandEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({
                commandId: input.commandId,
                eventCount: 0,
                cause,
              }),
          ),
        ),
      commitProjectCommand: (input) =>
        commitProjectCommandEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({ commandId: input.commandId, eventCount: 1, cause }),
          ),
        ),
      commitGroupChange: (transaction) =>
        commitThenPublishNow(transaction, (result) =>
          result.committed ? publishGroupChange : Effect.void,
        ).pipe(Effect.map(({ committed: _committed, ...result }) => result)),
      subscribeGroupChanges: PubSub.subscribe(groupChanges),
      commitRejectedProjectCommand: (input) =>
        commitRejectedProjectCommandEffect(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkWriteError({ commandId: input.commandId, eventCount: 0, cause }),
          ),
        ),
      stream: (input) =>
        stream(input).pipe(
          Stream.mapError(
            (cause) =>
              new EventSinkStreamError({
                ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
                ...(input?.afterSequence === undefined
                  ? {}
                  : { afterSequence: input.afterSequence }),
                cause,
              }),
          ),
        ),
      latestSequence: (input) =>
        eventStore.latestSequence(input).pipe(
          Effect.mapError(
            (cause) =>
              new EventSinkStreamError({
                ...(input?.threadId === undefined ? {} : { threadId: input.threadId }),
                cause,
              }),
          ),
        ),
      readByCommandId: (input) =>
        eventStore.readByCommandId(input).pipe(
          Stream.mapError(
            (cause) =>
              new EventSinkStreamError({
                cause,
              }),
          ),
        ),
    } satisfies EventSinkV2Shape);
  }),
).pipe(Layer.provide(ThreadRecord.layer));

/** Share the worker's outbox instance: enqueue wakeups are in-memory. */
export const layerFromStores = layerBase;

export const layer: Layer.Layer<
  EventSinkV2,
  never,
  EventStore.EventStoreV2 | ProjectionStore.ProjectionStoreV2 | SqlClient.SqlClient
> = layerBase.pipe(
  Layer.provide(
    Layer.mergeAll(
      CommandReceiptStore.layer,
      EffectOutbox.layer,
      ProjectStore.layer,
      TurnItemPositionStore.layer,
    ),
  ),
);
